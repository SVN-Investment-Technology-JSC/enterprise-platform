import { connectPresenceSpace } from '@enterprise-platform/contracts-realtime';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectCustomerSettingsService } from './connect-customer-settings.service.js';
import { ConnectErpLinks } from './connect-erp-links.js';
import { ConnectErpLinksAdmin } from './connect-erp-links-admin.js';
import { ConnectPartnerBridge, type PartnerStaff } from './connect-partner.service.js';
import { ConnectPresence, type PresenceSource, type PresenceState } from './connect-presence.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

/** Valkey giả: không gian → người → trạng thái (realtime-api ghi thật; ở đây đặt tay). */
class FakeSource implements PresenceSource {
  readonly states = new Map<string, Map<string, PresenceState>>();
  set(space: string, id: string, state: PresenceState): void {
    const map = this.states.get(space) ?? new Map<string, PresenceState>();
    map.set(id, state);
    this.states.set(space, map);
  }
  async read(space: string, ids: readonly string[]): Promise<Map<string, PresenceState>> {
    const map = this.states.get(space) ?? new Map<string, PresenceState>();
    return new Map(ids.filter((id) => map.has(id)).map((id) => [id, map.get(id) as PresenceState]));
  }
}

/**
 * Trạng thái trực tuyến trong chat với khách và màn quản trị liên kết tài khoản ERP, trên DB thật: phạm vi xem khách của nhân viên, cài đặt riêng tư
 * "Hiện trạng thái trực tuyến" của khách, khách chỉ thấy nhân viên đã hiện với mình; liệt kê / thu hồi liên kết chỉ của công ty mình.
 */
integration('ERP Connect: trạng thái trực tuyến + quản trị liên kết ERP (PostgreSQL tạm)', () => {
  let h: Harness;
  let source: FakeSource;
  let presence: ConnectPresence;
  let settings: ConnectCustomerSettingsService;
  let ipSeq = 0;
  const freshIp = () => `198.51.130.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    // Khách vào nhanh bằng link (startGuest) để dựng cặp khách – nhân viên gọn; phần cầu nối tài khoản ERP không phụ thuộc lối vào này.
    h = await buildHarness({ legacyGuestEntry: true });
    for (const t of [h.tenants.a, h.tenants.b]) await t.pool.query(`ALTER TABLE connect_schema.customer_accounts ADD COLUMN IF NOT EXISTS privacy jsonb NOT NULL DEFAULT '{}'::jsonb`);
    source = new FakeSource();
    presence = new ConnectPresence(h.databases, h.chat, source);
    settings = new ConnectCustomerSettingsService(h.databases, h.chat, h.customers, null);
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  async function pair(name: string) {
    const owner = await A().newStaff(`NV ${name}`, [], ['connect.inbox.view', 'connect.invite.manage']);
    const made = await h.staff.createCustomer(owner, { displayName: name }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    return { owner, principal, conv: made.conversationId as string };
  }

  it('nhân viên: người phụ trách thấy khách trực tuyến; nhân viên ngoài phạm vi không thấy; khách tắt hiện trạng thái thì không ai thấy', async () => {
    const { owner, principal, conv } = await pair('Khách Online');
    source.set(connectPresenceSpace(A().id), principal.accountId, { online: true, lastSeenAt: null });
    const mine = await h.staff.chatFor(owner);
    expect((await presence.forStaff(mine.tenantId, mine.viewer, conv)).items).toEqual([{ conversationId: conv, participantType: 'customer', participantId: principal.accountId, online: true, lastSeenAt: null }]);
    const stranger = await h.staff.chatFor(await A().newStaff('NV Lạ', [], ['connect.inbox.view']));
    expect((await presence.forStaff(stranger.tenantId, stranger.viewer, conv)).items).toEqual([]);
    // Người nhận tín hiệu đẩy: chính người phụ trách.
    expect(await presence.recipients(A().id, principal.accountId)).toContain(owner.userId);

    await settings.updatePrivacy(principal, { showOnlineStatus: false });
    expect((await presence.forStaff(mine.tenantId, mine.viewer, conv)).items).toEqual([]);
    expect(await presence.recipients(A().id, principal.accountId)).toEqual([]);
  });

  it('khách: thấy người phụ trách và nhân viên đã nhắn; không thấy hội thoại của khách khác; không có trạng thái của nhân viên lạ', async () => {
    const { owner, principal, conv } = await pair('Khách Xem NV');
    const other = await pair('Khách Khác');
    source.set(A().id, owner.userId, { online: false, lastSeenAt: '2026-12-29T07:00:00.000Z' });
    source.set(A().id, other.owner.userId, { online: true, lastSeenAt: null });
    const viewer = customerViewer(principal);
    expect((await presence.forCustomer(A().id, viewer, [conv, other.conv])).items).toEqual([
      { conversationId: conv, participantType: 'staff', participantId: owner.userId, online: false, lastSeenAt: '2026-12-29T07:00:00.000Z' },
    ]);
    // Nhân viên thứ hai nhắn trong hội thoại: khách thấy thêm người đó.
    const helper = await A().newStaff('NV Hỗ Trợ', [], ['connect.inbox.view', 'connect.customer.view_all', 'connect.customer.message']);
    const sv = await h.staff.chatFor(helper);
    await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Em hỗ trợ ạ' });
    source.set(A().id, helper.userId, { online: true, lastSeenAt: null });
    expect((await presence.forCustomer(A().id, viewer, conv)).items.map((item) => item.participantId).sort()).toEqual([owner.userId, helper.userId].sort());
  });

  it('quản trị A: thấy nhân viên đang là khách của B, lần cuối dùng; thu hồi thì cầu nối của người đó ngừng, phiên ở B bị thu hồi; người không phải quản trị 403', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const links = new ConnectErpLinks(h.platformPool);
    const access = { authorizedPrincipal: async () => { throw new Error('không dùng'); }, requireCsrf: () => undefined };
    const bridge = new ConnectPartnerBridge(access as never, h.limits, links, h.platform, h.auth, h.accounts, h.accountStore, h.databases, h.otp, h.customers);
    const admin = new ConnectErpLinksAdmin(h.platformPool, h.databases, bridge, (identityId, action, detail) => h.platform.audit(identityId, action, detail));
    const employee = await a.newStaff('Trần Bình', [], []);
    const staff: PartnerStaff = { tenantId: a.id, tenantSlug: a.slug, userId: employee.userId, displayName: 'Trần Bình' };
    const invite = await h.staff.createInvitation(b.staff.manager, { shared: true, expiresInHours: 24 }, b.slug);
    await bridge.join(staff, { tenantCode: b.slug, invitationCode: invite.code, via: 'link' }, CTX(freshIp()));
    const principal = await bridge.principalFor(staff, b.slug, CTX(freshIp()));

    const adminPrincipal = { tenantId: a.id, tenantSlug: a.slug, userId: a.staff.manager.userId, roles: [] as string[], permissions: ['tenant.manage'] };
    const listed = (await admin.list(adminPrincipal)).links.find((link) => link.userId === employee.userId);
    expect(listed).toMatchObject({ userName: 'Trần Bình', userActive: true, companies: [{ tenantCode: b.slug, tenantName: b.name }] });
    expect(listed?.companies[0].lastUsedAt).toBeTruthy();
    // Quản trị của B không thấy liên kết của nhân viên A.
    expect((await admin.list({ ...adminPrincipal, tenantId: b.id, tenantSlug: b.slug })).links.find((link) => link.userId === employee.userId)).toBeUndefined();
    await rejects(admin.list({ ...adminPrincipal, permissions: ['connect.inbox.view'] }), 403);
    await rejects(admin.revoke({ ...adminPrincipal, tenantId: b.id, tenantSlug: b.slug }, employee.userId), 404);

    expect((await admin.revoke(adminPrincipal, employee.userId)).revokedSessions).toBe(1);
    expect(await links.activeByUser(a.id, employee.userId)).toBeNull();
    const session = (await b.pool.query<{ revoked_at: Date | null }>(`SELECT revoked_at FROM connect_schema.customer_sessions WHERE id = $1`, [principal.sessionId])).rows[0];
    expect(session.revoked_at).not.toBeNull();
    await rejects(bridge.principalFor(staff, b.slug, CTX(freshIp())), 404);
    expect((await admin.list(adminPrincipal)).links.find((link) => link.userId === employee.userId)).toBeUndefined();
    await rejects(admin.revoke(adminPrincipal, employee.userId), 404);
    const audit = (await h.platformPool.query<{ detail: { byUserId?: string } }>(`SELECT detail FROM connect_platform_schema.identity_audit WHERE action = 'identity.erp-unlink.admin' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    expect(audit?.detail.byUserId).toBe(a.staff.manager.userId);
  });
});
