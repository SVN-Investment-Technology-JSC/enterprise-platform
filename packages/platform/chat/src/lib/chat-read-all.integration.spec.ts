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

integration('Đánh dấu đã đọc tất cả của chat core (PostgreSQL)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID() };
  const names: Record<string, string> = { an: 'An', binh: 'Binh', chi: 'Chi', dung: 'Dung' };
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const dung = principal(ids.dung, 'Dung');

  let admin: Pool;
  let pool: Pool;
  let legacyPool: Pool;
  let chat: ChatService;
  let legacyChat: ChatService;
  let clock = new Date('2026-12-02T03:00:00.000Z');
  /** Đẩy đồng hồ của dịch vụ tới trước để qua khoảng chống bấm đúp (2 giây). */
  const tick = () => {
    clock = new Date(clock.getTime() + 5_000);
  };
  const storage = {} as ChatStorage;

  const outbox = async (type: string) =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`,
      [type],
    )).rows.map((row) => row.payload.payload);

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
    pool = await createDatabase(`core_chat_readall_${suffix}`, true);
    legacyPool = await createDatabase(`core_chat_readall_legacy_${suffix}`, false);
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): máy chủ không còn tự tạo cuộc chung nên dựng sẵn để thử các nhánh cũ.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => clock);
    legacyChat = new ChatService(new TestDatabases(legacyPool) as unknown as ChatDatabases, storage, () => clock);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await legacyPool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_readall_${suffix}" WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_readall_legacy_${suffix}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('đọc tới tin mới nhất ở mọi cuộc (kể cả cuộc chung, cuộc tắt thông báo, cuộc đánh dấu chưa đọc), không đụng người khác', async () => {
    const g1 = await chat.createGroup(binh, { title: 'Nhóm 1', memberIds: [ids.chi, ids.dung] });
    const g2 = await chat.createGroup(binh, { title: 'Nhóm 2', memberIds: [ids.chi] });
    const g3 = await chat.createGroup(binh, { title: 'Nhóm 3 (tắt)', memberIds: [ids.chi] });
    const hidden = await chat.createGroup(binh, { title: 'Nhóm ẩn', memberIds: [ids.chi] });
    const direct = await chat.openDirect(dung, ids.chi);
    const company = await chat.company(dung);

    await chat.send(binh, g1.id, { body: '@Chi xem giúp', mentions: [ids.chi] });
    await chat.send(binh, g1.id, { body: 'Tin 2' });
    await chat.send(dung, direct.id, { body: 'Chào Chi' });
    await chat.send(binh, g3.id, { body: 'Tin ở nhóm bị tắt' });
    await chat.send(dung, company.id, { body: 'Thông báo chung' });
    await chat.send(binh, hidden.id, { body: 'Tin trước khi ẩn' });
    await chat.updateConversation(chi, g3.id, { muted: true });
    await chat.updateConversation(chi, hidden.id, { hidden: true });
    // g2 không có tin chưa đọc: chỉ bị "đánh dấu chưa đọc" đánh tay.
    await chat.updateConversation(chi, g2.id, { markedUnread: true });

    const before = await chat.conversations(chi);
    expect(before.unreadTotal).toBeGreaterThan(0);
    expect(before.items.find((item) => item.id === g1.id)?.unreadMentionCount).toBe(1);
    expect(before.items.find((item) => item.id === g2.id)?.markedUnread).toBe(true);
    const dungBefore = (await chat.unread(dung)).unreadTotal;
    expect(dungBefore).toBeGreaterThan(0);
    await pool.query('DELETE FROM integration_schema.outbox_events');

    tick();
    // Cuộc chung, g1, direct, g2 (đánh tay), g3 (tắt thông báo) = 5; cuộc ẩn không tính vào số đếm.
    expect(await chat.markAllRead(chi)).toEqual({ count: 5 });

    const after = await chat.conversations(chi);
    expect(after.unreadTotal).toBe(0);
    for (const item of after.items) {
      expect(item.unreadCount).toBe(0);
      expect(item.unreadMentionCount).toBe(0);
      expect(item.markedUnread).toBeFalsy();
    }
    // Người khác không bị ảnh hưởng.
    expect((await chat.unread(dung)).unreadTotal).toBe(dungBefore);
    // Mốc đọc của Chi ở g1 nằm đúng tại tin mới nhất.
    const mark = await pool.query<{ ok: boolean }>(
      `SELECT m.last_read_at = (SELECT max(created_at) FROM chat_schema.messages x WHERE x.conversation_id = m.conversation_id) AS ok
         FROM chat_schema.members m WHERE m.conversation_id = $1 AND m.user_id = $2`,
      [g1.id, ids.chi],
    );
    expect(mark.rows[0]?.ok).toBe(true);

    // Đúng MỘT tín hiệu `prefs.changed` (chỉ cho chính Chi); "đã xem" chỉ báo cho người khác ở các cuộc nhỏ.
    const prefs = await outbox('core.chat.changed');
    const selfSignals = prefs.filter((p) => p['change'] === 'prefs.changed');
    expect(selfSignals).toHaveLength(1);
    expect(selfSignals[0]?.['recipientUserIds']).toEqual([ids.chi]);
    const reads = prefs.filter((p) => p['change'] === 'read');
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read['messageId']).toEqual(expect.any(String));
      expect(read['recipientUserIds']).not.toContain(ids.chi);
      expect(read['actorUserId']).toBe(ids.chi);
    }
    expect(reads.some((p) => p['conversationId'] === company.id)).toBe(false);

    // Cuộc ẩn vẫn được đánh dấu đọc: khi có tin mới hiện lại thì chỉ có 1 tin chưa đọc, không dính tin cũ.
    await chat.send(binh, hidden.id, { body: 'Tin sau khi ẩn' });
    expect((await chat.conversation(chi, hidden.id)).unreadCount).toBe(1);
  });

  it('bấm lại trong vài giây không làm gì (0); sau đó chỉ đọc tới tin mới nhất tại thời điểm bấm', async () => {
    const group = await chat.createGroup(binh, { title: 'Nhóm đọc dần', memberIds: [ids.chi] });
    await chat.send(binh, group.id, { body: 'Một' });
    tick();
    // Gồm cả cuộc ẩn ở test trước (đã hiện lại vì có tin mới) và nhóm mới này.
    expect(await chat.markAllRead(chi)).toEqual({ count: 2 });
    // Bấm đúp: trả 0 ngay, không đổi gì.
    await chat.send(binh, group.id, { body: 'Hai' });
    expect(await chat.markAllRead(chi)).toEqual({ count: 0 });
    expect((await chat.conversation(chi, group.id)).unreadCount).toBe(1);
    tick();
    expect(await chat.markAllRead(chi)).toEqual({ count: 1 });
    expect((await chat.conversation(chi, group.id)).unreadCount).toBe(0);
    tick();
    // Không còn gì để đánh dấu.
    expect(await chat.markAllRead(chi)).toEqual({ count: 0 });
  });

  it('tin của chính mình và tin hệ thống không làm cuộc trở thành chưa đọc; tin đã xoá không tính', async () => {
    const group = await chat.createGroup(chi, { title: 'Nhóm của Chi', memberIds: [ids.binh] });
    await chat.send(chi, group.id, { body: 'Tin của Chi' });
    const recalled = await chat.send(binh, group.id, { body: 'Sẽ thu hồi' });
    await chat.recall(binh, recalled.message.id);
    tick();
    expect(await chat.markAllRead(chi)).toEqual({ count: 0 });
  });

  it('doanh nghiệp chưa chạy migration 0022 (không có cột tuỳ chọn) vẫn đánh dấu đọc được', async () => {
    const group = await legacyChat.createGroup(binh, { title: 'Nhóm cũ', memberIds: [ids.chi] });
    await legacyChat.send(binh, group.id, { body: 'Tin cũ' });
    expect((await legacyChat.conversation(chi, group.id)).unreadCount).toBe(1);
    tick();
    expect(await legacyChat.markAllRead(chi)).toEqual({ count: 1 });
    expect((await legacyChat.conversation(chi, group.id)).unreadCount).toBe(0);
  });

  it('hiệu năng: một người có 400 cuộc, 8000 tin chưa đọc: đánh dấu hết dưới 300 ms', async () => {
    await pool.query(
      `WITH conv AS (
         INSERT INTO chat_schema.conversations (kind, title, created_by, last_message_at)
         SELECT 'group', 'Tải ' || g, $1, now() + interval '1 second' FROM generate_series(1, 400) g RETURNING id),
       mem AS (
         INSERT INTO chat_schema.members (conversation_id, user_id, role)
         SELECT id, $1::uuid, 'owner' FROM conv UNION ALL SELECT id, $2::uuid, 'member' FROM conv RETURNING 1)
       INSERT INTO chat_schema.messages (conversation_id, sender_id, body, created_at)
       SELECT conv.id, $1, 'tin ' || n, now() + (n || ' milliseconds')::interval FROM conv, generate_series(1, 20) n`,
      [ids.binh, ids.chi],
    );
    await pool.query('ANALYZE chat_schema.messages');
    await pool.query('ANALYZE chat_schema.members');
    expect((await chat.unread(chi)).unreadTotal).toBeGreaterThanOrEqual(8000);
    tick();
    const startedAt = process.hrtime.bigint();
    const result = await chat.markAllRead(chi);
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    // eslint-disable-next-line no-console
    console.log(`markAllRead 400 cuộc / 8000 tin: ${elapsedMs.toFixed(1)} ms (count ${result.count})`);
    expect(result.count).toBeGreaterThanOrEqual(400);
    expect(elapsedMs).toBeLessThan(300);
    expect((await chat.unread(chi)).unreadTotal).toBe(0);
  }, 120_000);
});
