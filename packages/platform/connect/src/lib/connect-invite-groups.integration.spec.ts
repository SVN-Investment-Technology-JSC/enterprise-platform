import { randomUUID } from 'node:crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectGroupEvents } from './connect-group-events.js';
import { eventStartsAt } from './connect-group-events-logic.js';
import { sweepConnectGroupEventReminders } from './connect-group-events-sweep.js';
import { ConnectInviteGroups, type ColleagueDecider } from './connect-invite-groups.service.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

/** Ngày `YYYY-MM-DD` (giờ Việt Nam) cách hôm nay `days` ngày. */
const vnDate = (days: number) => new Date(Date.now() + 7 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

integration('ERP Connect W3: mời đồng nghiệp, nhóm do khách tạo, cây người mời, sự kiện (PostgreSQL tạm)', () => {
  let h: Harness;
  let groups: ConnectInviteGroups;
  let events: ConnectGroupEvents;
  let ipSeq = 0;
  const freshIp = () => `198.51.103.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    h = await buildHarness();
    groups = new ConnectInviteGroups(h.databases, h.chat, h.rates);
    events = new ConnectGroupEvents(h.databases, h.chat, (tenantId) => groups.settings(tenantId));
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  const sales = (label: string) => A().newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage']);

  function principalOf(issued: { accessToken: string }, name: string): { id: string; principal: CustomerPrincipal; viewer: ReturnType<typeof customerViewer> } {
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    return { id: principal.accountId, principal, viewer: customerViewer(principal) };
  }

  /** Khách do nhân viên `owner` tạo và đã vào (có hội thoại 1-1 với `owner`). */
  async function customer(owner: StaffPrincipal, name: string) {
    const made = await h.staff.createCustomer(owner, { displayName: name }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    return { ...principalOf(issued, name), directId: made.conversationId };
  }

  async function join(code: string, name: string, via: 'link' | 'qr' | 'code' = 'link') {
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: code, displayName: name, via }, CTX(freshIp()));
    return { ...principalOf(issued, name), joinedConversationId: issued.response.joinedConversationId };
  }

  const anyStaff = (p: StaffPrincipal): ColleagueDecider & { type: 'staff' } => ({ type: 'staff', id: p.userId, name: p.displayName, mayDecide: async () => true });
  const outbox = async (type: string) => (await A().pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at`, [type])).rows.map((r) => r.payload.payload);

  /** Khách "Nguyễn Hùng" của công ty CRM `crm`, có quyền xem đơn. */
  async function hung(owner: StaffPrincipal, crm = randomUUID()) {
    const c = await customer(owner, 'Nguyễn Hùng');
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET crm_customer_id = $2, portal_permissions = ARRAY['chat', 'orders.view']::text[] WHERE id = $1`, [c.id, crm]);
    return { ...c, crm };
  }

  it('mời đồng nghiệp: chỉ cấp quyền mình có; duyệt trước khi vào; người được mời thừa hưởng công ty CRM và người phụ trách; nhân viên thấy ai mời ai', async () => {
    const owner = await sales('Sales Lan');
    const c1 = await hung(owner);
    await rejects(groups.createColleagueInvite(A().id, A().slug, c1.id, { permissions: ['documents.approve'] }), 403);
    const options = await groups.colleagueInviteOptions(A().id, c1.id);
    expect(options).toMatchObject({ allowed: true, myPermissions: ['chat', 'orders.view'], defaultHours: 24, approvalDefault: true });
    const invite = await groups.createColleagueInvite(A().id, A().slug, c1.id, { permissions: ['orders.view'], requireApproval: true, expiresInHours: 24 });
    expect(invite.path.startsWith(`/${A().slug}/moi/`)).toBe(true);
    expect(invite.invite).toMatchObject({ permissions: ['chat', 'orders.view'], requireApproval: true, state: 'active' });

    const portal = await h.auth.portal(A().slug, invite.code);
    expect(portal.invitation).toMatchObject({ kind: 'colleague', inviterName: 'Nguyễn Hùng', inviterKind: 'customer', requireApproval: true });

    // Vào bằng QR: tài khoản chờ duyệt, CHƯA có hội thoại nào, chưa được tạo nhóm/mời người.
    const nam = await join(invite.code, 'Hoàng Nam', 'qr');
    expect(nam.joinedConversationId).toBeNull();
    expect((await h.customers.list(nam.principal)).items).toEqual([]);
    expect(await groups.myColleagueStatus(A().id, nam.id)).toMatchObject({ pending: true, inviterName: 'Nguyễn Hùng' });
    await rejects(groups.createCustomerGroup(A().id, nam.viewer, { title: 'Nhóm thử' }), 403);
    await rejects(groups.createColleagueInvite(A().id, A().slug, nam.id, {}), 403);

    const requests = await groups.colleagueRequestsOf(A().id, c1.id);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ displayName: 'Hoàng Nam', via: 'qr', status: 'pending', invitedBy: { kind: 'customer', id: c1.id, name: 'Nguyễn Hùng' } });
    expect(JSON.stringify(requests)).not.toContain(owner.userId);

    // Người khác (không phải người mời) không duyệt được.
    const other = await customer(owner, 'Khách Khác');
    await rejects(groups.decideColleague(A().id, { type: 'customer', id: other.id, name: 'Khách Khác' }, requests[0].id, true), 404);

    await groups.decideColleague(A().id, { type: 'customer', id: c1.id, name: 'Nguyễn Hùng' }, requests[0].id, true);
    await rejects(groups.decideColleague(A().id, { type: 'customer', id: c1.id, name: 'Nguyễn Hùng' }, requests[0].id, true), 409);
    const account = (await A().pool.query<{ crm_customer_id: string; portal_permissions: string[] }>(`SELECT crm_customer_id, portal_permissions FROM connect_schema.customer_accounts WHERE id = $1`, [nam.id])).rows[0];
    expect(account).toEqual({ crm_customer_id: c1.crm, portal_permissions: ['chat', 'orders.view'] });
    const direct = (await A().pool.query<{ assigned_user_id: string }>(`SELECT assigned_user_id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1 AND peer_staff_id IS NULL`, [nam.id])).rows[0];
    expect(direct.assigned_user_id).toBe(owner.userId);
    expect((await outbox('connect.customer.registered')).some((p) => p.customerId === nam.id && p.assigneeUserId === owner.userId)).toBe(true);
    expect((await groups.colleagues(A().id, c1.id)).items.map((c) => [c.displayName, c.relation])).toEqual([['Hoàng Nam', 'same_company']]);

    const trace = await groups.customerInviteTrace(A().id, nam.id, anyStaff(owner));
    expect(trace).toMatchObject({ invitedBy: { kind: 'customer', id: c1.id, name: 'Nguyễn Hùng' }, via: 'qr' });
    expect((await groups.customerInviteTrace(A().id, c1.id, anyStaff(owner))).invited.map((i) => i.displayName)).toEqual(['Hoàng Nam']);
  });

  it('từ chối đồng nghiệp: tài khoản rời doanh nghiệp, mọi phiên bị thu hồi; nhân viên phụ trách người mời cũng duyệt được', async () => {
    const owner = await sales('Sales Mai');
    const c1 = await hung(owner);
    const invite = await groups.createColleagueInvite(A().id, A().slug, c1.id, { requireApproval: true });
    const spam = await join(invite.code, 'Spam');
    const bob = await join(invite.code, 'Bob');
    const [first, second] = (await groups.staffColleagueRequests(A().id, { customerId: c1.id, mayDecide: anyStaff(owner) })).sort((a, b) => a.displayName.localeCompare(b.displayName));
    expect(first).toMatchObject({ displayName: 'Bob', ownerUserId: owner.userId });
    await groups.decideColleague(A().id, anyStaff(owner), second.id, false);
    expect((await A().pool.query(`SELECT status FROM connect_schema.customer_accounts WHERE id = $1`, [spam.id])).rows[0].status).toBe('left');
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_sessions WHERE account_id = $1 AND revoked_at IS NULL`, [spam.id])).rows[0].n).toBe(0);
    await groups.decideColleague(A().id, anyStaff(owner), first.id, true);
    expect((await h.customers.list(bob.principal)).items).toHaveLength(1);
  });

  it('khách tạo nhóm: chỉ nhân viên đang trao đổi cùng và đồng nghiệp; khách là trưởng nhóm; nhân viên được báo; gắn đơn chỉ đơn của công ty mình; công ty tắt được', async () => {
    const owner = await sales('Sales Tuấn');
    const stranger = await sales('Nhân viên lạ');
    const c1 = await hung(owner);
    const o = await h.staff.chatFor(owner);
    await o.chat.send(o.tenantId, o.viewer, c1.directId, { body: 'Chào anh Hùng' });
    const invite = await groups.createColleagueInvite(A().id, A().slug, c1.id, { requireApproval: false });
    const nam = await join(invite.code, 'Hoàng Nam');
    const outsider = await customer(owner, 'Khách ngoài công ty');

    const options = await groups.customerGroupOptions(A().id, c1.id);
    expect(options.staff.map((s) => s.id)).toEqual([owner.userId]);
    expect(options.colleagues.map((c) => c.id)).toEqual([nam.id]);

    await rejects(groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm', staffIds: [stranger.userId] }), 400);
    await rejects(groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm', colleagueIds: [outsider.id] }), 400);
    await rejects(groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm', crmOrderId: randomUUID() }), 400);

    const group = await groups.createCustomerGroup(A().id, c1.viewer, { title: 'Dự án kho Bình Dương', staffIds: [owner.userId], colleagueIds: [nam.id], hideHistoryForNew: true });
    const info = await h.customers.chat.groups.info(A().id, c1.viewer, group.id);
    expect(info.members.find((m) => m.userId === c1.id)?.role).toBe('owner');
    expect(info.members).toHaveLength(3);
    const notices = (await outbox('connect.staff.notice')).filter((p) => p.conversationId === group.id);
    expect(notices).toEqual([expect.objectContaining({ kind: 'group_created', recipientUserIds: [owner.userId] })]);
    expect((await outbox('connect.notice')).some((p) => p.conversationId === group.id && (p.customerRecipientIds as string[]).includes(nam.id))).toBe(true);
    expect(await groups.groupMeta(A().id, c1.viewer, group.id)).toMatchObject({ hideHistoryForNew: true, founder: { kind: 'customer', id: c1.id }, canManage: true, canInvite: true });

    const manager = A().staff.manager;
    await groups.updateSettings(A().id, manager.userId, { customerCreateGroups: false });
    await rejects(groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm 2' }), 403);
    await groups.updateSettings(A().id, manager.userId, { customerCreateGroups: true });
  });

  it('đợt 3: khách tạo nhóm thấy người phụ trách (tắt được) và danh bạ hiển thị cho khách; "Thêm người" báo người phụ trách, không có thì Hộp thư chung; nhân viên ngoài danh bạ vẫn ẩn', async () => {
    const owner = await sales('Phụ Trách Im Lặng');
    const listed = await sales('Kế Toán Công Nợ');
    const hidden = await sales('Nhân Viên Ẩn');
    // Chỉ có trong danh bạ, không cùng nhóm nào với khách: tắt danh bạ thì lại ẩn.
    const dirOnly = await sales('Thủ Kho Danh Bạ');
    const c1 = await hung(owner);
    const manager = A().staff.manager;
    // Người phụ trách chưa nhắn câu nào: trước đây khách không thấy; giờ hiện theo cài đặt (mặc định bật).
    let options = await groups.customerGroupOptions(A().id, c1.id);
    expect(options.staff).toEqual([]);
    expect(options.owner).toMatchObject({ id: owner.userId, displayName: 'Phụ Trách Im Lặng' });
    expect(options.canAskOwner).toBe(true);
    expect(options.directory).toEqual([]);
    await groups.updateSettings(A().id, manager.userId, { customerDirectory: { unitIds: [], userIds: [listed.userId, dirOnly.userId] } });
    options = await groups.customerGroupOptions(A().id, c1.id);
    expect(options.directory?.map((p) => p.id).sort()).toEqual([listed.userId, dirOnly.userId].sort());
    await rejects(groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm', staffIds: [hidden.userId] }), 400);
    const group = await groups.createCustomerGroup(A().id, c1.viewer, { title: 'Công nợ quý 4', staffIds: [listed.userId], askOwner: true });
    const info = await h.customers.chat.groups.info(A().id, c1.viewer, group.id);
    expect(info.members.map((m) => m.userId).sort()).toEqual([c1.id, owner.userId, listed.userId].sort());
    const notices = (await outbox('connect.staff.notice')).filter((n) => n.conversationId === group.id);
    expect(notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'group_created', recipientUserIds: [listed.userId] }),
      expect.objectContaining({ kind: 'add_people_request', recipientUserIds: [owner.userId], title: 'Khách nhờ thêm người', deepLink: `/connect/${group.id}` }),
    ]));
    // Công ty tắt "hiện người phụ trách": người phụ trách ẩn; "Thêm người" vẫn có, yêu cầu tới Hộp thư chung (người đầu tiên bấm "Nhận" vào nhóm).
    await groups.updateSettings(A().id, manager.userId, { customerSeesOwner: false, customerDirectory: { unitIds: [], userIds: [] } });
    options = await groups.customerGroupOptions(A().id, c1.id);
    expect(options.owner).toBeNull();
    expect(options).toMatchObject({ canAskOwner: true, askVia: 'inbox' });
    const asked = await groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm 3', askOwner: true });
    const askedInfo = await h.customers.chat.groups.info(A().id, c1.viewer, asked.id);
    // Người phụ trách bị ẩn không bị thêm vào nhóm.
    expect(askedInfo.members.map((m) => m.userId)).toEqual([c1.id]);
    expect((await outbox('connect.staff.notice')).filter((n) => n.conversationId === asked.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'add_people_request', recipientUserIds: [], recipientPermissions: ['connect.inbox.shared'], deepLink: `/connect/${asked.id}` }),
    ]));
    // Nhân viên không có Hộp thư chung: nhóm như không tồn tại (404), không "Nhận" được.
    await rejects(h.staff.conversation(owner, asked.id), 404);
    await rejects(h.staff.takeAddPeopleRequest(owner, asked.id), 403);
    // Người có Hộp thư chung: 403 kèm mã để giao diện hiện "Nhận"; nhận xong là thành viên; người sau thì yêu cầu đã hết.
    const inbox = await A().newStaff('Trực Hộp Thư', [], ['connect.inbox.view', 'connect.inbox.shared']);
    const inbox2 = await A().newStaff('Trực Hộp Thư 2', [], ['connect.inbox.view', 'connect.inbox.shared']);
    const denied = await h.staff.conversation(inbox, asked.id).then(() => null, (e: { getStatus?: () => number; getResponse?: () => unknown }) => e);
    expect(denied?.getStatus?.()).toBe(403);
    expect(denied?.getResponse?.()).toMatchObject({ code: 'group_add_request' });
    const taken = await h.staff.takeAddPeopleRequest(inbox, asked.id);
    expect(taken.id).toBe(asked.id);
    expect((await h.customers.chat.groups.info(A().id, c1.viewer, asked.id)).members.map((m) => m.userId).sort()).toEqual([c1.id, inbox.userId].sort());
    expect((await h.staff.conversation(inbox, asked.id)).id).toBe(asked.id);
    await rejects(h.staff.takeAddPeopleRequest(inbox2, asked.id), 404);
    await rejects(h.staff.conversation(inbox2, asked.id), 404);
    // Nhận lại lần nữa (đã là thành viên): không lỗi.
    expect((await h.staff.takeAddPeopleRequest(inbox, asked.id)).id).toBe(asked.id);
    await rejects(groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm 4', staffIds: [dirOnly.userId] }), 400);
    // Người đã cùng nhóm với khách là "đang trao đổi cùng": vẫn chọn được dù đã bỏ khỏi danh bạ.
    expect(options.staff.map((p) => p.id)).toContain(listed.userId);
    await groups.updateSettings(A().id, manager.userId, { customerSeesOwner: true });
  });

  it('link nhóm có truy vết, cây người mời, chờ duyệt có người mời, gỡ cả nhánh, báo cáo spam, xem trước lời mời', async () => {
    const owner = await sales('Sales Phúc');
    const c1 = await hung(owner);
    const o = await h.staff.chatFor(owner);
    await o.chat.send(o.tenantId, o.viewer, c1.directId, { body: 'Chào' });
    const group = await groups.createCustomerGroup(A().id, c1.viewer, { title: 'Lớp 12A – K2005', staffIds: [owner.userId] });

    const link1 = await groups.createInviteLink(A().id, A().slug, c1.viewer, group.id, { requireApproval: false, maxUses: 50, expiresInHours: 168 });
    expect(link1.path.startsWith(`/${A().slug}/nhom/`)).toBe(true);
    expect(link1.link).toMatchObject({ createdBy: { kind: 'customer', name: 'Nguyễn Hùng' }, maxUses: 50, requireApproval: false });
    const preview = await groups.invitePreview({ id: A().id, slug: A().slug, name: A().name }, link1.code);
    expect(preview).toMatchObject({ groupTitle: 'Lớp 12A – K2005', memberCount: 2, inviterName: 'Nguyễn Hùng', inviterRoleLabel: 'Quản trị viên nhóm', requireApproval: false });
    await rejects(groups.invitePreview({ id: A().id, slug: A().slug, name: A().name }, 'sai-ma'), 404);

    const lan = await join(link1.code, 'Trần Lan', 'qr');
    expect(lan.joinedConversationId).toBe(group.id);
    await h.customers.chat.groups.setRole(A().id, c1.viewer, group.id, lan.id, 'deputy');
    const link2 = await groups.createInviteLink(A().id, A().slug, lan.viewer, group.id, { requireApproval: false });
    const mai = await join(link2.code, 'Vũ Mai');
    // Thành viên thường chưa được tạo link; nhóm bật membersInvite thì được nhưng luôn phải duyệt.
    await rejects(groups.createInviteLink(A().id, A().slug, mai.viewer, group.id, {}), 403);
    await groups.updateGroupMeta(A().id, c1.viewer, group.id, { membersInvite: true });
    const link3 = await groups.createInviteLink(A().id, A().slug, mai.viewer, group.id, { requireApproval: false });
    expect(link3.link.requireApproval).toBe(true);
    const nam = await join(link3.code, 'Hoàng Nam');
    expect(nam.joinedConversationId).toBeNull();
    const pendingTree = await groups.memberTree(A().id, c1.viewer, group.id);
    expect(pendingTree.pending).toEqual([expect.objectContaining({ customerId: nam.id, invitedBy: expect.objectContaining({ id: mai.id, name: 'Vũ Mai' }) })]);
    expect((await groups.memberTree(A().id, mai.viewer, group.id)).pending).toEqual([]);
    await h.customers.chat.groups.decideJoin(A().id, c1.viewer, group.id, nam.id, true);

    const tree = await groups.memberTree(A().id, c1.viewer, group.id);
    expect(tree.total).toBe(5);
    expect(tree.founder).toMatchObject({ id: c1.id, role: 'owner', founder: true });
    const byInviter = Object.fromEntries(tree.groups.map((g) => [g.inviter.name, g.members.map((m) => `${m.displayName}/${m.via}`)]));
    expect(byInviter).toMatchObject({ 'Nguyễn Hùng': expect.arrayContaining(['Trần Lan/qr']), 'Trần Lan': ['Vũ Mai/link'], 'Vũ Mai': ['Hoàng Nam/link'] });
    expect(tree.groups.flatMap((g) => g.members).find((m) => m.id === lan.id)?.invitedCount).toBe(1);

    const report = await groups.reportMember(A().id, c1.viewer, group.id, nam.id, { reason: 'Gửi quảng cáo' });
    expect(report.inviterChain.map((c) => c.name)).toEqual(['Vũ Mai', 'Trần Lan', 'Nguyễn Hùng']);
    expect((await groups.reportMember(A().id, c1.viewer, group.id, nam.id, {})).reportId).toBe(report.reportId);
    expect((await outbox('connect.staff.notice')).find((p) => p.kind === 'member_report' && p.conversationId === group.id)).toMatchObject({ recipientUserIds: [owner.userId], recipientPermissions: [] });
    expect((await groups.memberReports(A().id, o.viewer, group.id).catch((e: { getStatus(): number }) => e.getStatus()))).toBe(403);

    await rejects(groups.removeMember(A().id, c1.viewer, group.id, { memberType: 'staff', memberId: owner.userId }), 403);
    await rejects(groups.removeMember(A().id, lan.viewer, group.id, { memberType: 'customer', memberId: c1.id }), 409);
    const removed = await groups.removeMember(A().id, c1.viewer, group.id, { memberType: 'customer', memberId: lan.id, includeBranch: true });
    expect(removed.removed.map((r) => r.id).sort()).toEqual([lan.id, mai.id, nam.id].sort());
    expect((await groups.memberTree(A().id, c1.viewer, group.id)).total).toBe(2);
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_invitations WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL`, [[link2.link.id, link3.link.id]])).rows[0].n).toBe(0);
    await rejects(h.customers.chat.page(A().id, nam.viewer, group.id, {}), 404);
  });

  it('sự kiện: đăng thẻ vào chat, RSVP, góp quà, chỉ thành viên; nhắc đúng mốc một lần', async () => {
    const owner = await sales('Sales Vy');
    const c1 = await hung(owner);
    const o = await h.staff.chatFor(owner);
    await o.chat.send(o.tenantId, o.viewer, c1.directId, { body: 'Chào' });
    const group = await groups.createCustomerGroup(A().id, c1.viewer, { title: 'Hội bóng đá thứ 7', staffIds: [owner.userId] });
    const date = vnDate(10);
    const event = await events.create(A().id, c1.viewer, group.id, { type: 'meetup', title: 'Gặp mặt', date, timeLabel: 'Buổi sáng – 08:30', place: 'Sân 5', reminderMinutes: [1440], rsvpEnabled: true, contributionEnabled: true });
    expect(event).toMatchObject({ icon: 'handshake', reminderLabel: 'trước 1 ngày', canEdit: true, rsvp: { yes: 0, maybe: 0, no: 0, mine: null } });
    const page = await h.customers.chat.page(A().id, c1.viewer, group.id, {});
    expect(page.messages.find((m) => m.kind === 'system' && (m.systemEvent as { type?: string } | null)?.type === 'group.event')?.systemEvent).toMatchObject({ eventId: event.id });

    const staffSide = await events.rsvp(A().id, o.viewer, group.id, event.id, 'yes');
    expect(staffSide.rsvp).toMatchObject({ yes: 1, mine: 'yes' });
    expect((await events.contribute(A().id, c1.viewer, group.id, event.id, true)).contribution).toEqual({ count: 1, total: 2, mine: true });
    await rejects(events.update(A().id, o.viewer, group.id, event.id, { title: 'Sửa' }), 403);
    const outsider = await customer(owner, 'Người ngoài nhóm');
    await rejects(events.get(A().id, outsider.viewer, group.id, event.id), 404);
    expect((await events.list(A().id, c1.viewer, group.id, { upcoming: true })).map((e) => e.id)).toEqual([event.id]);

    const startsAt = eventStartsAt(date, 'Buổi sáng – 08:30');
    const when = new Date(startsAt.getTime() - 1440 * 60_000 + 30_000);
    expect((await sweepConnectGroupEventReminders(A().pool, A().id, when)).reminders).toBe(1);
    expect((await sweepConnectGroupEventReminders(A().pool, A().id, when)).reminders).toBe(0);
    const reminders = (await outbox('connect.notice')).filter((p) => p.conversationId === group.id && p.kind === 'event' && String(p.text).includes('(còn '));
    expect(reminders).toHaveLength(1);
    expect(reminders[0].customerRecipientIds).toEqual([c1.id]);
    expect((await outbox('connect.staff.notice')).some((p) => p.kind === 'event_reminder' && (p.recipientUserIds as string[]).includes(owner.userId))).toBe(true);

    await events.cancel(A().id, c1.viewer, group.id, event.id);
    expect(await events.list(A().id, c1.viewer, group.id, { upcoming: true })).toEqual([]);
  });

  it('DTO phía khách không có trường nội bộ (phụ trách, nhãn, ghi chú, mức chia sẻ)', async () => {
    const owner = await sales('Sales Hoà');
    const c1 = await hung(owner);
    const o = await h.staff.chatFor(owner);
    await o.chat.send(o.tenantId, o.viewer, c1.directId, { body: 'Chào' });
    await h.staff.addNote(owner, c1.directId, 'GHI CHÚ NỘI BỘ BÍ MẬT').catch(() => undefined);
    const group = await groups.createCustomerGroup(A().id, c1.viewer, { title: 'Nhóm kiểm tra', staffIds: [owner.userId] });
    const payloads = [
      await groups.colleagueInviteOptions(A().id, c1.id),
      await groups.createColleagueInvite(A().id, A().slug, c1.id, {}),
      await groups.colleagueRequestsOf(A().id, c1.id),
      await groups.colleagues(A().id, c1.id),
      await groups.customerGroupOptions(A().id, c1.id),
      await groups.groupMeta(A().id, c1.viewer, group.id),
      await groups.memberTree(A().id, c1.viewer, group.id),
      await groups.inviteLinks(A().id, c1.viewer, group.id),
    ];
    const json = JSON.stringify(payloads);
    for (const forbidden of ['assignedUserId', 'assigned_user_id', 'ownerUserId', 'shareLevel', 'share_level', 'labels', 'GHI CHÚ NỘI BỘ BÍ MẬT', 'phone']) expect(json).not.toContain(forbidden);
  });
});
