import { randomUUID } from 'node:crypto';
import type { CreateInvitationResponse } from '@enterprise-platform/contracts-connect';
import type { Request } from 'express';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { IssuedIdentity, IssuedSession } from './connect-auth.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { sha256 } from './connect-store.js';

const integration = ADMIN_URL ? describe : describe.skip;

const bearer = (token: string): Request => ({ headers: { authorization: `Bearer ${token}` }, cookies: {} }) as unknown as Request;
const cookie = (name: string, token: string): Request => ({ headers: {}, cookies: { [name]: token } }) as unknown as Request;

async function rejects(promise: Promise<unknown>, status: number, message?: RegExp) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (message) expect(error?.message).toMatch(message);
}

integration('ERP Connect (PostgreSQL tạm)', () => {
  let h: Harness;
  let phoneSeq = 0;
  let ipSeq = 0;
  const freshPhone = () => `09${String(10000000 + ++phoneSeq).padStart(8, '0')}`;
  const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    h.fake.sent.length = 0;
    h.limits.maxima.clear();
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET per_phone_hour = 50, per_ip_hour = 500, otp_resend_seconds = 10, guest_start_per_ip_hour = 1000`);
    await h.platformPool.query(`DELETE FROM connect_platform_schema.tenant_connect_overrides`);
    resetRates();
    for (const t of [h.tenants.a, h.tenants.b]) await t.pool.query('DELETE FROM integration_schema.outbox_events');
  });

  const invite = (tenant: TestTenant, body: Record<string, unknown> = {}): Promise<CreateInvitationResponse> => h.staff.createInvitation(tenant.staff.manager, body, tenant.slug);

  const principalOf = (tenant: TestTenant, issued: IssuedSession, name: string): CustomerPrincipal => {
    const claims = h.tokens.verify(issued.accessToken);
    expect(claims).toBeDefined();
    return { kind: 'customer', tenantId: tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
  };

  /** Luồng MẶC ĐỊNH: link/QR → tên → "Bắt đầu" → chat ngay (khách vãng lai). */
  async function guest(tenant: TestTenant, name: string, code?: string) {
    const invitation = code ?? (await invite(tenant, { shared: true })).code;
    const issued = await h.auth.startGuest({ tenantCode: tenant.slug, invitationCode: invitation, displayName: name }, CTX(freshIp()));
    return { issued, principal: principalOf(tenant, issued, name) };
  }

  /** Xác minh số qua OTP Zalo (bản giả): khách có danh tính xuyên doanh nghiệp. */
  async function verified(tenant: TestTenant, name: string, phone = freshPhone(), code?: string) {
    const invitation = code ?? (await invite(tenant)).code;
    const ctx = CTX(freshIp());
    resetRates();
    const requested = await h.otp.request({ tenantCode: tenant.slug, phone, invitationCode: invitation }, ctx);
    const sent = h.fake.last();
    expect(sent?.requestId).toBe(requested.requestId);
    const issued = await h.auth.verify({ requestId: requested.requestId, code: sent?.code ?? '', displayName: name }, ctx);
    const session = issued.tenantSession as IssuedSession;
    return { issued, phone, principal: principalOf(tenant, session, name), identityToken: issued.accessToken };
  }

  const outbox = async (tenant: TestTenant, type: string) =>
    (await tenant.pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`, [type])).rows.map((row) => row.payload.payload);

  const directOf = async (principal: CustomerPrincipal) => (await h.customers.list(principal)).items[0];

  describe('khách vãng lai (mặc định, không OTP)', () => {
    it('link chung: mỗi lượt quét tạo khách + hội thoại MỚI vào hộp thư chung, không bao giờ vào hội thoại sẵn có', async () => {
      const t = h.tenants.a;
      const shared = await invite(t, { shared: true, label: 'QR quầy' });
      const one = await guest(t, 'Khách Một', shared.code);
      const two = await guest(t, 'Khách Hai', shared.code);
      expect(one.principal.accountId).not.toBe(two.principal.accountId);
      const a = await directOf(one.principal);
      const b = await directOf(two.principal);
      expect(a.id).not.toBe(b.id);
      expect(a.memberIds).toEqual([one.principal.accountId]);
      await h.customers.chat.send(t.id, customerViewer(one.principal), a.id, { body: 'riêng của một' });
      // Khách hai chỉ thấy hội thoại của mình, không thấy tin của khách một.
      expect((await h.customers.list(two.principal)).items.map((c) => c.id)).toEqual([b.id]);
      await rejects(h.customers.chat.page(t.id, customerViewer(two.principal), a.id, {}), 404);
      // Nhân viên thấy hộp thư chung chưa phân công, kèm nhãn "chưa xác minh".
      const inbox = await h.staff.conversations(t.staff.agent, {});
      const row = inbox.find((c) => c.id === a.id);
      expect(row).toMatchObject({ assignedUserId: null, customer: { displayName: 'Khách Một', verification: 'guest', phoneVerified: false } });
      expect(h.tokens.verify(one.issued.accessToken)).toBeDefined();
      expect(one.issued.response.profile.verification).toBe('guest');
      expect(one.issued.sessionDays).toBe(90);
      const row2 = await t.pool.query(`SELECT identity_id, verification FROM connect_schema.customer_accounts WHERE id = $1`, [one.principal.accountId]);
      expect(row2.rows[0]).toEqual({ identity_id: null, verification: 'guest' });
      expect((await h.platformPool.query(`SELECT count(*)::int AS n FROM connect_platform_schema.connect_identities`)).rows[0].n).toBeGreaterThanOrEqual(0);
    });

    it('link cá nhân: tên điền sẵn, dùng MỘT LẦN, thu hồi, hết hạn', async () => {
      const t = h.tenants.a;
      const personal = await invite(t, { inviteeName: 'Anh Nam', inviteePhone: '0912 345 678', assignedUserId: t.staff.agent.userId });
      expect(personal.invitation).toMatchObject({ inviteeName: 'Anh Nam', inviteePhone: '+84912345678', maxUses: 1, shared: false });
      expect((await h.auth.portal('cty-a', personal.code)).invitation).toMatchObject({ kind: 'tenant' });
      const first = await h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: personal.code }, CTX(freshIp()));
      expect(first.response.profile.displayName).toBe('Anh Nam');
      const principal = principalOf(t, first, 'Anh Nam');
      // Phân công sẵn cho người mời; số khách biết trước chỉ để liên hệ, CHƯA xác minh.
      expect((await h.staff.conversations(t.staff.agent, { assignee: 'me' })).map((c) => c.id)).toContain((await directOf(principal)).id);
      expect((await h.staff.customers(t.staff.agent, {})).find((c) => c.id === principal.accountId)).toMatchObject({ phone: '+84912345678', phoneVerified: false });
      // Link dùng lại / máy thứ hai: bị từ chối.
      await rejects(h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: personal.code, displayName: 'Máy hai' }, CTX(freshIp())), 404);
      // Thu hồi và hết hạn.
      const revoked = await invite(t, { inviteeName: 'B' });
      await h.staff.revokeInvitation(t.staff.manager, revoked.invitation.id);
      await rejects(h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: revoked.code }, CTX(freshIp())), 404);
      const expired = await invite(t, { inviteeName: 'C' });
      await t.pool.query(`UPDATE connect_schema.customer_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [expired.invitation.id]);
      await rejects(h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: expired.code }, CTX(freshIp())), 404);
    });

    it('spam link chung bị chặn theo IP (Valkey/bộ đếm dùng chung), tenant tắt khách vãng lai thì không vào được', async () => {
      const t = h.tenants.a;
      const shared = await invite(t, { shared: true });
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 3`);
      const ip = '203.0.113.77';
      for (let i = 0; i < 3; i += 1) await h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: shared.code, displayName: `Spam ${i}` }, CTX(ip));
      await rejects(h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: shared.code, displayName: 'Spam 4' }, CTX(ip)), 429);
      await h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: shared.code, displayName: 'IP khác' }, CTX('203.0.113.78'));
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
      await h.platform.saveTenantOverrides({ tenantId: t.id, otpTtlSeconds: null, otpMaxAttempts: null, otpResendSeconds: null, guestEnabled: false, verifiedOnlyFiles: false }, randomUUID());
      await rejects(h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: shared.code, displayName: 'Bị tắt' }, CTX(freshIp())), 404);
    });

    it('phiên vãng lai dài theo cấu hình Super admin, làm mới xoay vòng, chặn khách thì mất phiên', async () => {
      const t = h.tenants.a;
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_session_days = 45`);
      const { issued, principal } = await guest(t, 'Khách Phiên');
      expect(issued.sessionDays).toBe(45);
      const stored = await t.pool.query(`SELECT expires_at - created_at AS span, refresh_hash FROM connect_schema.customer_sessions WHERE id = $1`, [principal.sessionId]);
      expect(stored.rows[0].refresh_hash).toBe(sha256(issued.refreshToken));
      expect(Math.round(stored.rows[0].span.days)).toBe(45);
      const next = await h.auth.refresh(issued.refreshToken, CTX());
      expect(next.response.profile.verification).toBe('guest');
      await rejects(h.auth.refresh(issued.refreshToken, CTX()), 401);
      await rejects(h.auth.refresh(next.refreshToken, CTX()), 401);
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_session_days = 90`);
      const other = await guest(t, 'Khách Bị Chặn');
      await h.staff.setCustomerStatus(t.staff.manager, other.principal.accountId, 'blocked', 'Vi phạm quy định');
      await rejects(h.auth.principal(bearer(other.issued.accessToken)), 403, /Tài khoản đã bị khoá/);
    });

    it('phiên TRƯỢT: mỗi lần làm mới thành công kéo hạn phiên ra đủ số ngày (vãng lai theo cấu hình, đã xác minh 30 ngày, danh tính 30 ngày); hết hạn hay thu hồi thì không hồi sinh', async () => {
      const t = h.tenants.a;
      const daysLeft = async (pool: { query: (sql: string, values: unknown[]) => Promise<{ rows: Array<{ d: number }> }> }, table: string, id: string) =>
        Math.round(Number((await pool.query(`SELECT extract(epoch FROM expires_at - now()) / 86400 AS d FROM ${table} WHERE id = $1`, [id])).rows[0].d));
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_session_days = 45`);
      // Khách vãng lai dùng đều đặn: phiên còn 2 ngày, làm mới → còn đủ 45 ngày; cookie refresh cũng 45 ngày.
      const g = await guest(t, 'Khách Trượt');
      await t.pool.query(`UPDATE connect_schema.customer_sessions SET expires_at = now() + interval '2 days' WHERE id = $1`, [g.principal.sessionId]);
      const rotated = await h.auth.refresh(g.issued.refreshToken, CTX());
      expect(rotated.sessionDays).toBe(45);
      expect(await daysLeft(t.pool, 'connect_schema.customer_sessions', g.principal.sessionId)).toBe(45);
      // Không bao giờ rút ngắn: phiên đang còn dài hơn số ngày cấu hình thì giữ nguyên.
      await t.pool.query(`UPDATE connect_schema.customer_sessions SET expires_at = now() + interval '200 days' WHERE id = $1`, [g.principal.sessionId]);
      await h.auth.refresh(rotated.refreshToken, CTX());
      expect(await daysLeft(t.pool, 'connect_schema.customer_sessions', g.principal.sessionId)).toBe(200);

      // Đã hết hạn: làm mới bị từ chối, hạn không bị kéo ra (không hồi sinh).
      const expired = await guest(t, 'Khách Hết Hạn');
      await t.pool.query(`UPDATE connect_schema.customer_sessions SET expires_at = now() - interval '1 minute' WHERE id = $1`, [expired.principal.sessionId]);
      await rejects(h.auth.refresh(expired.issued.refreshToken, CTX()), 401);
      expect((await t.pool.query(`SELECT expires_at < now() AS gone FROM connect_schema.customer_sessions WHERE id = $1`, [expired.principal.sessionId])).rows[0].gone).toBe(true);

      // Đã thu hồi (đăng xuất): làm mới bị từ chối, hạn không đổi.
      const revoked = await guest(t, 'Khách Đăng Xuất Trượt');
      await t.pool.query(`UPDATE connect_schema.customer_sessions SET expires_at = now() + interval '2 days' WHERE id = $1`, [revoked.principal.sessionId]);
      await h.auth.logout(revoked.principal);
      await rejects(h.auth.refresh(revoked.issued.refreshToken, CTX()), 401);
      expect(await daysLeft(t.pool, 'connect_schema.customer_sessions', revoked.principal.sessionId)).toBe(2);
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_session_days = 90`);

      // Khách đã xác minh: thẻ theo tenant trượt 30 ngày, phiên danh tính trượt 30 ngày.
      const v = await verified(t, 'Khách Xác Minh Trượt', freshPhone());
      const tenantSession = v.issued.tenantSession as IssuedSession;
      await t.pool.query(`UPDATE connect_schema.customer_sessions SET expires_at = now() + interval '1 day' WHERE id = $1`, [v.principal.sessionId]);
      const vRotated = await h.auth.refresh(tenantSession.refreshToken, CTX());
      expect(vRotated.sessionDays).toBe(30);
      expect(await daysLeft(t.pool, 'connect_schema.customer_sessions', v.principal.sessionId)).toBe(30);
      const identitySession = (await h.auth.identityPrincipal(bearer(v.identityToken))).sessionId;
      await h.platformPool.query(`UPDATE connect_platform_schema.connect_identity_sessions SET expires_at = now() + interval '1 day' WHERE id = $1`, [identitySession]);
      const idRotated = await h.auth.refreshIdentity(v.issued.refreshToken);
      expect(await daysLeft(h.platformPool, 'connect_platform_schema.connect_identity_sessions', identitySession)).toBe(30);
      // Phiên danh tính đã hết hạn: không hồi sinh.
      await h.platformPool.query(`UPDATE connect_platform_schema.connect_identity_sessions SET expires_at = now() - interval '1 minute' WHERE id = $1`, [identitySession]);
      await rejects(h.auth.refreshIdentity(idRotated.refreshToken), 401);
      expect((await h.platformPool.query(`SELECT expires_at < now() AS gone FROM connect_platform_schema.connect_identity_sessions WHERE id = $1`, [identitySession])).rows[0].gone).toBe(true);
      // Phiên danh tính đã thu hồi: không hồi sinh.
      const w = await verified(t, 'Khách Danh Tính Thu Hồi', freshPhone());
      const wSession = (await h.auth.identityPrincipal(bearer(w.identityToken))).sessionId;
      await h.platformPool.query(`UPDATE connect_platform_schema.connect_identity_sessions SET expires_at = now() + interval '1 day' WHERE id = $1`, [wSession]);
      await h.auth.logoutIdentity(await h.auth.identityPrincipal(bearer(w.identityToken)));
      await rejects(h.auth.refreshIdentity(w.issued.refreshToken), 401);
      expect(await daysLeft(h.platformPool, 'connect_platform_schema.connect_identity_sessions', wSession)).toBe(1);
    });

    it('phiên của ỨNG DỤNG (android/ios) không hết hạn theo thời gian nhưng vẫn thu hồi được, vẫn xoay vòng refresh và phát hiện dùng lại', async () => {
      const t = h.tenants.a;
      const yearsLeft = async (pool: { query: (sql: string, values: unknown[]) => Promise<{ rows: Array<{ y: number }> }> }, table: string, id: string) =>
        Number((await pool.query(`SELECT extract(epoch FROM expires_at - now()) / (365.25 * 86400) AS y FROM ${table} WHERE id = $1`, [id])).rows[0].y);
      const invitation = (await invite(t, { shared: true })).code;
      const app = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: invitation, displayName: 'Khách App', platform: 'android' }, CTX(freshIp()));
      const appPrincipal = principalOf(t, app, 'Khách App');
      expect(await yearsLeft(t.pool, 'connect_schema.customer_sessions', appPrincipal.sessionId)).toBeGreaterThan(99);
      // Làm mới: vẫn không hết hạn, refresh cũ bị từ chối (dùng lại → thu hồi cả phiên).
      const next = await h.auth.refresh(app.refreshToken, CTX());
      expect(await yearsLeft(t.pool, 'connect_schema.customer_sessions', appPrincipal.sessionId)).toBeGreaterThan(99);
      await rejects(h.auth.refresh(app.refreshToken, CTX()), 401);
      await rejects(h.auth.refresh(next.refreshToken, CTX()), 401);
      // Thu hồi (đăng xuất) vẫn có tác dụng.
      const app2 = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: invitation, displayName: 'Khách App 2', platform: 'ios' }, CTX(freshIp()));
      const p2 = principalOf(t, app2, 'Khách App 2');
      await h.auth.logout(p2);
      await rejects(h.auth.principal(bearer(app2.accessToken)), 401);
      await rejects(h.auth.refresh(app2.refreshToken, CTX()), 401);
      // Trình duyệt vẫn có hạn (trượt theo cấu hình), không phải 100 năm.
      const web = await guest(t, 'Khách Web');
      expect(await yearsLeft(t.pool, 'connect_schema.customer_sessions', web.principal.sessionId)).toBeLessThan(1);

      // Đăng nhập bằng OTP trên ứng dụng: phiên danh tính và thẻ theo tenant cấp từ nó đều không hết hạn; đăng xuất danh tính thu hồi cả hai.
      const code = (await invite(t)).code;
      const ctx = CTX(freshIp());
      resetRates();
      const requested = await h.otp.request({ tenantCode: t.slug, phone: freshPhone(), invitationCode: code }, ctx);
      const issued = await h.auth.verify({ requestId: requested.requestId, code: h.fake.last()?.code ?? '', displayName: 'Khách OTP App', platform: 'ios' }, ctx);
      const identity = await h.auth.identityPrincipal(bearer(issued.accessToken));
      expect(await yearsLeft(h.platformPool, 'connect_platform_schema.connect_identity_sessions', identity.sessionId)).toBeGreaterThan(99);
      const tenantSession = issued.tenantSession as IssuedSession;
      const tp = principalOf(t, tenantSession, 'Khách OTP App');
      expect(await yearsLeft(t.pool, 'connect_schema.customer_sessions', tp.sessionId)).toBeGreaterThan(99);
      const rotated = await h.auth.refreshIdentity(issued.refreshToken);
      expect(await yearsLeft(h.platformPool, 'connect_platform_schema.connect_identity_sessions', identity.sessionId)).toBeGreaterThan(99);
      await h.auth.logoutIdentity(identity);
      await rejects(h.auth.refreshIdentity(rotated.refreshToken), 401);
      await rejects(h.auth.refresh(tenantSession.refreshToken, CTX()), 401);
    });

    it('nâng cấp lên đã xác minh giữ nguyên tài khoản và lịch sử, gắn danh tính; trùng danh tính cùng doanh nghiệp bị từ chối', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Nâng Cấp');
      const direct = await directOf(principal);
      await h.customers.chat.send(t.id, customerViewer(principal), direct.id, { body: 'tin trước khi xác minh' });
      resetRates();
      const phone = freshPhone();
      const requested = await h.auth.requestUpgrade(principal, { phone }, CTX(freshIp()));
      const upgraded = await h.auth.verifyUpgrade(principal, { requestId: requested.requestId, code: h.fake.last()?.code }, CTX(freshIp()));
      const account = await t.pool.query(`SELECT id, verification, identity_id FROM connect_schema.customer_accounts WHERE id = $1`, [principal.accountId]);
      expect(account.rows[0]).toMatchObject({ id: principal.accountId, verification: 'verified' });
      expect(account.rows[0].identity_id).toBe(upgraded.response.identity.id);
      expect(upgraded.response.session?.profile.verification).toBe('verified');
      // Lịch sử còn nguyên khi dùng thẻ mới.
      const fresh = principalOf(t, upgraded.tenantSession as IssuedSession, 'Khách Nâng Cấp');
      const page = await h.customers.chat.page(t.id, customerViewer(fresh), direct.id, {});
      expect(page.messages.map((m) => m.body)).toEqual(['tin trước khi xác minh']);
      // Thẻ vãng lai cũ đã thu hồi.
      await rejects(h.auth.principal(bearer(h.tokens.issue({ tenantId: t.id, accountId: principal.accountId, sessionId: principal.sessionId }).token)), 401);
      // Danh tính đã có tài khoản ở doanh nghiệp này: khách vãng lai khác dùng số đó bị từ chối (không gộp hai tài khoản).
      const other = await guest(t, 'Khách Khác');
      resetRates();
      const second = await h.auth.requestUpgrade(other.principal, { phone }, CTX(freshIp()));
      await rejects(h.auth.verifyUpgrade(other.principal, { requestId: second.requestId, code: h.fake.last()?.code }, CTX(freshIp())), 409);
      // Đã xác minh thì không nâng cấp lại.
      await rejects(h.auth.requestUpgrade(fresh, { phone: freshPhone() }, CTX(freshIp())), 409);
    });
  });

  describe('xác minh số điện thoại (OTP Zalo, tuỳ chọn)', () => {
    it('đăng ký qua lời mời: danh tính + tài khoản RIÊNG ở doanh nghiệp, mã và refresh chỉ lưu băm', async () => {
      const { issued, principal, phone } = await verified(h.tenants.a, 'Khách Xác Minh');
      expect(issued.accessToken.startsWith('cid1.')).toBe(true);
      expect(issued.refreshToken.startsWith('idr1.')).toBe(true);
      expect(issued.response.tenants.map((x) => x.tenantCode)).toEqual(['cty-a']);
      expect(issued.tenantSession?.accessToken.startsWith('cx1.')).toBe(true);
      const idRow = await h.platformPool.query(`SELECT phone_e164, phone_verified_at FROM connect_platform_schema.connect_identities WHERE phone_e164 = $1`, ['+84' + phone.slice(1)]);
      expect(idRow.rowCount).toBe(1);
      expect(idRow.rows[0].phone_verified_at).not.toBeNull();
      const otp = await h.platformPool.query(`SELECT code_hash FROM connect_platform_schema.connect_otp_requests ORDER BY created_at DESC LIMIT 1`);
      expect(otp.rows[0].code_hash).not.toContain(h.fake.sent.at(-1)?.code ?? 'x');
      expect((await h.customers.list(principal)).items).toHaveLength(1);
    });

    it('phản hồi xin mã giống hệt dù danh tính có hay không (chống dò); không có lời mời thì không gửi', async () => {
      const unknown = await h.otp.request({ phone: freshPhone() }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(0);
      const known = await verified(h.tenants.a, 'Khách Biết');
      h.fake.sent.length = 0;
      resetRates();
      const again = await h.otp.request({ phone: known.phone }, CTX(freshIp()));
      expect(h.fake.sent).toHaveLength(1);
      expect(Object.keys(unknown).sort()).toEqual(Object.keys(again).sort());
      expect(unknown.expiresInSeconds).toBe(again.expiresInSeconds);
      await rejects(h.auth.verify({ requestId: unknown.requestId, code: '123456' }, CTX(freshIp())), 400, /không đúng hoặc đã hết hạn/);
    });

    it('brute force: sai quá số lần thì khoá, mã đúng sau đó cũng không dùng được; hết hạn; dùng lại', async () => {
      const t = h.tenants.a;
      const { code } = await invite(t);
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: t.slug, phone: freshPhone(), invitationCode: code }, ctx);
      const right = h.fake.last()?.code ?? '';
      const wrong = right === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) await rejects(h.auth.verify({ requestId: requested.requestId, code: wrong, displayName: 'X' }, ctx), 400);
      await rejects(h.auth.verify({ requestId: requested.requestId, code: right, displayName: 'X' }, ctx), 400);
      expect((await h.platformPool.query(`SELECT status, attempts FROM connect_platform_schema.connect_otp_requests WHERE id = $1`, [requested.requestId])).rows[0]).toMatchObject({ status: 'locked', attempts: 5 });

      resetRates();
      const second = await h.otp.request({ tenantCode: t.slug, phone: freshPhone(), invitationCode: (await invite(t)).code }, ctx);
      const otp = h.fake.last()?.code ?? '';
      await h.platformPool.query(`UPDATE connect_platform_schema.connect_otp_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [second.requestId]);
      await rejects(h.auth.verify({ requestId: second.requestId, code: otp, displayName: 'X' }, ctx), 400);

      const ok = await verified(t, 'Khách Dùng Lại');
      resetRates();
      const third = await h.otp.request({ phone: ok.phone }, ctx);
      const code3 = h.fake.last()?.code ?? '';
      await h.auth.verify({ requestId: third.requestId, code: code3 }, ctx);
      await rejects(h.auth.verify({ requestId: third.requestId, code: code3 }, ctx), 400);
    });

    it('thiếu tên khi đăng ký mới: báo thiếu mà KHÔNG tiêu hao mã', async () => {
      const { code } = await invite(h.tenants.a);
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: 'cty-a', phone: freshPhone(), invitationCode: code }, ctx);
      const otp = h.fake.last()?.code ?? '';
      await rejects(h.auth.verify({ requestId: requested.requestId, code: otp }, ctx), 422);
      expect((await h.auth.verify({ requestId: requested.requestId, code: otp, displayName: 'Khách Có Tên' }, ctx)).response.identity.displayName).toBe('Khách Có Tên');
    });

    it('giới hạn theo số, IP, giãn cách gửi lại và hạn mức OTP/số khách của tenant (Super admin)', async () => {
      const t = h.tenants.a;
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET per_phone_hour = 3, per_ip_hour = 10`);
      const { code } = await invite(t, { maxUses: 50 });
      const phone = freshPhone();
      const ip = freshIp();
      await h.otp.request({ tenantCode: t.slug, phone, invitationCode: code }, CTX(ip));
      await rejects(h.otp.request({ tenantCode: t.slug, phone, invitationCode: code }, CTX(ip)), 429);
      (h.rates as unknown as { entries: Map<string, { expiresAt: number }> }).entries.forEach((v, k) => k.startsWith('otp:resend:') && (v.expiresAt = 0));
      await h.otp.request({ tenantCode: t.slug, phone, invitationCode: code }, CTX(ip));
      (h.rates as unknown as { entries: Map<string, { expiresAt: number }> }).entries.forEach((v, k) => k.startsWith('otp:resend:') && (v.expiresAt = 0));
      await rejects(h.otp.request({ tenantCode: t.slug, phone, invitationCode: code }, CTX(ip)), 429);

      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET per_phone_hour = 50, per_ip_hour = 500`);
      resetRates();
      const used = (await t.pool.query(`SELECT count(*)::int AS n FROM connect_schema.otp_ledger WHERE created_at >= now() - interval '1 day'`)).rows[0].n as number;
      h.limits.maxima.set(`${t.id}:connect_otp_day`, used + 1);
      await h.otp.request({ tenantCode: t.slug, phone: freshPhone(), invitationCode: code }, CTX(freshIp()));
      await rejects(h.otp.request({ tenantCode: t.slug, phone: freshPhone(), invitationCode: code }, CTX(freshIp())), 429, /chưa gửi thêm mã/);
      h.limits.maxima.delete(`${t.id}:connect_otp_day`);
      const count = (await t.pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE status NOT IN ('deleted', 'left')`)).rows[0].n as number;
      h.limits.maxima.set(`${t.id}:connect_customers_total`, count);
      const ctx = CTX(freshIp());
      resetRates();
      const requested = await h.otp.request({ tenantCode: t.slug, phone: freshPhone(), invitationCode: code }, ctx);
      await rejects(h.auth.verify({ requestId: requested.requestId, code: h.fake.last()?.code ?? '', displayName: 'Quá suất' }, ctx), 403, /số khách tối đa/);
      await rejects(h.auth.startGuest({ tenantCode: t.slug, invitationCode: code, displayName: 'Vãng lai quá suất' }, CTX(freshIp())), 403);
    });

    it('tính năng Connect tắt cho tenant: cổng khách không phục vụ ai (cả khách đã có phiên)', async () => {
      const t = h.tenants.a;
      const { issued } = await guest(t, 'Khách Sáu');
      h.limits.features.set(`${t.id}:feature.connect`, false);
      await rejects(h.otp.request({ tenantCode: 'cty-a', phone: freshPhone() }, CTX(freshIp())), 404);
      await rejects(h.auth.portal('cty-a'), 404);
      const fresh = new (h.auth.constructor as typeof import('./connect-auth.service.js').ConnectAuthService)(h.databases, h.platform, h.limits, h.otp, h.tokens, h.identityTokens, null);
      await rejects(fresh.principal(bearer(issued.accessToken)), 404);
    });
  });

  describe('danh tính xuyên doanh nghiệp, đổi thẻ theo tenant', () => {
    it('một danh tính nhiều doanh nghiệp: xác nhận tham gia, đổi doanh nghiệp không lẫn dữ liệu, tài khoản mỗi nơi RIÊNG', async () => {
      const a = h.tenants.a;
      const b = h.tenants.b;
      const first = await verified(a, 'An ở A');
      await h.customers.chat.send(a.id, customerViewer(first.principal), (await directOf(first.principal)).id, { body: 'tin tại A' });
      // Lời mời của B khi đã có danh tính: hỏi xác nhận, KHÔNG tự tạo tài khoản.
      const inviteB = await invite(b);
      resetRates();
      const ctx = CTX(freshIp());
      const requested = await h.otp.request({ tenantCode: b.slug, phone: first.phone, invitationCode: inviteB.code }, ctx);
      const loggedIn = await h.auth.verify({ requestId: requested.requestId, code: h.fake.last()?.code ?? '' }, ctx);
      expect(loggedIn.response.pendingInvitation).toMatchObject({ tenantCode: 'cty-b', tenantName: 'Công ty B' });
      expect(loggedIn.tenantSession).toBeNull();
      expect(loggedIn.response.tenants.map((x) => x.tenantCode)).toEqual(['cty-a']);
      expect((await b.pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts`)).rows[0].n).toBe(0);
      const identity = await h.auth.identityPrincipal(bearer(loggedIn.accessToken));
      const joined = await h.auth.join(identity, { tenantCode: 'cty-b', invitationCode: inviteB.code, displayName: 'An ở B' }, CTX(freshIp()));
      expect(joined.tenants.map((x) => x.tenantCode).sort()).toEqual(['cty-a', 'cty-b']);
      const principalB = principalOf(b, joined.session, 'An ở B');
      // Hai tài khoản độc lập: id, tên, hội thoại khác nhau; không sao chép gì từ A.
      expect(principalB.accountId).not.toBe(first.principal.accountId);
      expect((await b.pool.query(`SELECT display_name FROM connect_schema.customer_accounts`)).rows).toEqual([{ display_name: 'An ở B' }]);
      expect((await h.customers.chat.page(b.id, customerViewer(principalB), (await directOf(principalB)).id, {})).messages).toHaveLength(0);
      // Chuyển qua lại bằng thẻ danh tính (không OTP lại): thẻ nào đọc dữ liệu nấy.
      const toA = await h.auth.tenantToken(identity, 'cty-a', CTX(freshIp()));
      const toB = await h.auth.tenantToken(identity, 'cty-b', CTX(freshIp()));
      expect((await h.auth.principal(bearer(toA.accessToken))).tenantId).toBe(a.id);
      expect((await h.auth.principal(bearer(toB.accessToken))).tenantId).toBe(b.id);
      const viewA = principalOf(a, toA, 'x');
      expect((await h.customers.chat.page(a.id, customerViewer(viewA), (await directOf(viewA)).id, {})).messages.map((m) => m.body)).toEqual(['tin tại A']);
      // Số chưa đọc theo doanh nghiệp cho CHÍNH danh tính.
      await h.chat.send(a.id, h.staff.viewerOf(a.staff.agent), (await directOf(viewA)).id, { body: 'trả lời từ A' });
      expect((await h.auth.tenants(identity.identityId)).find((t) => t.tenantCode === 'cty-a')?.unread).toBe(1);
      expect((await h.auth.tenants(identity.identityId)).find((t) => t.tenantCode === 'cty-b')?.unread).toBe(0);
      // Doanh nghiệp B chặn khách: chỉ B mất, A vẫn vào được; danh sách chỉ còn A.
      await h.staff.setCustomerStatus(b.staff.manager, principalB.accountId, 'blocked', 'Vi phạm quy định');
      await rejects(h.auth.tenantToken(identity, 'cty-b', CTX(freshIp())), 403);
      expect((await h.auth.tenants(identity.identityId)).map((t) => t.tenantCode)).toEqual(['cty-a']);
      expect((await h.auth.principal(bearer((await h.auth.tenantToken(identity, 'cty-a', CTX(freshIp()))).accessToken))).tenantId).toBe(a.id);
    });

    it('thẻ danh tính KHÔNG đọc được dữ liệu chat; thẻ theo tenant không dùng làm thẻ danh tính; thẻ A không dùng ở B', async () => {
      const a = h.tenants.a;
      const b = h.tenants.b;
      const one = await verified(a, 'Khách Thẻ');
      await verified(b, 'Khách B Thẻ');
      // Thẻ danh tính qua cổng nhận thẻ theo tenant (Bearer hay cookie): bị từ chối.
      await rejects(h.auth.principal(bearer(one.identityToken)), 401);
      await rejects(h.auth.principal(cookie('ep_connect', one.identityToken)), 401);
      // Thẻ theo tenant không qua được cổng danh tính.
      const tenantToken = one.issued.tenantSession?.accessToken ?? '';
      await rejects(h.auth.identityPrincipal(bearer(tenantToken)), 401);
      expect(h.identityTokens.verify(tenantToken)).toBeUndefined();
      expect(h.tokens.verify(one.identityToken)).toBeUndefined();
      // Thẻ tenant A đổi sang tenant B: không có phiên ở B.
      const forged = h.tokens.issue({ tenantId: b.id, accountId: one.principal.accountId, sessionId: one.principal.sessionId });
      await rejects(h.auth.principal(bearer(forged.token)), 401);
      // Không có danh tính thì không đổi được: danh tính chưa tham gia B không lấy được thẻ B.
      const identity = await h.auth.identityPrincipal(bearer(one.identityToken));
      await rejects(h.auth.tenantToken(identity, 'cty-b', CTX(freshIp())), 404);
    });

    it('nhân viên tenant A không suy ra được khách có ở B: DB tenant A không chứa dấu vết của B, API nhân viên không có trường nào', async () => {
      const a = h.tenants.a;
      const b = h.tenants.b;
      const phone = freshPhone();
      const inA = await verified(a, 'Khách Chung', phone);
      const inviteB = await invite(b);
      resetRates();
      const requested = await h.otp.request({ tenantCode: b.slug, phone, invitationCode: inviteB.code }, CTX(freshIp()));
      const loggedIn = await h.auth.verify({ requestId: requested.requestId, code: h.fake.last()?.code ?? '' }, CTX(freshIp()));
      await h.auth.join(await h.auth.identityPrincipal(bearer(loggedIn.accessToken)), { tenantCode: 'cty-b', invitationCode: inviteB.code }, CTX(freshIp()));
      const customersSeenByA = JSON.stringify(await h.staff.customers(a.staff.agent, {}));
      const conversationsSeenByA = JSON.stringify(await h.staff.conversations(a.staff.agent, {}));
      for (const blob of [customersSeenByA, conversationsSeenByA]) {
        expect(blob).not.toContain('cty-b');
        expect(blob).not.toContain('Công ty B');
        expect(blob).not.toMatch(/identity|tenantId|tenants/i);
      }
      // Tài khoản của A không mang id danh tính ra ngoài và DB tenant A không có bảng/cột trỏ tới tenant khác.
      const cols = await a.pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'connect_schema' AND column_name ILIKE '%tenant%'`);
      expect(cols.rows.every((row: { column_name: string }) => row.column_name === 'tenant_id')).toBe(true);
      expect((await a.pool.query(`SELECT DISTINCT tenant_id FROM connect_schema.customer_accounts`)).rows.map((r: { tenant_id: string }) => r.tenant_id)).toEqual([a.id]);
      expect(inA.principal.tenantId).toBe(a.id);
    });

    it('đăng xuất danh tính thu hồi mọi thẻ theo tenant; làm mới danh tính xoay vòng, dùng lại thì thu hồi cả cây', async () => {
      const a = h.tenants.a;
      const first = await verified(a, 'Khách Đăng Xuất');
      const tenantToken = first.issued.tenantSession as IssuedSession;
      const identity = await h.auth.identityPrincipal(bearer(first.identityToken));
      const second = await h.auth.tenantToken(identity, 'cty-a', CTX(freshIp()));
      await h.auth.principal(bearer(second.accessToken));
      await h.auth.logoutIdentity(identity);
      await rejects(h.auth.identityPrincipal(bearer(first.identityToken)), 401);
      await rejects(h.auth.principal(bearer(second.accessToken)), 401);
      await rejects(h.auth.principal(bearer(tenantToken.accessToken)), 401);
      await rejects(h.auth.refresh(second.refreshToken, CTX()), 401);

      const again = await verified(a, 'Khách Làm Mới', freshPhone());
      const rotated = await h.auth.refreshIdentity(again.issued.refreshToken);
      expect(rotated.refreshToken).not.toBe(again.issued.refreshToken);
      await rejects(h.auth.refreshIdentity(again.issued.refreshToken), 401);
      await rejects(h.auth.refreshIdentity(rotated.refreshToken), 401);
    });

    it('đổi số điện thoại (OTP số mới) cập nhật liên hệ ở mọi doanh nghiệp; xoá danh tính chuyển tài khoản sang "đã rời" nhưng giữ hội thoại', async () => {
      const a = h.tenants.a;
      const one = await verified(a, 'Khách Đổi Số');
      const identity = await h.auth.identityPrincipal(bearer(one.identityToken));
      await h.customers.chat.send(a.id, customerViewer(one.principal), (await directOf(one.principal)).id, { body: 'giữ lại' });
      resetRates();
      const newPhone = freshPhone();
      h.fake.sent.length = 0;
      const req = await h.auth.requestPhoneChange(identity, newPhone, CTX(freshIp()));
      // Đổi số cần HAI mã: một tới số mới, một tới SỐ CŨ (kẻ chiếm phiên không tự đổi số được).
      const toNew = h.fake.sent.find((m) => m.requestId === req.requestId);
      const toOld = h.fake.sent.find((m) => m.requestId === req.oldRequestId);
      expect(toNew?.phoneE164).toContain(newPhone.slice(1));
      expect(toOld?.phoneE164).toContain(one.phone.slice(1));
      await rejects(h.auth.verifyPhoneChange(identity, { requestId: req.requestId, code: toNew?.code }, CTX(freshIp())), 400);
      await rejects(h.auth.verifyPhoneChange(identity, { requestId: req.requestId, code: toNew?.code, oldRequestId: req.oldRequestId, oldCode: "000000" }, CTX(freshIp())), 400);
      resetRates();
      const req2 = await h.auth.requestPhoneChange(identity, newPhone, CTX(freshIp()));
      const code = (id: string | undefined) => h.fake.sent.filter((m) => m.requestId === id).at(-1)?.code;
      const profile = await h.auth.verifyPhoneChange(identity, { requestId: req2.requestId, code: code(req2.requestId), oldRequestId: req2.oldRequestId, oldCode: code(req2.oldRequestId) }, CTX(freshIp()));
      expect(profile.phoneMasked).toContain('+84');
      expect((await h.staff.customers(a.staff.agent, {})).find((c) => c.id === one.principal.accountId)?.phone).toBe('+84' + newPhone.slice(1));
      // Số đã thuộc danh tính khác: không gửi mã, phản hồi vẫn chung.
      const other = await verified(a, 'Khách Số Khác');
      resetRates();
      h.fake.sent.length = 0;
      const dup = await h.auth.requestPhoneChange(identity, other.phone, CTX(freshIp()));
      expect(dup.requestId).toBeTruthy();
      expect(h.fake.sent.some((m) => m.phoneE164.includes(other.phone.slice(1)))).toBe(false);

      resetRates();
      const del = await h.auth.requestDelete(identity, CTX(freshIp()));
      await h.auth.verifyDelete(identity, { requestId: del.requestId, code: h.fake.last()?.code }, CTX(freshIp()));
      await rejects(h.auth.identityPrincipal(bearer(one.identityToken)), 401);
      expect((await a.pool.query(`SELECT status FROM connect_schema.customer_accounts WHERE id = $1`, [one.principal.accountId])).rows[0].status).toBe('left');
      expect((await a.pool.query(`SELECT count(*)::int AS n FROM connect_schema.messages WHERE body = 'giữ lại'`)).rows[0].n).toBe(1);
      expect((await h.platformPool.query(`SELECT status FROM connect_platform_schema.connect_identities WHERE id = $1`, [identity.identityId])).rows[0].status).toBe('left');
    });
  });

  describe('ghép thiết bị bằng QR / mã ngắn', () => {
    it('thiết bị mới xin mã, thiết bị đang đăng nhập duyệt, nhận phiên của ĐÚNG tài khoản; mã dùng một lần', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Hai Máy');
      await h.customers.chat.send(t.id, customerViewer(principal), (await directOf(principal)).id, { body: 'tin ở máy một' });
      const started = await h.auth.startPairing({ deviceName: 'Chrome trên laptop' }, CTX(freshIp()));
      expect(started.code).toMatch(/^[A-Z2-9]{8}$/);
      expect(await h.auth.claimPairing(started.pairingId, started.pollSecret, CTX())).toEqual({ status: 'pending' });
      const info = await h.auth.pairingInfo(principal, started.code.toLowerCase());
      expect(info.deviceName).toBe('Chrome trên laptop');
      await h.auth.decidePairing(principal, started.code, true);
      // Sai bí mật poll thì không nhận được.
      await rejects(h.auth.claimPairing(started.pairingId, 'sai-bi-mat', CTX()), 404);
      const claimed = await h.auth.claimPairing(started.pairingId, started.pollSecret, CTX());
      expect(claimed.status).toBe('approved');
      const second = principalOf(t, claimed.session as IssuedSession, 'Khách Hai Máy');
      expect(second.accountId).toBe(principal.accountId);
      expect(second.sessionId).not.toBe(principal.sessionId);
      expect((await h.customers.chat.page(t.id, customerViewer(second), (await directOf(second)).id, {})).messages.map((m) => m.body)).toEqual(['tin ở máy một']);
      // Dùng lại: không nhận thêm phiên; duyệt lại mã đã dùng: không còn.
      expect((await h.auth.claimPairing(started.pairingId, started.pollSecret, CTX())).status).toBe('expired');
      await rejects(h.auth.decidePairing(principal, started.code, true), 404);
      // Nhật ký: tài khoản có audit duyệt và nhận.
      const audit = await t.pool.query(`SELECT action FROM connect_schema.audit_logs WHERE actor_id = $1 AND action LIKE 'device.%' ORDER BY created_at`, [principal.accountId]);
      expect(audit.rows.map((r: { action: string }) => r.action)).toEqual(['device.pair-approved', 'device.pair-claimed']);
    });

    it('từ chối, hết hạn và mã sai', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Từ Chối');
      const denied = await h.auth.startPairing({}, CTX(freshIp()));
      await h.auth.decidePairing(principal, denied.code, false);
      expect((await h.auth.claimPairing(denied.pairingId, denied.pollSecret, CTX())).status).toBe('denied');
      const expired = await h.auth.startPairing({}, CTX(freshIp()));
      await h.platformPool.query(`UPDATE connect_platform_schema.device_pairings SET expires_at = now() - interval '1 second' WHERE id = $1`, [expired.pairingId]);
      await rejects(h.auth.pairingInfo(principal, expired.code), 404);
      await rejects(h.auth.decidePairing(principal, expired.code, true), 404);
      expect((await h.auth.claimPairing(expired.pairingId, expired.pollSecret, CTX())).status).toBe('expired');
      await rejects(h.auth.pairingInfo(principal, 'ABCD'), 404);
      await rejects(h.auth.pairingInfo(principal, 'AAAAAAAA'), 404);
      // Khách bị chặn sau khi được duyệt thì không nhận được phiên.
      const blocked = await guest(t, 'Khách Chặn Sau');
      const pairing = await h.auth.startPairing({}, CTX(freshIp()));
      await h.auth.decidePairing(blocked.principal, pairing.code, true);
      await h.staff.setCustomerStatus(t.staff.manager, blocked.principal.accountId, 'blocked', 'Vi phạm quy định');
      await rejects(h.auth.claimPairing(pairing.pairingId, pairing.pollSecret, CTX()), 403);
    });
  });

  describe('chat ngang bằng chat nội bộ', () => {
    it('gửi, trả lời, sửa, thu hồi, cảm xúc, ghim, tìm kiếm, nhắc tên, chuyển tiếp trong kênh', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Chat');
      const viewer = customerViewer(principal);
      const direct = await directOf(principal);
      const staffViewer = h.staff.viewerOf(t.staff.agent);
      const hello = await h.customers.chat.send(t.id, viewer, direct.id, { body: '  Xin chào ‮shop  ', clientId: randomUUID() });
      expect(hello.message).toMatchObject({ body: 'Xin chào shop', senderId: principal.accountId, senderType: 'customer', isEdited: false, isDeleted: false });
      // Nhân viên trả lời: người nhận thấy replyTo.
      const reply = await h.chat.send(t.id, staffViewer, direct.id, { body: 'Chào anh', replyToId: hello.message.id });
      expect(reply.message.replyTo).toMatchObject({ id: hello.message.id, excerpt: 'Xin chào shop', isDeleted: false });
      const page = await h.customers.chat.page(t.id, viewer, direct.id, {});
      expect(page.messages.map((m) => m.body)).toEqual(['Xin chào shop', 'Chào anh']);
      expect(page.people.map((x) => x.displayName).sort()).toEqual(['Khách Chat', 'Nhân viên An']);
      expect(page.conversation.unreadCount).toBe(1);
      // Đã xem/đã nhận.
      await h.customers.chat.markRead(t.id, viewer, direct.id);
      expect((await directOf(principal)).unreadCount).toBe(0);
      const staffPage = await h.chat.page(t.id, staffViewer, direct.id, {});
      expect(staffPage.members.find((m) => m.userId === principal.accountId)?.lastReadAt).not.toBeNull();
      // Sửa: chỉ tin của mình, trong 15 phút.
      const edited = await h.customers.chat.edit(t.id, viewer, hello.message.id, 'Xin chào shop ơi', []);
      expect(edited).toMatchObject({ body: 'Xin chào shop ơi', isEdited: true });
      await rejects(h.customers.chat.edit(t.id, viewer, reply.message.id, 'sửa tin người khác', []), 403);
      await t.pool.query(`UPDATE connect_schema.messages SET created_at = now() - interval '20 minutes' WHERE id = $1`, [hello.message.id]);
      await rejects(h.customers.chat.edit(t.id, viewer, hello.message.id, 'quá hạn', []), 409);
      // Cảm xúc: hai phía, đổi và bỏ.
      await h.customers.chat.react(t.id, viewer, reply.message.id, 'like');
      const reacted = await h.chat.react(t.id, staffViewer, reply.message.id, 'love');
      expect(reacted.reactions.map((r) => r.reaction).sort()).toEqual(['like', 'love']);
      expect((await h.customers.chat.react(t.id, viewer, reply.message.id, null)).reactions.map((r) => r.reaction)).toEqual(['love']);
      await rejects(h.customers.chat.react(t.id, viewer, reply.message.id, 'bậy' as never), 400);
      // Ghim: tối đa 5, cả hai phía thấy.
      for (let i = 0; i < 5; i += 1) {
        const m = await h.chat.send(t.id, staffViewer, direct.id, { body: `ghim ${i}` });
        await h.chat.pin(t.id, staffViewer, m.message.id, true);
      }
      const extra = await h.chat.send(t.id, staffViewer, direct.id, { body: 'ghim thứ sáu' });
      await rejects(h.chat.pin(t.id, staffViewer, extra.message.id, true), 409);
      expect((await h.customers.chat.page(t.id, viewer, direct.id, {})).pins).toHaveLength(5);
      // Tìm kiếm trong hội thoại.
      expect((await h.customers.chat.search(t.id, viewer, direct.id, { q: 'ghim thứ' })).messages.map((m) => m.body)).toEqual(['ghim thứ sáu']);
      expect((await h.customers.chat.search(t.id, viewer, direct.id, { q: '50%_' })).messages).toEqual([]);
      // Thu hồi: nội dung biến mất cho mọi người, bỏ ghim.
      await h.chat.recall(t.id, staffViewer, extra.message.id);
      const recalled = (await h.customers.chat.page(t.id, viewer, direct.id, {})).messages.find((m) => m.id === extra.message.id);
      expect(recalled).toMatchObject({ body: '', isDeleted: true });
      // Nhắc tên: chỉ thành viên của hội thoại; id lạ bị bỏ.
      const mention = await h.customers.chat.send(t.id, viewer, direct.id, { body: 'alo', mentions: [principal.accountId, t.staff.agent.userId, randomUUID()] });
      expect(mention.message.mentions).toEqual([]);
      expect(mention.droppedMentions).toHaveLength(3);
      // Chuyển tiếp trong kênh: sang nhóm mình là thành viên; không sang hội thoại người khác.
      const group = await h.staff.createGroup(t.staff.manager, { title: 'Nhóm A', customerIds: [principal.accountId] });
      const fwd = await h.customers.chat.forward(t.id, viewer, hello.message.id, [group.id]);
      expect(fwd.messages[0].body).toBe('Xin chào shop ơi');
      const stranger = await guest(t, 'Người lạ');
      await rejects(h.customers.chat.forward(t.id, viewer, hello.message.id, [(await directOf(stranger.principal)).id]), 404);
    });

    it('tuỳ chọn hội thoại theo từng người: ghim, tắt thông báo, ẩn, đánh dấu chưa đọc, xoá lịch sử phía mình', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Tuỳ Chọn');
      const viewer = customerViewer(principal);
      const staffViewer = h.staff.viewerOf(t.staff.agent);
      const direct = await directOf(principal);
      await h.chat.send(t.id, staffViewer, direct.id, { body: 'một' });
      await h.chat.send(t.id, staffViewer, direct.id, { body: 'hai' });
      expect((await h.customers.list(principal)).unreadTotal).toBe(2);
      const muted = await h.customers.chat.updatePrefs(t.id, viewer, direct.id, { muted: true });
      expect(muted.muted).toBe(true);
      expect((await h.customers.list(principal)).unreadTotal).toBe(0);
      await rejects(h.customers.chat.updatePrefs(t.id, viewer, direct.id, { muted: true, mutedUntil: '2000-01-01T00:00:00Z' }), 400);
      expect((await h.customers.chat.updatePrefs(t.id, viewer, direct.id, { pinned: true, markedUnread: true })).pinnedAt).not.toBeNull();
      // Ẩn: biến mất khỏi danh sách, hiện lại khi có tin mới hơn.
      await h.customers.chat.updatePrefs(t.id, viewer, direct.id, { hidden: true });
      expect((await h.customers.list(principal)).items).toHaveLength(0);
      await h.chat.send(t.id, staffViewer, direct.id, { body: 'ba' });
      expect((await h.customers.list(principal)).items).toHaveLength(1);
      // Xoá lịch sử phía mình: khách không thấy tin cũ, nhân viên vẫn thấy đủ.
      await h.customers.chat.clear(t.id, viewer, direct.id, false);
      expect((await h.customers.chat.page(t.id, viewer, direct.id, {})).messages).toHaveLength(0);
      expect((await h.chat.page(t.id, staffViewer, direct.id, {})).messages).toHaveLength(3);
      await h.chat.send(t.id, staffViewer, direct.id, { body: 'bốn' });
      expect((await h.customers.chat.page(t.id, viewer, direct.id, {})).messages.map((m) => m.body)).toEqual(['bốn']);
      expect(await h.customers.chat.readAll(t.id, viewer, await h.customers.conversationIds(principal))).toEqual({ count: 1 });
    });

    it('IDOR: khách tenant A không đọc/ghi được dữ liệu tenant B hay hội thoại của khách khác cùng tenant, trên MỌI thao tác', async () => {
      const a1 = await guest(h.tenants.a, 'Khách A1');
      const a2 = await guest(h.tenants.a, 'Khách A2');
      const b1 = await guest(h.tenants.b, 'Khách B1');
      const convA1 = (await directOf(a1.principal)).id;
      const convB1 = (await directOf(b1.principal)).id;
      const sent = await h.customers.chat.send(h.tenants.b.id, customerViewer(b1.principal), convB1, { body: 'bí mật của B' });
      const mine = await h.customers.chat.send(h.tenants.a.id, customerViewer(a1.principal), convA1, { body: 'của A1' });
      const v2 = customerViewer(a2.principal);
      const t = h.tenants.a.id;
      // Cùng tenant, không phải thành viên: 404 ở mọi thao tác.
      await rejects(h.customers.chat.page(t, v2, convA1, {}), 404);
      await rejects(h.customers.chat.search(t, v2, convA1, { q: 'A1' }), 404);
      await rejects(h.customers.chat.send(t, v2, convA1, { body: 'chen ngang' }), 404);
      await rejects(h.customers.chat.markRead(t, v2, convA1), 404);
      await rejects(h.customers.chat.updatePrefs(t, v2, convA1, { muted: true }), 404);
      await rejects(h.customers.chat.clear(t, v2, convA1, false), 404);
      await rejects(h.customers.leave(a2.principal, convA1), 404);
      await rejects(h.customers.initiateAttachment(a2.principal, { conversationId: convA1, fileName: 'a.png', contentType: 'image/png', sizeBytes: 10 }), 404);
      await rejects(h.customers.chat.edit(t, v2, mine.message.id, 'x', []), 404);
      await rejects(h.customers.chat.recall(t, v2, mine.message.id), 404);
      await rejects(h.customers.chat.react(t, v2, mine.message.id, 'like'), 404);
      await rejects(h.customers.chat.pin(t, v2, mine.message.id, true), 404);
      await rejects(h.customers.chat.forward(t, v2, mine.message.id, [(await directOf(a2.principal)).id]), 404);
      // Khác tenant: mã tin/hội thoại của B tra ở DB của A không ra.
      const v1 = customerViewer(a1.principal);
      await rejects(h.customers.chat.page(t, v1, convB1, {}), 404);
      await rejects(h.customers.chat.send(t, v1, convB1, { body: 'xuyên tenant' }), 404);
      await rejects(h.customers.chat.edit(t, v1, sent.message.id, 'x', []), 404);
      // Thẻ giả mạo: đổi tenant, hoặc đổi tài khoản.
      const forged = h.tokens.issue({ tenantId: h.tenants.b.id, accountId: a1.principal.accountId, sessionId: a1.principal.sessionId });
      await rejects(h.auth.principal(bearer(forged.token)), 401);
      const swapped = h.tokens.issue({ tenantId: t, accountId: a2.principal.accountId, sessionId: a1.principal.sessionId });
      await rejects(h.auth.principal(bearer(swapped.token)), 401);
      await rejects(h.staff.conversation(h.tenants.b.staff.agent, convA1), 404);
    });

    it('ghi chú nội bộ, nhãn, phân công, trạng thái KHÔNG bao giờ lộ cho khách (kiểm hợp đồng)', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Riêng Tư');
      const conv = await directOf(principal);
      const MARK = 'GHI-CHU-NOI-BO-BI-MAT';
      await h.staff.addNote(t.staff.manager, conv.id, MARK);
      const label = await h.staff.createLabel(t.staff.manager, { name: 'NHAN-VIP-BI-MAT', color: '#ff0000' });
      await h.staff.setLabels(t.staff.manager, conv.id, [label.id]);
      await h.staff.assign(t.staff.manager, conv.id, t.staff.agent.userId);
      await h.staff.setStatus(t.staff.manager, conv.id, 'pending');
      await h.chat.send(t.id, h.staff.viewerOf(t.staff.agent), conv.id, { body: 'Chào anh' });
      const viewer = customerViewer(principal);
      const everything = JSON.stringify([
        await h.customers.list(principal),
        (await h.customers.chat.conversationViews(t.id, viewer, [conv.id]))[0],
        await h.customers.chat.page(t.id, viewer, conv.id, {}),
        await h.customers.sessions(principal),
      ]);
      expect(everything).not.toContain(MARK);
      expect(everything).not.toContain('NHAN-VIP');
      // Mã nhân viên chỉ xuất hiện làm `senderId`/`people.id` (UUID mờ, như chat nội bộ), không có trường phân công nào.
      for (const key of ['notes', 'labels', 'assignedUserId', 'assignedName', 'internal', 'phone', 'email', 'customer', 'verification']) expect(everything).not.toContain(`"${key}":`);
      expect((await h.staff.notes(t.staff.manager, conv.id))[0].body).toBe(MARK);
      await rejects(h.staff.notes(t.staff.agent, conv.id), 403);
      await rejects(h.staff.addNote(t.staff.agent, conv.id, 'x'), 403);
      expect((await h.staff.assignments(t.staff.manager, conv.id)).length).toBeGreaterThan(0);
      await h.staff.setStatus(t.staff.manager, conv.id, 'resolved');
      await h.customers.chat.send(t.id, viewer, conv.id, { body: 'Còn thắc mắc' });
      expect((await h.staff.conversation(t.staff.agent, conv.id)).status).toBe('open');
    });

    it('quyền nhân viên: không quyền / không bật tính năng thì 403', async () => {
      const t = h.tenants.a;
      await rejects(h.staff.conversations(t.staff.nobody, {}), 403);
      await rejects(h.staff.chatFor(t.staff.nobody), 403);
      await rejects(h.staff.setCustomerStatus(t.staff.agent, randomUUID(), 'blocked'), 403);
      await rejects(h.staff.createGroup(t.staff.agent, { title: 'x' }), 403);
      await rejects(h.staff.createInvitation(t.staff.agent, {}, t.slug), 403);
      h.limits.features.set(`${t.id}:feature.connect`, false);
      await rejects(h.staff.conversations(t.staff.manager, {}), 403, /chưa được bật/);
      expect(await h.staff.capabilities(t.staff.manager)).toMatchObject({ enabled: false, canView: false });
      h.limits.features.set(`${t.id}:feature.connect`, true);
      expect(await h.staff.capabilities(t.staff.manager)).toMatchObject({ enabled: true, canView: true, canManage: true, canInvite: true, canManageGroups: true, portalOrigin: 'https://connect.svndts.com' });
      expect(await h.staff.capabilities(t.staff.agent)).toMatchObject({ canView: true, canManage: false, canInvite: false });
    });

    it('nhóm: khách chỉ thấy tên hiển thị của nhau, không số điện thoại; rời nhóm; không tự tạo nhóm; link nhóm vào đúng nhóm', async () => {
      const t = h.tenants.a;
      const one = await verified(t, 'Khách Nhóm Một');
      const two = await guest(t, 'Khách Nhóm Hai');
      const group = await h.staff.createGroup(t.staff.manager, { title: 'Dự án Alpha', staffUserIds: [t.staff.agent.userId], customerIds: [one.principal.accountId, two.principal.accountId] });
      expect(group.memberIds).toHaveLength(4);
      const view = (await h.customers.list(one.principal)).items.find((c) => c.id === group.id);
      expect(view?.people.map((p) => p.displayName).sort()).toEqual(['Khách Nhóm Hai', 'Khách Nhóm Một', 'Nhân viên An', 'Quản lý Bình']);
      expect(view?.myRole).toBe('member');
      const json = JSON.stringify(view);
      expect(json).not.toContain(one.phone.slice(1));
      expect(json).not.toMatch(/"phone/);
      await h.customers.chat.send(t.id, customerViewer(one.principal), group.id, { body: 'xin chào nhóm' });
      expect((await h.customers.chat.page(t.id, customerViewer(two.principal), group.id, {})).messages.at(-1)?.senderName).toBe('Khách Nhóm Một');
      await rejects(h.staff.conversation({ ...t.staff.nobody, permissions: ['connect.inbox.view'] }, group.id), 404);
      expect((await h.staff.conversations(t.staff.agent, {})).map((c) => c.id)).toContain(group.id);
      await h.customers.leave(one.principal, group.id);
      await rejects(h.customers.chat.page(t.id, customerViewer(one.principal), group.id, {}), 404);
      await rejects(h.customers.leave(one.principal, (await directOf(one.principal)).id), 409);
      const updated = await h.staff.updateGroup(t.staff.manager, group.id, { removeMembers: [{ type: 'customer', id: two.principal.accountId }] });
      expect(updated.memberIds).not.toContain(two.principal.accountId);
      await rejects(h.customers.chat.send(t.id, customerViewer(two.principal), group.id, { body: 'còn nói được?' }), 404);
      // Link nhóm: khách vãng lai vào được đúng nhóm đó.
      const groupInvite = await h.staff.createInvitation(t.staff.manager, { kind: 'group', groupConversationId: group.id }, t.slug);
      expect(groupInvite.path).toBe(`/cty-a/nhom/${groupInvite.code}`);
      const joiner = await guest(t, 'Khách Qua Link Nhóm', groupInvite.code);
      // Link nhóm: mặc định phải được trưởng/phó nhóm DUYỆT; khách chưa vào nhóm thì chưa thấy gì.
      expect((await h.customers.list(joiner.principal)).items.map((c) => c.id)).not.toContain(group.id);
      const approver = await h.staff.chatFor(t.staff.manager);
      await approver.chat.groups.decideJoin(approver.tenantId, approver.viewer, group.id, joiner.principal.accountId, true);
      expect((await h.customers.list(joiner.principal)).items.map((c) => c.id)).toContain(group.id);
    });

    it('tệp: upload ký trước, kiểm loại và dung lượng, URL có hạn; không đọc/đính tệp hội thoại khác (IDOR)', async () => {
      const t = h.tenants.a;
      const one = await guest(t, 'Khách Tệp Một');
      const two = await guest(t, 'Khách Tệp Hai');
      const convOne = (await directOf(one.principal)).id;
      const convTwo = (await directOf(two.principal)).id;
      const init = (p: CustomerPrincipal, conversationId: string, extra: Record<string, unknown>) => h.customers.initiateAttachment(p, { conversationId, ...extra });
      await rejects(init(one.principal, convOne, { fileName: 'virus.exe', contentType: 'application/x-msdownload', sizeBytes: 100 }), 400, /Loại tệp/);
      await rejects(init(one.principal, convOne, { fileName: 'a.zip', contentType: 'application/zip', sizeBytes: 100 }), 400);
      await rejects(init(one.principal, convOne, { fileName: 'to.png', contentType: 'image/png', sizeBytes: 26 * 1024 * 1024 }), 400, /tối đa/);
      h.limits.maxima.set(`${t.id}:connect_file_max_mb`, 1);
      await rejects(init(one.principal, convOne, { fileName: 'hai.png', contentType: 'image/png', sizeBytes: 2 * 1024 * 1024 }), 403);
      h.limits.maxima.delete(`${t.id}:connect_file_max_mb`);
      const upload = await init(one.principal, convOne, { fileName: '../../anh dep.png', contentType: 'image/png', sizeBytes: 1234 });
      expect(upload.attachment.fileName).toBe('anh dep.png');
      expect(upload.uploadUrl).toContain(`tenants/${t.id}/connect/${convOne}/`);
      await rejects(h.customers.completeAttachment(one.principal, upload.attachment.id), 409);
      const key = (await t.pool.query(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [upload.attachment.id])).rows[0].storage_key as string;
      // Lệch dung lượng khai báo: xoá object và bản ghi (không để tệp lớn tuỳ ý chiếm kho); phải xin tải lại.
      h.storage.objects.set(key, { sizeBytes: 9999, contentType: 'image/png' });
      await rejects(h.customers.completeAttachment(one.principal, upload.attachment.id), 409, /không khớp/);
      expect(h.storage.deleted).toContain(key);
      await rejects(h.customers.completeAttachment(one.principal, upload.attachment.id), 404);
      const retry = await init(one.principal, convOne, { fileName: 'anh dep.png', contentType: 'image/png', sizeBytes: 1234 });
      const key2 = (await t.pool.query(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [retry.attachment.id])).rows[0].storage_key as string;
      h.storage.objects.set(key2, { sizeBytes: 1234, contentType: 'image/png' });
      await rejects(h.customers.completeAttachment(two.principal, retry.attachment.id), 404);
      await h.customers.completeAttachment(one.principal, retry.attachment.id);
      await rejects(h.customers.chat.send(t.id, customerViewer(two.principal), convTwo, { body: '', attachmentIds: [retry.attachment.id] }), 400);
      const message = await h.customers.chat.send(t.id, customerViewer(one.principal), convOne, { body: 'ảnh đây', attachmentIds: [retry.attachment.id] });
      expect(message.message.attachments).toHaveLength(1);
      await rejects(h.customers.chat.send(t.id, customerViewer(one.principal), convOne, { body: '', attachmentIds: [retry.attachment.id] }), 400);
      expect((await h.customers.attachmentUrl(one.principal, retry.attachment.id)).url).toContain('inline=1');
      await rejects(h.customers.attachmentUrl(two.principal, retry.attachment.id), 404);
      await rejects(h.customers.attachmentUrl((await guest(h.tenants.b, 'Khách Tệp B')).principal, retry.attachment.id), 404);
      expect((await h.staff.attachmentUrl(t.staff.agent, retry.attachment.id)).scanStatus).toBe('not_scanned');
      await rejects(h.staff.attachmentUrl(t.staff.nobody, retry.attachment.id), 403);
      // Thu hồi tin xoá luôn tệp khỏi kho.
      await h.customers.chat.recall(t.id, customerViewer(one.principal), message.message.id);
      expect(h.storage.deleted).toContain(key2);
    });

    it('chặn chuyển tiếp giữa chat nội bộ và kênh khách: mã hai kho tách biệt, không có đường chuyển tiếp', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Chuyển Tiếp');
      const conv = await directOf(principal);
      const message = await h.customers.chat.send(t.id, customerViewer(principal), conv.id, { body: 'tin của khách' });
      expect((await t.pool.query(`SELECT 1 FROM chat_schema.messages WHERE id = $1`, [message.message.id])).rowCount).toBe(0);
      await rejects(h.customers.chat.forward(t.id, customerViewer(principal), message.message.id, [randomUUID()]), 404);
      await rejects(h.chat.send(t.id, h.staff.viewerOf(t.staff.agent), conv.id, { body: '', attachmentIds: [randomUUID()] }), 400);
      const sent = await h.customers.chat.send(t.id, customerViewer(principal), conv.id, { body: 'x', forwardFrom: message.message.id } as never);
      expect(sent.message.attachments).toEqual([]);
      const outboxed = await outbox(t, 'connect.message.sent');
      expect(outboxed.length).toBeGreaterThan(0);
    });

    it('sự kiện outbox đủ người nhận: chưa phân công báo theo quyền, đã phân công báo đúng người', async () => {
      const t = h.tenants.a;
      const { principal } = await guest(t, 'Khách Sự Kiện');
      const conv = await directOf(principal);
      await h.customers.chat.send(t.id, customerViewer(principal), conv.id, { body: 'một' });
      const first = (await outbox(t, 'connect.message.sent')).at(-1) as { staffRecipientIds: string[]; recipientPermissions: string[] };
      expect(first.staffRecipientIds).toEqual([]);
      expect(first.recipientPermissions).toEqual(['connect.inbox.shared']);
      await h.staff.assign(t.staff.manager, conv.id, t.staff.agent.userId);
      await h.customers.chat.send(t.id, customerViewer(principal), conv.id, { body: 'hai' });
      const second = (await outbox(t, 'connect.message.sent')).at(-1) as { staffRecipientIds: string[]; recipientPermissions: string[] };
      expect(second.staffRecipientIds).toEqual([t.staff.agent.userId]);
      expect(second.recipientPermissions).toEqual([]);
      expect((await outbox(t, 'connect.customer.registered')).length).toBeGreaterThan(0);
    });
  });

  it('CSRF: cookie phải kèm mã khớp, Bearer thì miễn', () => {
    const csrf = (headers: Record<string, string>, cookies: Record<string, string>) => () => h.auth.requireCsrf({ headers, cookies } as unknown as Request);
    expect(csrf({}, { ep_connect_csrf: 'abc' })).toThrow();
    expect(csrf({ 'x-connect-csrf': 'xyz' }, { ep_connect_csrf: 'abc' })).toThrow();
    expect(csrf({ 'x-connect-csrf': 'abc' }, { ep_connect_csrf: 'abc' })).not.toThrow();
    expect(csrf({ authorization: 'Bearer cx1.a.b' }, {})).not.toThrow();
  });

  it('IssuedIdentity có kiểu đúng (kiểm biên dịch)', () => {
    const noop: IssuedIdentity | null = null;
    expect(noop).toBeNull();
  });
});
