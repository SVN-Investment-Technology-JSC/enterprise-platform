import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectPushDispatcher, type CustomerZaloNotifier } from '../push.js';
import { ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';
import { NoopFileScanner } from './connect-files.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

integration('SVN Connect: phạm vi xem khách và chủ động liên hệ (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.101.${(++ipSeq % 250) + 1}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    h.limits.maxima.clear();
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    await h.platformPool.query(`DELETE FROM connect_platform_schema.tenant_connect_overrides`);
    resetRates();
    await h.tenants.a.pool.query(`UPDATE connect_schema.settings SET default_share_level = 'private', owners_may_change_share = true, allow_group_dm = true, notify_owner_on_dm = true`);
    for (const t of [h.tenants.a, h.tenants.b]) await t.pool.query('DELETE FROM integration_schema.outbox_events');
  });

  const A = () => h.tenants.a;
  /** Sự kiện outbox mới nhất của một loại (kèm mã sự kiện cho nhật ký gửi). */
  const lastEvent = async (type = 'connect.message.sent') => {
    const row = (await A().pool.query<{ id: string; payload: { payload: unknown } }>(`SELECT id, payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at DESC, id DESC LIMIT 1`, [type])).rows[0];
    return { id: row.id, type, payload: row.payload.payload };
  };
  const outbox = async (tenant: TestTenant, type: string) =>
    (await tenant.pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`, [type])).rows.map((row) => row.payload.payload);
  const chatSend = async (p: StaffPrincipal, conversationId: string, body: string) => {
    const { chat, viewer, tenantId } = await h.staff.chatFor(p);
    return chat.send(tenantId, viewer, conversationId, { body });
  };
  const sales = (label: string) => A().newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage']);

  /** Khách vào bằng link cá nhân của nhân viên. */
  async function enter(tenant: TestTenant, code: string, name?: string) {
    const issued = await h.auth.startGuest({ tenantCode: tenant.slug, invitationCode: code, ...(name ? { displayName: name } : {}) }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name ?? 'Khách' };
    return { issued, principal };
  }

  describe('chủ động liên hệ: tạo khách TRƯỚC khi khách vào', () => {
    it('nhân viên tạo khách + viết sẵn tin; khách chưa mở link thì không đọc được gì; mở link thấy tin; link dùng lại được trên máy khác', async () => {
      const owner = await sales('Sale Một');
      const created = await h.staff.createCustomer(owner, { displayName: 'Chị Lan', phone: '0988 111 222', firstMessage: 'Chào chị, em gửi báo giá ạ.' }, A().slug);
      expect(created.messageSent).toBe(true);
      expect(created.path).toBe(`/cty-a/moi/${created.code}`);
      expect(created.customer).toMatchObject({ displayName: 'Chị Lan', pending: true, verification: 'guest', phone: '+84988111222', shareLevel: 'private', ownerUserId: owner.userId, canShare: true });
      expect(created.customer.reach).toEqual({ app: false, browser: false, zalo: false, joined: false, lastSeenAt: null });
      // Chưa có phiên nào: không có thẻ khách nên không có đường nào đọc hội thoại; mã sai không vào được.
      expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_sessions WHERE account_id = $1`, [created.customer.id])).rows[0].n).toBe(0);
      await rejects(h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: 'sai-ma' }, CTX(freshIp())), 404);
      // Link của tenant này không mở được ở tenant khác.
      await rejects(h.auth.startGuest({ tenantCode: 'cty-b', invitationCode: created.code }, CTX(freshIp())), 404);

      const portal = await h.auth.portal('cty-a', created.code);
      expect(portal.invitation).toMatchObject({ inviteeName: 'Chị Lan' });

      const entered = await enter(A(), created.code);
      expect(entered.issued.response.profile.displayName).toBe('Chị Lan');
      const list = await h.customers.list(entered.principal);
      expect(list.items).toHaveLength(1);
      expect(list.items[0].id).toBe(created.conversationId);
      expect(list.items[0].unreadCount).toBe(1);
      const page = await h.customers.chat.page(A().id, customerViewer(entered.principal), created.conversationId, {});
      expect(page.messages.map((m) => m.body)).toEqual(['Chào chị, em gửi báo giá ạ.']);
      // Không có tài khoản thứ hai, đã hết "chờ tham gia", người phụ trách được báo "khách vào".
      expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE display_name = 'Chị Lan'`)).rows[0].n).toBe(1);
      const [after] = await h.staff.customers(owner, { q: 'Lan' });
      expect(after).toMatchObject({ pending: false, reach: { joined: true } });
      expect((await outbox(A(), 'connect.customer.registered')).at(-1)).toMatchObject({ customerId: entered.principal.accountId, assigneeUserId: owner.userId });
      // Link cá nhân GẮN THIẾT BỊ ĐẦU TIÊN: máy khác (không có phiên) mở lại bị từ chối; chính máy đó (còn phiên) mở lại được; nhân viên thấy "đã dùng trên thiết bị ...".
      await rejects(h.auth.startGuest({ tenantCode: A().slug, invitationCode: created.code }, CTX(freshIp())), 409);
      await rejects(h.auth.startGuest({ tenantCode: A().slug, invitationCode: created.code }, CTX(freshIp()), randomUUID()), 409);
      const again = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: created.code }, CTX(freshIp()), entered.principal.accountId);
      expect(h.tokens.verify(again.accessToken)?.accountId).toBe(entered.principal.accountId);
      expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE display_name = 'Chị Lan'`)).rows[0].n).toBe(1);
      const [afterUse] = await h.staff.customers(owner, { q: 'Lan' });
      expect(afterUse.link).toMatchObject({ state: 'used', device: expect.stringContaining('·') });
      // Nhân viên gửi lại link: link mới dùng được trên máy khác (một lần cho thiết bị đầu tiên), link cũ bị thu hồi.
      const resentLink = await h.staff.resendLink(owner, created.customer.id, A().slug);
      expect((await h.staff.customers(owner, { q: 'Lan' }))[0].link).toEqual({ state: 'unused', device: null });
      const secondDevice = await enter(A(), resentLink.code);
      expect(secondDevice.principal.accountId).toBe(entered.principal.accountId);
      expect((await h.customers.chat.page(A().id, customerViewer(secondDevice.principal), created.conversationId, {})).messages).toHaveLength(1);
      await rejects(h.auth.startGuest({ tenantCode: A().slug, invitationCode: resentLink.code }, CTX(freshIp())), 409);
    });

    it('gửi lại link: link cũ bị thu hồi, link mới vào đúng tài khoản; khách đã xác minh số không dùng link gắn tài khoản', async () => {
      const owner = await sales('Sale Hai');
      const created = await h.staff.createCustomer(owner, { displayName: 'Anh Hùng' }, A().slug);
      const resent = await h.staff.resendLink(owner, created.customer.id, A().slug);
      await rejects(h.auth.startGuest({ tenantCode: 'cty-a', invitationCode: created.code }, CTX(freshIp())), 404);
      // Hạn mặc định của link cá nhân là 48 giờ.
      const expires = Number((await A().pool.query(`SELECT extract(epoch FROM (expires_at - now())) / 3600 AS h FROM connect_schema.customer_invitations WHERE account_id = $1 AND revoked_at IS NULL`, [created.customer.id])).rows[0].h as string);
      expect(expires).toBeGreaterThan(47);
      expect(expires).toBeLessThanOrEqual(48);
      const entered = await enter(A(), resent.code);
      expect(entered.principal.accountId).toBe(created.customer.id);
      // Người ngoài phạm vi không gửi lại link của khách riêng tư được.
      const stranger = await sales('Người lạ');
      await rejects(h.staff.resendLink(stranger, created.customer.id, A().slug), 404);
      // Khách đã xác minh: từ chối.
      await A().pool.query(`UPDATE connect_schema.customer_accounts SET verification = 'verified' WHERE id = $1`, [created.customer.id]);
      await rejects(h.staff.resendLink(owner, created.customer.id, A().slug), 409);
    });

    it('khả năng liên lạc: thiết bị đăng ký + tuỳ chọn tắt kênh thay đổi reach hiển thị cho nhân viên', async () => {
      const owner = await sales('Sale Ba');
      const created = await h.staff.createCustomer(owner, { displayName: 'Cô Mai' }, A().slug);
      const { principal } = await enter(A(), created.code);
      await h.customers.registerDevice(principal, { kind: 'webpush', token: 'https://fcm.googleapis.com/fcm/send/abc-12345', keys: { p256dh: 'p', auth: 'a' } });
      await h.customers.registerDevice(principal, { kind: 'fcm', token: 'fcm-token-0000000001' });
      const reach = async () => (await h.staff.customers(owner, { q: 'Mai' }))[0].reach;
      expect(await reach()).toMatchObject({ browser: true, app: true, zalo: false });
      await h.customers.setNotifyPrefs(principal, { browser: false });
      expect(await reach()).toMatchObject({ browser: false, app: true });
      await h.customers.setNotifyPrefs(principal, { app: false });
      expect(await reach()).toMatchObject({ browser: false, app: false });
      expect(await h.customers.notifyPrefs(principal)).toEqual({ browser: false, app: false, zalo: true, preview: true });
    });
  });

  describe('gửi thông báo tin mới cho khách đúng kênh', () => {
    const makeSenders = () => {
      const webCalls: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
      const fcmCalls: Array<{ tokens: readonly string[]; message: { data: Record<string, string>; notification: { title: string; body: string } } }> = [];
      const zaloCalls: Array<{ phone: string; businessName: string }> = [];
      const vapid = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:a@b.test' };
      const dispatcher = (opts: { web?: boolean; fcm?: boolean; zalo?: boolean; fcmFails?: boolean } = {}) =>
        new ConnectPushDispatcher(
          opts.web === false ? null : { send: async (sub, payload) => void webCalls.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }) },
          opts.fcm === false ? null : { sendEachForMulticast: async (tokens, message) => { fcmCalls.push({ tokens, message: message as never }); return tokens.map(() => (opts.fcmFails ? { success: false, errorCode: 'messaging/registration-token-not-registered' } : { success: true })); } },
          opts.zalo ? ({ notifyNewMessage: async (input) => { zaloCalls.push({ phone: input.phone, businessName: input.businessName }); return true; } } as CustomerZaloNotifier) : null,
          async () => vapid,
        );
      return { webCalls, fcmCalls, zaloCalls, dispatcher };
    };
    const tenantRef = () => ({ id: A().id, code: A().slug, name: A().name });
    // Các kiểm thử cũ gửi lại CÙNG một sự kiện nhiều lần: xoá nhật ký gửi để mỗi lần coi như sự kiện mới (kiểm tra idempotent nằm ở connect-push.integration.spec).
    const lastMessage = async () => {
      await A().pool.query(`DELETE FROM connect_schema.push_deliveries`);
      return lastEvent();
    };

    it('Web Push + FCM mang tenantCode và conversationId; tôn trọng kênh khách đã tắt; không gửi cho khách chờ tham gia', async () => {
      const owner = await sales('Sale Bốn');
      const pendingOnly = await h.staff.createCustomer(owner, { displayName: 'Chờ', firstMessage: 'xin chào' }, A().slug);
      const s = makeSenders();
      expect(await s.dispatcher().handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ webpush: 0, fcm: 0, zalo: 0 });
      const { principal } = await enter(A(), pendingOnly.code);
      await h.customers.registerDevice(principal, { kind: 'webpush', token: 'https://fcm.googleapis.com/fcm/send/zzz-12345', keys: { p256dh: 'p', auth: 'a' } });
      await h.customers.registerDevice(principal, { kind: 'fcm', token: 'fcm-xyz-000000000000000' });
      await chatSend(owner, pendingOnly.conversationId, 'Báo giá đây ạ');
      const outcome = await s.dispatcher().handle(A().pool, tenantRef(), await lastMessage());
      expect(outcome).toMatchObject({ webpush: 1, fcm: 1, zalo: 0 });
      expect(s.webCalls[0].payload).toMatchObject({ type: 'connect.message', tenantCode: 'cty-a', conversationId: pendingOnly.conversationId, title: 'Công ty A' });
      expect(String(s.webCalls[0].payload.body)).toContain('Báo giá đây ạ');
      expect(s.fcmCalls[0].message.data).toMatchObject({ tenantCode: 'cty-a', conversationId: pendingOnly.conversationId, type: 'connect.message' });
      // Không rò mã nhân viên hay phạm vi trong gói thông báo.
      expect(JSON.stringify(s.webCalls[0].payload)).not.toContain(owner.userId);
      // Khách tắt trình duyệt: chỉ còn ứng dụng.
      await h.customers.setNotifyPrefs(principal, { browser: false });
      await chatSend(owner, pendingOnly.conversationId, 'Tin hai');
      const second = makeSenders();
      expect(await second.dispatcher().handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ webpush: 0, fcm: 1 });
      // Khách tắt tiếng hội thoại: không báo.
      await h.customers.chat.updatePrefs(A().id, customerViewer(principal), pendingOnly.conversationId, { muted: true } as never);
      await chatSend(owner, pendingOnly.conversationId, 'Tin ba');
      const third = makeSenders();
      expect(await third.dispatcher().handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ webpush: 0, fcm: 0, zalo: 0 });
    });

    it('Zalo chỉ khi không có kênh đẩy nào gửi được VÀ khách đã xác minh số VÀ chưa tắt Zalo; token hết hạn bị gỡ', async () => {
      const owner = await sales('Sale Năm');
      const created = await h.staff.createCustomer(owner, { displayName: 'Khách Zalo', phone: '0977 000 111' }, A().slug);
      const { principal } = await enter(A(), created.code);
      await chatSend(owner, created.conversationId, 'Tin đầu');
      const s = makeSenders();
      const reset = () => A().pool.query(`UPDATE connect_schema.customer_accounts SET zalo_notified_at = NULL WHERE id = $1`, [principal.accountId]);
      // Số chưa xác minh: không gửi Zalo.
      expect(await s.dispatcher({ zalo: true }).handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ zalo: 0, skipped: 1 });
      await A().pool.query(`UPDATE connect_schema.customer_identities SET verified_at = now() WHERE account_id = $1`, [principal.accountId]);
      await reset();
      expect(await s.dispatcher({ zalo: true }).handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ zalo: 1 });
      expect(s.zaloCalls[0]).toEqual({ phone: '+84977000111', businessName: 'Công ty A' });
      // Khách tắt Zalo.
      await h.customers.setNotifyPrefs(principal, { zalo: false });
      expect(await s.dispatcher({ zalo: true }).handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ zalo: 0 });
      await h.customers.setNotifyPrefs(principal, { zalo: true });
      // Có FCM gửi được thì không dùng Zalo; FCM báo token hết hạn thì gỡ thiết bị và rơi về Zalo.
      await h.customers.registerDevice(principal, { kind: 'fcm', token: 'fcm-dead-0000000000000' });
      const ok = makeSenders();
      expect(await ok.dispatcher({ zalo: true }).handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ fcm: 1, zalo: 0 });
      const bad = makeSenders();
      await reset();
      expect(await bad.dispatcher({ zalo: true, fcmFails: true }).handle(A().pool, tenantRef(), await lastMessage())).toMatchObject({ fcm: 0, zalo: 1 });
      expect((await A().pool.query(`SELECT disabled_at FROM connect_schema.customer_devices WHERE token = 'fcm-dead-0000000000000'`)).rows[0].disabled_at).not.toBeNull();
    });

    it('khách không bao giờ nhận thông báo của hội thoại khác (cách ly tenant/khách)', async () => {
      const owner = await sales('Sale Sáu');
      const x = await h.staff.createCustomer(owner, { displayName: 'Khách X' }, A().slug);
      const y = await h.staff.createCustomer(owner, { displayName: 'Khách Y' }, A().slug);
      const ex = await enter(A(), x.code);
      const ey = await enter(A(), y.code);
      await h.customers.registerDevice(ex.principal, { kind: 'fcm', token: 'fcm-x-0000000000000000' });
      await h.customers.registerDevice(ey.principal, { kind: 'fcm', token: 'fcm-y-0000000000000000' });
      await chatSend(owner, x.conversationId, 'riêng của X');
      const s = makeSenders();
      await s.dispatcher().handle(A().pool, tenantRef(), await lastMessage());
      expect(s.fcmCalls.flatMap((c) => c.tokens)).toEqual(['fcm-x-0000000000000000']);
    });
  });

  describe('phạm vi xem khách (chỉ nhân viên; khách không bao giờ thấy)', () => {
    it('khách riêng tư của người phụ trách: người khác KHÔNG thấy ở danh sách, tìm, mở theo id, chưa đọc, tệp, nhóm; DTO của khách không có phụ trách/chia sẻ', async () => {
      const owner = await sales('Sếp Tổng');
      const colleague = await sales('Đồng nghiệp');
      const created = await h.staff.createCustomer(owner, { displayName: 'Khách Của Sếp', firstMessage: 'chào' }, A().slug);
      const { principal } = await enter(A(), created.code);
      await h.customers.chat.send(A().id, customerViewer(principal), created.conversationId, { body: 'tôi cần tư vấn' });
      // Chủ thấy.
      expect((await h.staff.conversations(owner, {})).map((c) => c.id)).toContain(created.conversationId);
      expect((await h.staff.unreadTotal(owner)).unread).toBe(1);
      // Đồng nghiệp không thấy bằng bất kỳ đường nào.
      expect((await h.staff.conversations(colleague, {})).map((c) => c.id)).not.toContain(created.conversationId);
      expect((await h.staff.conversations(colleague, { q: 'Sếp' })).length).toBe(0);
      expect(await h.staff.customers(colleague, { q: 'Sếp' })).toEqual([]);
      expect((await h.staff.unreadTotal(colleague)).unread).toBe(0);
      await rejects(h.staff.conversation(colleague, created.conversationId), 404);
      const { chat, viewer, tenantId } = await h.staff.chatFor(colleague);
      await rejects(chat.page(tenantId, viewer, created.conversationId, {}), 404);
      await rejects(chat.send(tenantId, viewer, created.conversationId, { body: 'lén' }), 404);
      const otherManager = await A().newStaff('Quản lý khác', [], ['connect.inbox.manage']);
      await rejects(h.staff.notes(otherManager, created.conversationId), 404);
      await rejects(h.staff.assign(otherManager, created.conversationId, otherManager.userId), 404);
      await rejects(h.staff.assign(colleague, created.conversationId, colleague.userId), 404);
      await rejects(h.staff.setCustomerStatus(otherManager, created.customer.id, 'blocked'), 404);
      await rejects(h.staff.createGroup(await A().newStaff('Nhóm', [], ['connect.inbox.view', 'connect.group.manage']), { title: 'Lén', customerIds: [created.customer.id] }), 400);
      await rejects(h.staff.access(colleague, created.customer.id), 404);
      await rejects(h.staff.shares(colleague, created.customer.id), 404);
      // Lời mời của người khác không lộ tên khách.
      expect((await h.staff.invitations(colleague)).some((i) => i.inviteeName === 'Khách Của Sếp')).toBe(false);
      expect((await h.staff.invitations(owner)).some((i) => i.inviteeName === 'Khách Của Sếp')).toBe(true);
      // Khách không bao giờ nhận trường phụ trách / mức chia sẻ / quyền của nhân viên.
      const json = JSON.stringify([await h.customers.list(principal), await h.customers.chat.page(A().id, customerViewer(principal), created.conversationId, {}), await h.customers.chat.conversationViews(A().id, customerViewer(principal), [created.conversationId])]);
      for (const forbidden of ['assignedUserId', 'assignedName', 'ownerUserId', 'ownerName', 'shareLevel', 'share_level', 'canShare', 'unitChain']) expect(json).not.toContain(forbidden);
      // Người xem tất cả thấy hết.
      const boss = await A().newStaff('Giám đốc', [], ['connect.inbox.view', 'connect.customer.view_all']);
      expect((await h.staff.conversations(boss, {})).map((c) => c.id)).toContain(created.conversationId);
      expect((await h.staff.conversation(boss, created.conversationId)).customer).toMatchObject({ ownerUserId: owner.userId, shareLevel: 'private' });
      // Cách ly tenant: nhân viên tenant B không có đường nào vào.
      const otherTenant = await h.tenants.b.newStaff('B', [], ['connect.inbox.view', 'connect.customer.view_all']);
      expect(await h.staff.customers(otherTenant, {})).toEqual([]);
    });

    it('mức chia sẻ Phòng ban / Toàn công ty; phạm vi nhánh sơ đồ tổ chức chỉ mở khách ở mức Phòng ban trở lên (Riêng tư vẫn kín)', async () => {
      const t = A();
      const tree = randomUUID();
      await t.pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, $2, 'Chính', false)`, [tree, `t-${tree.slice(0, 8)}`]);
      const node = async (category: 'unit' | 'position', parent: string | null, code: string) => {
        const id = randomUUID();
        await t.pool.query(`INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, $4, $5, $5)`, [id, tree, parent, category, `${code}-${id.slice(0, 6)}`]);
        return id;
      };
      const kd = await node('unit', null, 'Kinh doanh');
      const kdNam = await node('unit', kd, 'KD miền Nam');
      const ketoan = await node('unit', null, 'Kế toán');
      const place = async (user: StaffPrincipal, unit: string) => {
        const position = await node('position', unit, 'CV');
        await t.pool.query(`INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status) VALUES ($1, $2, $3, true, 'active')`, [randomUUID(), position, user.userId]);
      };
      const owner = await sales('Sale Nam');
      const sameUnit = await sales('Cùng phòng');
      const manager = await sales('Trưởng KD');
      const accountant = await sales('Kế toán viên');
      await place(owner, kdNam);
      await place(sameUnit, kdNam);
      await place(manager, kd);
      await place(accountant, ketoan);
      const made = await h.staff.createCustomer(owner, { displayName: 'Khách Phòng Ban' }, t.slug);
      const ids = async (p: StaffPrincipal) => (await h.staff.conversations(p, {})).map((c) => c.id);
      // Mặc định Riêng tư: không ai khác thấy, kể cả cùng phòng hay trưởng phòng.
      for (const p of [sameUnit, manager, accountant]) expect(await ids(p)).not.toContain(made.conversationId);
      // Phòng ban: cùng nhánh (kể cả cấp trên) thấy; phòng khác thì không.
      await h.staff.changeShareLevel(owner, made.customer.id, 'unit');
      expect(await ids(sameUnit)).toContain(made.conversationId);
      expect(await ids(manager)).toContain(made.conversationId);
      expect(await ids(accountant)).not.toContain(made.conversationId);
      // Phạm vi xem theo nhánh được cấp cho Kế toán (đúng cơ chế data_scope_grants): thấy khách mức Phòng ban của nhánh Kinh doanh.
      await t.pool.query(`INSERT INTO core_schema.data_scope_grants (id, grantee_type, grantee_id, target_type, unit_ids, areas) VALUES ($1, 'user', $2, 'UNITS', $3::uuid[], ARRAY['connect.customer'])`, [randomUUID(), accountant.userId, [kd]]);
      expect(await ids(accountant)).toContain(made.conversationId);
      // ... nhưng khi về Riêng tư thì phạm vi nhánh cũng không mở.
      await h.staff.changeShareLevel(owner, made.customer.id, 'private');
      for (const p of [sameUnit, manager, accountant]) expect(await ids(p)).not.toContain(made.conversationId);
      // Toàn công ty: mọi nhân viên có quyền xem hộp thư khách.
      await h.staff.changeShareLevel(owner, made.customer.id, 'company');
      const outsider = await sales('Người ngoài sơ đồ');
      expect(await ids(outsider)).toContain(made.conversationId);
      // Người ngoài không đổi được mức chia sẻ; công ty tắt quyền tự đổi thì chủ cũng không đổi.
      await rejects(h.staff.changeShareLevel(outsider, made.customer.id, 'private'), 403);
      await t.pool.query(`UPDATE connect_schema.settings SET owners_may_change_share = false`);
      await rejects(h.staff.changeShareLevel(owner, made.customer.id, 'private'), 403);
    });

    it('Hộp thư chung: khách vào bằng link chung chỉ hiện cho người có quyền Hộp thư chung; chuyển phụ trách có audit', async () => {
      const t = A();
      const shared = await h.staff.createInvitation(await t.newStaff('Mời', [], ['connect.inbox.view', 'connect.invite.manage']), { shared: true }, t.slug);
      const { principal } = await enter(t, shared.code, 'Khách Vãng Lai');
      const conv = (await h.customers.list(principal)).items[0];
      const regular = await sales('Thường');
      const inboxManager = await t.newStaff('Quản lý hộp thư chung', [], ['connect.inbox.view', 'connect.inbox.shared']);
      expect((await h.staff.conversations(regular, {})).map((c) => c.id)).not.toContain(conv.id);
      expect((await h.staff.conversations(inboxManager, {})).map((c) => c.id)).toContain(conv.id);
      // Thông báo khách mới + tin đầu theo quyền Hộp thư chung (không theo quyền xem hộp thư nói chung).
      expect((await outbox(t, 'connect.customer.registered')).at(-1)).toMatchObject({ recipientPermissions: ['connect.inbox.shared'], assigneeUserId: null });
      await h.customers.chat.send(t.id, customerViewer(principal), conv.id, { body: 'cần hỗ trợ' });
      expect((await outbox(t, 'connect.message.sent')).at(-1)).toMatchObject({ staffRecipientIds: [], recipientPermissions: ['connect.inbox.shared'] });
      // Người quản lý hộp thư chung nhận khách về cho nhân viên; sau đó khách thuộc về nhân viên đó (riêng tư).
      await h.staff.assign(inboxManager, conv.id, regular.userId);
      expect((await h.staff.conversations(regular, {})).map((c) => c.id)).toContain(conv.id);
      expect((await h.staff.conversations(inboxManager, {})).map((c) => c.id)).not.toContain(conv.id);
      const audit = await t.pool.query(`SELECT count(*)::int AS n FROM connect_schema.audit_logs WHERE action = 'conversation.assign' AND target_id = $1`, [conv.id]);
      expect(audit.rows[0].n).toBe(1);
      // Chuyển phụ trách: chủ cũ chuyển được, người ngoài thì không.
      const other = await sales('Nhận tiếp');
      await rejects(h.staff.assign(inboxManager, conv.id, other.userId), 404);
      await h.staff.assign(regular, conv.id, other.userId);
      expect((await h.staff.conversations(regular, {})).map((c) => c.id)).not.toContain(conv.id);
      expect((await h.staff.conversations(other, {})).map((c) => c.id)).toContain(conv.id);
    });
  });

  describe('đường tiếp cận hợp lệ: giao trao đổi, mời đồng nghiệp, nhắn riêng từ nhóm, quyền nhắn riêng', () => {
    it('giao trao đổi cấp quyền ngay, báo đúng người, thấy lịch sử, nhận tin của khách; thu hồi và hết hạn thì mất quyền; chỉ chủ/quản lý giao được', async () => {
      const owner = await sales('Chủ');
      const helper = await sales('Người được giao');
      const bystander = await sales('Người ngoài');
      const created = await h.staff.createCustomer(owner, { displayName: 'Khách Giao', firstMessage: 'xin chào' }, A().slug);
      const { principal } = await enter(A(), created.code);
      await rejects(h.staff.shareCustomer(bystander, created.customer.id, { userIds: [bystander.userId] }), 404);
      await rejects(h.staff.shareCustomer(helper, created.customer.id, { userIds: [helper.userId] }), 404);
      await h.staff.shareCustomer(owner, created.customer.id, { userIds: [helper.userId], note: 'Chị Lan hỏi báo giá' });
      // Có quyền ngay: thấy hội thoại, lịch sử, nhắn được; không cần chấp nhận.
      expect((await h.staff.conversations(helper, {})).map((c) => c.id)).toContain(created.conversationId);
      const { chat, viewer, tenantId } = await h.staff.chatFor(helper);
      expect((await chat.page(tenantId, viewer, created.conversationId, {})).messages.length).toBeGreaterThan(0);
      await chat.send(tenantId, viewer, created.conversationId, { body: 'Em hỗ trợ chị ạ' });
      expect((await outbox(A(), 'connect.access.granted')).at(-1)).toMatchObject({ kind: 'share', recipientUserIds: [helper.userId], actorUserId: owner.userId, deepLink: `/connect/${created.conversationId}`, note: 'Chị Lan hỏi báo giá' });
      // Khách nhắn: người được giao nhận thông báo (trong staffRecipientIds), người ngoài thì không.
      await h.customers.chat.send(A().id, customerViewer(principal), created.conversationId, { body: 'ok em' });
      const sent = (await outbox(A(), 'connect.message.sent')).at(-1) as { staffRecipientIds: string[] };
      expect(sent.staffRecipientIds).toEqual(expect.arrayContaining([owner.userId, helper.userId]));
      expect(sent.staffRecipientIds).not.toContain(bystander.userId);
      // Khách chỉ thấy tên người đã nhắn: người được giao im lặng thì không lộ, người đã nhắn thì hiện tên.
      const page = await h.customers.chat.page(A().id, customerViewer(principal), created.conversationId, {});
      expect(page.people.map((p) => p.displayName)).toContain('Người được giao');
      // Bảng truy cập nội bộ cho thấy ai được giao.
      const access = await h.staff.access(owner, created.customer.id);
      expect(access.shares.map((s) => s.granteeId)).toEqual([helper.userId]);
      expect(access.activity.map((a) => a.action)).toContain('customer.share');
      // Thu hồi.
      await h.staff.unshare(owner, created.customer.id, access.shares[0].id);
      expect((await h.staff.conversations(helper, {})).map((c) => c.id)).not.toContain(created.conversationId);
      await rejects(chat.page(tenantId, viewer, created.conversationId, {}), 404);
      // Hết hạn tự rút.
      await h.staff.shareCustomer(owner, created.customer.id, { userIds: [helper.userId], expiresInHours: 1 });
      expect((await h.staff.conversations(helper, {})).map((c) => c.id)).toContain(created.conversationId);
      await A().pool.query(`UPDATE connect_schema.customer_shares SET expires_at = now() - interval '1 minute' WHERE customer_id = $1 AND revoked_at IS NULL`, [created.customer.id]);
      expect((await h.staff.conversations(helper, {})).map((c) => c.id)).not.toContain(created.conversationId);
      await rejects(h.staff.conversation(helper, created.conversationId), 404);
    });

    it('giao cho cả đơn vị: thành viên đơn vị (kể cả đơn vị con) thấy; đơn vị khác thì không', async () => {
      const t = A();
      const tree = randomUUID();
      await t.pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, $2, 'Cây 2', false)`, [tree, `u-${tree.slice(0, 8)}`]);
      const mk = async (category: string, parent: string | null) => {
        const id = randomUUID();
        await t.pool.query(`INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, $4, $5, $5)`, [id, tree, parent, category, `c-${id.slice(0, 8)}`]);
        return id;
      };
      const support = await mk('unit', null);
      const supportSub = await mk('unit', support);
      const other = await mk('unit', null);
      const place = async (u: StaffPrincipal, unit: string) => t.pool.query(`INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status) VALUES ($1, $2, $3, true, 'active')`, [randomUUID(), await mk('position', unit), u.userId]);
      const owner = await sales('Chủ 2');
      const inSub = await sales('Hỗ trợ con');
      const elsewhere = await sales('Khác đơn vị');
      await place(inSub, supportSub);
      await place(elsewhere, other);
      const created = await h.staff.createCustomer(owner, { displayName: 'Khách Đơn Vị' }, t.slug);
      await h.staff.shareCustomer(owner, created.customer.id, { unitIds: [support] });
      expect((await h.staff.conversations(inSub, {})).map((c) => c.id)).toContain(created.conversationId);
      expect((await h.staff.conversations(elsewhere, {})).map((c) => c.id)).not.toContain(created.conversationId);
      expect((await outbox(t, 'connect.access.granted')).at(-1)).toMatchObject({ kind: 'share', recipientUserIds: [inSub.userId] });
    });

    it('mời đồng nghiệp vào hội thoại: thành viên có quyền ngay; khách không biết người im lặng; người được mời bớt được', async () => {
      const owner = await sales('Chủ mời');
      const guest = await sales('Được mời');
      const created = await h.staff.createCustomer(owner, { displayName: 'Khách Mời' }, A().slug);
      const { principal } = await enter(A(), created.code);
      await rejects(h.staff.inviteColleagues(guest, created.conversationId, { userIds: [guest.userId] }), 404);
      await h.staff.inviteColleagues(owner, created.conversationId, { userIds: [guest.userId], note: 'hỗ trợ giúp' });
      expect((await h.staff.conversations(guest, {})).map((c) => c.id)).toContain(created.conversationId);
      expect((await outbox(A(), 'connect.access.granted')).at(-1)).toMatchObject({ kind: 'invite', recipientUserIds: [guest.userId] });
      const view = await h.customers.chat.conversationViews(A().id, customerViewer(principal), [created.conversationId]);
      expect(view[0].people.map((p) => p.displayName)).not.toContain('Được mời');
      await h.staff.removeColleague(owner, created.conversationId, guest.userId);
      expect((await h.staff.conversations(guest, {})).map((c) => c.id)).not.toContain(created.conversationId);
    });

    it('nhắn riêng từ nhóm chung: tự mở hội thoại 1-1, báo người phụ trách; tenant tắt thì chặn; không cùng nhóm thì không có đường', async () => {
      const colleague = await A().newStaff('Đồng nghiệp nhóm', [], ['connect.inbox.view']);
      const stranger = await A().newStaff('Không cùng nhóm', [], ['connect.inbox.view']);
      const ownerMgr = await A().newStaff('Chủ quản lý nhóm', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.group.manage']);
      const mine = await h.staff.createCustomer(ownerMgr, { displayName: 'Khách Nhóm Hai' }, A().slug);
      const mineCustomer = await enter(A(), mine.code);
      const g = await h.staff.createGroup(ownerMgr, { title: 'Nhóm B', customerIds: [mine.customer.id], staffUserIds: [colleague.userId] });
      expect(g.kind).toBe('group');
      // Trước khi nhắn riêng: đồng nghiệp thấy khách TRONG nhóm nhưng không có hội thoại 1-1.
      const before = (await h.staff.conversations(colleague, {})).map((c) => c.id);
      expect(before).toContain(g.id);
      expect(before).not.toContain(mine.conversationId);
      await rejects(h.staff.openDirect(stranger, mine.customer.id), 404);
      const direct = await h.staff.openDirect(colleague, mine.customer.id);
      expect(direct.kind).toBe('direct');
      expect(direct.customer?.id).toBe(mine.customer.id);
      expect((await outbox(A(), 'connect.access.granted')).at(-1)).toMatchObject({ kind: 'dm', recipientUserIds: [ownerMgr.userId], actorUserId: colleague.userId });
      // Hội thoại RIÊNG của (đồng nghiệp, khách): khác hội thoại chính của người phụ trách. Chủ KHÔNG thấy nội dung riêng (chỉ được báo), đồng nghiệp KHÔNG đọc được lịch sử chính.
      expect(direct.id).not.toBe(mine.conversationId);
      expect((await h.staff.conversations(ownerMgr, {})).map((c) => c.id)).not.toContain(direct.id);
      await rejects(h.staff.conversation(ownerMgr, direct.id), 404);
      expect((await h.staff.conversations(ownerMgr, {})).map((c) => c.id)).toContain(mine.conversationId);
      expect((await h.staff.conversations(colleague, {})).map((c) => c.id)).not.toContain(mine.conversationId);
      const { chat, viewer, tenantId } = await h.staff.chatFor(colleague);
      await rejects(chat.page(tenantId, viewer, mine.conversationId, {}), 404);
      await chat.send(tenantId, viewer, direct.id, { body: 'Chào anh, em là đồng nghiệp' });
      // Khách thấy hai hội thoại với doanh nghiệp (chính và riêng); tin riêng không lẫn vào hội thoại chính.
      const customerMsgs = (await h.customers.chat.page(A().id, customerViewer(mineCustomer.principal), direct.id, {})).messages.map((m) => m.body);
      expect(customerMsgs).toEqual(['Chào anh, em là đồng nghiệp']);
      expect((await h.customers.chat.page(A().id, customerViewer(mineCustomer.principal), mine.conversationId, {})).messages.some((m) => m.body.includes('đồng nghiệp'))).toBe(false);
      expect((await outbox(A(), 'connect.message.sent')).at(-1)).toMatchObject({ staffRecipientIds: [], recipientPermissions: [] });
      // Lịch sử chính (có tin của chủ) không bao giờ lộ qua hội thoại riêng; chủ nhắn trong hội thoại chính, khách trả lời ở hội thoại riêng thì chủ không nhận (không ai ngoài đồng nghiệp).
      await h.customers.chat.send(A().id, customerViewer(mineCustomer.principal), direct.id, { body: 'Dạ em chào anh' });
      const reply = (await outbox(A(), 'connect.message.sent')).at(-1) as { staffRecipientIds: string[]; recipientPermissions: string[] };
      expect(reply.staffRecipientIds).toEqual([colleague.userId]);
      expect(reply.recipientPermissions).toEqual([]);
      // Tenant tắt "nhắn riêng từ nhóm": người mới không có đường.
      const colleague2 = await A().newStaff('Đồng nghiệp hai', [], ['connect.inbox.view']);
      const admin = await A().newStaff('Quản trị', [], ['connect.inbox.view', 'tenant.manage']);
      expect(await h.staff.updateScopeSettings(admin, { allowGroupDm: false })).toMatchObject({ allowGroupDm: false, defaultShareLevel: 'private' });
      await rejects(h.staff.updateScopeSettings(colleague2, { allowGroupDm: true }), 403);
      await h.staff.updateGroup(ownerMgr, g.id, { addStaffUserIds: [colleague2.userId] });
      await rejects(h.staff.openDirect(colleague2, mine.customer.id), 404);
    });

    it('quyền connect.customer.message: tìm thấy khách ngoài phạm vi trong danh bạ và nhắn riêng được (người phụ trách được báo); không có quyền thì danh bạ không lộ', async () => {
      const owner = await sales('Chủ riêng');
      const messenger = await A().newStaff('Tư vấn toàn công ty', [], ['connect.inbox.view', 'connect.customer.message']);
      const plain = await sales('Thường 2');
      const created = await h.staff.createCustomer(owner, { displayName: 'Khách Danh Bạ' }, A().slug);
      expect(await h.staff.customers(plain, { q: 'Danh Bạ' })).toEqual([]);
      const found = await h.staff.customers(messenger, { q: 'Danh Bạ' });
      expect(found.map((c) => c.id)).toEqual([created.customer.id]);
      // Khách ngoài phạm vi: chỉ đủ để nhắn (id, tên); không lộ người phụ trách, mức chia sẻ, số điện thoại, khả năng liên lạc.
      expect(found[0]).toMatchObject({ displayName: 'Khách Danh Bạ', ownerUserId: null, ownerName: null, shareLevel: 'private', canShare: false, phone: '', lastSeenAt: null });
      expect(found[0].reach).toEqual({ app: false, browser: false, zalo: false, joined: false, lastSeenAt: null });
      // Tìm quá ngắn thì không lộ danh bạ.
      expect(await h.staff.customers(messenger, { q: 'D' })).toEqual([]);
      const direct = await h.staff.openDirect(messenger, created.customer.id);
      expect(direct.id).not.toBe(created.conversationId);
      expect((await outbox(A(), 'connect.access.granted')).at(-1)).toMatchObject({ kind: 'dm', recipientUserIds: [owner.userId], deepLink: `/connect/${created.conversationId}` });
      // Không đọc được hội thoại chính (lịch sử riêng tư của người phụ trách).
      const { chat: mchat, viewer: mviewer, tenantId: mtenant } = await h.staff.chatFor(messenger);
      await rejects(mchat.page(mtenant, mviewer, created.conversationId, {}), 404);
      await rejects(h.staff.conversation(messenger, created.conversationId), 404);
      // Người ngoài hai đường trên không mở được.
      await rejects(h.staff.openDirect(plain, created.customer.id), 404);
    });
  });

  it('kiểu Request (kiểm biên dịch)', () => {
    const none: Request | null = null;
    expect(none).toBeNull();
  });

  describe('Zalo: gửi link mời và báo tin mới (sau giao diện, chỉ khi OA cấu hình)', () => {
    const fakeZalo = (ready = true) => {
      const sent: Array<{ phoneE164: string; name: string; link: string }> = [];
      return { sent, port: { noticeReady: async () => ready, sendInvite: async (input: { phoneE164: string; name: string; link: string; trackingId: string }) => void sent.push(input) } };
    };
    const staffWith = (port: { noticeReady(kind: 'invite'): Promise<boolean>; sendInvite(input: { phoneE164: string; name: string; link: string; trackingId: string }): Promise<unknown> } | null) =>
      new ConnectStaffService(h.databases as never, h.limits, h.chat, h.storage, new NoopFileScanner(), 'https://connect.svndts.com', port);

    it('Gửi qua Zalo: cấp link mới, gửi tới số của khách; ẩn khi OA chưa sẵn sàng; giới hạn 5 phút; lỗi Zalo vẫn trả link; người ngoài phạm vi không gửi được', async () => {
      const owner = await sales('Sale Zalo');
      const made = await h.staff.createCustomer(owner, { displayName: 'Chị Zalo', phone: '0966 123 456' }, A().slug);
      const noPhone = await h.staff.createCustomer(owner, { displayName: 'Không số' }, A().slug);
      const ok = fakeZalo();
      const svc = staffWith(ok.port);
      expect((await svc.capabilities(owner)).canSendZalo).toBe(true);
      expect((await staffWith(fakeZalo(false).port).capabilities(owner)).canSendZalo).toBe(false);
      expect((await staffWith(null).capabilities(owner)).canSendZalo).toBe(false);
      await rejects(staffWith(fakeZalo(false).port).sendLinkViaZalo(owner, made.customer.id, A().slug), 409);
      await rejects(svc.sendLinkViaZalo(owner, noPhone.customer.id, A().slug), 409);
      const stranger = await sales('Người lạ Zalo');
      await rejects(svc.sendLinkViaZalo(stranger, made.customer.id, A().slug), 404);
      const result = await svc.sendLinkViaZalo(owner, made.customer.id, A().slug);
      expect(result.sent).toBe(true);
      expect(ok.sent).toHaveLength(1);
      expect(ok.sent[0]).toMatchObject({ phoneE164: '+84966123456', name: 'Chị Zalo' });
      expect(ok.sent[0].link).toBe(`https://connect.svndts.com${result.path}`);
      await rejects(h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp())), 404);
      expect((await enter(A(), result.code)).principal.accountId).toBe(made.customer.id);
      await rejects(svc.sendLinkViaZalo(owner, made.customer.id, A().slug), 429);
      const failing = { noticeReady: async () => true, sendInvite: async () => { throw new Error('zalo down'); } };
      await A().pool.query(`UPDATE connect_schema.customer_accounts SET zalo_invited_at = NULL WHERE id = $1`, [made.customer.id]);
      const lost = await staffWith(failing).sendLinkViaZalo(owner, made.customer.id, A().slug);
      expect(lost).toMatchObject({ sent: false });
      expect(lost.path).toContain('/moi/');
    });

    it('báo tin mới qua Zalo tối đa một lần mỗi 30 phút cho mỗi khách', async () => {
      const owner = await sales('Sale Zalo 2');
      const made = await h.staff.createCustomer(owner, { displayName: 'Khách Zalo Hai', phone: '0966 000 222' }, A().slug);
      const { principal } = await enter(A(), made.code);
      await A().pool.query(`UPDATE connect_schema.customer_identities SET verified_at = now() WHERE account_id = $1`, [principal.accountId]);
      const calls: string[] = [];
      const dispatcher = new ConnectPushDispatcher(null, null, { notifyNewMessage: async (i) => { calls.push(i.phone); return true; } } as CustomerZaloNotifier, async () => ({ publicKey: 'p', privateKey: 'k', subject: 'mailto:a@b.test' }));
      const tenant = { id: A().id, code: A().slug, name: A().name };
      for (const body of ['một', 'hai', 'ba']) {
        await chatSend(owner, made.conversationId, body);
        await dispatcher.handle(A().pool, tenant, await lastEvent());
      }
      expect(calls).toEqual(['+84966000222']);
      await A().pool.query(`UPDATE connect_schema.customer_accounts SET zalo_notified_at = now() - interval '31 minutes' WHERE id = $1`, [principal.accountId]);
      await chatSend(owner, made.conversationId, 'bốn');
      await dispatcher.handle(A().pool, tenant, await lastEvent());
      expect(calls).toHaveLength(2);
    });
  });
});
