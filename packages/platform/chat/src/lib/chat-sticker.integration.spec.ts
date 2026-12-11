import { CHAT_STICKER_FALLBACK_BODY } from '@enterprise-platform/contracts-chat';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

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

/** Nhãn dán trong chat (PostgreSQL thật). */
integration('Nhãn dán trong chat (PostgreSQL)', () => {
  const databaseName = `core_chat_stk_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;

  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };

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
      if (migration.version === '0048-chat-stickers') await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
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

  it('gửi nhãn dán: tin text có chữ dự phòng, `sticker`, đếm chưa đọc và xem trước như tin thường', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const sent = await chat.send(an, direct.id, { body: 'chữ này bị bỏ', sticker: 'noto-1f600' });
    expect(sent.message).toMatchObject({ kind: 'text', body: CHAT_STICKER_FALLBACK_BODY, sticker: 'noto-1f600' });
    expect((await chat.unread(binh)).unreadTotal).toBeGreaterThanOrEqual(1);
    const listed = await chat.messages(binh, direct.id, {});
    expect(listed.messages.at(-1)?.sticker).toBe('noto-1f600');
    const preview = (await chat.conversations(binh)).items.find((c) => c.id === direct.id)?.lastMessage;
    expect(preview?.excerpt).toBe(CHAT_STICKER_FALLBACK_BODY);
  });

  it('id lạ, kèm tệp hoặc vị trí bị từ chối; tin thường không có `sticker`', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    await rejects(chat.send(an, direct.id, { body: '', sticker: 'noto-zzzz' }), 400);
    await rejects(chat.send(an, direct.id, { body: '', sticker: '../../etc/passwd' }), 400);
    await rejects(chat.send(an, direct.id, { body: '', sticker: 'noto-1f600', location: { lat: 1, lng: 2 } }), 400);
    await rejects(chat.send(an, direct.id, { body: '', sticker: 'noto-1f600', attachmentIds: [randomUUID()] }), 400);
    const plain = await chat.send(an, direct.id, { body: 'xin chào' });
    expect(plain.message.sticker).toBeUndefined();
  });

  it('trả lời, thả cảm xúc, ghim, tìm kiếm, chuyển tiếp như tin thường; không sửa được; thu hồi xoá nhãn dán', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const group = await chat.createGroup(an, { title: 'Nhóm thử', memberIds: [ids.binh] });
    const first = await chat.send(binh, direct.id, { body: 'tin gốc' });
    const sent = await chat.send(an, direct.id, { body: '', sticker: 'noto-2764_fe0f', replyToId: first.message.id });
    expect(sent.message.replyTo?.id).toBe(first.message.id);
    expect((await chat.react(binh, sent.message.id, 'love')).reactions[0]?.userIds).toEqual([ids.binh]);
    expect((await chat.pinMessage(an, sent.message.id)).pins.map((p) => p.message.id)).toContain(sent.message.id);
    const found = await chat.searchMessages(an, direct.id, { q: 'Nhãn dán' });
    expect(found.messages.map((m) => m.id)).toContain(sent.message.id);
    await rejects(chat.edit(an, sent.message.id, { body: 'sửa' }), 409);
    const forwarded = await chat.forwardMessage(an, sent.message.id, { conversationIds: [group.id] });
    expect(forwarded.messages[0]).toMatchObject({ sticker: 'noto-2764_fe0f', body: CHAT_STICKER_FALLBACK_BODY, conversationId: group.id });
    const recalled = await chat.recall(an, sent.message.id);
    expect(recalled.isDeleted).toBe(true);
    expect(recalled.sticker).toBeUndefined();
    const stored = await pool.query<{ sticker_id: string | null }>(`SELECT sticker_id FROM chat_schema.messages WHERE id = $1`, [sent.message.id]);
    expect(stored.rows[0]?.sticker_id).toBeNull();
  });
});
