import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import { ConnectPushDispatcher } from '../push.js';
import { ConnectErpLinks } from './connect-erp-links.js';
import { partnerNoticeEvents, partnerPushRecipients } from './connect-partner-push.js';
import { ConnectPartnerBridge, type PartnerStaff } from './connect-partner.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

/**
 * Thông báo cho người dùng ERP là khách của doanh nghiệp khác (cầu nối tài khoản ERP), trên DB thật: worker của B tính người được báo đúng luật khách, tra người dùng ERP
 * đứng sau ở DB nền tảng, phát `connect.partner.notice` về công ty A. Đang xem hội thoại / thu hồi liên kết thì không báo.
 */
integration('ERP Connect: báo người dùng ERP là khách của doanh nghiệp khác (PostgreSQL tạm)', () => {
  let h: Harness;
  let links: ConnectErpLinks;
  let bridge: ConnectPartnerBridge;
  let ipSeq = 0;
  const freshIp = () => `198.51.121.${(++ipSeq % 250) + 1}`;

  beforeAll(async () => {
    h = await buildHarness({ legacyGuestEntry: false });
    links = new ConnectErpLinks(h.platformPool);
    const access = { authorizedPrincipal: async () => { throw new Error('không dùng'); }, requireCsrf: () => undefined };
    bridge = new ConnectPartnerBridge(access as never, h.limits, links, h.platform, h.auth, h.accounts, h.accountStore, h.databases, h.otp, h.customers);
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(() => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  const partnerStaff = async (t: TestTenant, label: string): Promise<PartnerStaff> => {
    const s = await t.newStaff(label, [], []);
    return { tenantId: s.tenantId, tenantSlug: t.slug, userId: s.userId, displayName: label };
  };
  const lastEvent = async (t: TestTenant, type = 'connect.message.sent') => {
    const row = (await t.pool.query<{ id: string; payload: { payload: unknown } }>(`SELECT id, payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at DESC, id DESC LIMIT 1`, [type])).rows[0];
    return { id: row.id, type, payload: row.payload.payload };
  };

  it('nhân viên B nhắn: khách ERP được báo → sự kiện về công ty A cho đúng người dùng; đang xem thì không; thu hồi liên kết thì không ai', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const tho = await partnerStaff(a, 'Hồ Thọ');
    const invite = await h.staff.createInvitation(b.staff.manager, { shared: true, expiresInHours: 24 }, b.slug);
    const joined = await bridge.join(tho, { tenantCode: b.slug, invitationCode: invite.code }, CTX(freshIp()));
    const conversationId = joined.conversationId as string;
    const { chat, viewer, tenantId } = await h.staff.chatFor(b.staff.manager);
    await chat.send(tenantId, viewer, conversationId, { body: 'Gửi anh báo giá' });

    const dispatcher = new ConnectPushDispatcher(null, null, null);
    const ref = { id: b.id, code: b.slug, name: b.name };
    const event = await lastEvent(b);
    const outcome = await dispatcher.handle(b.pool, ref, event);
    expect(outcome.conversationId).toBe(conversationId);
    expect(outcome.notified?.map((n) => n.accountId)).toEqual([joined.customerId]);
    const recipients = await partnerPushRecipients(h.platformPool, b.id, outcome.notified?.map((n) => n.accountId) ?? []);
    expect(recipients).toEqual([{ accountId: joined.customerId, tenantId: a.id, userId: tho.userId }]);
    const events = partnerNoticeEvents({ source: { id: event.id, type: event.type, tenantId: b.id }, tenant: ref, conversationId, notified: outcome.notified ?? [], recipients });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ tenantId: a.id, payload: { userId: tho.userId, tenantCode: b.slug, conversationId, kind: 'message' } });
    // Không bao giờ lộ sang công ty khác: chỉ tenant A của chính người đó.
    expect(events.every((e) => e.tenantId === a.id)).toBe(true);

    // Đang mở hội thoại trong ERP (nhịp `viewing` qua cầu nối ghi đúng hai cột này): không báo thêm.
    await b.pool.query(`UPDATE connect_schema.customer_accounts SET viewing_conversation_id = $2, viewing_at = now() WHERE id = $1`, [joined.customerId, conversationId]);
    await chat.send(tenantId, viewer, conversationId, { body: 'Anh xem nhé' });
    expect((await dispatcher.handle(b.pool, ref, await lastEvent(b))).notified).toEqual([]);
    await b.pool.query(`UPDATE connect_schema.customer_accounts SET viewing_conversation_id = NULL WHERE id = $1`, [joined.customerId]);

    // Thu hồi liên kết: tài khoản khách vẫn ở B (B tự xử lý) nhưng không còn người dùng ERP nào đứng sau.
    await bridge.revokeLink(a.id, tho.userId, a.slug);
    expect(await partnerPushRecipients(h.platformPool, b.id, [joined.customerId])).toEqual([]);
  });

  it('khách thường (SĐT, không liên kết ERP): không có ai để báo thêm', async () => {
    const b = h.tenants.b;
    const made = await h.staff.createCustomer(b.staff.manager, { displayName: 'Khách thường' }, b.slug);
    expect(await partnerPushRecipients(h.platformPool, b.id, [made.customer.id])).toEqual([]);
  });
});
