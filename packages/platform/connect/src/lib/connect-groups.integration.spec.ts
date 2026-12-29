import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

integration('ERP Connect: nhóm nâng cao (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.102.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  const staff = (label: string, extra: string[] = []) => A().newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.group.manage', 'connect.customer.view_all', ...extra]);

  async function customer(owner: StaffPrincipal, name: string) {
    const made = await h.staff.createCustomer(owner, { displayName: name }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    return { id: made.customer.id, principal, viewer: customerViewer(principal) };
  }

  /** Nhóm: `owner` là trưởng nhóm, thêm một phó/thành viên nhân viên và hai khách. */
  async function setup() {
    const owner = await staff('Trưởng nhóm');
    const member = await A().newStaff('Thành viên NV', [], ['connect.inbox.view']);
    const c1 = await customer(owner, 'Khách Một');
    const c2 = await customer(owner, 'Khách Hai');
    const group = await h.staff.createGroup(owner, { title: 'Nhóm dự án', staffUserIds: [member.userId], customerIds: [c1.id, c2.id] });
    const sv = async (p: StaffPrincipal) => (await h.staff.chatFor(p));
    return { owner, member, c1, c2, group, sv };
  }

  it('vai trò: trưởng nhóm bổ nhiệm phó nhóm (cả khách), phó đổi được thiết lập, thành viên thì không; nhường quyền trưởng nhóm', async () => {
    const { owner, member, c1, c2, group, sv } = await setup();
    const o = await sv(owner);
    const m = await sv(member);
    const info = await o.chat.groups.info(o.tenantId, o.viewer, group.id);
    expect(info.members.find((x) => x.userId === owner.userId)?.role).toBe('owner');
    expect(info.isOwner).toBe(true);
    // Thành viên thường không đổi thiết lập, không bổ nhiệm.
    await rejects(m.chat.groups.updateSettings(m.tenantId, m.viewer, group.id, { membersPost: false }), 403);
    await rejects(m.chat.groups.setRole(m.tenantId, m.viewer, group.id, c1.id, 'deputy'), 403);
    // Trưởng nhóm bổ nhiệm khách làm phó nhóm: khách đổi được thiết lập.
    await o.chat.groups.setRole(o.tenantId, o.viewer, group.id, c1.id, 'deputy');
    expect((await h.customers.chat.groups.info(A().id, c1.viewer, group.id)).canManage).toBe(true);
    const settings = await h.customers.chat.groups.updateSettings(A().id, c1.viewer, group.id, { membersPost: false });
    expect(settings.membersPost).toBe(false);
    // membersPost tắt: thành viên thường (khách hai, nhân viên) không gửi được, trưởng/phó gửi được.
    await rejects(h.customers.chat.send(A().id, c2.viewer, group.id, { body: 'thường' }), 403);
    await rejects(m.chat.send(m.tenantId, m.viewer, group.id, { body: 'thường nv' }), 403);
    await h.customers.chat.send(A().id, c1.viewer, group.id, { body: 'phó nhóm gửi' });
    // Không đổi vai trò của trưởng nhóm; không bổ nhiệm người ngoài nhóm.
    await rejects(o.chat.groups.setRole(o.tenantId, o.viewer, group.id, owner.userId, 'member'), 409);
    await rejects(o.chat.groups.setRole(o.tenantId, o.viewer, group.id, '11111111-1111-4111-8111-111111111111', 'deputy'), 404);
    // Nhường quyền trưởng nhóm.
    await o.chat.groups.transferOwner(o.tenantId, o.viewer, group.id, member.userId);
    const after = await m.chat.groups.info(m.tenantId, m.viewer, group.id);
    expect(after.isOwner).toBe(true);
    expect(after.members.find((x) => x.userId === owner.userId)?.role).toBe('member');
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.audit_logs WHERE action IN ('group.role', 'group.transfer-owner', 'group.settings')`)).rows[0].n).toBe(3);
  });

  it('duyệt vào nhóm: bật joinApproval thì khách vào bằng link nhóm chỉ gửi yêu cầu (chưa đọc được), trưởng/phó duyệt hoặc từ chối', async () => {
    const { owner, member, group, sv } = await setup();
    const o = await sv(owner);
    await o.chat.groups.updateSettings(o.tenantId, o.viewer, group.id, { joinApproval: true });
    const link = await h.staff.createInvitation(owner, { kind: 'group', groupConversationId: group.id }, A().slug);
    const joinerIssued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: link.code, displayName: 'Khách Xin Vào' }, CTX(freshIp()));
    const claims = h.tokens.verify(joinerIssued.accessToken);
    const joiner: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Khách Xin Vào' };
    await rejects(h.customers.chat.page(A().id, customerViewer(joiner), group.id, {}), 404);
    const info = await o.chat.groups.info(o.tenantId, o.viewer, group.id);
    expect(info.joinRequests.map((r) => r.name)).toEqual(['Khách Xin Vào']);
    // Thành viên thường không thấy yêu cầu và không duyệt được.
    const m = await sv(member);
    expect((await m.chat.groups.info(m.tenantId, m.viewer, group.id)).joinRequests).toEqual([]);
    await rejects(m.chat.groups.decideJoin(m.tenantId, m.viewer, group.id, joiner.accountId, true), 403);
    await o.chat.groups.decideJoin(o.tenantId, o.viewer, group.id, joiner.accountId, true);
    expect((await h.customers.chat.page(A().id, customerViewer(joiner), group.id, {})).conversation.id).toBe(group.id);
    await rejects(o.chat.groups.decideJoin(o.tenantId, o.viewer, group.id, joiner.accountId, true), 404);
    // Từ chối: yêu cầu biến mất, khách vẫn không vào.
    const second = await customer(owner, 'Khách Bị Từ Chối');
    await A().pool.query(`INSERT INTO connect_schema.group_join_requests (conversation_id, customer_id) VALUES ($1, $2)`, [group.id, second.id]);
    await o.chat.groups.decideJoin(o.tenantId, o.viewer, group.id, second.id, false);
    await rejects(h.customers.chat.page(A().id, second.viewer, group.id, {}), 404);
  });

  it('ghi chú nhóm: tạo, sửa, ghim tối đa 3, xoá; quyền thành viên theo membersPin; không xuyên nhóm', async () => {
    const { owner, member, c1, group, sv } = await setup();
    const o = await sv(owner);
    const m = await sv(member);
    const note = await o.chat.groups.createNote(o.tenantId, o.viewer, group.id, { title: 'Quy định', body: 'Giờ làm việc 8h', pinned: true });
    expect(note).toMatchObject({ title: 'Quy định', pinned: true, createdBy: owner.userId });
    // Khách (thành viên) cũng tạo/sửa được khi nhóm cho phép.
    const byCustomer = await h.customers.chat.groups.createNote(A().id, c1.viewer, group.id, { title: 'Của khách', body: 'x' });
    expect((await h.customers.chat.groups.notes(A().id, c1.viewer, group.id)).map((n) => n.title)).toEqual(['Quy định', 'Của khách']);
    await o.chat.groups.updateNote(o.tenantId, o.viewer, group.id, byCustomer.id, { pinned: true, body: 'sửa' });
    await o.chat.groups.createNote(o.tenantId, o.viewer, group.id, { title: 'Ghim 3', pinned: true });
    await rejects(o.chat.groups.createNote(o.tenantId, o.viewer, group.id, { title: 'Ghim 4', pinned: true }), 409);
    await rejects(o.chat.groups.createNote(o.tenantId, o.viewer, group.id, { title: '   ' }), 400);
    // Tắt membersPin: thành viên thường không tạo/xoá, trưởng nhóm vẫn được.
    await o.chat.groups.updateSettings(o.tenantId, o.viewer, group.id, { membersPin: false });
    await rejects(m.chat.groups.createNote(m.tenantId, m.viewer, group.id, { title: 'lén' }), 403);
    await rejects(h.customers.chat.groups.deleteNote(A().id, c1.viewer, group.id, note.id), 403);
    // Không xuyên nhóm: ghi chú của nhóm này không thao tác được qua nhóm khác.
    const other = await h.staff.createGroup(owner, { title: 'Nhóm khác', customerIds: [], staffUserIds: [] });
    await rejects(o.chat.groups.updateNote(o.tenantId, o.viewer, other.id, note.id, { title: 'đổi' }), 404);
    await rejects(o.chat.groups.deleteNote(o.tenantId, o.viewer, other.id, note.id), 404);
    await o.chat.groups.deleteNote(o.tenantId, o.viewer, group.id, note.id);
    expect((await o.chat.groups.notes(o.tenantId, o.viewer, group.id)).some((n) => n.id === note.id)).toBe(false);
  });

  it('bình chọn: một/nhiều lựa chọn, đổi phiếu, ẩn danh, thêm lựa chọn, khoá, hết hạn; người ngoài nhóm không thấy', async () => {
    const { owner, c1, c2, group, sv } = await setup();
    const o = await sv(owner);
    const poll = await o.chat.groups.createPoll(o.tenantId, o.viewer, group.id, { question: 'Họp mấy giờ?', options: ['8h', '9h', '10h'], multiple: false, allowAddOptions: true });
    expect(poll.options.map((x) => x.label)).toEqual(['8h', '9h', '10h']);
    const [o8, o9, o10] = poll.options;
    await rejects(h.customers.chat.groups.vote(A().id, c1.viewer, group.id, poll.id, [o8.id, o9.id]), 400);
    const voted = await h.customers.chat.groups.vote(A().id, c1.viewer, group.id, poll.id, [o9.id]);
    expect(voted.options.find((x) => x.id === o9.id)).toMatchObject({ voteCount: 1, voted: true, voterIds: [c1.id] });
    await h.customers.chat.groups.vote(A().id, c2.viewer, group.id, poll.id, [o9.id]);
    const changed = await h.customers.chat.groups.vote(A().id, c1.viewer, group.id, poll.id, [o10.id]);
    expect(changed.voterCount).toBe(2);
    expect(changed.options.find((x) => x.id === o9.id)?.voteCount).toBe(1);
    await rejects(h.customers.chat.groups.vote(A().id, c1.viewer, group.id, poll.id, ['22222222-2222-4222-8222-222222222222']), 400);
    const added = await h.customers.chat.groups.addOption(A().id, c2.viewer, group.id, poll.id, '11h');
    expect(added.options).toHaveLength(4);
    // Nhiều lựa chọn + ẩn danh.
    const anon = await o.chat.groups.createPoll(o.tenantId, o.viewer, group.id, { question: 'Chọn món', options: ['A', 'B'], multiple: true, anonymous: true });
    const both = await o.chat.groups.vote(o.tenantId, o.viewer, group.id, anon.id, anon.options.map((x) => x.id));
    expect(both.options.every((x) => x.voteCount === 1 && x.voted && x.voterIds.length === 0)).toBe(true);
    await rejects(h.customers.chat.groups.addOption(A().id, c1.viewer, group.id, anon.id, 'C'), 403);
    // Khoá: người không phải tác giả/quản lý không khoá được; khoá rồi không bình chọn nữa.
    await rejects(h.customers.chat.groups.closePoll(A().id, c1.viewer, group.id, poll.id), 403);
    expect((await o.chat.groups.closePoll(o.tenantId, o.viewer, group.id, poll.id)).closed).toBe(true);
    await rejects(h.customers.chat.groups.vote(A().id, c1.viewer, group.id, poll.id, [o8.id]), 409);
    // Hết hạn.
    const timed = await o.chat.groups.createPoll(o.tenantId, o.viewer, group.id, { question: 'Hạn ngắn', options: ['x', 'y'], endsAt: new Date(Date.now() + 60_000).toISOString() });
    await A().pool.query(`UPDATE connect_schema.polls SET ends_at = now() - interval '1 second' WHERE id = $1`, [timed.id]);
    await rejects(h.customers.chat.groups.vote(A().id, c1.viewer, group.id, timed.id, [timed.options[0].id]), 409);
    expect((await o.chat.groups.polls(o.tenantId, o.viewer, group.id)).find((x) => x.id === timed.id)?.closed).toBe(true);
    await rejects(o.chat.groups.createPoll(o.tenantId, o.viewer, group.id, { question: 'Một lựa chọn', options: ['chỉ một'] }), 400);
    // Người ngoài nhóm (khách khác) không thấy.
    const outsider = await customer(owner, 'Khách Ngoài');
    await rejects(h.customers.chat.groups.polls(A().id, outsider.viewer, group.id), 404);
    await rejects(h.customers.chat.groups.vote(A().id, outsider.viewer, group.id, poll.id, [o8.id]), 404);
  });

  it('ảnh nhóm: đặt từ ảnh đã tải lên, lấy URL; chỉ ảnh hợp lệ của đúng nhóm; thành viên cần membersEditInfo; đổi tên', async () => {
    const { owner, c1, group, sv } = await setup();
    const o = await sv(owner);
    const upload = async (conversationId: string, fileName: string, contentType: string) => {
      const init = await h.staff.initiateAttachment(owner, conversationId, { fileName, contentType, sizeBytes: 100 });
      const key = (await A().pool.query(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [init.attachment.id])).rows[0].storage_key as string;
      h.storage.objects.set(key, { sizeBytes: 100, contentType });
      await h.staff.completeAttachment(owner, init.attachment.id);
      return init.attachment.id;
    };
    const image = await upload(group.id, 'nhom.png', 'image/png');
    const doc = await upload(group.id, 'ghi-chu.pdf', 'application/pdf');
    const other = await h.staff.createGroup(owner, { title: 'Nhóm khác', customerIds: [], staffUserIds: [] });
    const foreign = await upload(other.id, 'khac.png', 'image/png');
    await rejects(o.chat.groups.setAvatar(o.tenantId, o.viewer, group.id, doc), 400);
    await rejects(o.chat.groups.setAvatar(o.tenantId, o.viewer, group.id, foreign), 400);
    expect((await o.chat.groups.setAvatar(o.tenantId, o.viewer, group.id, image)).avatarVersion).toBe(1);
    expect((await h.customers.chat.groups.avatarUrl(A().id, c1.viewer, group.id)).url).toContain('inline=1');
    expect((await h.customers.chat.conversationViews(A().id, c1.viewer, [group.id]))[0].avatarVersion).toBe(1);
    // Thành viên (khách) cần membersEditInfo.
    await o.chat.groups.updateSettings(o.tenantId, o.viewer, group.id, { membersEditInfo: false });
    await rejects(h.customers.chat.groups.rename(A().id, c1.viewer, group.id, 'Đổi tên'), 403);
    await rejects(h.customers.chat.groups.removeAvatar(A().id, c1.viewer, group.id), 403);
    await o.chat.groups.rename(o.tenantId, o.viewer, group.id, 'Nhóm đổi tên');
    expect((await h.customers.chat.conversationViews(A().id, c1.viewer, [group.id]))[0].title).toBe('Nhóm đổi tên');
    await o.chat.groups.removeAvatar(o.tenantId, o.viewer, group.id);
    await rejects(o.chat.groups.avatarUrl(o.tenantId, o.viewer, group.id), 404);
  });

  it('cách ly tenant và hội thoại riêng: API nhóm không dùng được trên tenant khác hay hội thoại 1-1', async () => {
    const { owner, group, c1 } = await setup();
    const outsiderB = await h.tenants.b.newStaff('NV B', [], ['connect.inbox.view', 'connect.customer.view_all', 'connect.group.manage']);
    const b = await h.staff.chatFor(outsiderB);
    await rejects(b.chat.groups.info(b.tenantId, b.viewer, group.id), 404);
    await rejects(b.chat.groups.polls(b.tenantId, b.viewer, group.id), 404);
    const direct = (await h.customers.list(c1.principal)).items.find((i) => i.kind === 'direct');
    const o = await h.staff.chatFor(owner);
    await rejects(o.chat.groups.info(o.tenantId, o.viewer, direct?.id), 409);
  });

  /* ----------------------------- Đợt 23/12: giải tán, rời nhóm, đọc hết, tên gợi nhớ, đang gõ ----------------------------- */

  it('giải tán: chỉ trưởng nhóm; lịch sử còn đọc (kèm dissolvedAt, tin hệ thống); gửi/sửa/thu hồi/cảm xúc/ghim/thêm người/thiết lập/tải tệp/link mời đều 403; báo mọi thành viên', async () => {
    const { owner, member, c1, c2, group, sv } = await setup();
    const o = await sv(owner);
    const m = await sv(member);
    const sent = await h.customers.chat.send(A().id, c1.viewer, group.id, { body: 'trước khi giải tán' });
    const mine = await o.chat.send(o.tenantId, o.viewer, group.id, { body: 'của trưởng nhóm' });
    const invite = await h.staff.createInvitation(owner, { kind: 'group', groupConversationId: group.id }, A().slug);
    // Phó nhóm, thành viên, khách, nhân viên quản lý nhóm không phải trưởng nhóm: 403.
    await o.chat.groups.setRole(o.tenantId, o.viewer, group.id, c2.id, 'deputy');
    await rejects(h.customers.chat.groups.dissolve(A().id, c2.viewer, group.id), 403);
    await rejects(m.chat.groups.dissolve(m.tenantId, m.viewer, group.id), 403);
    // Nhân viên quản lý nhóm khách nhưng không ở trong nhóm: không thấy nhóm (nhóm khách chỉ thành viên thấy) nên 404, không phải 403.
    const manager = await h.staff.chatFor(A().staff.manager);
    await rejects(manager.chat.groups.dissolve(manager.tenantId, manager.viewer, group.id), 404);
    await A().pool.query('DELETE FROM integration_schema.outbox_events');
    await o.chat.groups.dissolve(o.tenantId, o.viewer, group.id);
    await o.chat.groups.dissolve(o.tenantId, o.viewer, group.id);
    // Đọc lại được: danh sách của khách có nhóm kèm dissolvedAt, trang tin có tin hệ thống cuối cùng.
    const listed = (await h.customers.list(c1.principal)).items.find((c) => c.id === group.id);
    expect(listed?.dissolvedAt).toEqual(expect.any(String));
    const page = await h.customers.chat.page(A().id, c1.viewer, group.id, {});
    expect(page.conversation.dissolvedAt).toEqual(expect.any(String));
    expect(page.messages.at(-1)).toMatchObject({ kind: 'system', senderId: owner.userId, systemEvent: { type: 'group.dissolved' }, body: 'Trưởng nhóm đã giải tán nhóm' });
    expect(page.messages.map((x) => x.id)).toContain(sent.message.id);
    expect((await o.chat.groups.info(o.tenantId, o.viewer, group.id)).members).toHaveLength(4);
    expect((await h.staff.conversation(owner, group.id)).dissolvedAt).toEqual(expect.any(String));
    // Ghi: 403 với câu tiếng Việt.
    const dissolved = /giải tán/;
    for (const attempt of [
      h.customers.chat.send(A().id, c1.viewer, group.id, { body: 'còn gửi được?' }),
      o.chat.send(o.tenantId, o.viewer, group.id, { body: 'còn gửi được?' }),
      o.chat.edit(o.tenantId, o.viewer, mine.message.id, 'sửa', []),
      o.chat.recall(o.tenantId, o.viewer, mine.message.id),
      h.customers.chat.react(A().id, c1.viewer, mine.message.id, 'like'),
      o.chat.pin(o.tenantId, o.viewer, sent.message.id, true),
      o.chat.groups.updateSettings(o.tenantId, o.viewer, group.id, { membersPost: false }),
      o.chat.groups.rename(o.tenantId, o.viewer, group.id, 'Tên mới'),
      o.chat.groups.createPoll(o.tenantId, o.viewer, group.id, { question: 'Hỏi?', options: ['a', 'b'] }),
      h.staff.updateGroup(owner, group.id, { addStaffUserIds: [A().staff.agent.userId] }),
      h.staff.initiateAttachment(owner, group.id, { fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10 }),
      h.customers.initiateAttachment(c1.principal, { conversationId: group.id, fileName: 'a.png', contentType: 'image/png', sizeBytes: 10 }),
      h.staff.createInvitation(owner, { kind: 'group', groupConversationId: group.id }, A().slug),
    ]) {
      const error = await attempt.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
      expect(error?.getStatus?.()).toBe(403);
      expect(error?.message).toMatch(dissolved);
    }
    // Tuỳ chọn riêng và đánh dấu đã đọc vẫn được; link mời cũ đã thu hồi.
    await h.customers.chat.updatePrefs(A().id, c1.viewer, group.id, { pinned: true });
    await h.customers.chat.markRead(A().id, c1.viewer, group.id);
    await rejects(h.auth.startGuest({ tenantCode: A().slug, invitationCode: invite.code, displayName: 'Muộn' }, CTX(freshIp())), 404);
    // Mọi khách của nhóm được báo làm mới; có nhật ký.
    const changed = (await A().pool.query<{ payload: { payload: { change: string; customerRecipientIds: string[] } } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'connect.conversation.changed'`)).rows.map((r) => r.payload.payload);
    expect(changed.some((p) => p.change === 'conversation' && [c1.id, c2.id].every((id) => p.customerRecipientIds.includes(id)))).toBe(true);
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.audit_logs WHERE action = 'group.dissolve' AND target_id = $1`, [group.id])).rows[0].n).toBe(1);
    // Khách là trưởng nhóm cũng giải tán được (đường của khách).
    const second = await setup();
    const so = await sv(second.owner);
    await so.chat.groups.transferOwner(so.tenantId, so.viewer, second.group.id, second.c1.id);
    await h.customers.chat.groups.dissolve(A().id, second.c1.viewer, second.group.id);
    expect((await h.customers.chat.conversationViews(A().id, second.c2.viewer, [second.group.id]))[0].dissolvedAt).toEqual(expect.any(String));
  });

  it('nhân viên rời nhóm: thành viên rời được (mất quyền đọc), trưởng nhóm 409 tới khi nhường quyền; không rời hội thoại 1-1; nhóm đã giải tán thì ai cũng rời được', async () => {
    const { owner, member, c1, group, sv } = await setup();
    const o = await sv(owner);
    const m = await sv(member);
    const leaveError = await o.chat.groups.leave(o.tenantId, o.viewer, group.id).then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
    expect(leaveError?.getStatus?.()).toBe(409);
    expect(leaveError?.message).toMatch(/nhường quyền trưởng nhóm/);
    await m.chat.groups.leave(m.tenantId, m.viewer, group.id);
    await rejects(m.chat.page(m.tenantId, m.viewer, group.id, {}), 404);
    expect((await o.chat.groups.info(o.tenantId, o.viewer, group.id)).members.map((x) => x.userId)).not.toContain(member.userId);
    await rejects(m.chat.groups.leave(m.tenantId, m.viewer, group.id), 404);
    // Khách là trưởng nhóm cũng phải nhường quyền trước.
    await o.chat.groups.transferOwner(o.tenantId, o.viewer, group.id, c1.id);
    await rejects(h.customers.leave(c1.principal, group.id), 409);
    await o.chat.groups.leave(o.tenantId, o.viewer, group.id).catch(() => undefined);
    const direct = (await h.customers.list(c1.principal)).items.find((i) => i.kind === 'direct');
    await rejects(o.chat.groups.leave(o.tenantId, o.viewer, direct?.id), 409);
    // Nhóm đã giải tán: trưởng nhóm (khách) rời được.
    await h.customers.chat.groups.dissolve(A().id, c1.viewer, group.id);
    await h.customers.leave(c1.principal, group.id);
    expect((await h.customers.list(c1.principal)).items.map((i) => i.id)).not.toContain(group.id);
  });

  it('nhân viên "đọc hết": hội thoại khách trong danh sách chat của mình + nhóm mình là thành viên; không chạm mốc đọc của người khác', async () => {
    const { owner, member, c1, c2, group, sv } = await setup();
    const o = await sv(owner);
    const direct = (await h.customers.list(c1.principal)).items.find((i) => i.kind === 'direct');
    await h.customers.chat.send(A().id, c1.viewer, direct?.id as string, { body: 'chào người phụ trách' });
    await h.customers.chat.send(A().id, c2.viewer, group.id, { body: 'chào cả nhóm' });
    expect((await o.chat.conversationViews(o.tenantId, o.viewer, [direct?.id as string, group.id])).every((v) => v.unreadCount > 0)).toBe(true);
    expect((await h.staff.readAll(owner)).count).toBe(2);
    expect((await o.chat.conversationViews(o.tenantId, o.viewer, [direct?.id as string, group.id])).every((v) => v.unreadCount === 0)).toBe(true);
    const m = await sv(member);
    expect((await m.chat.conversationViews(m.tenantId, m.viewer, [group.id]))[0].unreadCount).toBe(1);
    expect((await h.staff.readAll(owner)).count).toBe(0);
  });

  it('danh sách chat (luật 23/12): NHÓM khách mình là THÀNH VIÊN hiện trong danh sách chat (nhãn nhóm, không lộ khách); quyền quản lý nhóm KHÔNG làm lộ nhóm mình không tham gia; chưa đọc đúng', async () => {
    const { owner, member, c1, c2, group } = await setup();
    const groupItem = async (p: StaffPrincipal) => (await h.staff.chatList(p)).find((c) => c.id === group.id);

    // Trưởng nhóm và thành viên (đều là thành viên nhân viên của nhóm) đều thấy nhóm trong danh sách chat; DTO là nhóm, KHÔNG kèm khách (không lộ khách của hội thoại nhóm).
    expect(await groupItem(owner)).toMatchObject({ id: group.id, kind: 'group', title: 'Nhóm dự án', customer: null });
    expect(await groupItem(member)).toMatchObject({ id: group.id, kind: 'group', customer: null });
    // Thành viên không phụ trách khách 1-1 nào: danh sách chat chỉ có nhóm, không rò hội thoại 1-1 của c1/c2.
    const memberList = await h.staff.chatList(member);
    expect(memberList.map((c) => c.id)).toContain(group.id);
    expect(memberList.filter((c) => c.kind === 'direct')).toHaveLength(0);

    // Người có quyền QUẢN LÝ NHÓM + XEM TẤT CẢ nhưng KHÔNG phải thành viên: KHÔNG thấy nhóm trong DANH SÁCH CHAT (membership-based, không rò)...
    const outsider = await staff('Quản lý nhóm ngoài');
    expect((await h.staff.chatList(outsider)).map((c) => c.id)).not.toContain(group.id);
    // ...và ở MÀN KHÁCH HÀNG cũng KHÔNG thấy, không mở được: nhóm khách chỉ thành viên thấy (kể cả quản lý, ban lãnh đạo).
    expect((await h.staff.conversations(outsider, {})).map((c) => c.id)).not.toContain(group.id);
    await rejects(h.staff.visibleConversation(outsider, group.id), 404);

    // Chưa đọc: khách nhắn trong nhóm → thành viên thấy số chưa đọc ở danh sách chat; đánh dấu đọc thì về 0 (chỉ đổi mốc của chính mình).
    await h.customers.chat.send(A().id, c2.viewer, group.id, { body: 'cả nhóm ơi' });
    expect((await groupItem(member))?.unreadCount).toBe(1);
    expect((await groupItem(owner))?.unreadCount).toBe(1);
    const m = await h.staff.chatFor(member);
    await m.chat.markRead(m.tenantId, m.viewer, group.id);
    expect((await groupItem(member))?.unreadCount).toBe(0);
    expect((await groupItem(owner))?.unreadCount).toBe(1);
    void c1;
  });

  it('danh sách chat: NHÓM đã giải tán vẫn hiện để đọc lại lịch sử (kèm dissolvedAt)', async () => {
    const { owner, member, group } = await setup();
    const o = await h.staff.chatFor(owner);
    await o.chat.groups.dissolve(o.tenantId, o.viewer, group.id);
    const item = (await h.staff.chatList(member)).find((c) => c.id === group.id);
    expect(item).toMatchObject({ id: group.id, kind: 'group' });
    expect(item?.dissolvedAt).toEqual(expect.any(String));
  });

  it('tên gợi nhớ 1-1: mỗi người xem một tên riêng (nhân viên đặt cho khách, khách đặt cho hội thoại), trả trong danh sách/trang tin; xoá bằng rỗng; nhóm và >60 ký tự 400', async () => {
    const { owner, c1, group, sv } = await setup();
    const o = await sv(owner);
    const direct = (await h.customers.list(c1.principal)).items.find((i) => i.kind === 'direct');
    const id = direct?.id as string;
    expect(direct?.alias).toBeNull();
    await A().pool.query('DELETE FROM integration_schema.outbox_events');
    expect((await o.chat.updatePrefs(o.tenantId, o.viewer, id, { alias: '  Anh   Ba  Kho  ' })).alias).toBe('Anh Ba Kho');
    expect((await h.customers.chat.updatePrefs(A().id, c1.viewer, id, { alias: 'Công ty bán sắt' })).alias).toBe('Công ty bán sắt');
    expect((await h.staff.conversation(owner, id)).alias).toBe('Anh Ba Kho');
    expect((await h.customers.chat.page(A().id, c1.viewer, id, {})).conversation.alias).toBe('Công ty bán sắt');
    expect((await h.customers.list(c1.principal)).items.find((i) => i.id === id)?.alias).toBe('Công ty bán sắt');
    // Nhân viên khác không thấy tên gợi nhớ của người phụ trách.
    const agent = await h.staff.chatFor(A().staff.agent);
    expect((await agent.chat.conversationViews(agent.tenantId, agent.viewer, [id]))[0].alias).toBeNull();
    await rejects(o.chat.updatePrefs(o.tenantId, o.viewer, group.id, { alias: 'Nhóm' }), 400);
    await rejects(o.chat.updatePrefs(o.tenantId, o.viewer, id, { alias: 'x'.repeat(61) }), 400);
    expect((await o.chat.updatePrefs(o.tenantId, o.viewer, id, { alias: '' })).alias).toBeNull();
    expect((await o.chat.updatePrefs(o.tenantId, o.viewer, id, { alias: 'Lại' })).alias).toBe('Lại');
    expect((await o.chat.updatePrefs(o.tenantId, o.viewer, id, { alias: null })).alias).toBeNull();
    // Báo các thiết bị khác của chính người đặt làm mới (khách: phòng riêng của khách đó).
    const changes = (await A().pool.query<{ payload: { payload: { actorId: string; customerRecipientIds: string[] } } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'connect.conversation.changed'`)).rows.map((r) => r.payload.payload);
    expect(changes.some((p) => p.actorId === c1.id && p.customerRecipientIds.length === 1 && p.customerRecipientIds[0] === c1.id)).toBe(true);
  });

  it('"đang gõ" của nhân viên: khách + nhân viên khác cùng hội thoại (trừ mình); khách chưa thấy nhân viên đó thì visibleToCustomers=false; ngoài phạm vi 404; nhóm đã giải tán 404', async () => {
    const { owner, member, c1, c2, group, sv } = await setup();
    const o = await sv(owner);
    const inGroup = await o.chat.staffTypingAudience(o.tenantId, o.viewer, group.id);
    expect([...inGroup.customers].sort()).toEqual([c1.id, c2.id].sort());
    expect(inGroup.staffUserIds).toEqual([member.userId]);
    expect(inGroup).toMatchObject({ name: 'Trưởng nhóm', visibleToCustomers: true });
    const direct = (await h.customers.list(c1.principal)).items.find((i) => i.kind === 'direct')?.id as string;
    expect(await o.chat.staffTypingAudience(o.tenantId, o.viewer, direct)).toMatchObject({ customers: [c1.id], visibleToCustomers: true });
    // Đồng nghiệp xem tất cả nhưng chưa nhắn trong hội thoại 1-1: khách không được biết là ai.
    const agent = await h.staff.chatFor(A().staff.agent);
    expect(await agent.chat.staffTypingAudience(agent.tenantId, agent.viewer, direct)).toMatchObject({ customers: [c1.id], staffUserIds: [owner.userId], visibleToCustomers: false });
    await agent.chat.send(agent.tenantId, agent.viewer, direct, { body: 'tôi hỗ trợ thêm' });
    expect((await agent.chat.staffTypingAudience(agent.tenantId, agent.viewer, direct)).visibleToCustomers).toBe(true);
    const outsider = await h.staff.chatFor(await A().newStaff('Ngoài phạm vi', [], ['connect.inbox.view']));
    await rejects(outsider.chat.staffTypingAudience(outsider.tenantId, outsider.viewer, direct), 404);
    await o.chat.groups.dissolve(o.tenantId, o.viewer, group.id);
    await rejects(o.chat.staffTypingAudience(o.tenantId, o.viewer, group.id), 404);
    expect(await h.customers.typingRecipients(A().id, c1.id, group.id)).toBeNull();
  });
});
void ({} as TestTenant);
