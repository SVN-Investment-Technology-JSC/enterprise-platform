import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { CallEndedPayload } from '@enterprise-platform/contracts-realtime';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { recordCallMessage } from './call-message.store.js';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '33333333-3333-4333-8333-333333333333';
const CALL_MIGRATION = '0036-chat-call-messages';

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

integration('Thẻ cuộc gọi trong hội thoại (PostgreSQL)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID(), ngoai: randomUUID() };
  const names: Record<keyof typeof ids, string> = { an: 'Nguyễn An', binh: 'Trần Bình', chi: 'Lê Chi', dung: 'Phạm Dũng', ngoai: 'Người Ngoài' };
  const who = Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, principal(id, names[key as keyof typeof ids])])) as Record<keyof typeof ids, TenantUserPrincipal>;
  let admin: Pool;
  let pool: Pool;
  let oldPool: Pool;
  let chat: ChatService;
  let directId: string;
  let groupId: string;

  const root = () => resolve(process.cwd(), '../../../migrations');
  async function createDatabase(name: string, skipCall: boolean): Promise<Pool> {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    await admin.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    const created = new Pool({ connectionString: url.toString(), max: 4 });
    await created.query(await readFile(resolve(root(), 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (skipCall && migration.version === CALL_MIGRATION) continue;
      await created.query(await readFile(resolve(root(), migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await created.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, names[key as keyof typeof ids]],
      );
    }
    return created;
  }

  const ended = (conversationId: string, overrides: Partial<CallEndedPayload> = {}): CallEndedPayload => ({
    callId: randomUUID(),
    conversationId,
    initiatorId: ids.an,
    media: 'video',
    mode: 'pair',
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    answeredAt: new Date(Date.now() - 50_000).toISOString(),
    endedAt: new Date().toISOString(),
    endReason: 'hangup',
    participants: [
      { userId: ids.an, status: 'left', joinedAt: new Date(Date.now() - 60_000).toISOString() },
      { userId: ids.binh, status: 'left', joinedAt: new Date(Date.now() - 50_000).toISOString() },
    ],
    ...overrides,
  });
  const outbox = async (type: string) =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`,
      [type],
    )).rows.map((row) => row.payload.payload);
  const callRows = async (conversationId: string) =>
    (await pool.query(`SELECT * FROM chat_schema.messages WHERE conversation_id = $1 AND kind = 'call'`, [conversationId])).rows;
  const readAll = async (user: keyof typeof ids) => {
    await pool.query(
      `UPDATE chat_schema.members SET last_read_at = clock_timestamp() WHERE user_id = $1 AND conversation_id = ANY($2::uuid[])`,
      [ids[user], [directId, groupId]],
    );
  };

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    pool = await createDatabase(`call_msg_${suffix}`, false);
    oldPool = await createDatabase(`call_msg_old_${suffix}`, true);
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): máy chủ không còn tự tạo cuộc chung nên dựng sẵn để thử các nhánh cũ.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, {} as ChatStorage, () => new Date());
    directId = (await chat.openDirect(who.an, ids.binh)).id;
    groupId = (await chat.createGroup(who.an, { title: 'Ban dự án', memberIds: [ids.binh, ids.chi, ids.dung] })).id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await oldPool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "call_msg_${suffix}" WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS "call_msg_old_${suffix}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    await pool.query('DELETE FROM integration_schema.outbox_events');
  });

  it('cuộc gọi 1-1 có người nhận: đúng MỘT tin loại call do người gọi gửi, body dự phòng, dữ liệu có cấu trúc, hiện trong danh sách tin', async () => {
    const call = ended(directId);
    expect(await recordCallMessage(pool, TENANT, call)).toBe('created');
    const rows = await callRows(directId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sender_id: ids.an, kind: 'call', is_deleted: false, mentions: [] });
    expect(rows[0].body).toMatch(/^Cuộc gọi video · \d\d:\d\d$/);

    const page = await chat.messages(who.binh, directId);
    const message = page.messages.find((m) => m.kind === 'call');
    expect(message).toMatchObject({ senderId: ids.an, kind: 'call', conversationId: directId });
    expect(message?.call).toEqual({
      callId: call.callId,
      media: 'video',
      mode: 'pair',
      initiatorId: ids.an,
      startedAt: call.startedAt,
      answeredAt: call.answeredAt,
      endedAt: call.endedAt,
      durationSeconds: 50,
      endReason: 'hangup',
      participants: [
        { userId: ids.an, status: 'left' },
        { userId: ids.binh, status: 'left' },
      ],
    });
    // Người ngoài hội thoại không thấy.
    await expect(chat.messages(who.ngoai, directId)).rejects.toMatchObject({ status: 404 });
  });

  it('idempotent theo callId: giao lại hoặc phát hai lần chỉ ra một tin, tín hiệu realtime chỉ một lần', async () => {
    const call = ended(directId, { answeredAt: undefined, endReason: 'timeout', participants: [{ userId: ids.an, status: 'left' }, { userId: ids.binh, status: 'missed' }] });
    const before = (await callRows(directId)).length;
    expect(await recordCallMessage(pool, TENANT, call)).toBe('created');
    expect(await recordCallMessage(pool, TENANT, call)).toBe('duplicate');
    const [a, b] = await Promise.all([recordCallMessage(pool, TENANT, ended(directId)), recordCallMessage(pool, TENANT, ended(directId))]);
    expect([a, b]).toEqual(['created', 'created']);
    expect((await callRows(directId)).length).toBe(before + 3);
    const same = ended(directId);
    const raced = await Promise.all([recordCallMessage(pool, TENANT, same), recordCallMessage(pool, TENANT, same), recordCallMessage(pool, TENANT, same)]);
    expect(raced.filter((r) => r === 'created')).toHaveLength(1);
    expect(raced.filter((r) => r === 'duplicate')).toHaveLength(2);
  });

  it('realtime message.created cho thành viên khác (không gồm người gọi), KHÔNG có core.chat.message (không đẩy thông báo chat)', async () => {
    const call = ended(groupId, { participants: [{ userId: ids.an, status: 'left' }, { userId: ids.binh, status: 'left', joinedAt: call0() }, { userId: ids.chi, status: 'missed' }] });
    expect(await recordCallMessage(pool, TENANT, call)).toBe('created');
    const signals = await outbox('core.chat.changed');
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ conversationId: groupId, change: 'message.created', actorUserId: ids.an, audience: 'members' });
    expect([...(signals[0].recipientUserIds as string[])].sort()).toEqual([ids.binh, ids.chi, ids.dung].sort());
    expect(await outbox('core.chat.message')).toHaveLength(0);
    expect(await outbox('core.chat.mention')).toHaveLength(0);
  });

  function call0() {
    return new Date(Date.now() - 50_000).toISOString();
  }

  it('số chưa đọc: chỉ người KHÔNG nghe máy (nhỡ) tăng; người gọi, người đã nhận, người đã từ chối thì không', async () => {
    for (const user of ['an', 'binh', 'chi', 'dung'] as const) await readAll(user);
    const call = ended(groupId, {
      participants: [
        { userId: ids.an, status: 'left', joinedAt: call0() },
        { userId: ids.binh, status: 'left', joinedAt: call0() },
        { userId: ids.chi, status: 'missed' },
        { userId: ids.dung, status: 'left' },
      ],
    });
    expect(await recordCallMessage(pool, TENANT, call)).toBe('created');
    const unread = async (user: keyof typeof ids) => (await chat.conversations(who[user])).items.find((c) => c.id === groupId)?.unreadCount;
    expect(await unread('an')).toBe(0);
    expect(await unread('binh')).toBe(0);
    expect(await unread('dung')).toBe(0);
    expect(await unread('chi')).toBe(1);
    expect((await chat.unread(who.chi)).unreadTotal).toBeGreaterThanOrEqual(1);
    // Đọc hội thoại thì hết chưa đọc.
    await readAll('chi');
    expect(await unread('chi')).toBe(0);
  });

  it('"Đánh dấu đã đọc tất cả" tính cả thẻ cuộc gọi nhỡ', async () => {
    await readAll('binh');
    const call = ended(directId, { answeredAt: undefined, endReason: 'cancelled', participants: [{ userId: ids.an, status: 'left' }, { userId: ids.binh, status: 'missed' }] });
    await recordCallMessage(pool, TENANT, call);
    expect((await chat.conversations(who.binh)).items.find((c) => c.id === directId)?.unreadCount).toBe(1);
    expect((await chat.markAllRead(who.binh)).count).toBeGreaterThanOrEqual(1);
    expect((await chat.conversations(who.binh)).items.find((c) => c.id === directId)?.unreadCount).toBe(0);
  });

  it('xem trước dòng cuối theo góc nhìn từng người ("Cuộc gọi nhỡ" / "Cuộc gọi đã huỷ" / "Cuộc gọi video")', async () => {
    const miss = ended(directId, { answeredAt: undefined, endReason: 'cancelled', participants: [{ userId: ids.an, status: 'left' }, { userId: ids.binh, status: 'missed' }] });
    await recordCallMessage(pool, TENANT, miss);
    const last = async (user: keyof typeof ids) => (await chat.conversations(who[user])).items.find((c) => c.id === directId)?.lastMessage;
    expect(await last('binh')).toMatchObject({ kind: 'call', excerpt: 'Cuộc gọi nhỡ', senderId: ids.an });
    expect((await last('binh'))?.call?.callId).toBe(miss.callId);
    expect(await last('an')).toMatchObject({ kind: 'call', excerpt: 'Cuộc gọi đã huỷ' });
    const done = ended(directId);
    await recordCallMessage(pool, TENANT, done);
    expect(await last('binh')).toMatchObject({ excerpt: 'Cuộc gọi video' });
    expect(await last('an')).toMatchObject({ excerpt: 'Cuộc gọi video' });
  });

  it('không sửa, thu hồi, ghim, thả cảm xúc, chuyển tiếp hay trả lời được thẻ cuộc gọi', async () => {
    const call = ended(directId);
    await recordCallMessage(pool, TENANT, call);
    const messageId = (await callRows(directId)).find((r) => r.call_meta.callId === call.callId).id as string;
    const status = async (promise: Promise<unknown>) => (await promise.then(() => 0, (e: { getStatus?: () => number }) => e.getStatus?.() ?? -1)) as number;
    expect(await status(chat.edit(who.an, messageId, { body: 'sửa' }))).toBe(403);
    expect(await status(chat.recall(who.an, messageId))).toBe(403);
    expect(await status(chat.pinMessage(who.an, messageId))).toBe(400);
    expect(await status(chat.react(who.binh, messageId, 'like'))).toBe(400);
    expect(await status(chat.forwardMessage(who.an, messageId, { conversationIds: [groupId] }))).toBe(404);
    expect(await status(chat.send(who.an, directId, { body: 'trả lời', replyToId: messageId }))).toBe(400);
  });

  it('tìm tin không trả thẻ cuộc gọi (chỉ tin chữ)', async () => {
    const found = await chat.searchMessages(who.an, directId, { q: 'Cuộc gọi' });
    expect(found.messages.filter((m) => m.kind === 'call')).toHaveLength(0);
  });

  it('hội thoại đã mất hoặc cuộc chung toàn công ty: không tạo tin', async () => {
    expect(await recordCallMessage(pool, TENANT, ended(randomUUID()))).toBe('no_conversation');
    const company = await chat.company(who.an);
    expect(await recordCallMessage(pool, TENANT, ended(company.id))).toBe('no_conversation');
  });

  it('ràng buộc DB: call phải có call_meta, text không được có call_meta, loại lạ bị từ chối; callId trùng bị chặn', async () => {
    const insert = (kind: string, meta: unknown) =>
      pool.query(`INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body, call_meta) VALUES ($1, $2, $3, '', $4::jsonb)`, [
        directId,
        ids.an,
        kind,
        meta === null ? null : JSON.stringify(meta),
      ]);
    await expect(insert('call', null)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('text', { callId: randomUUID() })).rejects.toMatchObject({ code: '23514' });
    await expect(insert('khac', null)).rejects.toMatchObject({ code: '23514' });
    const id = randomUUID();
    await insert('call', { callId: id, participants: [] });
    await expect(insert('call', { callId: id, participants: [] })).rejects.toMatchObject({ code: '23505' });
  });

  it('migration 0036 trên DB đã có tin cũ: tin cũ nguyên vẹn, chạy lại được, rồi nhận tin call', async () => {
    const conv = randomUUID();
    await oldPool.query(`INSERT INTO chat_schema.conversations (id, kind, direct_key, created_by) VALUES ($1, 'direct', $2, $3)`, [conv, `${ids.an}:${ids.binh}`, ids.an]);
    await oldPool.query(`INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body) VALUES ($1, $2, 'text', 'tin cũ')`, [conv, ids.an]);
    await oldPool.query(
      `INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body, system_event) VALUES ($1, $2, 'system', '', '{"type":"x"}'::jsonb)`,
      [conv, ids.an],
    );
    // Bản app cũ (chưa có kind call) ghi tin được; kind call bị chặn ở schema cũ.
    await expect(
      oldPool.query(`INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body) VALUES ($1, $2, 'call', '')`, [conv, ids.an]),
    ).rejects.toMatchObject({ code: '23514' });
    const sql = await readFile(resolve(root(), 'tenant/core/0036-chat-call-messages.sql'), 'utf8');
    await oldPool.query(sql);
    await oldPool.query(sql);
    const old = await oldPool.query(`SELECT kind, body, call_meta FROM chat_schema.messages WHERE conversation_id = $1 ORDER BY created_at`, [conv]);
    expect(old.rows).toEqual([
      { kind: 'text', body: 'tin cũ', call_meta: null },
      { kind: 'system', body: '', call_meta: null },
    ]);
    expect(await recordCallMessage(oldPool, TENANT, ended(conv))).toBe('created');
    // Tin text/system vẫn ghi được như cũ sau migration.
    await oldPool.query(`INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body) VALUES ($1, $2, 'text', 'tin mới')`, [conv, ids.an]);
  });
});
