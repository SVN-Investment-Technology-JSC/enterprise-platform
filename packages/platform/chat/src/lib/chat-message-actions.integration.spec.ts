import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CHAT_SAVED_MESSAGES_MAX } from '@enterprise-platform/contracts-chat';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { parseMessageCryptoConfig, setMessageCryptoConfigForTests } from '@enterprise-platform/contracts-integration/message-crypto';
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

/** Thao tác tin theo từng người (migration 0095): xoá chỉ ở phía tôi, lưu tin nhắn, đánh dấu chưa đọc từ tin này (PostgreSQL thật). */
integration('Chat nội bộ: xoá ở phía tôi, lưu tin, chưa đọc từ tin (PostgreSQL)', () => {
  const databaseName = `core_chat_act_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;

  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const dung = principal(ids.dung, 'Dung');
  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const selfSignals = async () =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.changed' ORDER BY occurred_at, id`)).rows
      .map((row) => row.payload.payload)
      .filter((payload) => payload.change === 'prefs.changed');
  /** Thời điểm lưu làm tròn mili giây: chờ chút giữa các lần lưu khi thứ tự quan trọng. */
  const tick = () => new Promise((done) => setTimeout(done, 5));
  const row = async (viewer: TenantUserPrincipal, conversationId: string) => (await chat.conversations(viewer)).items.find((item) => item.id === conversationId);
  const pageIds = async (viewer: TenantUserPrincipal, conversationId: string) => (await chat.messages(viewer, conversationId, {})).messages.map((message) => message.id);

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
      if (migration.version === '0095-chat-luu-an-tin') await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', 'active', true)`, [id, `${key}@test.local`]);
    }
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): dựng sẵn để thử nhánh cuộc chung không có dòng thành viên.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
  }, 120_000);

  afterAll(async () => {
    setMessageCryptoConfigForTests(null);
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    await pool.query('DELETE FROM integration_schema.outbox_events');
  });

  it('xoá chỉ ở phía tôi: chỉ người gọi không thấy (trang tin, tìm kiếm, ghim, liên kết); người kia vẫn thấy đủ; báo thiết bị khác của chính mình', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const m1 = (await chat.send(binh, direct.id, { body: 'Một' })).message;
    const m2 = (await chat.send(an, direct.id, { body: 'Hai' })).message;
    const m3 = (await chat.send(binh, direct.id, { body: 'Ba xem https://example.com/ba' })).message;
    await chat.pinMessage(binh, m3.id);
    await pool.query('DELETE FROM integration_schema.outbox_events');

    await chat.hideMessage(an, m3.id);
    expect(await pageIds(an, direct.id)).toEqual([m1.id, m2.id]);
    expect(await pageIds(binh, direct.id)).toEqual([m1.id, m2.id, m3.id]);
    // Tin ghim là của cả cuộc, nhưng tin đã ẩn không hiện với riêng người ẩn.
    expect((await chat.messages(an, direct.id, {})).pins ?? []).toEqual([]);
    expect(((await chat.messages(binh, direct.id, {})).pins ?? []).map((pin) => pin.message.id)).toEqual([m3.id]);
    expect((await chat.searchMessages(an, direct.id, { q: 'Ba' })).messages).toEqual([]);
    expect((await chat.searchMessages(binh, direct.id, { q: 'Ba' })).messages.map((message) => message.id)).toEqual([m3.id]);
    expect((await chat.shared(an, direct.id, { kind: 'link' })).items).toEqual([]);
    expect((await chat.shared(binh, direct.id, { kind: 'link' })).items.map((item) => item.messageId)).toEqual([m3.id]);

    const signals = await selfSignals();
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ conversationId: direct.id, recipientUserIds: [ids.an], actorUserId: ids.an });
    // Gọi lại: không đổi gì, không báo thêm.
    await chat.hideMessage(an, m3.id);
    expect(await selfSignals()).toHaveLength(1);
  });

  it('xoá chỉ ở phía tôi: tin cuối ở danh sách cuộc của người gọi lùi về tin chưa ẩn; số chưa đọc (cả số trên biểu tượng app) bỏ tin đã ẩn', async () => {
    const direct = await chat.openDirect(chi, ids.binh);
    const c1 = (await chat.send(chi, direct.id, { body: 'Chi hỏi' })).message;
    const b1 = (await chat.send(binh, direct.id, { body: 'Bình trả lời' })).message;
    await chat.markRead(chi, direct.id, b1.id);
    expect((await row(chi, direct.id))?.lastMessage?.id).toBe(b1.id);

    await chat.hideMessage(chi, b1.id);
    expect((await row(chi, direct.id))?.lastMessage?.id).toBe(c1.id);
    expect((await chat.conversation(chi, direct.id)).lastMessage?.id).toBe(c1.id);
    expect((await chat.messages(chi, direct.id, {})).conversation.lastMessage?.id).toBe(c1.id);
    // Người kia vẫn thấy tin cuối thật.
    expect((await row(binh, direct.id))?.lastMessage?.id).toBe(b1.id);
    // Thứ tự danh sách vẫn theo tin mới nhất của cả cuộc.
    expect((await row(chi, direct.id))?.lastMessageAt).toBe((await row(binh, direct.id))?.lastMessageAt);

    // Tin chưa đọc bị ẩn thì không còn tính chưa đọc.
    const b2 = (await chat.send(binh, direct.id, { body: 'Tin mới @Chi', mentions: [ids.chi] })).message;
    expect(await row(chi, direct.id)).toMatchObject({ unreadCount: 1, unreadMentionCount: 1 });
    const before = (await chatUnreadTotals(pool, [ids.chi])).get(ids.chi) ?? 0;
    await chat.hideMessage(chi, b2.id);
    expect(await row(chi, direct.id)).toMatchObject({ unreadCount: 0, unreadMentionCount: 0 });
    expect((await chatUnreadTotals(pool, [ids.chi])).get(ids.chi)).toBe(before - 1);
    expect((await row(binh, direct.id))?.lastMessage?.id).toBe(b2.id);

    // Ẩn hết thì tin cuối là null nhưng cuộc vẫn trong danh sách.
    await chat.hideMessage(chi, c1.id);
    const empty = await row(chi, direct.id);
    expect(empty).toBeDefined();
    expect(empty?.lastMessage).toBeNull();
  });

  it('xoá chỉ ở phía tôi: được với tin đã thu hồi và tin hệ thống; người ngoài cuộc, tin trước mốc xoá lịch sử, mã sai đều bị từ chối', async () => {
    const group = await chat.createGroup(an, { title: 'Nhóm ẩn', memberIds: [ids.binh] });
    const system = (await chat.messages(an, group.id, {})).messages.find((message) => message.kind === 'system');
    expect(system).toBeDefined();
    const recalled = (await chat.send(binh, group.id, { body: 'Sẽ thu hồi' })).message;
    await chat.recall(binh, recalled.id);
    await chat.hideMessage(an, recalled.id);
    await chat.hideMessage(an, system?.id as string);
    expect(await pageIds(an, group.id)).not.toContain(recalled.id);
    expect(await pageIds(binh, group.id)).toContain(recalled.id);

    const kept = (await chat.send(binh, group.id, { body: 'Còn đây' })).message;
    // Người ngoài cuộc: 404 như tin không tồn tại (cả lưu và đánh dấu chưa đọc).
    await rejects(chat.hideMessage(chi, kept.id), 404);
    await rejects(chat.saveMessage(chi, kept.id, true), 404);
    await rejects(chat.saveMessage(chi, kept.id, false), 404);
    await rejects(chat.markUnreadFrom(chi, kept.id), 404);
    await rejects(chat.hideMessage(an, randomUUID()), 404);
    await rejects(chat.hideMessage(an, 'khong-phai-uuid'), 400);
    // Đã ẩn rồi thì không lưu / đánh dấu chưa đọc từ tin đó được (không còn thấy).
    await rejects(chat.saveMessage(an, recalled.id, true), 404);
    await rejects(chat.markUnreadFrom(an, recalled.id), 404);
    // Tin trước mốc "Xoá lịch sử" của mình: không còn thấy.
    await chat.clearHistory(binh, group.id);
    await rejects(chat.hideMessage(binh, kept.id), 404);
    await rejects(chat.saveMessage(binh, kept.id, true), 404);
    // Rời nhóm: không vào được nữa.
    await chat.leave(binh, group.id);
    await rejects(chat.hideMessage(binh, kept.id), 404);
  });

  it('lưu tin nhắn: lưu/bỏ lưu, dấu `saved` chỉ người lưu thấy, danh sách mới lưu trước, phân trang, lọc theo cuộc, tên cuộc', async () => {
    const group = await chat.createGroup(an, { title: 'Nhóm lưu', memberIds: [ids.binh, ids.chi] });
    const direct = await chat.openDirect(an, ids.dung);
    const g1 = (await chat.send(binh, group.id, { body: 'Tin nhóm 1' })).message;
    const g2 = (await chat.send(chi, group.id, { body: 'Tin nhóm 2' })).message;
    const g3 = (await chat.send(an, group.id, { body: 'Tin nhóm 3 của mình' })).message;
    const d1 = (await chat.send(dung, direct.id, { body: 'Tin 1-1' })).message;
    await pool.query('DELETE FROM integration_schema.outbox_events');

    const first = await chat.saveMessage(an, g2.id, true);
    expect(first).toMatchObject({ messageId: g2.id, saved: true });
    expect(Number.isFinite(Date.parse(first.savedAt ?? ''))).toBe(true);
    await tick();
    await chat.saveMessage(an, g1.id, true);
    await tick();
    await chat.saveMessage(an, d1.id, true);
    await tick();
    await chat.saveMessage(an, g3.id, true);
    expect(await selfSignals()).toHaveLength(4);
    expect((await selfSignals()).every((signal) => (signal.recipientUserIds as string[]).join() === ids.an)).toBe(true);
    // Lưu lại: giữ thời điểm cũ, không báo thêm.
    expect(await chat.saveMessage(an, g2.id, true)).toEqual(first);
    expect(await selfSignals()).toHaveLength(4);

    // Dấu `saved` trên tin của người lưu (trang tin, kết quả thao tác); người khác không thấy.
    const mine = (await chat.messages(an, group.id, {})).messages;
    expect(mine.filter((message) => message.saved).map((message) => message.id).sort()).toEqual([g1.id, g2.id, g3.id].sort());
    expect((await chat.messages(binh, group.id, {})).messages.some((message) => message.saved)).toBe(false);
    expect((await chat.react(an, g1.id, 'like')).saved).toBe(true);
    expect((await chat.react(binh, g1.id, 'love')).saved).toBeUndefined();
    expect((await chat.searchMessages(an, group.id, { q: 'nhóm 2' })).messages[0]?.saved).toBe(true);

    // Danh sách: mới lưu trước.
    const all = await chat.savedMessages(an);
    expect(all.items.map((item) => item.message.id)).toEqual([g3.id, d1.id, g1.id, g2.id]);
    expect(all.hasMore).toBe(false);
    expect(all.nextBefore).toBeNull();
    expect(all.items.every((item) => item.message.saved === true)).toBe(true);
    expect(all.items[0]).toMatchObject({ conversationId: group.id, conversationKind: 'group', conversationTitle: 'Nhóm lưu', peerUserId: null });
    expect(all.items[0]?.message.body).toBe('Tin nhóm 3 của mình');
    expect(all.items[1]).toMatchObject({ conversationId: direct.id, conversationKind: 'direct', conversationTitle: null, peerUserId: ids.dung });
    expect(all.items[3]?.savedAt).toBe(first.savedAt);
    // Người khác không thấy tin mình lưu.
    expect((await chat.savedMessages(binh)).items).toEqual([]);

    // Phân trang theo mốc mờ, không trùng không sót.
    const page1 = await chat.savedMessages(an, { limit: '3' });
    expect(page1.items.map((item) => item.message.id)).toEqual([g3.id, d1.id, g1.id]);
    expect(page1.hasMore).toBe(true);
    const page2 = await chat.savedMessages(an, { limit: '3', before: page1.nextBefore });
    expect(page2.items.map((item) => item.message.id)).toEqual([g2.id]);
    expect(page2.hasMore).toBe(false);
    // Mục cuối trang trước bị bỏ lưu trong lúc cuộn: trang kế vẫn đúng (mốc không phụ thuộc dòng còn hay mất).
    await chat.saveMessage(an, g1.id, false);
    expect((await chat.savedMessages(an, { limit: '3', before: page1.nextBefore })).items.map((item) => item.message.id)).toEqual([g2.id]);
    await rejects(chat.savedMessages(an, { before: 'sai-moc' }), 400);

    // Lọc theo cuộc; cuộc không vào được: 404.
    expect((await chat.savedMessages(an, { conversationId: direct.id })).items.map((item) => item.message.id)).toEqual([d1.id]);
    await rejects(chat.savedMessages(chi, { conversationId: direct.id }), 404);

    // Bỏ lưu.
    expect(await chat.saveMessage(an, g3.id, false)).toEqual({ messageId: g3.id, saved: false, savedAt: null });
    expect((await chat.savedMessages(an)).items.map((item) => item.message.id)).toEqual([d1.id, g2.id]);
    expect((await chat.messages(an, group.id, {})).messages.find((message) => message.id === g3.id)?.saved).toBeUndefined();
  });

  it('lưu tin nhắn: tin hệ thống 400, tin đã thu hồi 409 và rời khỏi danh sách; xoá ở phía tôi bỏ lưu; rời nhóm thì tin của nhóm không còn trong danh sách', async () => {
    const group = await chat.createGroup(binh, { title: 'Nhóm thu hồi', memberIds: [ids.chi, ids.dung] });
    const system = (await chat.messages(chi, group.id, {})).messages.find((message) => message.kind === 'system');
    await rejects(chat.saveMessage(chi, system?.id as string, true), 400);

    const x = (await chat.send(binh, group.id, { body: 'Sẽ thu hồi' })).message;
    const y = (await chat.send(binh, group.id, { body: 'Sẽ ẩn' })).message;
    const z = (await chat.send(binh, group.id, { body: 'Ở lại' })).message;
    await chat.saveMessage(chi, x.id, true);
    await tick();
    await chat.saveMessage(chi, y.id, true);
    await tick();
    await chat.saveMessage(chi, z.id, true);
    await chat.recall(binh, x.id);
    await rejects(chat.saveMessage(dung, x.id, true), 409);
    // Tin đã thu hồi: không hiện trong danh sách (bỏ lưu vẫn được).
    expect((await chat.savedMessages(chi)).items.map((item) => item.message.id)).toEqual([z.id, y.id]);
    expect((await chat.saveMessage(chi, x.id, false)).saved).toBe(false);
    // Xoá ở phía tôi: bỏ lưu luôn.
    await chat.hideMessage(chi, y.id);
    expect((await chat.savedMessages(chi)).items.map((item) => item.message.id)).toEqual([z.id]);
    expect((await pool.query(`SELECT 1 FROM chat_schema.saved_messages WHERE user_id = $1 AND message_id = $2`, [ids.chi, y.id])).rowCount).toBe(0);
    // Rời nhóm: tin của nhóm không còn trong danh sách; lọc theo nhóm: 404.
    await chat.leave(chi, group.id);
    expect((await chat.savedMessages(chi)).items).toEqual([]);
    await rejects(chat.savedMessages(chi, { conversationId: group.id }), 404);
  });

  it(`lưu tin nhắn: tối đa ${CHAT_SAVED_MESSAGES_MAX} tin mỗi người (409), tin đã thu hồi không tính`, async () => {
    const direct = await chat.openDirect(dung, ids.chi);
    const bulk = await pool.query<{ id: string }>(
      `INSERT INTO chat_schema.messages (conversation_id, sender_id, body) SELECT $1, $2, 'tin ' || g FROM generate_series(1, $3::int) g RETURNING id`,
      [direct.id, ids.chi, CHAT_SAVED_MESSAGES_MAX],
    );
    await pool.query(
      `INSERT INTO chat_schema.saved_messages (user_id, message_id, conversation_id) SELECT $1, unnest($2::uuid[]), $3`,
      [ids.dung, bulk.rows.map((r) => r.id), direct.id],
    );
    const extra = (await chat.send(chi, direct.id, { body: 'Tin thứ 1001' })).message;
    await tick();
    await rejects(chat.saveMessage(dung, extra.id, true), 409);
    await pool.query(`UPDATE chat_schema.messages SET is_deleted = true WHERE id = $1`, [bulk.rows[0]?.id]);
    expect((await chat.saveMessage(dung, extra.id, true)).saved).toBe(true);
    await rejects(chat.saveMessage(dung, (await chat.send(chi, direct.id, { body: 'Tin nữa' })).message.id, true), 409);
    // Danh sách vẫn phân trang được với nhiều tin.
    const page = await chat.savedMessages(dung, { limit: '100' });
    expect(page.items).toHaveLength(100);
    expect(page.items[0]?.message.id).toBe(extra.id);
    expect(page.hasMore).toBe(true);
  });

  it('đánh dấu chưa đọc từ tin này: lùi mốc đọc tới ngay trước tin (chỉ lùi), tin của mình không tính, bật dấu chưa đọc; đọc lại là hết', async () => {
    const direct = await chat.openDirect(binh, ids.dung);
    const d1 = (await chat.send(dung, direct.id, { body: 'D1' })).message;
    const b1 = (await chat.send(binh, direct.id, { body: 'B1' })).message;
    const d2 = (await chat.send(dung, direct.id, { body: 'D2' })).message;
    const d3 = (await chat.send(dung, direct.id, { body: 'D3' })).message;
    await chat.markRead(binh, direct.id, d3.id);
    expect(await row(binh, direct.id)).toMatchObject({ unreadCount: 0, markedUnread: false });
    await pool.query('DELETE FROM integration_schema.outbox_events');

    expect(await chat.markUnreadFrom(binh, d1.id)).toEqual({ conversationId: direct.id, unreadCount: 3 });
    expect(await row(binh, direct.id)).toMatchObject({ unreadCount: 3, markedUnread: true });
    const signals = await selfSignals();
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ conversationId: direct.id, recipientUserIds: [ids.binh] });
    // Người kia không bị ảnh hưởng.
    expect(await row(dung, direct.id)).toMatchObject({ markedUnread: false });
    // Chỉ lùi: đánh dấu từ tin mới hơn không làm mốc tiến lên.
    expect((await chat.markUnreadFrom(binh, d3.id)).unreadCount).toBe(3);
    // Đọc lại: hết chưa đọc và hết dấu.
    await chat.markRead(binh, direct.id, d3.id);
    expect(await row(binh, direct.id)).toMatchObject({ unreadCount: 0, markedUnread: false });
    // Từ tin của chính mình: chỉ đếm tin của người kia sau đó.
    expect((await chat.markUnreadFrom(binh, b1.id)).unreadCount).toBe(2);
    await chat.markRead(binh, direct.id, d3.id);
    // Tin chưa đọc mình đã ẩn thì không tính.
    await chat.hideMessage(binh, d2.id);
    expect((await chat.markUnreadFrom(binh, d1.id)).unreadCount).toBe(2);
    await chat.markRead(binh, direct.id, d3.id);
  });

  it('đánh dấu chưa đọc từ tin này ở cuộc chung chưa có dòng thành viên: tạo dòng, đếm tin của người khác', async () => {
    const company = await chat.company(binh);
    const sent = (await chat.send(binh, company.id, { body: 'Thông báo chung' })).message;
    await pool.query(`DELETE FROM chat_schema.members WHERE conversation_id = $1 AND user_id = $2`, [company.id, ids.dung]);
    const result = await chat.markUnreadFrom(dung, sent.id);
    expect(result.conversationId).toBe(company.id);
    expect(result.unreadCount).toBeGreaterThanOrEqual(1);
    expect((await row(dung, company.id))?.markedUnread).toBe(true);
    await chat.markRead(dung, company.id, sent.id);
    expect(await row(dung, company.id)).toMatchObject({ unreadCount: 0, markedUnread: false });
  });

  it('tenant chưa chạy migration 0095: đọc như chưa lưu/ẩn gì (không lỗi), lưu và ẩn trả 503, đánh dấu chưa đọc vẫn được', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const target = (await chat.send(binh, direct.id, { body: 'Chưa có bảng https://example.com/x' })).message;
    await pool.query('ALTER TABLE chat_schema.saved_messages RENAME TO saved_messages_off');
    await pool.query('ALTER TABLE chat_schema.message_hides RENAME TO message_hides_off');
    try {
      const fresh = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
      const page = await fresh.messages(an, direct.id, {});
      expect(page.messages.map((message) => message.id)).toContain(target.id);
      expect(page.messages.some((message) => 'saved' in message)).toBe(false);
      expect((await fresh.conversations(an)).items.find((item) => item.id === direct.id)?.lastMessage?.id).toBe(target.id);
      expect((await fresh.searchMessages(an, direct.id, { q: 'Chưa có bảng' })).messages.map((message) => message.id)).toEqual([target.id]);
      expect((await fresh.shared(an, direct.id, { kind: 'link' })).items.map((item) => item.messageId)).toContain(target.id);
      expect(await fresh.savedMessages(an)).toEqual({ items: [], hasMore: false, nextBefore: null });
      expect((await fresh.react(an, target.id, 'like')).saved).toBeUndefined();
      expect((await chatUnreadTotals(pool, [ids.an])).has(ids.an)).toBe(true);
      await rejects(fresh.hideMessage(an, target.id), 503);
      await rejects(fresh.saveMessage(an, target.id, true), 503);
      await rejects(fresh.saveMessage(an, target.id, false), 503);
      expect((await fresh.markUnreadFrom(an, target.id)).unreadCount).toBeGreaterThanOrEqual(1);
      await fresh.markRead(an, direct.id, target.id);
    } finally {
      await pool.query('ALTER TABLE chat_schema.saved_messages_off RENAME TO saved_messages');
      await pool.query('ALTER TABLE chat_schema.message_hides_off RENAME TO message_hides');
    }
  });

  it('tin mã hoá khi lưu: danh sách tin đã lưu trả bản rõ như trang tin', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}` }));
    try {
      const direct = await chat.openDirect(an, ids.chi);
      const secret = (await chat.send(chi, direct.id, { body: 'Mật khẩu wifi là abc123' })).message;
      const raw = (await pool.query<{ body: string }>(`SELECT body FROM chat_schema.messages WHERE id = $1`, [secret.id])).rows[0]?.body;
      expect(raw).not.toContain('abc123');
      await chat.saveMessage(an, secret.id, true);
      const saved = (await chat.savedMessages(an, { conversationId: direct.id })).items[0]?.message;
      const inPage = (await chat.messages(an, direct.id, {})).messages.find((message) => message.id === secret.id);
      expect(saved?.body).toBe('Mật khẩu wifi là abc123');
      expect(saved).toEqual(inPage);
    } finally {
      setMessageCryptoConfigForTests(null);
    }
  });
});
