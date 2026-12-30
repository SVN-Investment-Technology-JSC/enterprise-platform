import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';
import { chatUnreadTotals } from './chat.store.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '11111111-1111-4111-8111-111111111111';

class TestDatabases {
  constructor(private readonly testPool: Pool) {}
  async pool() {
    return this.testPool;
  }
  async transaction<T>(_tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.testPool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

const storage = {} as ChatStorage;

function principal(userId: string, displayName: string): TenantUserPrincipal {
  return { kind: 'tenant-user', userId, sessionId: randomUUID(), email: `${displayName}@test.local`, displayName, roles: [], permissions: [], tenantId: TENANT, tenantSlug: 'test', membershipId: userId };
}

/** Quản lý nhóm kiểu Zalo (migration 0056): vai trò, thiết lập, liên kết mời, duyệt thành viên, ghi chú, bình chọn (PostgreSQL thật). */
integration('Quản lý nhóm kiểu Zalo (PostgreSQL)', () => {
  const databaseName = `core_chat_grp_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;

  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID(), em: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const dung = principal(ids.dung, 'Dung');
  const em = principal(ids.em, 'Em');
  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const roleOf = async (viewer: TenantUserPrincipal, conversationId: string, userId: string) =>
    (await chat.groups.info(viewer, conversationId)).members.find((member) => member.userId === userId)?.role;
  const newGroup = async () => (await chat.createGroup(an, { title: 'Nhóm thử', memberIds: [ids.binh, ids.chi, ids.dung] })).id;

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
      // Migration chạy lại được.
      if (migration.version === '0056-chat-group-management') await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', 'active', true)`, [id, `${key}@test.local`]);
    }
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('số trên biểu tượng app và người tắt thông báo: tổng chưa đọc theo luật chấm đỏ của web; người tắt chỉ nhận gói đổi số (silentUserIds), được nhắc tên thì được báo', async () => {
    const id = await newGroup();
    await chat.updateConversation(binh, id, { muted: true });
    const before = await chatUnreadTotals(pool, [ids.binh, ids.chi]);
    await chat.send(an, id, { body: 'Tin một' });
    const first = (await pool.query<{ payload: { payload: { recipientUserIds: string[]; silentUserIds?: string[] } } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.message' AND aggregate_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [id])).rows[0].payload.payload;
    expect(first.recipientUserIds).not.toContain(ids.binh);
    expect(first.silentUserIds).toEqual([ids.binh]);
    await chat.send(an, id, { body: 'Tin hai @Binh', mentions: [ids.binh] });
    const second = (await pool.query<{ payload: { payload: { recipientUserIds: string[]; silentUserIds?: string[] } } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.message' AND aggregate_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [id])).rows[0].payload.payload;
    expect(second.recipientUserIds).toContain(ids.binh);
    expect(second.silentUserIds ?? []).not.toContain(ids.binh);
    const after = await chatUnreadTotals(pool, [ids.binh, ids.chi]);
    // Chi: 2 tin chưa đọc; Bình (đang tắt): chỉ tin nhắc tên mình.
    expect((after.get(ids.chi) ?? 0) - (before.get(ids.chi) ?? 0)).toBe(2);
    expect((after.get(ids.binh) ?? 0) - (before.get(ids.binh) ?? 0)).toBe(1);
    // Khớp với tổng của danh sách (luật `unreadWeight` của web).
    const list = await chat.conversations(chi);
    const weight = list.items.reduce((sum, c) => sum + (c.muted ? Math.min(c.unreadMentionCount, c.unreadCount) : c.unreadCount > 0 ? c.unreadCount : c.markedUnread ? 1 : 0), 0);
    expect(after.get(ids.chi)).toBe(weight);
  });

  it('mặc định thiết lập cho phép hết; chỉ trưởng/phó nhóm đổi được thiết lập', async () => {
    const id = await newGroup();
    expect((await chat.conversation(binh, id)).groupSettings).toEqual({ membersEditInfo: true, membersPin: true, membersPost: true, joinApproval: false });
    await rejects(chat.groups.updateSettings(binh, id, { membersPost: false }), 403);
    await rejects(chat.groups.updateSettings(an, id, {}), 400);
    await rejects(chat.groups.updateSettings(an, id, { membersPost: 'no' } as never), 400);
    const info = await chat.groups.updateSettings(an, id, { membersPost: false, joinApproval: true });
    expect(info.settings).toMatchObject({ membersPost: false, joinApproval: true, membersPin: true });
    expect((await chat.conversation(binh, id)).groupSettings?.membersPost).toBe(false);
  });

  it('trưởng nhóm bổ nhiệm/gỡ phó nhóm; người khác không làm được; phó nhóm được quản lý nhưng không bổ nhiệm', async () => {
    const id = await newGroup();
    await rejects(chat.groups.setRole(binh, id, ids.chi, 'deputy'), 403);
    await chat.groups.setRole(an, id, ids.binh, 'deputy');
    expect(await roleOf(an, id, ids.binh)).toBe('deputy');
    expect((await chat.conversation(binh, id)).myRole).toBe('deputy');
    await rejects(chat.groups.setRole(binh, id, ids.chi, 'deputy'), 403);
    await rejects(chat.groups.setRole(an, id, ids.an, 'member'), 400);
    await rejects(chat.groups.setRole(an, id, ids.em, 'deputy'), 404);
    // Phó nhóm đổi thiết lập được; không mời được trưởng nhóm ra, mời được thành viên thường.
    await chat.groups.updateSettings(binh, id, { membersEditInfo: false });
    await rejects(chat.removeMember(binh, id, ids.an), 403);
    await chat.removeMember(binh, id, ids.chi);
    expect(await roleOf(an, id, ids.chi)).toBeUndefined();
    await chat.groups.setRole(an, id, ids.binh, 'member');
    expect(await roleOf(an, id, ids.binh)).toBe('member');
    await rejects(chat.removeMember(binh, id, ids.dung), 403);
  });

  it('thiết lập quyền thành viên: đổi tên, ghim tin, gửi tin chỉ cho trưởng/phó nhóm khi tắt', async () => {
    const id = await newGroup();
    const message = await chat.send(binh, id, { body: 'Tin cần ghim' });
    await chat.groups.updateSettings(an, id, { membersEditInfo: false, membersPin: false, membersPost: false });
    await rejects(chat.updateConversation(binh, id, { title: 'Tên mới' }), 403);
    await rejects(chat.pinMessage(binh, message.message.id), 403);
    await rejects(chat.send(binh, id, { body: 'Xin chào' }), 403);
    await rejects(chat.groups.createNote(binh, id, { body: 'x' }), 403);
    await chat.updateConversation(an, id, { title: 'Tên của trưởng nhóm' });
    await chat.pinMessage(an, message.message.id);
    await chat.send(an, id, { body: 'Trưởng nhóm vẫn gửi được' });
    await chat.groups.setRole(an, id, ids.binh, 'deputy');
    await chat.send(binh, id, { body: 'Phó nhóm gửi được' });
    await chat.updateConversation(binh, id, { title: 'Phó nhóm đổi' });
  });

  it('nhường quyền trưởng nhóm; trưởng nhóm rời thì phó nhóm kế nhiệm; giải tán nhóm', async () => {
    const id = await newGroup();
    await rejects(chat.groups.transferOwner(binh, id, ids.chi), 403);
    await rejects(chat.groups.transferOwner(an, id, ids.an), 400);
    await rejects(chat.groups.transferOwner(an, id, ids.em), 404);
    await chat.groups.setRole(an, id, ids.dung, 'deputy');
    await chat.groups.transferOwner(an, id, ids.chi);
    expect(await roleOf(chi, id, ids.chi)).toBe('owner');
    expect(await roleOf(chi, id, ids.an)).toBe('member');
    await chat.leave(chi, id);
    expect(await roleOf(binh, id, ids.dung)).toBe('owner');
    await rejects(chat.groups.dissolve(an, id), 403);
    await chat.groups.dissolve(dung, id);
    await rejects(chat.conversation(binh, id), 404);
  });

  it('rời nhóm trong im lặng: chỉ trưởng/phó nhóm thấy tin, thành viên khác không thấy và nhóm không nhảy lên đầu', async () => {
    const id = await newGroup();
    await chat.groups.setRole(an, id, ids.binh, 'deputy');
    const leftNotices = async (who: TenantUserPrincipal) =>
      (await chat.messages(who, id)).messages.filter((m) => m.systemEvent?.type === 'member.left');
    const chiBefore = (await chat.conversations(chi)).items.find((item) => item.id === id);
    await chat.leave(dung, id, { silent: true });
    // Trưởng và phó nhóm thấy "đã rời nhóm trong im lặng"; danh sách người được xem không lộ ra ngoài.
    expect((await leftNotices(an)).map((m) => m.systemEvent)).toEqual([{ type: 'member.left', silent: true }]);
    expect(await leftNotices(binh)).toHaveLength(1);
    // Thành viên thường: không có tin, tin cuối và mốc xếp danh sách không đổi, nhưng danh sách thành viên vẫn cập nhật.
    expect(await leftNotices(chi)).toHaveLength(0);
    const chiAfter = (await chat.conversations(chi)).items.find((item) => item.id === id);
    expect(chiAfter?.lastMessage?.id).toBe(chiBefore?.lastMessage?.id);
    expect(chiAfter?.lastMessageAt).toBe(chiBefore?.lastMessageAt);
    expect(chiAfter?.memberIds).not.toContain(ids.dung);
    // Rời bình thường thì cả nhóm thấy như cũ.
    await chat.leave(chi, id);
    expect((await leftNotices(binh)).at(-1)?.systemEvent).toEqual({ type: 'member.left' });
  });

  it('liên kết mời: bật, xem trước, vào nhóm; duyệt/từ chối khi bật phê duyệt; tắt liên kết thì hết hiệu lực', async () => {
    const id = await newGroup();
    await rejects(chat.groups.createInvite(binh, id), 403);
    const token = (await chat.groups.createInvite(an, id)).inviteToken as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{16,48}$/);
    expect((await chat.groups.info(binh, id)).inviteToken).toBe(token);
    const preview = await chat.groups.joinPreview(em, token);
    expect(preview).toMatchObject({ conversationId: id, title: 'Nhóm thử', memberCount: 4, joined: false, pending: false, requiresApproval: false });
    expect((await chat.groups.join(em, token)).status).toBe('joined');
    expect((await chat.conversation(em, id)).myRole).toBe('member');
    expect((await chat.groups.join(em, token)).status).toBe('joined');
    await rejects(chat.groups.joinPreview(em, 'khong-co-lien-ket-nay-dau'), 404);

    // Bật phê duyệt: người ngoài vào qua liên kết, và thành viên thường thêm người đều thành yêu cầu chờ.
    const other = await newGroup();
    const otherToken = (await chat.groups.createInvite(an, other)).inviteToken as string;
    await chat.groups.updateSettings(an, other, { joinApproval: true });
    const result = await chat.groups.join(em, otherToken);
    expect(result).toEqual({ status: 'pending', conversation: null });
    expect((await chat.groups.joinPreview(em, otherToken)).pending).toBe(true);
    await chat.addMembers(binh, other, [ids.em, randomUUID()]);
    expect((await chat.groups.info(an, other)).joinRequests.map((r) => r.userId)).toEqual([ids.em]);
    expect((await chat.groups.info(binh, other)).joinRequests).toEqual([]);
    await rejects(chat.groups.approveRequest(binh, other, ids.em), 403);
    await chat.groups.approveRequest(an, other, ids.em);
    expect(await roleOf(an, other, ids.em)).toBe('member');
    expect((await chat.groups.info(an, other)).joinRequests).toEqual([]);
    // Từ chối: bỏ yêu cầu.
    await chat.leave(em, other);
    await chat.groups.join(em, otherToken);
    await chat.groups.rejectRequest(an, other, ids.em);
    expect((await chat.groups.info(an, other)).joinRequests).toEqual([]);
    expect(await chat.conversations(em).then((list) => list.items.some((item) => item.id === other))).toBe(false);
    // Quản trị thêm trực tiếp không cần duyệt.
    await chat.addMembers(an, other, [ids.em]);
    expect(await roleOf(an, other, ids.em)).toBe('member');

    expect((await chat.groups.revokeInvite(an, other)).inviteToken).toBeNull();
    await rejects(chat.groups.joinPreview(chi, otherToken), 404);
    const renewed = (await chat.groups.createInvite(an, id)).inviteToken;
    expect(renewed).not.toBe(token);
    await rejects(chat.groups.joinPreview(chi, token), 404);
  });

  it('ghi chú: tạo, sửa, ghim (tối đa 3), xoá theo quyền', async () => {
    const id = await newGroup();
    await rejects(chat.groups.createNote(binh, id, { body: '  ' }), 400);
    const note = await chat.groups.createNote(binh, id, { title: 'Lịch họp', body: 'Thứ hai 9h' });
    expect(note).toMatchObject({ title: 'Lịch họp', body: 'Thứ hai 9h', pinned: false, createdBy: ids.binh });
    const pinned = await chat.groups.updateNote(an, id, note.id, { pinned: true });
    expect(pinned.pinned).toBe(true);
    expect((await chat.groups.updateNote(chi, id, note.id, { body: 'Thứ ba 9h' })).body).toBe('Thứ ba 9h');
    for (let index = 0; index < 2; index += 1) await chat.groups.createNote(an, id, { body: `Ghi chú ghim ${index}`, pinned: true });
    await rejects(chat.groups.createNote(an, id, { body: 'Thứ tư', pinned: true }), 400);
    const listed = await chat.groups.notes(dung, id);
    expect(listed).toHaveLength(3);
    expect(listed.every((item) => item.pinned)).toBe(true);
    await rejects(chat.groups.deleteNote(dung, id, note.id), 403);
    await chat.groups.deleteNote(binh, id, note.id);
    await chat.groups.deleteNote(an, id, listed[0].id);
    expect(await chat.groups.notes(an, id)).toHaveLength(1);
    await rejects(chat.groups.notes(em, id), 404);
    const system = await pool.query(`SELECT system_event FROM chat_schema.messages WHERE conversation_id = $1 AND system_event->>'type' = 'note.created'`, [id]);
    expect(system.rowCount).toBeGreaterThanOrEqual(3);
  });

  it('bình chọn: tạo, bỏ phiếu (một/nhiều lựa chọn), thêm lựa chọn, ẩn danh, khoá, xoá', async () => {
    const id = await newGroup();
    await rejects(chat.groups.createPoll(an, id, { question: 'Ăn gì?', options: ['Phở', 'phở', ' '] }), 400);
    const poll = await chat.groups.createPoll(binh, id, { question: 'Ăn gì?', options: ['Phở', 'Bún', 'Cơm'] });
    expect(poll).toMatchObject({ question: 'Ăn gì?', multiple: false, anonymous: false, closed: false, voterCount: 0 });
    const [pho, bun] = poll.options;
    const voted = await chat.groups.vote(an, id, poll.id, [pho.id]);
    expect(voted.voterCount).toBe(1);
    expect(voted.options[0]).toMatchObject({ voteCount: 1, voted: true, voterIds: [ids.an] });
    await rejects(chat.groups.vote(an, id, poll.id, [pho.id, bun.id]), 400);
    await rejects(chat.groups.vote(an, id, poll.id, [randomUUID()]), 400);
    // Đổi ý: thay phiếu cũ.
    const changed = await chat.groups.vote(an, id, poll.id, [bun.id]);
    expect(changed.options.map((option) => option.voteCount)).toEqual([0, 1, 0]);
    expect((await chat.groups.vote(an, id, poll.id, [])).voterCount).toBe(0);
    // Thêm lựa chọn: bình chọn không cho thêm thì thành viên thường bị chặn; người tạo thì được.
    await rejects(chat.groups.addOption(chi, id, poll.id, 'Hủ tiếu'), 403);
    expect((await chat.groups.addOption(binh, id, poll.id, 'Hủ tiếu')).options).toHaveLength(4);
    await rejects(chat.groups.addOption(binh, id, poll.id, 'hủ tiếu'), 409);
    const multi = await chat.groups.createPoll(an, id, { question: 'Chọn nhiều', options: ['A', 'B'], multiple: true, allowAddOptions: true, anonymous: true });
    const afterVotes = await chat.groups.vote(chi, id, multi.id, multi.options.map((option) => option.id));
    expect(afterVotes.voterCount).toBe(1);
    expect(afterVotes.options.every((option) => option.voted && option.voteCount === 1 && option.voterIds.length === 0)).toBe(true);
    expect((await chat.groups.addOption(dung, id, multi.id, 'C')).options).toHaveLength(3);
    // Khoá: chỉ người tạo/trưởng/phó nhóm; sau khoá không bỏ phiếu được.
    await rejects(chat.groups.closePoll(chi, id, multi.id), 403);
    expect((await chat.groups.closePoll(an, id, multi.id)).closed).toBe(true);
    await rejects(chat.groups.vote(dung, id, multi.id, [multi.options[0].id]), 409);
    // Hết hạn tự khoá.
    const expiring = await chat.groups.createPoll(an, id, { question: 'Sắp hết hạn', options: ['X', 'Y'], endsAt: new Date(Date.now() + 60_000).toISOString() });
    await pool.query(`UPDATE chat_schema.polls SET ends_at = now() - interval '1 second' WHERE id = $1`, [expiring.id]);
    expect((await chat.groups.polls(an, id)).find((item) => item.id === expiring.id)?.closed).toBe(true);
    await rejects(chat.groups.createPoll(an, id, { question: 'Quá khứ', options: ['X', 'Y'], endsAt: new Date(Date.now() - 1000).toISOString() }), 400);
    await rejects(chat.groups.deletePoll(chi, id, poll.id), 403);
    await chat.groups.deletePoll(binh, id, poll.id);
    expect((await chat.groups.polls(an, id)).some((item) => item.id === poll.id)).toBe(false);
    await rejects(chat.groups.polls(em, id), 404);
  });

  it('ghi chú/bình chọn chỉ có ở nhóm; 1-1 bị từ chối', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    await rejects(chat.groups.notes(an, direct.id), 400);
    await rejects(chat.groups.createPoll(an, direct.id, { question: 'q', options: ['a', 'b'] }), 400);
  });

  it('tenant chưa chạy migration 0056: đọc ra mặc định/rỗng, ghi trả 503, chat vẫn dùng được', async () => {
    const id = await newGroup();
    await pool.query(`DROP TABLE chat_schema.poll_votes, chat_schema.poll_options, chat_schema.polls, chat_schema.group_notes, chat_schema.join_requests`);
    await pool.query(`ALTER TABLE chat_schema.conversations DROP COLUMN group_settings, DROP COLUMN invite_token`);
    expect((await chat.conversation(binh, id)).groupSettings).toEqual({ membersEditInfo: true, membersPin: true, membersPost: true, joinApproval: false });
    expect(await chat.groups.notes(an, id)).toEqual([]);
    expect(await chat.groups.polls(an, id)).toEqual([]);
    expect((await chat.groups.info(an, id)).inviteToken).toBeNull();
    await rejects(chat.groups.updateSettings(an, id, { membersPost: false }), 503);
    await rejects(chat.groups.createNote(an, id, { body: 'x' }), 503);
    await rejects(chat.groups.createInvite(an, id), 503);
    await chat.send(binh, id, { body: 'Vẫn gửi được' });
    await chat.updateConversation(binh, id, { title: 'Vẫn đổi tên được' });
  });
});
