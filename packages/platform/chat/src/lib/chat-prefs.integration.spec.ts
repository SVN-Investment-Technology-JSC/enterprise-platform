import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '22222222-2222-4222-8222-222222222222';
const PREFS_MIGRATION = '0022-chat-conversation-prefs';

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

function principal(userId: string, displayName: string): TenantUserPrincipal {
  return {
    kind: 'tenant-user',
    userId,
    sessionId: randomUUID(),
    email: `${displayName}@test.local`,
    displayName,
    roles: [],
    permissions: [],
    tenantId: TENANT,
    tenantSlug: 'test',
    membershipId: userId,
  };
}

const DAY = 24 * 60 * 60 * 1000;

integration('Tuỳ chọn cuộc trò chuyện kiểu Zalo của chat core (PostgreSQL)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID(), ngoai: randomUUID() };
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const dung = principal(ids.dung, 'Dung');
  const ngoai = principal(ids.ngoai, 'Ngoai');
  const names: Record<string, string> = { an: 'An', binh: 'Binh', chi: 'Chi', dung: 'Dung', ngoai: 'Ngoai' };

  let admin: Pool;
  let pool: Pool;
  let legacyPool: Pool;
  let chat: ChatService;
  let legacyChat: ChatService;
  const storage = {} as ChatStorage;

  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const outbox = async (type: string) =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`,
      [type],
    )).rows.map((row) => row.payload.payload);
  const clearOutbox = () => pool.query('DELETE FROM integration_schema.outbox_events');
  const listIds = async (who: TenantUserPrincipal) => (await chat.conversations(who)).items.map((item) => item.id);

  async function createDatabase(name: string, includePrefs: boolean): Promise<Pool> {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    await admin.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    const created = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await created.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (!includePrefs && migration.version === PREFS_MIGRATION) continue;
      await created.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await created.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
         VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, names[key]],
      );
    }
    return created;
  }

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    pool = await createDatabase(`core_chat_prefs_${suffix}`, true);
    legacyPool = await createDatabase(`core_chat_legacy_${suffix}`, false);
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): máy chủ không còn tự tạo cuộc chung nên dựng sẵn để thử các nhánh cũ.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage);
    legacyChat = new ChatService(new TestDatabases(legacyPool) as unknown as ChatDatabases, storage);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await legacyPool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_prefs_${suffix}" WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_legacy_${suffix}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('ghim: cuộc ghim xếp trước, ghim sau xếp trước; bỏ ghim thì về chỗ cũ', async () => {
    const g1 = await chat.createGroup(binh, { title: 'Nhóm 1', memberIds: [ids.chi] });
    const g2 = await chat.createGroup(binh, { title: 'Nhóm 2', memberIds: [ids.chi] });
    const company = await chat.company(chi);
    // Chưa ghim: cuộc chung trên cùng, rồi theo hoạt động gần nhất (nhóm 2 tạo sau).
    expect(await listIds(chi)).toEqual([company.id, g2.id, g1.id]);

    const pinned = await chat.updateConversation(chi, g1.id, { pinned: true });
    expect(pinned.pinnedAt).toEqual(expect.any(String));
    await chat.updateConversation(chi, g2.id, { pinned: true });
    expect(await listIds(chi)).toEqual([g2.id, g1.id, company.id]);
    expect((await chat.conversation(binh, g1.id)).pinnedAt ?? null).toBeNull();

    const unpinned = await chat.updateConversation(chi, g1.id, { pinned: false });
    expect(unpinned.pinnedAt).toBeNull();
    expect(await listIds(chi)).toEqual([g2.id, company.id, g1.id]);
    await chat.updateConversation(chi, g2.id, { pinned: false });
  });

  it('cuộc chung toàn công ty cũng ghim/ẩn được (tạo dòng thành viên khi cần)', async () => {
    const company = await chat.company(dung);
    const view = await chat.updateConversation(dung, company.id, { pinned: true });
    expect(view.pinnedAt).toEqual(expect.any(String));
    await chat.updateConversation(dung, company.id, { pinned: false });
  });

  it('tắt thông báo có hạn: đang hiệu lực, hết hạn tự bật lại, vô thời hạn, bật lại, đầu vào sai', async () => {
    const direct = await chat.openDirect(dung, ids.chi);
    await chat.send(dung, direct.id, { body: 'Tin 1' });
    const before = (await chat.unread(chi)).unreadTotal;
    await clearOutbox();

    const until = new Date(Date.now() + 3600_000).toISOString();
    const muted = await chat.updateConversation(chi, direct.id, { muted: true, mutedUntil: until });
    expect(muted).toMatchObject({ muted: true, mutedUntil: until });
    expect((await chat.unread(chi)).unreadTotal).toBe(before - 1);
    // Tin mới khi đang tắt: không có thông báo đẩy cho Chi, chỉ gói đổi số trên biểu tượng app.
    await chat.send(dung, direct.id, { body: 'Tin 2' });
    expect(await outbox('core.chat.message')).toEqual([expect.objectContaining({ recipientUserIds: [], silentUserIds: [ids.chi] })]);
    await clearOutbox();

    // Hết hạn (đẩy hạn về quá khứ): tự bật lại không cần tác vụ nền.
    await pool.query(`UPDATE chat_schema.members SET muted_until = now() - interval '1 minute' WHERE conversation_id = $1 AND user_id = $2`, [direct.id, ids.chi]);
    const expired = await chat.conversation(chi, direct.id);
    expect(expired).toMatchObject({ muted: false, mutedUntil: null });
    expect((await chat.unread(chi)).unreadTotal).toBe(before + 1);
    await chat.send(dung, direct.id, { body: 'Tin 3' });
    expect(await outbox('core.chat.message')).toEqual([expect.objectContaining({ recipientUserIds: [ids.chi] })]);

    // Vô thời hạn.
    const forever = await chat.updateConversation(chi, direct.id, { muted: true });
    expect(forever).toMatchObject({ muted: true, mutedUntil: null });
    // Tắt có hạn rồi bật lại: xoá cả hạn.
    await chat.updateConversation(chi, direct.id, { muted: true, mutedUntil: until });
    const back = await chat.updateConversation(chi, direct.id, { muted: false });
    expect(back).toMatchObject({ muted: false, mutedUntil: null });
    const row = await pool.query(`SELECT muted_until FROM chat_schema.members WHERE conversation_id = $1 AND user_id = $2`, [direct.id, ids.chi]);
    expect(row.rows[0].muted_until).toBeNull();

    await rejects(chat.updateConversation(chi, direct.id, { muted: true, mutedUntil: new Date(Date.now() - 1000).toISOString() }), 400);
    await rejects(chat.updateConversation(chi, direct.id, { muted: true, mutedUntil: new Date(Date.now() + 366 * DAY).toISOString() }), 400);
    await rejects(chat.updateConversation(chi, direct.id, { muted: true, mutedUntil: 'không phải ngày' }), 400);
    await rejects(chat.updateConversation(chi, direct.id, { pinned: 'có' as unknown as boolean }), 400);
    await rejects(chat.updateConversation(chi, direct.id, { hidden: 1 as unknown as boolean }), 400);
  });

  it('người được nhắc tên vẫn nhận thông báo khi đang tắt có hạn', async () => {
    const group = await chat.createGroup(binh, { title: 'Nhắc tên', memberIds: [ids.chi, ids.dung] });
    await chat.updateConversation(chi, group.id, { muted: true, mutedUntil: new Date(Date.now() + 3600_000).toISOString() });
    await chat.updateConversation(dung, group.id, { muted: true, mutedUntil: new Date(Date.now() + 3600_000).toISOString() });
    await clearOutbox();
    await chat.send(binh, group.id, { body: 'Chào @Chi', mentions: [ids.chi] });
    expect(await outbox('core.chat.message')).toEqual([expect.objectContaining({ recipientUserIds: [ids.chi] })]);
  });

  it('đánh dấu chưa đọc: tính 1 vào tổng, xoá khi mở/đọc; báo thiết bị khác của chính người đó', async () => {
    const group = await chat.createGroup(binh, { title: 'Chưa đọc', memberIds: [ids.chi] });
    const sent = await chat.send(binh, group.id, { body: 'Đã đọc rồi' });
    await chat.markRead(chi, group.id, sent.message.id);
    const before = (await chat.unread(chi)).unreadTotal;

    await clearOutbox();
    const marked = await chat.updateConversation(chi, group.id, { markedUnread: true });
    expect(marked).toMatchObject({ markedUnread: true, unreadCount: 0 });
    expect((await chat.unread(chi)).unreadTotal).toBe(before + 1);
    // Tín hiệu chỉ tới chính Chi (kể cả người làm), người khác trong nhóm không biết.
    expect(await outbox('core.chat.changed')).toEqual([
      expect.objectContaining({ change: 'prefs.changed', actorUserId: ids.chi, recipientUserIds: [ids.chi] }),
    ]);

    // Đang tắt thông báo thì dấu chưa đọc không vào tổng.
    await chat.updateConversation(chi, group.id, { muted: true });
    expect((await chat.unread(chi)).unreadTotal).toBe(before);
    await chat.updateConversation(chi, group.id, { muted: false });

    const opened = await chat.markRead(chi, group.id, sent.message.id);
    expect(opened.markedUnread).toBe(false);
    expect((await chat.unread(chi)).unreadTotal).toBe(before);
  });

  it('ẩn trò chuyện: biến khỏi danh sách; tin mới, mở/đọc hoặc gửi thì hiện lại', async () => {
    const group = await chat.createGroup(binh, { title: 'Ẩn', memberIds: [ids.chi] });
    const first = await chat.send(binh, group.id, { body: 'Tin đầu' });

    const totalBefore = (await chat.unread(chi)).unreadTotal;
    const hidden = await chat.updateConversation(chi, group.id, { hidden: true });
    expect(hidden.id).toBe(group.id); // phản hồi của chính thao tác vẫn trả cuộc
    expect(await listIds(chi)).not.toContain(group.id);
    expect(await listIds(binh)).toContain(group.id); // người khác không ảnh hưởng
    // Cuộc ẩn không tính vào tổng chưa đọc (tin đầu chưa đọc 1).
    expect((await chat.unread(chi)).unreadTotal).toBe(totalBefore - 1);

    // Tin mới hơn mốc ẩn: hiện lại.
    await chat.send(binh, group.id, { body: 'Tin sau khi ẩn' });
    expect(await listIds(chi)).toContain(group.id);

    // Ẩn lần nữa rồi mở/đọc: hiện lại.
    await chat.updateConversation(chi, group.id, { hidden: true });
    expect(await listIds(chi)).not.toContain(group.id);
    await chat.markRead(chi, group.id, first.message.id);
    expect(await listIds(chi)).toContain(group.id);

    // Ẩn rồi chính người đó gửi: hiện lại.
    await chat.updateConversation(chi, group.id, { hidden: true });
    expect(await listIds(chi)).not.toContain(group.id);
    await chat.send(chi, group.id, { body: 'Mình gửi lại' });
    expect(await listIds(chi)).toContain(group.id);

    // Bỏ ẩn thủ công.
    await chat.updateConversation(chi, group.id, { hidden: true });
    await chat.updateConversation(chi, group.id, { hidden: false });
    expect(await listIds(chi)).toContain(group.id);
  });

  it('xoá hội thoại: ẩn + xoá lịch sử phía mình, không rời nhóm, người khác không đổi, tin mới chỉ kèm tin sau mốc', async () => {
    const group = await chat.createGroup(binh, { title: 'Xoá hội thoại', memberIds: [ids.chi, ids.dung] });
    await chat.send(binh, group.id, { body: 'Tin cũ 1' });
    await chat.send(dung, group.id, { body: 'Tin cũ 2' });
    await chat.updateConversation(chi, group.id, { pinned: true });
    await clearOutbox();

    await chat.deleteConversation(chi, group.id);
    expect(await listIds(chi)).not.toContain(group.id);
    expect((await outbox('core.chat.changed')).filter((p) => p['change'] === 'prefs.changed')).toEqual([
      expect.objectContaining({ recipientUserIds: [ids.chi] }),
    ]);
    // Không rời nhóm: vẫn là thành viên, người khác vẫn thấy đủ và danh sách thành viên giữ nguyên.
    const asChi = await chat.conversation(chi, group.id);
    expect(asChi.memberIds).toHaveLength(3);
    expect(asChi).toMatchObject({ pinnedAt: null, markedUnread: false, lastMessage: null, unreadCount: 0 });
    expect(await listIds(binh)).toContain(group.id);
    expect((await chat.messages(dung, group.id)).messages.map((m) => m.body || m.systemEvent?.type)).toEqual(['group.created', 'Tin cũ 1', 'Tin cũ 2']);
    expect((await chat.messages(chi, group.id)).messages).toEqual([]);

    // Tin mới: cuộc hiện lại, chỉ có tin sau mốc xoá.
    const fresh = await chat.send(binh, group.id, { body: 'Tin sau khi xoá' });
    const list = (await chat.conversations(chi)).items.find((item) => item.id === group.id);
    expect(list).toMatchObject({ unreadCount: 1, lastMessage: expect.objectContaining({ id: fresh.message.id }) });
    expect((await chat.messages(chi, group.id)).messages.map((m) => m.body)).toEqual(['Tin sau khi xoá']);
  });

  it('người ngoài cuộc hoặc cuộc không tồn tại: 404', async () => {
    const group = await chat.createGroup(binh, { title: 'Riêng tư', memberIds: [ids.chi] });
    await rejects(chat.updateConversation(ngoai, group.id, { pinned: true }), 404);
    await rejects(chat.updateConversation(ngoai, group.id, { hidden: true }), 404);
    await rejects(chat.deleteConversation(ngoai, group.id), 404);
    await rejects(chat.deleteConversation(chi, randomUUID()), 404);
    await rejects(chat.updateConversation(chi, 'khong-phai-uuid', { pinned: true }), 400);
  });

  describe('doanh nghiệp chưa chạy migration 0022', () => {
    it('đọc, gửi, đọc tin, tắt thông báo vô thời hạn vẫn chạy; tính năng mới báo 503', async () => {
      const group = await legacyChat.createGroup(binh, { title: 'Cũ', memberIds: [ids.chi] });
      const sent = await legacyChat.send(binh, group.id, { body: 'Tin cũ' });
      const list = (await legacyChat.conversations(chi)).items.find((item) => item.id === group.id);
      expect(list).toMatchObject({ muted: false, mutedUntil: null, pinnedAt: null, markedUnread: false, unreadCount: 1 });

      const muted = await legacyChat.updateConversation(chi, group.id, { muted: true });
      expect(muted).toMatchObject({ muted: true, mutedUntil: null });
      expect((await legacyChat.unread(chi)).unreadTotal).toBe(0);
      await legacyChat.markRead(chi, group.id, sent.message.id);
      await legacyChat.send(chi, group.id, { body: 'Trả lời' });

      await rejects(legacyChat.updateConversation(chi, group.id, { pinned: true }), 503);
      await rejects(legacyChat.updateConversation(chi, group.id, { hidden: true }), 503);
      await rejects(legacyChat.updateConversation(chi, group.id, { muted: true, mutedUntil: new Date(Date.now() + 3600_000).toISOString() }), 503);
      await rejects(legacyChat.deleteConversation(chi, group.id), 503);
    });
  });
});
