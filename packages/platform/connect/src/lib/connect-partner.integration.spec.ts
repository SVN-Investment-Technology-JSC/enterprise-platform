import { CONNECT_ACCOUNT_ERRORS, CONNECT_PARTNER_ERRORS } from '@enterprise-platform/contracts-connect';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectErpLinks } from './connect-erp-links.js';
import { ConnectInviteGroups } from './connect-invite-groups.service.js';
import { ConnectPartnerGroupInvites, PARTNER_GROUP_INVITE_AUDIT } from './connect-partner-invite.service.js';
import { ConnectPartnerBridge, type PartnerStaff } from './connect-partner.service.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, code?: string) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; getResponse?: () => unknown }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (code) expect((error?.getResponse?.() as { code?: string })?.code).toBe(code);
}

/**
 * Nhân viên ERP của công ty A làm khách của công ty B bằng chính tài khoản ERP (cầu nối `partner/*`, platform 0043), trên DB thật: liên kết + danh tính không số,
 * vào B theo đúng loại lời mời, phiên khách thật ở B, cách ly (IDOR 404, chưa liên kết 404, công ty mình bị loại, khoá 403, thu hồi 404).
 */
integration('ERP Connect: tài khoản ERP làm khách của doanh nghiệp khác (PostgreSQL tạm)', () => {
  let h: Harness;
  let links: ConnectErpLinks;
  let bridge: ConnectPartnerBridge;
  let ipSeq = 0;
  const freshIp = () => `198.51.120.${(++ipSeq % 250) + 1}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();

  beforeAll(async () => {
    h = await buildHarness({ legacyGuestEntry: false });
    links = new ConnectErpLinks(h.platformPool);
    // Phần xác thực nhân viên (JWT) không thuộc phạm vi bài này: các bài gọi thẳng dịch vụ bằng nhân viên đã dựng.
    const access = { authorizedPrincipal: async () => { throw new Error('không dùng'); }, requireCsrf: () => undefined };
    bridge = new ConnectPartnerBridge(access as never, h.limits, links, h.platform, h.auth, h.accounts, h.accountStore, h.databases, h.otp, h.customers);
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(() => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    resetRates();
  });

  const partnerStaff = async (t: TestTenant, label: string): Promise<PartnerStaff> => {
    const s = await t.newStaff(label, [], []);
    return { tenantId: s.tenantId, tenantSlug: t.slug, userId: s.userId, displayName: label };
  };
  const owner = (t: TestTenant, label: string): Promise<StaffPrincipal> => t.newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.inbox.manage', 'connect.moderate', 'connect.group.manage']);
  const sharedLink = async (t: TestTenant) => h.staff.createInvitation(t.staff.manager, { shared: true, expiresInHours: 24 }, t.slug);

  it('nhận link chung của B bằng tài khoản ERP: danh tính không số + liên kết, khách mới ở B (đã xác minh, tên ERP), chat hai chiều ngay', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const tho = await partnerStaff(a, 'Hồ Thọ');
    const joined = await bridge.join(tho, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code, via: 'qr' }, CTX(freshIp()));
    expect(joined).toMatchObject({ tenantCode: b.slug, tenantName: b.name, pending: false, created: true });
    expect(joined.conversationId).toBeTruthy();
    const link = await links.activeByUser(a.id, tho.userId);
    const identity = (await h.platformPool.query<{ phone_e164: string | null; display_name: string; password_hash: string | null }>(`SELECT phone_e164, display_name, password_hash FROM connect_platform_schema.connect_identities WHERE id = $1`, [link?.identity_id])).rows[0];
    expect(identity).toEqual({ phone_e164: null, display_name: 'Hồ Thọ', password_hash: null });
    const account = (await b.pool.query<{ identity_id: string; display_name: string; verification: string }>(`SELECT identity_id, display_name, verification FROM connect_schema.customer_accounts WHERE id = $1`, [joined.customerId])).rows[0];
    expect(account).toEqual({ identity_id: link?.identity_id, display_name: 'Hồ Thọ', verification: 'verified' });
    // Khách gửi qua phiên của cầu nối; nhân viên B thấy tin như mọi khách (chỉ tên, không nhãn riêng).
    const principal = await bridge.principalFor(tho, b.slug, CTX(freshIp()));
    expect(principal).toMatchObject({ tenantId: b.id, accountId: joined.customerId });
    await h.customers.chat.send(b.id, customerViewer(principal), joined.conversationId as string, { body: 'Chào bên B' });
    const inbox = await h.staff.conversations(b.staff.manager, {});
    expect(inbox.find((c) => c.id === joined.conversationId)?.customer).toMatchObject({ displayName: 'Hồ Thọ', phone: '' });
    // Phiên ở B là phiên khách thật (nguồn erp), một phiên dùng lại cho mọi request.
    const sessions = await b.pool.query<{ id: string; source: string | null }>(`SELECT id, to_jsonb(s)->>'source' AS source FROM connect_schema.customer_sessions s WHERE account_id = $1 AND revoked_at IS NULL`, [joined.customerId]);
    expect(sessions.rows).toHaveLength(1);
    expect(sessions.rows[0].id).toBe(principal.sessionId);
    // Danh sách doanh nghiệp mình là khách: chỉ B (không gồm A), số chưa đọc của chính mình.
    expect((await bridge.tenants(tho)).map((t) => t.tenantCode)).toEqual([b.slug]);
    expect((await bridge.conversations(tho, CTX(freshIp()))).items.map((c) => c.id)).toContain(joined.conversationId);
    expect(await bridge.rooms(a.id, tho.userId)).toEqual([{ tenantId: b.id, tenantCode: b.slug, customerId: joined.customerId }]);
  });

  it('IDOR: hội thoại của B mà mình không thuộc → 404; doanh nghiệp chưa liên kết → 404; công ty của chính mình bị loại', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const lan = await partnerStaff(a, 'Lê Lan');
    await bridge.join(lan, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    const principal = await bridge.principalFor(lan, b.slug, CTX(freshIp()));
    const other = await h.staff.createCustomer(await owner(b, 'Sale B'), { displayName: 'Khách khác của B' }, b.slug);
    await rejects(h.customers.chat.page(b.id, customerViewer(principal), other.conversationId, {}), 404);
    await rejects(h.customers.chat.send(b.id, customerViewer(principal), other.conversationId, { body: 'chen ngang' }), 404);
    // Người A khác (chưa nhận lời mời nào) không vào được B.
    await rejects(bridge.principalFor(await partnerStaff(a, 'Chưa Liên Kết'), b.slug, CTX(freshIp())), 404);
    // Công ty của chính mình không bao giờ là "đối tác".
    await rejects(bridge.principalFor(lan, a.slug, CTX(freshIp())), 404);
    await rejects(bridge.join(lan, { tenantCode: a.slug, invitationCode: (await sharedLink(a)).code }, CTX(freshIp())), 409, CONNECT_PARTNER_ERRORS.ownCompany);
  });

  it('link cá nhân nhân viên B tạo sẵn: người A nhận đúng khách đó (cùng hội thoại có tin viết sẵn), không tạo trùng', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const sale = await owner(b, 'Sale Tạo Sẵn');
    const made = await h.staff.createCustomer(sale, { displayName: 'Anh Minh (Cty A)', firstMessage: 'Chào anh Minh' }, b.slug);
    const minh = await partnerStaff(a, 'Trần Minh');
    const joined = await bridge.join(minh, { tenantCode: b.slug, invitationCode: made.code }, CTX(freshIp()));
    expect(joined.customerId).toBe(made.customer.id);
    expect(joined.conversationId).toBe(made.conversationId);
    const page = await h.customers.chat.page(b.id, customerViewer(await bridge.principalFor(minh, b.slug, CTX(freshIp()))), made.conversationId, {});
    expect(page.messages.some((m) => m.body === 'Chào anh Minh')).toBe(true);
  });

  it('tên khách là người dùng ERP: mọi người ở B thấy họ tên thật trên ERP; tên nhân viên gõ lúc tạo sẵn thành tên gợi nhớ riêng của chính người đó (như Zalo)', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const hoang = await owner(b, 'Hà Nguyên Hoàng');
    const khac = await owner(b, 'Trần Quốc Khánh');
    const made = await h.staff.createCustomer(hoang, { displayName: 'Trinh D6' }, b.slug);
    const trinh = await partnerStaff(a, 'Phan Huỳnh Uyên Trinh');
    const joined = await bridge.join(trinh, { tenantCode: b.slug, invitationCode: made.code }, CTX(freshIp()));
    expect(joined.customerId).toBe(made.customer.id);
    const account = (await b.pool.query<{ display_name: string }>(`SELECT display_name FROM connect_schema.customer_accounts WHERE id = $1`, [made.customer.id])).rows[0];
    expect(account.display_name).toBe('Phan Huỳnh Uyên Trinh');
    const link = await links.activeByUser(a.id, trinh.userId);
    expect((await h.platformPool.query<{ display_name: string }>(`SELECT display_name FROM connect_platform_schema.connect_identities WHERE id = $1`, [link?.identity_id])).rows[0].display_name).toBe('Phan Huỳnh Uyên Trinh');

    // Người tạo sẵn (anh Hoàng) giữ tên mình đặt làm tên gợi nhớ, ở mọi chỗ; người khác thấy tên thật.
    const viewOf = async (p: StaffPrincipal) => {
      const { tenantId, viewer, chat } = await h.staff.chatFor(p);
      return (await chat.conversationViews(tenantId, viewer, [made.conversationId]))[0];
    };
    const mine = await viewOf(hoang);
    expect(mine.alias).toBe('Trinh D6');
    expect(mine.people.find((x) => x.id === made.customer.id)?.displayName).toBe('Trinh D6');
    const other = await viewOf(khac);
    expect(other.alias).toBeNull();
    expect(other.title).toBe('Phan Huỳnh Uyên Trinh');
    expect(other.people.find((x) => x.id === made.customer.id)?.displayName).toBe('Phan Huỳnh Uyên Trinh');

    // Trong nhóm: anh Hoàng thấy tên gợi nhớ ở danh sách tên thành viên và ở hàng chờ duyệt; người khác thấy tên thật.
    const group = await h.staff.createGroup(hoang, { title: 'Triển khai ERP', staffUserIds: [khac.userId] });
    await b.pool.query(`INSERT INTO connect_schema.group_join_requests (conversation_id, customer_id, requested_at) VALUES ($1, $2, now())`, [group.id, made.customer.id]);
    const infoOf = async (p: StaffPrincipal) => {
      const { tenantId, viewer, chat } = await h.staff.chatFor(p);
      return chat.groups.info(tenantId, viewer, group.id);
    };
    expect((await infoOf(hoang)).joinRequests.map((r) => r.name)).toEqual(['Trinh D6']);
    expect((await infoOf(khac)).joinRequests.map((r) => r.name)).toEqual(['Phan Huỳnh Uyên Trinh']);

    // Tên gợi nhớ người đó tự đặt sau này không bị ghi đè; đổi tên ở ERP thì mọi người thấy tên mới.
    const { tenantId, viewer, chat } = await h.staff.chatFor(hoang);
    await chat.updatePrefs(tenantId, viewer, made.conversationId, { alias: 'Trinh kế toán POSO' });
    await bridge.principalFor({ ...trinh, displayName: 'Phan Huỳnh Uyên Trinh (KT)' }, b.slug, CTX(freshIp()));
    expect((await viewOf(hoang)).alias).toBe('Trinh kế toán POSO');
    expect((await viewOf(khac)).title).toBe('Phan Huỳnh Uyên Trinh (KT)');
  });

  it('B khoá khách → 403 company_blocked; mở khoá thì vào lại (phiên mới); thu hồi liên kết → 404 và phiên ở B bị thu hồi', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const hoa = await partnerStaff(a, 'Ngô Hoa');
    const joined = await bridge.join(hoa, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    const mod = await owner(b, 'Kiểm Duyệt B');
    await h.staff.setCustomerStatus(mod, joined.customerId, 'blocked', 'Vi phạm quy định thử');
    await rejects(bridge.principalFor(hoa, b.slug, CTX(freshIp())), 403, CONNECT_ACCOUNT_ERRORS.companyBlocked);
    await h.staff.setCustomerStatus(mod, joined.customerId, 'active', 'Mở lại sau khi xác minh');
    const reopened = await bridge.principalFor(hoa, b.slug, CTX(freshIp()));
    expect(reopened.accountId).toBe(joined.customerId);
    expect(await bridge.revokeLink(a.id, hoa.userId, a.slug)).toBe(1);
    await rejects(bridge.principalFor(hoa, b.slug, CTX(freshIp())), 404);
    expect((await b.pool.query(`SELECT 1 FROM connect_schema.customer_sessions WHERE id = $1 AND revoked_at IS NULL`, [reopened.sessionId])).rowCount).toBe(0);
  });

  it('link nhóm bật duyệt → chờ duyệt (đã có 1-1 với B); trưởng nhóm duyệt thì vào nhóm', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const manager = b.staff.manager;
    const group = await h.staff.createGroup(manager, { title: 'Dự án kho' });
    const invite = await h.staff.createInvitation(manager, { kind: 'group', groupConversationId: group.id, expiresInHours: 24 }, b.slug);
    await b.pool.query(`UPDATE connect_schema.conversations SET group_settings = group_settings || '{"joinApproval": true}'::jsonb WHERE id = $1`, [group.id]);
    const khoa = await partnerStaff(a, 'Phan Khoa');
    const joined = await bridge.join(khoa, { tenantCode: b.slug, invitationCode: invite.code }, CTX(freshIp()));
    expect(joined).toMatchObject({ conversationId: null, pending: true, pendingKind: 'group' });
    expect(joined.directConversationId).toBeTruthy();
  });

  it('feature.connect của B tắt → 404 ở mọi đường; của A tắt thì rooms rỗng', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const vy = await partnerStaff(a, 'Đỗ Vy');
    await bridge.join(vy, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    h.limits.features.set(`${b.id}:feature.connect`, false);
    await rejects(bridge.principalFor(vy, b.slug, CTX(freshIp())), 404);
    h.limits.features.set(`${b.id}:feature.connect`, true);
    h.limits.features.set(`${a.id}:feature.connect`, false);
    expect(await bridge.rooms(a.id, vy.userId)).toEqual([]);
  });
  it('mời đồng nghiệp ERP vào nhóm của B: chỉ khi được mời, danh bạ công ty mình + trạng thái, link nhóm + chuông ở ERP A, người được mời nhận → chờ duyệt', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const invites = new ConnectPartnerGroupInvites(bridge, new ConnectInviteGroups(h.databases, h.chat, h.rates), h.databases, h.platform, h.platformPool);
    const tho = await partnerStaff(a, 'Hồ Thọ Mời');
    const lan = await partnerStaff(a, 'Lê Lan Được Mời');
    const ngoai = await partnerStaff(a, 'Người Ngoài Nhóm');
    const tho0 = await bridge.join(tho, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    await bridge.join(ngoai, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    const group = await h.staff.createGroup(b.staff.manager, { title: 'Dự án kho Bình Dương', customerIds: [tho0.customerId] });

    // Thành viên thường, nhóm chưa cho thành viên mời: không mời được, không lộ danh bạ.
    const closed = await invites.options(tho, b.slug, group.id, CTX(freshIp()));
    expect(closed).toMatchObject({ canInvite: false, colleagues: [], groupTitle: 'Dự án kho Bình Dương', tenantName: b.name });
    await rejects(invites.invite(tho, { tenantCode: b.slug, conversationId: group.id, userIds: [lan.userId] }, CTX(freshIp())), 403);
    // Người A là khách của B nhưng không ở trong nhóm: 404 như mọi nhóm mình không tham gia.
    await rejects(invites.options(ngoai, b.slug, group.id, CTX(freshIp())), 404);

    await b.pool.query(`UPDATE connect_schema.conversations SET group_settings = group_settings || '{"membersInvite": true}'::jsonb WHERE id = $1`, [group.id]);
    const open = await invites.options(tho, b.slug, group.id, CTX(freshIp()));
    expect(open).toMatchObject({ canInvite: true, requireApproval: true });
    expect(open.colleagues.find((c) => c.userId === lan.userId)).toMatchObject({ displayName: 'Lê Lan Được Mời', status: 'available' });
    expect(open.colleagues.find((c) => c.userId === tho.userId)).toBeUndefined();

    const ghost = '99999999-9999-4999-8999-999999999999';
    const sent = await invites.invite(tho, { tenantCode: b.slug, conversationId: group.id, userIds: [lan.userId, ghost, tho.userId] }, CTX(freshIp()));
    expect(sent).toMatchObject({ invited: 1, skipped: 1, requireApproval: true });
    expect(sent.expiresAt).toBeTruthy();

    // Chuông ở ERP A cho đúng người được mời, mở trang nhận lời mời của link nhóm vừa tạo.
    const outbox = await a.pool.query<{ payload: { payload: { kind: string; recipientUserIds: string[]; deepLink: string; actorUserId: string } } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'connect.staff.notice' ORDER BY occurred_at DESC LIMIT 1`,
    );
    const notice = outbox.rows[0].payload.payload;
    expect(notice).toMatchObject({ kind: 'partner_group_invite', recipientUserIds: [lan.userId], actorUserId: tho.userId });
    const match = new RegExp(`^/connect/nhan-loi-moi#${b.slug}/nhom/([A-Za-z0-9_-]+)$`).exec(notice.deepLink);
    expect(match).not.toBeNull();
    const audit = await b.pool.query(`SELECT detail FROM connect_schema.audit_logs WHERE action = $1 AND target_id = $2`, [PARTNER_GROUP_INVITE_AUDIT, group.id]);
    expect(audit.rows[0].detail).toMatchObject({ partnerTenantId: a.id, userIds: [lan.userId] });
    expect((await invites.options(tho, b.slug, group.id, CTX(freshIp()))).colleagues.find((c) => c.userId === lan.userId)?.status).toBe('invited');

    // Người được mời tự nhận bằng tài khoản ERP: link của thành viên thường luôn phải chờ trưởng/phó duyệt.
    const joined = await bridge.join(lan, { tenantCode: b.slug, invitationCode: (match as RegExpExecArray)[1] }, CTX(freshIp()));
    expect(joined).toMatchObject({ pending: true, pendingKind: 'group', conversationId: null });
    expect((await invites.options(tho, b.slug, group.id, CTX(freshIp()))).colleagues.find((c) => c.userId === lan.userId)?.status).toBe('pending');
    // Mời lại người đang chờ duyệt: bỏ qua, không tạo link mới.
    expect(await invites.invite(tho, { tenantCode: b.slug, conversationId: group.id, userIds: [lan.userId] }, CTX(freshIp()))).toMatchObject({ invited: 0, skipped: 1 });
  });
});
