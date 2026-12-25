import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { Pool, type PoolClient } from 'pg';
import { CHAT_DEDUP_INLINE_MAX_BYTES } from './chat-content-hash.js';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '33333333-3333-4333-8333-333333333333';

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

/** Kho trong bộ nhớ: URL tải lên là `memory://<khoá>`, "tải lên" = ghi thẳng vào Map. */
class MemoryStorage implements ChatStorage {
  readonly objects = new Map<string, Buffer>();
  readonly deleted: string[] = [];
  failStream = false;
  async createUploadUrl(input: { readonly key: string }) {
    return `memory://${input.key}`;
  }
  async createDownloadUrl(key: string) {
    return `memory://${key}`;
  }
  async objectMetadata(key: string) {
    const body = this.objects.get(key);
    if (!body) throw new Error('NotFound');
    return { sizeBytes: body.length, contentType: 'application/octet-stream' };
  }
  async deleteObjects(keys: readonly string[]) {
    for (const key of keys) {
      if (this.objects.delete(key)) this.deleted.push(key);
    }
    return { failed: [] };
  }
  async getObject(key: string) {
    const body = this.objects.get(key);
    if (!body) throw new Error('NotFound');
    return { body: new Uint8Array(body), contentType: 'application/octet-stream' };
  }
  async openStream(key: string) {
    if (this.failStream) throw new Error('Kho lỗi');
    const body = this.objects.get(key);
    if (!body) throw new Error('NotFound');
    const half = Math.floor(body.length / 2);
    return { body: Readable.from([body.subarray(0, half), body.subarray(half)]) };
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

/**
 * Khử trùng tệp chat theo nội dung (migration 0086): máy chủ tự tính SHA-256 sau khi tải lên, bản trùng trong tenant trỏ về object cũ,
 * object chỉ bị xoá khi không còn bản ghi nào trỏ tới; quyền xem vẫn theo bản ghi của từng hội thoại.
 */
integration('Chat nội bộ: không lưu trùng tệp (PostgreSQL)', () => {
  const databaseName = `core_chat_dedup_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;
  const storage = new MemoryStorage();
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Bình');
  const chi = principal(ids.chi, 'Chi');
  const dung = principal(ids.dung, 'Dũng');
  let anBinh: string;
  let binhChi: string;

  const upload = async (who: TenantUserPrincipal, conversationId: string, bytes: Buffer, fileName = 'anh.jpg') => {
    const started = await chat.initiateAttachment(who, { conversationId, fileName, contentType: 'image/jpeg', sizeBytes: bytes.length });
    storage.objects.set(started.uploadUrl.slice('memory://'.length), bytes);
    await chat.completeAttachment(who, started.attachment.id);
    return started.attachment.id;
  };
  const sendWith = async (who: TenantUserPrincipal, conversationId: string, attachmentId: string) =>
    (await chat.send(who, conversationId, { body: '', attachmentIds: [attachmentId], clientId: randomUUID() })).message;
  const rowOf = async (id: string) =>
    (await pool.query<{ storage_key: string; content_sha256: string | null }>(`SELECT storage_key, content_sha256 FROM chat_schema.attachments WHERE id = $1`, [id])).rows[0];
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 6 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`],
      );
    }
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage);
    anBinh = (await chat.openDirect(an, binh.userId)).id;
    binhChi = (await chat.openDirect(binh, chi.userId)).id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  it('1. migration 0086: có cột hash, storage_key hết UNIQUE nhưng vẫn có chỉ mục', async () => {
    const unique = await pool.query(
      `SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.conrelid = 'chat_schema.attachments'::regclass AND c.contype = 'u' AND a.attname = 'storage_key'`,
    );
    expect(unique.rowCount).toBe(0);
    const indexes = (await pool.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'chat_schema' AND tablename = 'attachments'`)).rows.map((r) => r.indexname);
    expect(indexes).toEqual(expect.arrayContaining(['idx_chat_attachments_storage_key', 'idx_chat_attachments_content']));
  });

  it('2. cùng nội dung ở hai cuộc khác nhau: bản sau trỏ về object cũ, object vừa tải bị xoá; quyền xem vẫn theo cuộc', async () => {
    const bytes = Buffer.from('anh-giong-nhau-'.repeat(1000));
    const first = await upload(an, anBinh, bytes);
    await sendWith(an, anBinh, first);
    const firstRow = await rowOf(first);
    expect(firstRow.content_sha256).toBe(sha(bytes));

    const second = await upload(binh, binhChi, bytes, 'ban-sao.jpg');
    const secondRow = await rowOf(second);
    expect(secondRow.storage_key).toBe(firstRow.storage_key);
    expect(secondRow.content_sha256).toBe(sha(bytes));
    expect(storage.deleted.some((key) => key.includes(second))).toBe(true);
    expect(storage.objects.has(firstRow.storage_key)).toBe(true);
    await sendWith(binh, binhChi, second);

    // Chi xem được tệp của cuộc mình (cùng object), nhưng không xem được bản ghi của cuộc An–Bình; Dũng không xem được cả hai.
    expect((await chat.attachmentUrl(chi, second)).url).toBe(`memory://${firstRow.storage_key}`);
    await expect(chat.attachmentUrl(chi, first)).rejects.toThrow();
    await expect(chat.attachmentUrl(dung, second)).rejects.toThrow();
    // Tên tệp vẫn theo bản ghi.
    const names = (await pool.query<{ file_name: string }>(`SELECT file_name FROM chat_schema.attachments WHERE id = ANY($1::uuid[]) ORDER BY file_name`, [[first, second]])).rows;
    expect(names.map((r) => r.file_name)).toEqual(['anh.jpg', 'ban-sao.jpg']);
  });

  it('3. thu hồi: object dùng chung chỉ bị xoá khi bản ghi cuối cùng bị gỡ', async () => {
    const bytes = Buffer.from('thu-hoi-'.repeat(2000));
    const a = await upload(an, anBinh, bytes);
    const messageA = await sendWith(an, anBinh, a);
    const b = await upload(binh, binhChi, bytes);
    const messageB = await sendWith(binh, binhChi, b);
    const key = (await rowOf(a)).storage_key;
    expect((await rowOf(b)).storage_key).toBe(key);

    await chat.recall(an, messageA.id);
    expect(storage.objects.has(key)).toBe(true);
    expect((await chat.attachmentUrl(chi, b)).url).toBe(`memory://${key}`);

    await chat.recall(binh, messageB.id);
    expect(storage.objects.has(key)).toBe(false);
  });

  it('4. khác nội dung (dù cùng dung lượng) thì không gộp', async () => {
    const a = await upload(an, anBinh, Buffer.alloc(4096, 1));
    const b = await upload(an, anBinh, Buffer.alloc(4096, 2));
    expect((await rowOf(a)).storage_key).not.toBe((await rowOf(b)).storage_key);
  });

  it('5. chuyển tiếp dùng chung object (không sao chép); thu hồi bản gốc không làm mất bản chuyển', async () => {
    const bytes = Buffer.from('chuyen-tiep-'.repeat(500));
    const a = await upload(an, anBinh, bytes);
    const original = await sendWith(an, anBinh, a);
    const before = storage.objects.size;
    const forwarded = await chat.forwardMessage(binh, original.id, { conversationIds: [binhChi] });
    expect(storage.objects.size).toBe(before);
    const copyId = forwarded.messages[0].attachments[0].id;
    const key = (await rowOf(a)).storage_key;
    expect(await rowOf(copyId)).toEqual({ storage_key: key, content_sha256: sha(bytes) });

    await chat.recall(an, original.id);
    expect(storage.objects.has(key)).toBe(true);
    expect((await chat.attachmentUrl(chi, copyId)).url).toBe(`memory://${key}`);
  });

  it('6. tệp tải dở quá 24 giờ bị dọn mà không xoá object đang được tin khác dùng', async () => {
    const bytes = Buffer.from('tai-do-'.repeat(700));
    const pending = await upload(an, anBinh, bytes);
    const used = await upload(binh, binhChi, bytes);
    await sendWith(binh, binhChi, used);
    const key = (await rowOf(pending)).storage_key;
    await pool.query(`UPDATE chat_schema.attachments SET created_at = now() - interval '2 days' WHERE id = $1`, [pending]);
    // Lần xin tải lên kế tiếp của An dọn tệp tải dở.
    await chat.initiateAttachment(an, { conversationId: anBinh, fileName: 'x.txt', contentType: 'text/plain', sizeBytes: 3 });
    expect(await rowOf(pending)).toBeUndefined();
    expect(storage.objects.has(key)).toBe(true);
  });

  it('7. đọc kho lỗi: tệp vẫn hoàn tất bình thường, chỉ không có hash', async () => {
    storage.failStream = true;
    try {
      const id = await upload(an, anBinh, Buffer.from('loi-doc-kho'));
      await chat.settleBackgroundWork();
      expect((await rowOf(id)).content_sha256).toBeNull();
      const message = await sendWith(an, anBinh, id);
      expect(message.attachments.map((x) => x.id)).toEqual([id]);
    } finally {
      storage.failStream = false;
    }
  });

  it('8. tệp lớn: báo xong ngay, khử trùng ở nền; object cũ chưa bị xoá ngay (URL đã ký còn hạn)', async () => {
    const bytes = Buffer.alloc(CHAT_DEDUP_INLINE_MAX_BYTES + 1024, 7);
    const a = await upload(an, anBinh, bytes, 'video.mp4');
    await chat.settleBackgroundWork();
    const aRow = await rowOf(a);
    expect(aRow.content_sha256).toBe(sha(bytes));

    const b = await upload(binh, binhChi, bytes, 'video.mp4');
    const ownKey = (await rowOf(b)).storage_key;
    expect(ownKey).not.toBe(aRow.storage_key);
    await chat.settleBackgroundWork();
    expect((await rowOf(b)).storage_key).toBe(aRow.storage_key);
    expect(storage.objects.has(ownKey)).toBe(true);
  });
});
