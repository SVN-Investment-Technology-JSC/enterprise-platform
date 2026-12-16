import { randomUUID } from 'node:crypto';
import type { CreateInvitationResponse, CustomerSessionResponse } from '@enterprise-platform/contracts-connect';
import type { Request } from 'express';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { sha256 } from './connect-store.js';

const integration = ADMIN_URL ? describe : describe.skip;

const fakeRequest = (token: string, mode: 'bearer' | 'cookie' = 'bearer'): Request =>
  ({ headers: mode === 'bearer' ? { authorization: `Bearer ${token}` } : {}, cookies: mode === 'cookie' ? { ep_connect: token } : {} }) as unknown as Request;

async function rejects(promise: Promise<unknown>, status: number, message?: RegExp) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (message) expect(error?.message).toMatch(message);
}

integration('SVN Connect (PostgreSQL tạm)', () => {
  let h: Harness;
  let phoneSeq = 0;
  let ipSeq = 0;
  const freshPhone = () => `09${String(10000000 + ++phoneSeq).padStart(8, '0')}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    h.fake.sent.length = 0;
    h.limits.maxima.clear();
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET per_phone_hour = 50, per_ip_hour = 500, otp_resend_seconds = 10`);
    // Giãn cách gửi lại chỉ còn 10 giây theo cấu hình; bộ đếm trong bộ nhớ được làm mới giữa các test.
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    for (const t of [h.tenants.a, h.tenants.b]) await t.pool.query('DELETE FROM integration_schema.outbox_events');
  });

  async function invite(tenant: TestTenant, body: Record<string, unknown> = {}): Promise<CreateInvitationResponse> {
    return h.staff.createInvitation(tenant.staff.manager, body, tenant.slug);
  }

  /** Mời → xin mã → đăng nhập bằng mã giả. Trả hồ sơ + khách đã xác thực. */
  async function join(tenant: TestTenant, name: string, invitationCode?: string, phone = freshPhone()) {
    const code = invitationCode ?? (await invite(tenant)).code;
    const ctx = CTX(freshIp());
    const requested = await h.otp.request({ tenantCode: tenant.slug, phone, invitationCode: code }, ctx);
    const sent = h.fake.last();
    expect(sent?.requestId).toBe(requested.requestId);
    const issued = await h.auth.verify({ tenantCode: tenant.slug, requestId: requested.requestId, code: sent?.code ?? '', displayName: name }, ctx);
    const claims = h.tokens.verify(issued.accessToken);
    expect(claims).toBeDefined();
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    return { issued, principal, phone, response: issued.response as CustomerSessionResponse };
  }

  const outbox = async (tenant: TestTenant, type: string) =>
    (await tenant.pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`, [type])).rows.map((row) => row.payload.payload);

  describe('đăng nhập OTP', () => {
    it('đăng ký qua lời mời, nhận phiên riêng và vào hội thoại riêng với doanh nghiệp', async () => {
      const { issued, principal } = await join(h.tenants.a, 'Khách Một');
      expect(issued.accessToken.startsWith('cx1.')).toBe(true);
      expect(issued.refreshToken.startsWith('rt1.')).toBe(true);
      expect(issued.response.profile.tenantCode).toBe('cty-a');
      expect(issued.response.profile.phoneMasked).toMatch(/^\+84\*+\d{3}$/);
      const list = await h.customers.conversations(principal);
      expect(list).toHaveLength(1);
      expect(list[0].kind).toBe('direct');
      expect(list[0].title).toBe('Công ty A');
      // Refresh token và mã OTP chỉ lưu dạng băm.
      const stored = await h.tenants.a.pool.query(`SELECT refresh_hash FROM connect_schema.customer_sessions WHERE id = $1`, [principal.sessionId]);
      expect(stored.rows[0].refresh_hash).toBe(sha256(issued.refreshToken));
      const otp = await h.tenants.a.pool.query(`SELECT code_hash FROM connect_schema.otp_requests ORDER BY created_at DESC LIMIT 1`);
      expect(otp.rows[0].code_hash).not.toContain(h.fake.last()?.code ?? 'x');
      // Phiên và thẻ khách xác minh được; tenant lấy từ thẻ.
      const principalAgain = await h.auth.principal(fakeRequest(issued.accessToken));
      expect(principalAgain).toMatchObject({ kind: 'customer', tenantId: h.tenants.a.id, accountId: principal.accountId });
      expect((await h.auth.principal(fakeRequest(issued.accessToken, 'cookie'))).accountId).toBe(principal.accountId);
    });

    it('khách đã có tài khoản đăng nhập lại không cần lời mời', async () => {
      const first = await join(h.tenants.a, 'Khách Hai');
      const ctx = CTX(freshIp());
      resetRates();
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone: first.phone }, ctx);
      const code = h.fake.last()?.code ?? '';
      const again = await h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code }, ctx);
      expect(h.tokens.verify(again.accessToken)?.accountId).toBe(first.principal.accountId);
    });

    it('chưa có tài khoản và không có lời mời: không gửi mã nhưng phản hồi giống hệt (chống dò tài khoản)', async () => {
      const unknown = await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone() }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(0);
      const known = await join(h.tenants.a, 'Khách Ba');
      h.fake.sent.length = 0;
      resetRates();
      const known2 = await h.otp.request({ tenantCode: 'cty-a', phone: known.phone }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(1);
      expect(Object.keys(unknown).sort()).toEqual(Object.keys(known2).sort());
      expect(unknown.expiresInSeconds).toBe(known2.expiresInSeconds);
      expect(unknown.resendAfterSeconds).toBe(known2.resendAfterSeconds);
      // Mọi mã nhập vào yêu cầu bị chặn đều báo lỗi chung, kể cả mã đúng định dạng.
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: unknown.requestId, code: '123456' }, CTX(freshIp())), 400, /không đúng hoặc đã hết hạn/);
    });

    it('sai mã quá số lần cho phép thì khoá, mã đúng sau đó cũng không dùng được (brute force)', async () => {
      const { code } = await invite(h.tenants.a);
      const phone = freshPhone();
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone, invitationCode: code }, ctx);
      const right = h.fake.last()?.code ?? '';
      const wrong = right === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code: wrong, displayName: 'X' }, ctx), 400);
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code: right, displayName: 'X' }, ctx), 400, /không đúng hoặc đã hết hạn/);
      const row = await h.tenants.a.pool.query(`SELECT status, attempts FROM connect_schema.otp_requests WHERE id = $1`, [requested.requestId]);
      expect(row.rows[0]).toMatchObject({ status: 'locked', attempts: 5 });
    });

    it('mã hết hạn bị từ chối; mã đã dùng không dùng lại được', async () => {
      const { code } = await invite(h.tenants.a);
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: code }, ctx);
      const otp = h.fake.last()?.code ?? '';
      await h.tenants.a.pool.query(`UPDATE connect_schema.otp_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [requested.requestId]);
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code: otp, displayName: 'X' }, ctx), 400);

      const second = await join(h.tenants.a, 'Khách Bốn');
      const ctx2 = CTX(freshIp());
      resetRates();
      const req2 = await h.otp.request({ tenantCode: 'cty-a', phone: second.phone }, ctx2);
      const code2 = h.fake.last()?.code ?? '';
      await h.auth.verify({ tenantCode: 'cty-a', requestId: req2.requestId, code: code2 }, ctx2);
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: req2.requestId, code: code2 }, ctx2), 400);
    });

    it('thiếu tên hiển thị khi đăng ký mới: báo thiếu mà KHÔNG tiêu hao mã', async () => {
      const { code } = await invite(h.tenants.a);
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: code }, ctx);
      const otp = h.fake.last()?.code ?? '';
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code: otp }, ctx), 422);
      const issued = await h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code: otp, displayName: 'Khách Năm' }, ctx);
      expect(issued.response.profile.displayName).toBe('Khách Năm');
    });

    it('giới hạn theo số điện thoại, IP và giãn cách gửi lại', async () => {
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET per_phone_hour = 3, per_ip_hour = 10, otp_resend_seconds = 10`);
      const { code } = await invite(h.tenants.a);
      const phone = freshPhone();
      const ip = freshIp();
      await h.otp.request({ tenantCode: 'cty-a', phone, invitationCode: code }, CTX(ip));
      // Gửi lại quá sớm.
      await rejects(h.otp.request({ tenantCode: 'cty-a', phone, invitationCode: code }, CTX(ip)), 429);
      // Hết giãn cách nhưng đã chạm trần của số điện thoại (3/giờ, gồm cả lần bị chặn vì gửi quá sớm).
      (h.rates as unknown as { entries: Map<string, { expiresAt: number }> }).entries.forEach((v, k) => k.startsWith('otp:resend:') && (v.expiresAt = 0));
      await h.otp.request({ tenantCode: 'cty-a', phone, invitationCode: code }, CTX(ip));
      (h.rates as unknown as { entries: Map<string, { expiresAt: number }> }).entries.forEach((v, k) => k.startsWith('otp:resend:') && (v.expiresAt = 0));
      await rejects(h.otp.request({ tenantCode: 'cty-a', phone, invitationCode: code }, CTX(ip)), 429);
    });

    it('hạn mức OTP theo tenant do super admin đặt (ngày) và số khách tối đa', async () => {
      const { code } = await invite(h.tenants.a, { maxUses: 50 });
      h.limits.maxima.set(`${h.tenants.a.id}:connect_otp_day`, 1);
      const before = await h.tenants.a.pool.query(`SELECT count(*)::int AS n FROM connect_schema.otp_requests WHERE channel <> 'none' AND created_at >= now() - interval '1 day'`);
      h.limits.maxima.set(`${h.tenants.a.id}:connect_otp_day`, before.rows[0].n + 1);
      await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: code }, CTX(freshIp()));
      await rejects(h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: code }, CTX(freshIp())), 429, /chưa gửi thêm mã/);
      h.limits.maxima.delete(`${h.tenants.a.id}:connect_otp_day`);
      // Số khách tối đa: chạm trần thì đăng ký mới bị từ chối (sau khi chứng minh sở hữu số).
      const count = (await h.tenants.a.pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts`)).rows[0].n as number;
      h.limits.maxima.set(`${h.tenants.a.id}:connect_customers_total`, count);
      const phone = freshPhone();
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone, invitationCode: code }, ctx);
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code: h.fake.last()?.code ?? '', displayName: 'Quá suất' }, ctx), 403, /số khách tối đa/);
    });

    it('tính năng Connect tắt cho tenant: cổng khách không phục vụ (kể cả khách đã có phiên)', async () => {
      const { issued } = await join(h.tenants.a, 'Khách Sáu');
      h.limits.features.set(`${h.tenants.a.id}:feature.connect`, false);
      await rejects(h.otp.request({ tenantCode: 'cty-a', phone: freshPhone() }, CTX(freshIp())), 404);
      await rejects(h.auth.portal('cty-a'), 404);
      // Cache tính năng 30 giây: tạo dịch vụ mới để kiểm đường principal không cache.
      const fresh = new (h.auth.constructor as typeof import('./connect-auth.service.js').ConnectAuthService)(h.databases, h.platform, h.limits, h.otp, h.tokens, null);
      await rejects(fresh.principal(fakeRequest(issued.accessToken)), 404);
    });
  });

  describe('phiên', () => {
    it('refresh xoay vòng, dùng lại refresh cũ thì thu hồi cả phiên', async () => {
      const { issued, principal } = await join(h.tenants.a, 'Khách Bảy');
      const next = await h.auth.refresh(issued.refreshToken, CTX());
      expect(next.refreshToken).not.toBe(issued.refreshToken);
      expect(h.tokens.verify(next.accessToken)?.sessionId).toBe(principal.sessionId);
      await rejects(h.auth.refresh(issued.refreshToken, CTX()), 401);
      // Phiên đã bị thu hồi vì dùng lại token cũ: cả token mới cũng hết tác dụng.
      await rejects(h.auth.refresh(next.refreshToken, CTX()), 401);
      await rejects(h.auth.principal(fakeRequest(next.accessToken)), 401);
    });

    it('đăng xuất thu hồi phiên; chặn khách thì mọi phiên bị thu hồi', async () => {
      const one = await join(h.tenants.a, 'Khách Tám');
      await h.auth.logout(one.principal);
      await rejects(h.auth.principal(fakeRequest(one.issued.accessToken)), 401);
      const two = await join(h.tenants.a, 'Khách Chín');
      await h.staff.setCustomerStatus(h.tenants.a.staff.manager, two.principal.accountId, 'blocked');
      await rejects(h.auth.principal(fakeRequest(two.issued.accessToken)), 401);
      resetRates();
      h.fake.sent.length = 0;
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone: two.phone }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(0);
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code: '123456' }, CTX(freshIp())), 400);
    });

    it('CSRF: cookie phải kèm mã khớp, Bearer thì miễn', () => {
      const csrf = (headers: Record<string, string>, cookies: Record<string, string>) => () => h.auth.requireCsrf({ headers, cookies } as unknown as Request);
      expect(csrf({}, { ep_connect_csrf: 'abc' })).toThrow();
      expect(csrf({ 'x-connect-csrf': 'xyz' }, { ep_connect_csrf: 'abc' })).toThrow();
      expect(csrf({ 'x-connect-csrf': 'abc' }, { ep_connect_csrf: 'abc' })).not.toThrow();
      expect(csrf({ authorization: 'Bearer cx1.a.b' }, {})).not.toThrow();
    });
  });

  describe('lời mời', () => {
    it('hết hạn, thu hồi, vượt số lần', async () => {
      const t = h.tenants.a;
      const expired = await invite(t);
      await t.pool.query(`UPDATE connect_schema.customer_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [expired.invitation.id]);
      expect((await h.staff.invitations(t.staff.manager)).find((i) => i.id === expired.invitation.id)?.state).toBe('expired');
      expect((await h.auth.portal('cty-a', expired.code)).invitation).toBeNull();
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: expired.code }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(0);
      expect(requested.requestId).toBeTruthy();

      const revoked = await invite(t);
      expect((await h.auth.portal('cty-a', revoked.code)).invitation).toMatchObject({ kind: 'tenant' });
      await h.staff.revokeInvitation(t.staff.manager, revoked.invitation.id);
      expect((await h.auth.portal('cty-a', revoked.code)).invitation).toBeNull();
      await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: revoked.code }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(0);
      await rejects(h.staff.revokeInvitation(t.staff.manager, revoked.invitation.id), 404);

      const once = await invite(t, { maxUses: 1 });
      await join(t, 'Khách Mười', once.code);
      h.fake.sent.length = 0;
      await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: once.code }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(0);
      expect((await h.staff.invitations(t.staff.manager)).find((i) => i.id === once.invitation.id)).toMatchObject({ usedCount: 1, state: 'used_up' });
    });

    it('mã mời lưu băm, mã gốc chỉ trả một lần; thu hồi giữa chừng làm đăng ký đang dở thất bại', async () => {
      const t = h.tenants.a;
      const created = await invite(t);
      const rows = await t.pool.query(`SELECT code_hash, code_hint FROM connect_schema.customer_invitations WHERE id = $1`, [created.invitation.id]);
      expect(rows.rows[0].code_hash).toBe(sha256(created.code));
      expect(JSON.stringify(await h.staff.invitations(t.staff.manager))).not.toContain(created.code);
      expect(created.path).toBe(`/cty-a/moi/${created.code}`);
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: created.code }, ctx);
      const code = h.fake.last()?.code ?? '';
      await h.staff.revokeInvitation(t.staff.manager, created.invitation.id);
      await rejects(h.auth.verify({ tenantCode: 'cty-a', requestId: requested.requestId, code, displayName: 'Muộn' }, ctx), 400);
      const accounts = await t.pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE display_name = 'Muộn'`);
      expect(accounts.rows[0].n).toBe(0);
    });

    it('người không có quyền mời bị từ chối; lời mời nhóm gắn đúng nhóm', async () => {
      const t = h.tenants.a;
      await rejects(h.staff.createInvitation(t.staff.agent, {}, t.slug), 403);
      await rejects(h.staff.invitations(t.staff.nobody), 403);
      const group = await h.staff.createGroup(t.staff.manager, { title: 'Nhóm dự án X' });
      const groupInvite = await h.staff.createInvitation(t.staff.manager, { kind: 'group', groupConversationId: group.id }, t.slug);
      expect(groupInvite.path).toBe(`/cty-a/nhom/${groupInvite.code}`);
      const joined = await join(t, 'Khách Nhóm', groupInvite.code);
      expect(joined.response.joinedConversationId).toBe(group.id);
      const list = await h.customers.conversations(joined.principal);
      expect(list.map((c) => c.id)).toContain(group.id);
    });
  });

  describe('hội thoại và cô lập', () => {
    it('khách nhắn, nhân viên thấy và trả lời; sự kiện outbox đủ người nhận', async () => {
      const t = h.tenants.a;
      const { principal } = await join(t, 'Khách Hội Thoại');
      const conversation = (await h.customers.conversations(principal))[0];
      const sent = await h.customers.send(principal, conversation.id, { body: '  Xin chào <b>shop</b>‮  ', clientMsgId: randomUUID() });
      // Ký tự đảo chiều bị loại, HTML giữ nguyên là chữ thuần (giao diện luôn escape).
      expect(sent.body).toBe('Xin chào <b>shop</b>');
      expect(sent.isMine).toBe(true);
      const inbox = await h.staff.conversations(t.staff.agent, {});
      const row = inbox.find((c) => c.id === conversation.id);
      expect(row).toMatchObject({ kind: 'direct', unread: 1, title: 'Khách Hội Thoại', status: 'open' });
      expect(row?.customer?.phone).toMatch(/^\+84/);
      const events = await outbox(t, 'connect.message.sent');
      const last = events.at(-1) as { staffRecipientIds: string[]; recipientPermissions: string[]; customerRecipientIds: string[] };
      expect(last.staffRecipientIds).toEqual([]);
      expect(last.recipientPermissions).toEqual(['connect.inbox.view']);
      // Gán người phụ trách: lần sau báo đúng người đó.
      await h.staff.assign(t.staff.manager, conversation.id, t.staff.agent.userId);
      await h.customers.send(principal, conversation.id, { body: 'Có ai không?' });
      const next = (await outbox(t, 'connect.message.sent')).at(-1) as { staffRecipientIds: string[]; recipientPermissions: string[] };
      expect(next.staffRecipientIds).toEqual([t.staff.agent.userId]);
      expect(next.recipientPermissions).toEqual([]);
      const reply = await h.staff.send(t.staff.agent, conversation.id, { body: 'Chào bạn' });
      expect(reply.senderType).toBe('staff');
      const customerView = await h.customers.messages(principal, conversation.id, {});
      expect(customerView.map((m) => [m.senderType, m.isMine, m.body])).toEqual([['customer', true, 'Xin chào <b>shop</b>'], ['customer', true, 'Có ai không?'], ['staff', false, 'Chào bạn']]);
      expect((await h.customers.conversations(principal))[0].unread).toBe(1);
      await h.customers.markRead(principal, conversation.id);
      expect((await h.customers.conversations(principal))[0].unread).toBe(0);
      // Gửi trùng cùng mã tin của máy khách không tạo tin thứ hai.
      const dup = randomUUID();
      const first = await h.customers.send(principal, conversation.id, { body: 'một lần', clientMsgId: dup });
      const second = await h.customers.send(principal, conversation.id, { body: 'một lần', clientMsgId: dup });
      expect(second.id).toBe(first.id);
      await rejects(h.customers.send(principal, conversation.id, { body: '   ' }), 400);
    });

    it('IDOR: khách tenant A không đọc/ghi được dữ liệu tenant B, và không đọc hội thoại của khách khác cùng tenant', async () => {
      const a1 = await join(h.tenants.a, 'Khách A1');
      const a2 = await join(h.tenants.a, 'Khách A2');
      const b1 = await join(h.tenants.b, 'Khách B1');
      const convA1 = (await h.customers.conversations(a1.principal))[0].id;
      const convB1 = (await h.customers.conversations(b1.principal))[0].id;
      await h.customers.send(b1.principal, convB1, { body: 'bí mật của B' });

      // Cùng tenant, không phải thành viên: 404 trên MỌI route.
      await rejects(h.customers.conversation(a2.principal, convA1), 404);
      await rejects(h.customers.messages(a2.principal, convA1, {}), 404);
      await rejects(h.customers.send(a2.principal, convA1, { body: 'chen ngang' }), 404);
      await rejects(h.customers.markRead(a2.principal, convA1), 404);
      await rejects(h.customers.leave(a2.principal, convA1), 404);
      await rejects(h.customers.initiateAttachment(a2.principal, convA1, { fileName: 'a.png', contentType: 'image/png', sizeBytes: 10 }), 404);

      // Khác tenant: dùng hội thoại của B với thẻ của A.
      await rejects(h.customers.messages(a1.principal, convB1, {}), 404);
      await rejects(h.customers.send(a1.principal, convB1, { body: 'xuyên tenant' }), 404);
      // Thẻ khách A đổi sang tenant B (giả mạo claims) không có phiên ở B.
      const forged = h.tokens.issue({ tenantId: h.tenants.b.id, accountId: a1.principal.accountId, sessionId: a1.principal.sessionId });
      await rejects(h.auth.principal(fakeRequest(forged.token)), 401);
      // Thẻ đúng tenant nhưng trỏ tới tài khoản của người khác: phiên không khớp tài khoản.
      const swapped = h.tokens.issue({ tenantId: h.tenants.a.id, accountId: a2.principal.accountId, sessionId: a1.principal.sessionId });
      await rejects(h.auth.principal(fakeRequest(swapped.token)), 401);
      // Không route nào của khách nhận tenant_id: mã tin/tệp của B tra ở DB của A không ra.
      const leakedMessage = await h.tenants.b.pool.query(`SELECT id FROM connect_schema.messages LIMIT 1`);
      expect((await h.tenants.a.pool.query(`SELECT 1 FROM connect_schema.messages WHERE id = $1`, [leakedMessage.rows[0].id])).rowCount).toBe(0);
      // Nhân viên B không đọc được hội thoại của A.
      await rejects(h.staff.conversation(h.tenants.b.staff.agent, convA1), 404);
    });

    it('ghi chú nội bộ, nhãn, phân công, trạng thái KHÔNG bao giờ lộ cho khách (kiểm hợp đồng)', async () => {
      const t = h.tenants.a;
      const { principal } = await join(t, 'Khách Riêng Tư');
      const conv = (await h.customers.conversations(principal))[0];
      const MARK = 'GHI-CHU-NOI-BO-BI-MAT';
      await h.staff.addNote(t.staff.manager, conv.id, MARK);
      const label = await h.staff.createLabel(t.staff.manager, { name: 'NHAN-VIP-BI-MAT', color: '#ff0000' });
      await h.staff.setLabels(t.staff.manager, conv.id, [label.id]);
      await h.staff.assign(t.staff.manager, conv.id, t.staff.agent.userId);
      await h.staff.setStatus(t.staff.manager, conv.id, 'pending');
      await h.staff.send(t.staff.agent, conv.id, { body: 'Chào anh' });
      const everything = JSON.stringify([
        await h.customers.conversations(principal),
        await h.customers.conversation(principal, conv.id),
        await h.customers.messages(principal, conv.id, {}),
        await h.customers.sessions(principal),
      ]);
      expect(everything).not.toContain(MARK);
      expect(everything).not.toContain('NHAN-VIP');
      expect(everything).not.toContain(t.staff.agent.userId);
      for (const key of ['notes', 'labels', 'assignedUserId', 'assignedName', 'status', 'internal', 'phone"', 'email']) expect(everything).not.toContain(`"${key.replace('"', '')}"`);
      // Nhân viên thì thấy ghi chú, nhưng phải có quyền quản lý hộp thư.
      expect((await h.staff.notes(t.staff.manager, conv.id))[0].body).toBe(MARK);
      await rejects(h.staff.notes(t.staff.agent, conv.id), 403);
      await rejects(h.staff.addNote(t.staff.agent, conv.id, 'x'), 403);
      // Danh sách phân công của nhân viên đủ lịch sử.
      expect((await h.staff.assignments(t.staff.manager, conv.id)).length).toBeGreaterThan(0);
      // Trạng thái: khách nhắn lại thì hội thoại đã giải quyết mở lại.
      await h.staff.setStatus(t.staff.manager, conv.id, 'resolved');
      await h.customers.send(principal, conv.id, { body: 'Còn thắc mắc' });
      expect((await h.staff.conversation(t.staff.agent, conv.id)).status).toBe('open');
    });

    it('quyền nhân viên: không quyền / không bật tính năng thì 403', async () => {
      const t = h.tenants.a;
      await rejects(h.staff.conversations(t.staff.nobody, {}), 403);
      await rejects(h.staff.setCustomerStatus(t.staff.agent, randomUUID(), 'blocked'), 403);
      await rejects(h.staff.createGroup(t.staff.agent, { title: 'x' }), 403);
      h.limits.features.set(`${t.id}:feature.connect`, false);
      await rejects(h.staff.conversations(t.staff.manager, {}), 403, /chưa được bật/);
      expect(await h.staff.capabilities(t.staff.manager)).toMatchObject({ enabled: false, canView: false });
      h.limits.features.set(`${t.id}:feature.connect`, true);
      expect(await h.staff.capabilities(t.staff.manager)).toMatchObject({ enabled: true, canView: true, canManage: true, canInvite: true, canManageGroups: true, portalOrigin: 'https://connect.svndts.com' });
      expect(await h.staff.capabilities(t.staff.agent)).toMatchObject({ canView: true, canManage: false, canInvite: false });
    });
  });

  describe('nhóm', () => {
    it('khách trong nhóm chỉ thấy tên hiển thị của nhau, không thấy số điện thoại; được rời nhóm; không tự tạo nhóm', async () => {
      const t = h.tenants.a;
      const one = await join(t, 'Khách Nhóm Một');
      const two = await join(t, 'Khách Nhóm Hai');
      const group = await h.staff.createGroup(t.staff.manager, { title: 'Dự án Alpha', staffUserIds: [t.staff.agent.userId], customerIds: [one.principal.accountId, two.principal.accountId] });
      expect(group.members.map((m) => m.type).sort()).toEqual(['customer', 'customer', 'staff', 'staff']);
      const view = (await h.customers.conversations(one.principal)).find((c) => c.id === group.id);
      expect(view?.members.map((m) => m.displayName).sort()).toEqual(['Khách Nhóm Hai', 'Khách Nhóm Một', 'Nhân viên An', 'Quản lý Bình']);
      expect(view?.members.find((m) => m.isMe)?.displayName).toBe('Khách Nhóm Một');
      const json = JSON.stringify(view);
      expect(json).not.toContain(one.phone.slice(1));
      expect(json).not.toContain(two.phone.slice(1));
      expect(json).not.toMatch(/"phone/);
      await h.customers.send(one.principal, group.id, { body: 'xin chào nhóm' });
      expect((await h.customers.messages(two.principal, group.id, {})).at(-1)?.senderName).toBe('Khách Nhóm Một');
      // Nhân viên không là thành viên (và không có quyền quản lý nhóm) không thấy nhóm.
      await rejects(h.staff.conversation({ ...t.staff.nobody, permissions: ['connect.inbox.view'] }, group.id), 404);
      expect((await h.staff.conversations(t.staff.agent, {})).map((c) => c.id)).toContain(group.id);
      // Rời nhóm: không còn thấy; hội thoại riêng thì không rời được.
      await h.customers.leave(one.principal, group.id);
      await rejects(h.customers.messages(one.principal, group.id, {}), 404);
      const direct = (await h.customers.conversations(one.principal))[0];
      await rejects(h.customers.leave(one.principal, direct.id), 409);
      // Nhân viên bớt khách khác khỏi nhóm.
      const updated = await h.staff.updateGroup(t.staff.manager, group.id, { removeMembers: [{ type: 'customer', id: two.principal.accountId }] });
      expect(updated.members.some((m) => m.id === two.principal.accountId)).toBe(false);
      await rejects(h.customers.send(two.principal, group.id, { body: 'còn nói được?' }), 404);
    });
  });

  describe('tệp', () => {
    it('upload ký trước, kiểm loại và dung lượng, tải về có hạn; không đọc/đính tệp của hội thoại khác (IDOR)', async () => {
      const t = h.tenants.a;
      const one = await join(t, 'Khách Tệp Một');
      const two = await join(t, 'Khách Tệp Hai');
      const convOne = (await h.customers.conversations(one.principal))[0].id;
      const convTwo = (await h.customers.conversations(two.principal))[0].id;
      await rejects(h.customers.initiateAttachment(one.principal, convOne, { fileName: 'virus.exe', contentType: 'application/x-msdownload', sizeBytes: 100 }), 400, /Loại tệp/);
      await rejects(h.customers.initiateAttachment(one.principal, convOne, { fileName: 'a.zip', contentType: 'application/zip', sizeBytes: 100 }), 400);
      await rejects(h.customers.initiateAttachment(one.principal, convOne, { fileName: 'to.png', contentType: 'image/png', sizeBytes: 26 * 1024 * 1024 }), 400, /tối đa/);
      h.limits.maxima.set(`${t.id}:connect_file_max_mb`, 1);
      await rejects(h.customers.initiateAttachment(one.principal, convOne, { fileName: 'hai.png', contentType: 'image/png', sizeBytes: 2 * 1024 * 1024 }), 403);
      h.limits.maxima.delete(`${t.id}:connect_file_max_mb`);

      const init = await h.customers.initiateAttachment(one.principal, convOne, { fileName: '../../anh dep.png', contentType: 'image/png', sizeBytes: 1234 });
      expect(init.attachment.fileName).toBe('anh dep.png');
      expect(init.uploadUrl).toContain(`tenants/${t.id}/connect/${convOne}/`);
      // Chưa tải lên thì chưa hoàn tất; khai sai dung lượng bị từ chối.
      await rejects(h.customers.completeAttachment(one.principal, init.attachment.id), 409);
      const key = (await t.pool.query(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [init.attachment.id])).rows[0].storage_key as string;
      h.storage.objects.set(key, { sizeBytes: 9999, contentType: 'image/png' });
      await rejects(h.customers.completeAttachment(one.principal, init.attachment.id), 409, /không khớp/);
      h.storage.objects.set(key, { sizeBytes: 1234, contentType: 'image/png' });
      // Người khác không hoàn tất hay đính tệp của mình được.
      await rejects(h.customers.completeAttachment(two.principal, init.attachment.id), 404);
      await h.customers.completeAttachment(one.principal, init.attachment.id);
      await rejects(h.customers.send(two.principal, convTwo, { attachmentIds: [init.attachment.id] }), 400, /tệp đính kèm/i);
      const message = await h.customers.send(one.principal, convOne, { body: 'ảnh đây', attachmentIds: [init.attachment.id] });
      expect(message.attachments).toHaveLength(1);
      // Tệp đã gắn tin không gắn lại sang tin khác.
      await rejects(h.customers.send(one.principal, convOne, { attachmentIds: [init.attachment.id] }), 400);
      // Tải: chỉ thành viên; URL có hạn; người khác 404.
      const url = await h.customers.attachmentUrl(one.principal, init.attachment.id);
      expect(url.url).toContain('inline=1');
      await rejects(h.customers.attachmentUrl(two.principal, init.attachment.id), 404);
      await rejects(h.customers.attachmentUrl(h.tenants.b && (await join(h.tenants.b, 'Khách Tệp B')).principal, init.attachment.id), 404);
      // Nhân viên có quyền xem thì tải được; không quyền thì 403.
      expect((await h.staff.attachmentUrl(t.staff.agent, init.attachment.id)).scanStatus).toBe('not_scanned');
      await rejects(h.staff.attachmentUrl(t.staff.nobody, init.attachment.id), 403);
    });
  });

  describe('chặn chuyển tiếp giữa chat nội bộ và kênh khách', () => {
    it('mã tin/tệp của Connect không tồn tại trong chat nội bộ và ngược lại; không có đường chuyển tiếp', async () => {
      const t = h.tenants.a;
      const { principal } = await join(t, 'Khách Chuyển Tiếp');
      const conv = (await h.customers.conversations(principal))[0];
      const message = await h.customers.send(principal, conv.id, { body: 'tin của khách' });
      // Chat nội bộ tra theo mã tin Connect: không có (hai kho tách biệt, nên chuyển tiếp từ chat nội bộ không đọc được tin khách).
      expect((await t.pool.query(`SELECT 1 FROM chat_schema.messages WHERE id = $1`, [message.id])).rowCount).toBe(0);
      // Tin nội bộ không đính được vào hội thoại khách: tệp phải nằm trong connect_schema.attachments của đúng hội thoại.
      const foreignAttachment = randomUUID();
      await t.pool.query(
        `INSERT INTO chat_schema.conversations (id, kind, created_by) VALUES ($1, 'group', $2)`,
        [foreignAttachment, t.staff.agent.userId],
      ).catch(() => undefined);
      await rejects(h.staff.send(t.staff.agent, conv.id, { attachmentIds: [randomUUID()] }), 400);
      await rejects(h.customers.send(principal, conv.id, { attachmentIds: [randomUUID()] }), 400);
      // Body gửi lên chứa trường chuyển tiếp bị bỏ qua: chỉ body/attachmentIds/clientMsgId được dùng.
      const sent = await h.customers.send(principal, conv.id, { body: 'x', forwardFrom: message.id, forward: true } as never);
      expect(sent.body).toBe('x');
      expect(sent.attachments).toEqual([]);
    });
  });
});
