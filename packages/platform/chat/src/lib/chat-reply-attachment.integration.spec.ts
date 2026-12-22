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

class FakeStorage implements ChatStorage {
  readonly objects = new Map<string, { sizeBytes: number; contentType: string }>();
  async createUploadUrl(input: { key: string }) {
    return `https://storage.test/upload/${input.key}`;
  }
  async createDownloadUrl(key: string) {
    return `https://storage.test/download/${key}`;
  }
  async objectMetadata(key: string) {
    const object = this.objects.get(key);
    if (!object) throw new Error('NotFound');
    return object;
  }
  async deleteObjects() {
    return { failed: [] };
  }
  async getObject(): Promise<{ body: Uint8Array; contentType: string }> {
    throw new Error('NotFound');
  }
}

function principal(userId: string, displayName: string): TenantUserPrincipal {
  return { kind: 'tenant-user', userId, sessionId: randomUUID(), email: `${displayName}@test.local`, displayName, roles: [], permissions: [], tenantId: TENANT, tenantSlug: 'test', membershipId: userId };
}

/** Trả lời đúng một ảnh trong album (cột `reply_to_attachment_id`, migration 0069), PostgreSQL thật. */
integration('Trả lời một ảnh trong album (PostgreSQL)', () => {
  const databaseName = `core_chat_rep_${randomUUID().replace(/-/g, '')}`;
  const root = resolve(process.cwd(), '../../../migrations');
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;
  const storage = new FakeStorage();

  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const upload = async (who: TenantUserPrincipal, conversationId: string, fileName: string, contentType: string) => {
    const started = await chat.initiateAttachment(who, { conversationId, fileName, contentType, sizeBytes: 10 });
    storage.objects.set(started.uploadUrl.replace('https://storage.test/upload/', ''), { sizeBytes: 10, contentType });
    await chat.completeAttachment(who, started.attachment.id);
    return started.attachment.id;
  };
  const migration0069 = () => TENANT_CORE_MIGRATIONS.find((migration) => migration.version === '0069-chat-tra-loi-anh');

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
      // Migration chạy lại được.
      if (migration.version === '0069-chat-tra-loi-anh') await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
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

  it('migration 0069 được đăng ký và thêm cột ở cả chat nội bộ lẫn Connect', async () => {
    expect(migration0069()?.path).toBe('tenant/core/0069-chat-tra-loi-anh.sql');
    const columns = await pool.query<{ table_schema: string }>(
      `SELECT table_schema FROM information_schema.columns WHERE table_name = 'messages' AND column_name = 'reply_to_attachment_id' ORDER BY table_schema`,
    );
    expect(columns.rows.map((row) => row.table_schema)).toEqual(['chat_schema', 'connect_schema']);
  });

  it('trả lời ảnh thứ hai của album: trích dẫn mang đúng ảnh đó ("Ảnh 2/3"), người nhận xem được ảnh thu nhỏ', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const photos = [
      await upload(an, direct.id, '1.png', 'image/png'),
      await upload(an, direct.id, '2.png', 'image/png'),
      await upload(an, direct.id, '3.png', 'image/png'),
    ];
    const album = await chat.send(an, direct.id, { body: '', attachmentIds: photos });
    const reply = await chat.send(binh, direct.id, { body: 'cái này', replyToId: album.message.id, replyToAttachmentId: photos[1].toUpperCase() });
    expect(reply.message.replyTo).toEqual({
      id: album.message.id,
      senderId: ids.an,
      excerpt: '[Ảnh 2/3]',
      text: '',
      isDeleted: false,
      hasAttachments: true,
      attachment: { id: photos[1], isImage: true, fileName: '2.png', contentType: 'image/png' },
      attachmentIndex: 1,
      attachmentCount: 3,
    });
    const stored = await pool.query<{ reply_to_attachment_id: string | null }>(`SELECT reply_to_attachment_id FROM chat_schema.messages WHERE id = $1`, [reply.message.id]);
    expect(stored.rows[0]?.reply_to_attachment_id).toBe(photos[1]);
    // Cả hai phía tải tin (trang, ghim, tìm) đều thấy cùng trích dẫn.
    const listed = (await chat.messages(an, direct.id, {})).messages.find((message) => message.id === reply.message.id);
    expect(listed?.replyTo?.attachment?.id).toBe(photos[1]);
    const found = await chat.searchMessages(binh, direct.id, { q: 'cái này' });
    expect(found.messages[0]?.replyTo?.attachmentIndex).toBe(1);
    // Ảnh thu nhỏ dùng đúng đường lấy URL tệp: người trong cuộc xem được, người ngoài thì không.
    expect((await chat.attachmentUrl(binh, photos[1])).url).toContain('/download/');
    await rejects(chat.attachmentUrl(chi, photos[1]), 404);
  });

  it('trả lời cả tin (và tin trả lời cũ chưa có cột): trích ảnh đầu; tin chữ kèm ảnh giữ chữ; tệp không phải ảnh hiện tên tệp', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const pdf = await upload(an, direct.id, 'bao-gia.pdf', 'application/pdf');
    const photo = await upload(an, direct.id, 'anh.png', 'image/png');
    const mixed = await chat.send(an, direct.id, { body: 'Báo giá   kèm\nảnh', attachmentIds: [pdf, photo] });
    const whole = await chat.send(binh, direct.id, { body: 'ok', replyToId: mixed.message.id });
    expect(whole.message.replyTo).toMatchObject({
      excerpt: 'Báo giá kèm ảnh',
      text: 'Báo giá kèm ảnh',
      attachment: { id: photo, isImage: true },
      attachmentIndex: 0,
      attachmentCount: 1,
    });
    const file = await chat.send(binh, direct.id, { body: 'tệp này', replyToId: mixed.message.id, replyToAttachmentId: pdf });
    expect(file.message.replyTo).toMatchObject({ attachment: { id: pdf, isImage: false, fileName: 'bao-gia.pdf' }, attachmentIndex: 0, attachmentCount: 1 });
    // Tin chỉ có tệp PDF, trả lời cả tin: app cũ (chỉ đọc `excerpt`) thấy "[Tệp] tên".
    const lonePdf = await upload(an, direct.id, 'hop-dong.pdf', 'application/pdf');
    const fileOnly = await chat.send(an, direct.id, { body: '', attachmentIds: [lonePdf] });
    expect((await chat.send(binh, direct.id, { body: 'nhận', replyToId: fileOnly.message.id })).message.replyTo).toMatchObject({
      excerpt: '[Tệp] hop-dong.pdf',
      text: '',
      attachment: { id: lonePdf, isImage: false },
    });
    // Tin chữ thường: không có ảnh.
    const plain = await chat.send(an, direct.id, { body: 'chỉ chữ' });
    expect((await chat.send(binh, direct.id, { body: 'ừ', replyToId: plain.message.id })).message.replyTo).toMatchObject({
      excerpt: 'chỉ chữ',
      text: 'chỉ chữ',
      hasAttachments: false,
      attachment: null,
    });
  });

  it('ảnh không thuộc tin được trả lời, hoặc chọn ảnh mà không có tin: 400; tin gốc thu hồi thì không còn ảnh', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const first = await upload(an, direct.id, 'a.png', 'image/png');
    const second = await upload(an, direct.id, 'b.png', 'image/png');
    const one = await chat.send(an, direct.id, { body: '', attachmentIds: [first] });
    const two = await chat.send(an, direct.id, { body: '', attachmentIds: [second] });
    await rejects(chat.send(binh, direct.id, { body: 'sai', replyToId: one.message.id, replyToAttachmentId: second }), 400);
    await rejects(chat.send(binh, direct.id, { body: 'thiếu tin', replyToAttachmentId: first }), 400);
    await rejects(chat.send(binh, direct.id, { body: 'mã lạ', replyToId: one.message.id, replyToAttachmentId: 'khong-phai-uuid' }), 400);
    const reply = await chat.send(binh, direct.id, { body: 'đúng', replyToId: two.message.id, replyToAttachmentId: second });
    await chat.recall(an, two.message.id);
    const after = (await chat.messages(binh, direct.id, {})).messages.find((message) => message.id === reply.message.id);
    expect(after?.replyTo).toMatchObject({ isDeleted: true, excerpt: '', hasAttachments: false, attachment: null });
    // Trả lời tin vừa bị thu hồi kèm ảnh cũ: không lỗi, bỏ qua ảnh.
    const late = await chat.send(binh, direct.id, { body: 'muộn', replyToId: two.message.id, replyToAttachmentId: second });
    expect(late.message.replyTo).toMatchObject({ isDeleted: true, attachment: null });
  });

  it('tenant chưa chạy migration 0069: vẫn tải và gửi được (trích ảnh đầu, không lưu ảnh đã chọn); chạy migration là lưu lại được', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const photos = [await upload(an, direct.id, 'x.png', 'image/png'), await upload(an, direct.id, 'y.png', 'image/png')];
    const album = await chat.send(an, direct.id, { body: '', attachmentIds: photos });
    await pool.query(`ALTER TABLE chat_schema.messages DROP COLUMN reply_to_attachment_id`);
    try {
      const legacy = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
      const reply = await legacy.send(binh, direct.id, { body: 'ảnh y', replyToId: album.message.id, replyToAttachmentId: photos[1] });
      expect(reply.message.replyTo).toMatchObject({ attachment: { id: photos[0] }, attachmentIndex: 0, attachmentCount: 2 });
      expect((await legacy.messages(an, direct.id, {})).messages.some((message) => message.id === reply.message.id)).toBe(true);
    } finally {
      await pool.query(await readFile(resolve(root, migration0069()?.path ?? ''), 'utf8'));
    }
    const fresh = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
    const again = await fresh.send(binh, direct.id, { body: 'ảnh y lần nữa', replyToId: album.message.id, replyToAttachmentId: photos[1] });
    expect(again.message.replyTo?.attachment?.id).toBe(photos[1]);
  });
});
