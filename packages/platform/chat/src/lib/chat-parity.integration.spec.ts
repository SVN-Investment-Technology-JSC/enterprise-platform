import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CHAT_MAX_PINS } from '@enterprise-platform/contracts-chat';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '33333333-3333-4333-8333-333333333333';
const PINS_MIGRATION = '0023-chat-pinned-messages';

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
  readonly deleted: string[] = [];
  readonly copies: { from: string; to: string }[] = [];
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
  async deleteObjects(keys: readonly string[]) {
    this.deleted.push(...keys);
    return { failed: [] };
  }
  async getObject(): Promise<never> {
    throw new Error('NotFound');
  }
  async copyObject(input: { from: string; to: string }) {
    const source = this.objects.get(input.from);
    if (!source) throw new Error('NotFound');
    this.copies.push(input);
    this.objects.set(input.to, source);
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

/** Tìm tin, ghim tin và chuyển tiếp tin của chat nội bộ (PostgreSQL thật). */
integration('Chat nội bộ: tìm tin, ghim tin, chuyển tiếp (PostgreSQL)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), ngoai: randomUUID() };
  const names: Record<string, string> = { an: 'An', binh: 'Binh', chi: 'Chi', ngoai: 'Ngoai' };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const ngoai = principal(ids.ngoai, 'Ngoai');
  const storage = new FakeStorage();

  let admin: Pool;
  let pool: Pool;
  let legacyPool: Pool;
  let chat: ChatService;
  let legacyChat: ChatService;

  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const changes = async (messageId: string) =>
    (
      await pool.query<{ payload: { payload: { change: string; recipientUserIds?: string[] } } }>(
        `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.changed' AND payload->'payload'->>'messageId' = $1`,
        [messageId],
      )
    ).rows.map((row) => row.payload.payload.change);

  async function createDatabase(name: string, includePins: boolean): Promise<Pool> {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    await admin.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    const created = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await created.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (!includePins && migration.version === PINS_MIGRATION) continue;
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
    pool = await createDatabase(`core_chat_parity_${suffix}`, true);
    legacyPool = await createDatabase(`core_chat_parity_old_${suffix}`, false);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage);
    legacyChat = new ChatService(new TestDatabases(legacyPool) as unknown as ChatDatabases, storage);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await legacyPool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_parity_${suffix}" WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_parity_old_${suffix}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('tìm tin: không phân biệt hoa thường, % _ \\ là chữ thường, mới → cũ, phân trang, bỏ tin thu hồi/hệ thống và tin trước mốc xoá lịch sử', async () => {
    const group = await chat.createGroup(binh, { title: 'Tìm tin', memberIds: [ids.chi] });
    const send = async (who: TenantUserPrincipal, body: string) => (await chat.send(who, group.id, { body })).message;
    const a = await send(binh, 'Hợp đồng ABC đã ký');
    const b = await send(chi, 'Gửi lại hợp đồng abc giúp mình');
    const c = await send(binh, 'Tăng 50% chi phí');
    const d = await send(binh, 'Tên file là bao_cao_1');
    const e = await send(chi, 'Đường dẫn C:\\kho\\bao_cao');
    const recalled = await send(binh, 'Hợp đồng ABC (bản nháp)');
    await chat.recall(binh, recalled.id);

    const search = async (who: TenantUserPrincipal, q: string, before?: string) => chat.searchMessages(who, group.id, { q, before });
    const idsOf = async (q: string) => (await search(chi, q)).messages.map((message) => message.id);
    expect(await idsOf('HỢP ĐỒNG abc')).toEqual([b.id, a.id]);
    expect(await idsOf('50%')).toEqual([c.id]);
    expect(await idsOf('%')).toEqual([c.id]);
    expect(await idsOf('bao_cao')).toEqual([e.id, d.id]);
    expect(await idsOf('_')).toEqual([e.id, d.id]);
    expect(await idsOf('C:\\kho')).toEqual([e.id]);
    // Tin hệ thống ("tạo nhóm") không phải kết quả; không khớp thì rỗng.
    expect(await idsOf('Tìm tin')).toEqual([]);
    expect(await idsOf('không có')).toEqual([]);

    // Kết quả là tin đầy đủ (người gửi, tệp, cảm xúc) và có trang kế.
    const first = await chat.searchMessages(chi, group.id, { q: 'abc' });
    expect(first.messages[0]).toMatchObject({ id: b.id, senderId: ids.chi, reactions: [], attachments: [] });
    expect(first).toMatchObject({ hasMore: false });

    // Xoá lịch sử phía Chi: chỉ tìm được tin sau mốc; Binh vẫn tìm thấy đủ.
    await chat.clearHistory(chi, group.id);
    expect(await idsOf('hợp đồng')).toEqual([]);
    expect((await search(binh, 'hợp đồng')).messages.map((message) => message.id)).toEqual([b.id, a.id]);

    // Đầu vào sai và người ngoài cuộc.
    await rejects(search(binh, '   '), 400);
    await rejects(search(binh, 'x'.repeat(101)), 400);
    await rejects(search(binh, 'a\u0000b'), 400);
    await rejects(search(binh, 'abc', 'khong-phai-id'), 400);
    await rejects(search(ngoai, 'abc'), 404);
  });

  it('tìm tin phân trang theo `before`', async () => {
    const group = await chat.createGroup(an, { title: 'Phân trang tìm', memberIds: [ids.chi] });
    const sent = [];
    for (let i = 0; i < 23; i += 1) sent.push((await chat.send(an, group.id, { body: `Báo cáo số ${i}` })).message);
    const first = await chat.searchMessages(chi, group.id, { q: 'báo cáo' });
    expect(first.messages).toHaveLength(20);
    expect(first.hasMore).toBe(true);
    expect(first.messages[0].id).toBe(sent[22].id);
    const second = await chat.searchMessages(chi, group.id, { q: 'báo cáo', before: first.messages[19].id });
    expect(second.messages.map((message) => message.id)).toEqual([sent[2].id, sent[1].id, sent[0].id]);
    expect(second.hasMore).toBe(false);
  });

  it('ghim tin: đủ số thì từ chối, ghim lại là đã có, mới ghim trước, trang mới nhất kèm tin ghim, thu hồi thì biến mất, ai trong cuộc cũng bỏ ghim được', async () => {
    const group = await chat.createGroup(binh, { title: 'Ghim tin', memberIds: [ids.chi] });
    const sent = [];
    for (let i = 0; i < CHAT_MAX_PINS + 1; i += 1) sent.push((await chat.send(binh, group.id, { body: `Tin ${i}` })).message);

    for (let i = 0; i < CHAT_MAX_PINS; i += 1) await chat.pinMessage(i % 2 ? binh : chi, sent[i].id);
    await rejects(chat.pinMessage(chi, sent[CHAT_MAX_PINS].id), 400);
    // Ghim lại tin đã ghim: không lỗi, không thêm.
    expect((await chat.pinMessage(chi, sent[0].id)).pins).toHaveLength(CHAT_MAX_PINS);

    const page = await chat.messages(chi, group.id);
    expect(page.pins?.map((pin) => pin.message.id)).toEqual(sent.slice(0, CHAT_MAX_PINS).map((message) => message.id).reverse());
    expect(page.pins?.[0]).toMatchObject({ pinnedBy: ids.binh === page.pins?.[0].pinnedBy ? ids.binh : ids.chi });
    // Trang cũ hơn (cuộn lên) không kèm tin ghim.
    const older = await chat.messages(chi, group.id, { before: sent[CHAT_MAX_PINS].id });
    expect(older.pins).toBeUndefined();

    // Tin ghim bị thu hồi: biến khỏi danh sách và không chiếm chỗ.
    await chat.recall(binh, sent[0].id);
    expect((await chat.messages(chi, group.id)).pins?.map((pin) => pin.message.id)).not.toContain(sent[0].id);
    expect((await chat.pinMessage(chi, sent[CHAT_MAX_PINS].id)).pins).toHaveLength(CHAT_MAX_PINS);
    // Người còn lại bỏ ghim; bỏ lần hai không lỗi.
    expect((await chat.unpinMessage(chi, sent[2].id)).pins.map((pin) => pin.message.id)).not.toContain(sent[2].id);
    await expect(chat.unpinMessage(binh, sent[2].id)).resolves.toBeDefined();

    // Phát tín hiệu cho các thành viên khác tải lại (dùng `message.edited`, không thêm loại tín hiệu mới).
    expect(await changes(sent[1].id)).toContain('message.edited');
    // Người ngoài cuộc, tin hệ thống, tin đã thu hồi: không ghim được.
    await rejects(chat.pinMessage(ngoai, sent[1].id), 404);
    await rejects(chat.pinMessage(chi, sent[0].id), 400);
    await rejects(chat.unpinMessage(ngoai, sent[1].id), 404);
    const system = await pool.query<{ id: string }>(`SELECT id FROM chat_schema.messages WHERE conversation_id = $1 AND kind = 'system' LIMIT 1`, [group.id]);
    await rejects(chat.pinMessage(chi, system.rows[0].id), 400);
  });

  it('xoá lịch sử: tin ghim trước mốc xoá không hiện với người đã xoá', async () => {
    const group = await chat.createGroup(binh, { title: 'Ghim và xoá', memberIds: [ids.chi] });
    const old = (await chat.send(binh, group.id, { body: 'Tin cũ cần nhớ' })).message;
    await chat.pinMessage(binh, old.id);
    expect((await chat.messages(chi, group.id)).pins).toHaveLength(1);
    await chat.clearHistory(chi, group.id);
    expect((await chat.messages(chi, group.id)).pins).toEqual([]);
    expect((await chat.messages(binh, group.id)).pins).toHaveLength(1);
  });

  it('tenant chưa chạy migration 0023: mở cuộc vẫn chạy (không có tin ghim), ghim trả 503, bỏ ghim không lỗi, tìm tin vẫn dùng được', async () => {
    const group = await legacyChat.createGroup(binh, { title: 'Chưa migrate', memberIds: [ids.chi] });
    const sent = (await legacyChat.send(binh, group.id, { body: 'Tin cũ' })).message;
    const page = await legacyChat.messages(chi, group.id);
    expect(page.pins).toEqual([]);
    await rejects(legacyChat.pinMessage(chi, sent.id), 503);
    await expect(legacyChat.unpinMessage(chi, sent.id)).resolves.toEqual({ pins: [] });
    expect((await legacyChat.searchMessages(chi, group.id, { q: 'cũ' })).messages).toHaveLength(1);
  });

  describe('chuyển tiếp', () => {
    const upload = async (who: TenantUserPrincipal, conversationId: string, fileName: string, contentType: string, sizeBytes: number) => {
      const started = await chat.initiateAttachment(who, { conversationId, fileName, contentType, sizeBytes });
      const key = (
        await pool.query<{ storage_key: string }>(`SELECT storage_key FROM chat_schema.attachments WHERE id = $1`, [started.attachment.id])
      ).rows[0].storage_key;
      storage.objects.set(key, { sizeBytes, contentType });
      await chat.completeAttachment(who, started.attachment.id);
      return { id: started.attachment.id, key };
    };

    it('chuyển tiếp chữ: tin mới do người chuyển gửi sang từng cuộc đích, không kèm nhắc tên, người nhận chỉ thấy tin của cuộc mình', async () => {
      const source = await chat.createGroup(binh, { title: 'Nguồn', memberIds: [ids.chi, ids.an] });
      const target1 = await chat.openDirect(chi, ids.an);
      const target2 = await chat.createGroup(chi, { title: 'Đích 2', memberIds: [ids.binh] });
      const original = (await chat.send(binh, source.id, { body: 'Họp lúc 9h nhé @An', mentions: [ids.an] })).message;

      const result = await chat.forwardMessage(chi, original.id, { conversationIds: [target1.id, target2.id] });
      expect(result.messages.map((message) => message.conversationId)).toEqual([target1.id, target2.id]);
      for (const message of result.messages) {
        expect(message).toMatchObject({ senderId: ids.chi, body: 'Họp lúc 9h nhé @An', mentions: [], isDeleted: false });
      }
      // Cuộc đích hiện tin mới; cuộc nguồn không đổi.
      expect((await chat.messages(an, target1.id)).messages.map((message) => message.body)).toEqual(['Họp lúc 9h nhé @An']);
      expect((await chat.messages(binh, source.id)).messages.filter((message) => message.kind === 'text')).toHaveLength(1);
    });

    it('chuyển tiếp tin kèm tệp: bản ghi mới ở cuộc đích dùng chung object (không sao chép); thu hồi bản gốc không làm mất bản chuyển', async () => {
      const source = await chat.createGroup(binh, { title: 'Nguồn tệp', memberIds: [ids.chi] });
      const target = await chat.createGroup(chi, { title: 'Đích tệp', memberIds: [ids.an] });
      const file = await upload(binh, source.id, 'bao-cao.pdf', 'application/pdf', 2048);
      const original = (await chat.send(binh, source.id, { body: '', attachmentIds: [file.id] })).message;

      const before = storage.copies.length;
      const [forwarded] = (await chat.forwardMessage(chi, original.id, { conversationIds: [target.id] })).messages;
      expect(forwarded.attachments).toHaveLength(1);
      expect(forwarded.attachments[0]).toMatchObject({ fileName: 'bao-cao.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false });
      expect(forwarded.attachments[0].id).not.toBe(file.id);
      expect(storage.copies).toHaveLength(before);
      const shared = await pool.query<{ conversation_id: string; storage_key: string }>(
        `SELECT conversation_id, storage_key FROM chat_schema.attachments WHERE id = $1`,
        [forwarded.attachments[0].id],
      );
      expect(shared.rows[0]).toEqual({ conversation_id: target.id, storage_key: file.key });

      await chat.recall(binh, original.id);
      expect(storage.deleted).not.toContain(file.key);
      const url = await chat.attachmentUrl(an, forwarded.attachments[0].id);
      expect(url.url).toContain(file.key);
      // Người của cuộc nguồn (không ở cuộc đích) vẫn không xem được bản chuyển.
      await rejects(chat.attachmentUrl(binh, forwarded.attachments[0].id), 404);
      // Thu hồi luôn bản chuyển: không còn bản ghi nào trỏ tới thì object mới bị xoá.
      await chat.recall(chi, forwarded.id);
      expect(storage.deleted).toContain(file.key);
    });

    it('từ chối: cuộc đích không thuộc người chuyển (không sao chép gì), quá nhiều đích, không có đích, tin đã thu hồi, người ngoài cuộc nguồn, tin trước mốc xoá', async () => {
      const source = await chat.createGroup(binh, { title: 'Nguồn từ chối', memberIds: [ids.chi] });
      const stranger = await chat.createGroup(binh, { title: 'Chi không ở đây', memberIds: [ids.an] });
      const mine = await chat.createGroup(chi, { title: 'Của Chi', memberIds: [ids.an] });
      const file = await upload(binh, source.id, 'a.pdf', 'application/pdf', 10);
      const original = (await chat.send(binh, source.id, { body: 'Có tệp', attachmentIds: [file.id] })).message;
      const copies = storage.copies.length;

      await rejects(chat.forwardMessage(chi, original.id, { conversationIds: [mine.id, stranger.id] }), 404);
      expect(storage.copies).toHaveLength(copies);
      expect((await chat.messages(chi, mine.id)).messages.filter((message) => message.kind === 'text')).toHaveLength(0);
      await rejects(chat.forwardMessage(chi, original.id, { conversationIds: [] }), 400);
      await rejects(chat.forwardMessage(chi, original.id, { conversationIds: Array.from({ length: 6 }, () => randomUUID()) }), 400);
      await rejects(chat.forwardMessage(ngoai, original.id, { conversationIds: [mine.id] }), 404);

      await chat.clearHistory(chi, source.id);
      await rejects(chat.forwardMessage(chi, original.id, { conversationIds: [mine.id] }), 404);
      await chat.recall(binh, original.id);
      await rejects(chat.forwardMessage(binh, original.id, { conversationIds: [mine.id] }), 404);
    });

    it('kho không hỗ trợ sao chép: chuyển tiếp vẫn được (bản ghi dùng chung object, không cần sao chép)', async () => {
      const bare = new FakeStorage() as unknown as ChatStorage & { copyObject?: unknown };
      delete bare.copyObject;
      Object.defineProperty(bare, 'copyObject', { value: undefined });
      const plain = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, bare);
      const source = await chat.createGroup(binh, { title: 'Nguồn kho', memberIds: [ids.chi] });
      const target = await chat.createGroup(chi, { title: 'Đích kho', memberIds: [ids.an] });
      const file = await upload(binh, source.id, 'b.pdf', 'application/pdf', 10);
      const withFile = (await chat.send(binh, source.id, { body: 'Có tệp', attachmentIds: [file.id] })).message;
      const textOnly = (await chat.send(binh, source.id, { body: 'Chỉ chữ' })).message;
      await expect(plain.forwardMessage(chi, withFile.id, { conversationIds: [target.id] })).resolves.toBeDefined();
      await expect(plain.forwardMessage(chi, textOnly.id, { conversationIds: [target.id] })).resolves.toBeDefined();
    });
  });
});
