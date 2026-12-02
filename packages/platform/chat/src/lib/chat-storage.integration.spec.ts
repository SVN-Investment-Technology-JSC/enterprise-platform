import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '22222222-2222-4222-8222-222222222222';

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

const storage = {
  async createUploadUrl() {
    return 'https://storage.test/upload';
  },
  async createDownloadUrl() {
    return 'https://storage.test/download';
  },
  async objectMetadata() {
    throw new Error('NotFound');
  },
  async deleteObjects() {
    return { failed: [] };
  },
  async getObject() {
    throw new Error('NotFound');
  },
} as unknown as ChatStorage;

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

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Tối ưu lưu trữ chat lõi (migration 0029/0030): khoá chống gửi trùng tạm thay `client_id`, cột `has_link`, thu hồi xoá sạch ghim.
 * Chạy đủ ba trạng thái trên CÙNG một CSDL: chưa áp 0029 (mã lùi về cách cũ), đã áp 0029, đã áp 0030 (gỡ chỉ mục cũ).
 */
integration('Chat nội bộ: lưu trữ tối ưu (PostgreSQL)', () => {
  const databaseName = `core_chat_storage_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;
  let clock = new Date();
  const ids = { an: randomUUID(), binh: randomUUID() };
  const an = principal(ids.an, 'Nguyễn Văn An');
  const binh = principal(ids.binh, 'Trần Thị Bình');
  let root: string;
  let directId: string;

  const applyMigration = async (prefix: string) => {
    const migration = TENANT_CORE_MIGRATIONS.find((m) => m.version.startsWith(prefix));
    if (!migration) throw new Error(`Không thấy migration ${prefix}`);
    await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
  };
  const rowOf = async (id: string) =>
    (await pool.query<{ client_id: string | null; has_link?: boolean; body: string; is_deleted: boolean }>(
      `SELECT client_id, body, is_deleted${(await hasLinkColumn()) ? ', has_link' : ''} FROM chat_schema.messages WHERE id = $1`,
      [id],
    )).rows[0];
  const hasLinkColumn = async () =>
    (await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'chat_schema' AND table_name = 'messages' AND column_name = 'has_link'`)).rowCount === 1;
  const messageCount = async () => Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM chat_schema.messages WHERE kind = 'text'`)).rows[0].n);
  const indexExists = async (name: string) => (await pool.query(`SELECT 1 FROM pg_indexes WHERE schemaname = 'chat_schema' AND indexname = $1`, [name])).rowCount === 1;
  /** Cho dịch vụ nhận ra migration vừa áp (tenant chưa có tính năng thì hỏi lại sau mỗi phút). */
  const advance = (minutes: number) => {
    clock = new Date(clock.getTime() + minutes * 60_000);
  };

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 6 });
    root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    // CHƯA áp 0029 và 0030: bản mã mới phải chạy bằng cách cũ.
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (migration.version.startsWith('0029-chat-storage') || migration.version.startsWith('0030-chat-drop')) continue;
      await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, key === 'an' ? an.displayName : binh.displayName],
      );
    }
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => clock);
    directId = (await chat.openDirect(an, binh.userId)).id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  it('1. CHƯA áp 0029: gửi lại cùng clientId không tạo tin trùng (cách cũ: cột client_id), liên kết tìm bằng regex', async () => {
    const first = await chat.send(an, directId, { body: 'Xem https://savina.vn/cu nhé', clientId: 'old-1' });
    const retry = await chat.send(an, directId, { body: 'Xem https://savina.vn/cu nhé', clientId: 'old-1' });
    expect(retry.message.id).toBe(first.message.id);
    expect((await rowOf(first.message.id)).client_id).toBe('old-1');
    expect(await hasLinkColumn()).toBe(false);
    const links = await chat.shared(an, directId, { kind: 'link' });
    expect(links.items.length).toBe(1);
  });

  it('2. ĐÃ áp 0029: nhận ra sau tối đa một phút; tin cũ (client_id) vẫn được nhận ra; tin mới dùng bảng khoá tạm', async () => {
    await applyMigration('0029-chat-storage');
    advance(2);
    // has_link của tin cũ được tính bù khi áp migration.
    const legacy = (await pool.query<{ id: string; has_link: boolean }>(`SELECT id, has_link FROM chat_schema.messages WHERE client_id = 'old-1'`)).rows[0];
    expect(legacy.has_link).toBe(true);
    // Gửi lại mã của tin cũ (trong cửa sổ 2 ngày): vẫn trả đúng tin cũ.
    const again = await chat.send(an, directId, { body: 'Xem https://savina.vn/cu nhé', clientId: 'old-1' });
    expect(again.message.id).toBe(legacy.id);
    const before = await messageCount();

    const fresh = await chat.send(an, directId, { body: 'Tài liệu: https://savina.vn/moi', clientId: 'new-1' });
    const retry = await chat.send(an, directId, { body: 'Tài liệu: https://savina.vn/moi', clientId: 'new-1' });
    expect(retry.message.id).toBe(fresh.message.id);
    expect(await messageCount()).toBe(before + 1);
    const row = await rowOf(fresh.message.id);
    expect(row.client_id).toBeNull();
    expect(row.has_link).toBe(true);
    const key = (await pool.query(`SELECT message_id FROM chat_schema.message_client_keys WHERE client_id = 'new-1'`)).rows[0];
    expect(key.message_id).toBe(fresh.message.id);

    // Tin không có liên kết: has_link false; sửa thêm liên kết thì bật, sửa bỏ thì tắt.
    const plain = await chat.send(an, directId, { body: 'Không có gì', clientId: 'new-2' });
    expect((await rowOf(plain.message.id)).has_link).toBe(false);
    await chat.edit(an, plain.message.id, { body: 'Giờ có https://savina.vn/sua' });
    expect((await rowOf(plain.message.id)).has_link).toBe(true);
    await chat.edit(an, plain.message.id, { body: 'Lại không có' });
    expect((await rowOf(plain.message.id)).has_link).toBe(false);

    const links = await chat.shared(an, directId, { kind: 'link' });
    expect(links.items.length).toBe(2);
  });

  it('3. hai yêu cầu cùng clientId chạy đồng thời chỉ tạo một tin', async () => {
    const before = await messageCount();
    const [a, b] = await Promise.all([
      chat.send(an, directId, { body: 'Đồng thời', clientId: 'race-1' }),
      chat.send(an, directId, { body: 'Đồng thời', clientId: 'race-1' }),
    ]);
    expect(a.message.id).toBe(b.message.id);
    expect(await messageCount()).toBe(before + 1);
  });

  it('4. ĐÃ áp 0030: gỡ chỉ mục cũ mà vẫn chống trùng và vẫn liệt kê liên kết', async () => {
    expect(await indexExists('uq_chat_messages_client')).toBe(true);
    expect(await indexExists('idx_chat_messages_links')).toBe(true);
    await applyMigration('0030-chat-drop');
    expect(await indexExists('uq_chat_messages_client')).toBe(false);
    expect(await indexExists('idx_chat_messages_links')).toBe(false);
    expect(await indexExists('idx_chat_messages_has_link')).toBe(true);
    const before = await messageCount();
    const first = await chat.send(an, directId, { body: 'Sau 0030 https://savina.vn/x', clientId: 'post-1' });
    const retry = await chat.send(an, directId, { body: 'Sau 0030 https://savina.vn/x', clientId: 'post-1' });
    expect(retry.message.id).toBe(first.message.id);
    expect(await messageCount()).toBe(before + 1);
    // Tin cũ gửi bằng client_id vẫn nhận ra (dùng chỉ mục theo cuộc + thời gian, không cần chỉ mục duy nhất).
    const legacy = await chat.send(an, directId, { body: 'Xem https://savina.vn/cu nhé', clientId: 'old-1' });
    expect((await rowOf(legacy.message.id)).client_id).toBe('old-1');
    expect((await chat.shared(an, directId, { kind: 'link' })).items.length).toBe(3);
    // Migration chạy lại nhiều lần vẫn an toàn.
    await applyMigration('0029-chat-storage');
    await applyMigration('0030-chat-drop');
  });

  it('5. khoá quá 2 ngày được dọn theo lô; gửi lại mã đã hết hạn là tin mới', async () => {
    await pool.query(`UPDATE chat_schema.message_client_keys SET created_at = now() - interval '3 days' WHERE client_id IN ('new-1', 'new-2')`);
    advance(11);
    await chat.send(an, directId, { body: 'Kích hoạt dọn', clientId: 'trigger-1' });
    for (let i = 0; i < 40; i += 1) {
      const left = Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM chat_schema.message_client_keys WHERE client_id IN ('new-1', 'new-2')`)).rows[0].n);
      if (left === 0) break;
      await sleep(50);
    }
    expect((await pool.query(`SELECT 1 FROM chat_schema.message_client_keys WHERE client_id IN ('new-1', 'new-2')`)).rowCount).toBe(0);
    // Khoá còn hạn (trigger-1) không bị dọn.
    expect((await pool.query(`SELECT 1 FROM chat_schema.message_client_keys WHERE client_id = 'trigger-1'`)).rowCount).toBe(1);
    const before = await messageCount();
    await chat.send(an, directId, { body: 'Mã cũ đã hết hạn', clientId: 'new-1' });
    expect(await messageCount()).toBe(before + 1);
  });

  it('6. thu hồi xoá sạch nội dung, ghim, cảm xúc và tắt has_link', async () => {
    const sent = await chat.send(an, directId, { body: 'Sẽ thu hồi https://savina.vn/thuhoi', clientId: 'recall-1' });
    await chat.react(binh, sent.message.id, 'like');
    await chat.pinMessage(binh, sent.message.id);
    expect((await pool.query(`SELECT 1 FROM chat_schema.reactions WHERE message_id = $1`, [sent.message.id])).rowCount).toBe(1);
    expect((await pool.query(`SELECT 1 FROM chat_schema.pinned_messages WHERE message_id = $1`, [sent.message.id])).rowCount).toBe(1);
    await chat.recall(an, sent.message.id);
    const row = await rowOf(sent.message.id);
    expect(row.body).toBe('');
    expect(row.is_deleted).toBe(true);
    expect(row.has_link).toBe(false);
    expect((await pool.query(`SELECT 1 FROM chat_schema.reactions WHERE message_id = $1`, [sent.message.id])).rowCount).toBe(0);
    expect((await pool.query(`SELECT 1 FROM chat_schema.pinned_messages WHERE message_id = $1`, [sent.message.id])).rowCount).toBe(0);
    const links = await chat.shared(an, directId, { kind: 'link' });
    expect(links.items.some((item) => JSON.stringify(item).includes('thuhoi'))).toBe(false);
  });

  it('7. tìm tin vẫn đúng (ILIKE) với chỉ mục trigram nếu có', async () => {
    const trigram = (await pool.query(`SELECT 1 FROM pg_indexes WHERE schemaname = 'chat_schema' AND indexname = 'idx_chat_messages_body_trgm'`)).rowCount === 1;
    // Trên PostgreSQL thử nghiệm có contrib thì chỉ mục phải được tạo; không có thì migration bỏ qua êm (test vẫn chạy được).
    const ext = (await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm'`)).rowCount === 1;
    expect(trigram).toBe(ext);
    const found = await chat.searchMessages(an, directId, { q: 'savina.vn/moi' });
    expect(found.messages.length).toBe(1);
    expect((await chat.searchMessages(an, directId, { q: 'không-có-từ-này-đâu' })).messages.length).toBe(0);
  });
});
