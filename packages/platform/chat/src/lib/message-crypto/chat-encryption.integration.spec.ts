import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from '../chat.service.js';
import { ChatReminderService } from '../chat-reminder.service.js';
import { sweepChatReminders } from '../chat-reminder-sweep.js';
import {
  messageCipher,
  openOutboxEnvelope,
  parseMessageCryptoConfig,
  runMessageEncryptionJob,
  setMessageCryptoConfigForTests,
  type MessageEncryptionJobOptions,
} from '@enterprise-platform/contracts-integration/message-crypto';
import { MESSAGE_ENCRYPTION_TARGETS } from './chat-targets.js';

/**
 * Mã hoá tin nhắn khi lưu, chat nội bộ, trên PostgreSQL thật (DB tạm, xoá khi xong): mọi đường ghi chỉ để bản mã trong DB, mọi đường đọc
 * trả bản rõ như cũ; tìm tin qua chỉ mục mù; job chuyển dữ liệu cũ dừng giữa chừng rồi chạy tiếp; xoay khoá dữ liệu và khoá chủ; giải mã ngược.
 */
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
  async getObject(): Promise<never> {
    throw new Error('NotFound');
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

const KEK1 = randomBytes(32).toString('base64');
const KEK2 = randomBytes(32).toString('base64');
const on = (keys = `v1:${KEK1}`) => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: keys }));
const off = (keys = `v1:${KEK1}`) => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'off', CHAT_ENCRYPTION_KEYS: keys }));

integration('Mã hoá tin nhắn khi lưu — chat nội bộ (PostgreSQL)', () => {
  const databaseName = `core_chat_enc_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let storage: FakeStorage;
  let chat: ChatService;
  let reminders: ChatReminderService;
  const clock = () => new Date();
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID() };
  const an = principal(ids.an, 'Nguyễn Văn An');
  const binh = principal(ids.binh, 'Trần Thị Bình');
  const chi = principal(ids.chi, 'Lê Chi');

  const raw = async (id: string) =>
    (await pool.query<{ body: string; search_tokens: string[] | null; has_link: boolean; system_event: Record<string, unknown> | null }>(
      `SELECT body, search_tokens, has_link, system_event FROM chat_schema.messages WHERE id = $1`,
      [id],
    )).rows[0];
  /** Chạy job tới khi xong (mỗi lần một ngân sách nhỏ). */
  const runUntilDone = async (options: Omit<MessageEncryptionJobOptions, 'targets'>) => {
    for (let i = 0; i < 200; i += 1) {
      const result = await runMessageEncryptionJob(pool, { targets: MESSAGE_ENCRYPTION_TARGETS, batchSize: 7, ...options });
      if (result.state === 'done') return result;
      if (result.state === 'skipped') throw new Error(result.reason);
    }
    throw new Error('Job không xong');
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
    for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, [an, binh, chi].find((p) => p.userId === id)?.displayName],
      );
    }
    storage = new FakeStorage();
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, clock);
    reminders = new ChatReminderService(new TestDatabases(pool) as unknown as ChatDatabases, clock);
  }, 120_000);

  afterAll(async () => {
    setMessageCryptoConfigForTests(null);
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('tạo khoá dữ liệu đầu tiên trong giao dịch: tiến trình khác không bị treo, giao dịch huỷ thì khoá cũng huỷ', async () => {
    on();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      expect((await messageCipher(client)).encrypting).toBe(true);
      // Pool (kết nối khác) gặp khoá chưa commit: không chờ, tạm ghi bản rõ.
      const other = await Promise.race([messageCipher(pool), new Promise<null>((done) => setTimeout(() => done(null), 3000))]);
      expect(other?.encrypting).toBe(false);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect((await pool.query(`SELECT count(*)::int AS n FROM core_schema.message_encryption_keys`)).rows[0].n).toBe(0);
    expect((await messageCipher(pool)).encrypting).toBe(true);
    expect((await pool.query(`SELECT count(*)::int AS n FROM core_schema.message_encryption_keys`)).rows[0].n).toBe(1);
  });

  it('gửi, trả lời, sửa, ghim, tìm, thu hồi: DB chỉ có bản mã, API trả bản rõ như cũ', async () => {
    on();
    const direct = await chat.openDirect(an, ids.binh);
    const first = await chat.send(an, direct.id, { body: 'Báo giá hợp đồng tháng 12 https://erp.vn/bg' });
    expect(first.message.body).toBe('Báo giá hợp đồng tháng 12 https://erp.vn/bg');
    const stored = await raw(first.message.id);
    expect(stored.body.startsWith('enc:v1:1:')).toBe(true);
    expect(stored.body).not.toMatch(/hợp|Báo|erp\.vn/);
    expect(stored.search_tokens?.length).toBeGreaterThan(10);
    // `has_link`, `mentions` tính từ bản rõ trước khi mã hoá.
    expect(stored.has_link).toBe(true);
    const keyRows = await pool.query(`SELECT version, kek_version, is_active, wrapped_key FROM core_schema.message_encryption_keys`);
    expect(keyRows.rows).toEqual([expect.objectContaining({ version: 1, kek_version: 'v1', is_active: true })]);
    expect(keyRows.rows[0].wrapped_key).not.toContain(KEK1);

    const reply = await chat.send(binh, direct.id, { body: 'Đã nhận, cảm ơn anh', replyToId: first.message.id });
    expect(reply.message.replyTo).toMatchObject({ id: first.message.id, excerpt: 'Báo giá hợp đồng tháng 12 https://erp.vn/bg' });
    const list = await chat.conversations(an);
    expect(list.items.find((c) => c.id === direct.id)?.lastMessage?.excerpt).toBe('Đã nhận, cảm ơn anh');

    const edited = await chat.edit(binh, reply.message.id, { body: 'Đã nhận báo giá' });
    expect(edited.body).toBe('Đã nhận báo giá');
    expect((await raw(reply.message.id)).body.startsWith('enc:v1:1:')).toBe(true);

    const pins = await chat.pinMessage(an, first.message.id);
    expect(pins.pins[0]?.message.body).toBe('Báo giá hợp đồng tháng 12 https://erp.vn/bg');
    const page = await chat.messages(binh, direct.id);
    expect(page.messages.map((m) => m.body)).toEqual(['Báo giá hợp đồng tháng 12 https://erp.vn/bg', 'Đã nhận báo giá']);
    expect(page.pins?.[0]?.message.body).toBe('Báo giá hợp đồng tháng 12 https://erp.vn/bg');
    const links = await chat.shared(an, direct.id, { kind: 'link' });
    expect(links.items.map((item) => item.url)).toEqual(['https://erp.vn/bg']);

    // Tìm: không phân biệt hoa thường VÀ dấu (như Zalo, góp ý 31/12: "bao gia" ra "Báo giá"); gõ dở vẫn ra.
    const search = async (q: string) => (await chat.searchMessages(an, direct.id, { q })).messages.map((m) => m.id);
    expect(await search('hợp đồ')).toEqual([first.message.id]);
    expect(await search('HỢP ĐỒNG THÁNG')).toEqual([first.message.id]);
    expect(await search('báo')).toEqual([reply.message.id, first.message.id]);
    expect(await search('bao gia')).toEqual([reply.message.id, first.message.id]);
    expect(await search('HOP DONG thang')).toEqual([first.message.id]);
    expect(await search('erp.vn/bg')).toEqual([first.message.id]);
    expect(await search('://')).toEqual([first.message.id]);
    // Khác biệt đã ghi trong tài liệu: từ đầu của cụm tìm phải là đầu một từ.
    expect(await search('ợp đồng')).toEqual([]);

    const recalled = await chat.recall(binh, reply.message.id);
    expect(recalled).toMatchObject({ isDeleted: true, body: '' });
    expect(await raw(reply.message.id)).toMatchObject({ body: '', search_tokens: null });
    expect(await search('báo')).toEqual([first.message.id]);
  });

  it('tệp đính kèm, ghi chú, bình chọn, nhắc hẹn: tên tệp/nội dung là bản mã, khoá object không chứa tên tệp', async () => {
    on();
    const group = await chat.createGroup(an, { title: 'Dự án A', memberIds: [ids.binh, ids.chi] });
    const upload = await chat.initiateAttachment(an, { conversationId: group.id, fileName: 'Hợp đồng mua bán.pdf', contentType: 'application/pdf', sizeBytes: 10 });
    expect(upload.attachment.fileName).toBe('Hợp đồng mua bán.pdf');
    const key = upload.uploadUrl.replace('https://storage.test/upload/', '');
    expect(key.endsWith('/file.pdf')).toBe(true);
    storage.objects.set(key, { sizeBytes: 10, contentType: 'application/pdf' });
    await chat.completeAttachment(an, upload.attachment.id);
    const sent = await chat.send(an, group.id, { body: '', attachmentIds: [upload.attachment.id] });
    expect(sent.message.attachments[0]?.fileName).toBe('Hợp đồng mua bán.pdf');
    const file = (await pool.query<{ file_name: string; storage_key: string }>(`SELECT file_name, storage_key FROM chat_schema.attachments WHERE id = $1`, [upload.attachment.id])).rows[0];
    expect(file.file_name.startsWith('enc:v1:')).toBe(true);
    expect(file.storage_key).not.toMatch(/Hop|mua/i);
    const files = await chat.shared(chi, group.id, { kind: 'file' });
    expect(files.items[0]?.attachment?.fileName).toBe('Hợp đồng mua bán.pdf');

    const note = await chat.groups.createNote(binh, group.id, { title: 'Lịch họp', body: 'Thứ hai 9h tại phòng 3' });
    expect(note).toMatchObject({ title: 'Lịch họp', body: 'Thứ hai 9h tại phòng 3' });
    const noteRow = (await pool.query<{ title: string; body: string }>(`SELECT title, body FROM chat_schema.group_notes WHERE id = $1`, [note.id])).rows[0];
    expect(noteRow.title.startsWith('enc:v1:')).toBe(true);
    expect(noteRow.body.startsWith('enc:v1:')).toBe(true);
    expect((await chat.groups.notes(chi, group.id))[0]).toMatchObject({ title: 'Lịch họp', body: 'Thứ hai 9h tại phòng 3' });
    const updated = await chat.groups.updateNote(binh, group.id, note.id, { body: 'Thứ ba 10h' });
    expect(updated).toMatchObject({ title: 'Lịch họp', body: 'Thứ ba 10h' });

    const poll = await chat.groups.createPoll(an, group.id, { question: 'Ăn trưa ở đâu?', options: ['Phở', 'Bún chả'], allowAddOptions: true });
    expect(poll.question).toBe('Ăn trưa ở đâu?');
    const more = await chat.groups.addOption(chi, group.id, poll.id, 'Cơm tấm');
    expect(more.options.map((o) => o.label)).toEqual(['Phở', 'Bún chả', 'Cơm tấm']);
    const pollRows = await pool.query<{ question: string }>(`SELECT question FROM chat_schema.polls WHERE id = $1`, [poll.id]);
    expect(pollRows.rows[0].question.startsWith('enc:v1:')).toBe(true);
    const labels = await pool.query<{ label: string }>(`SELECT label FROM chat_schema.poll_options WHERE poll_id = $1`, [poll.id]);
    expect(labels.rows.every((row) => row.label.startsWith('enc:v1:'))).toBe(true);

    // Tin hệ thống "đã tạo ghi chú/bình chọn" mang bản sao nội dung: bản mã trong DB, bản rõ ở API.
    const events = await pool.query<{ system_event: Record<string, unknown> }>(
      `SELECT system_event FROM chat_schema.messages WHERE conversation_id = $1 AND kind = 'system' AND system_event->>'type' IN ('note.created', 'poll.created') ORDER BY created_at`,
      [group.id],
    );
    expect(String(events.rows[0].system_event.title).startsWith('enc:v1:')).toBe(true);
    expect(String(events.rows[1].system_event.question).startsWith('enc:v1:')).toBe(true);
    const view = (await chat.conversations(chi)).items.find((c) => c.id === group.id);
    expect(view?.lastMessage?.systemEvent).toMatchObject({ type: 'poll.created', question: 'Ăn trưa ở đâu?' });
    const systemMessages = (await chat.messages(chi, group.id)).messages.filter((m) => m.kind === 'system').map((m) => m.systemEvent);
    expect(systemMessages).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'note.created', title: 'Lịch họp' })]));

    const reminder = await reminders.create(an, group.id, { title: 'Gửi hợp đồng cho khách', remindAt: new Date(Date.now() + 60_000).toISOString(), audience: 'ALL' });
    expect(reminder.title).toBe('Gửi hợp đồng cho khách');
    const reminderRow = (await pool.query<{ title: string }>(`SELECT title FROM chat_schema.reminders WHERE id = $1`, [reminder.id])).rows[0];
    expect(reminderRow.title.startsWith('enc:v1:')).toBe(true);
    expect((await reminders.list(chi, group.id)).reminders[0]?.title).toBe('Gửi hợp đồng cho khách');
    await pool.query(`DELETE FROM integration_schema.outbox_events`);
    await sweepChatReminders(pool, TENANT, new Date(Date.now() + 120_000));
    const due = (await pool.query<{ payload: { payload: { title: string } } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.reminder.due'`)).rows;
    // Bản sao nội dung trong outbox cũng là bản mã; relay giải mã trước khi phát (`openOutboxEnvelope`).
    expect(due[0]?.payload.payload.title.startsWith('enc:v1:')).toBe(true);
    expect((openOutboxEnvelope(await messageCipher(pool), due[0]!.payload).payload as { title: string }).title).toBe('Gửi hợp đồng cho khách');
    // Sự kiện tin mới / nhắc tên của các tin trên: đoạn trích chỉ có bản mã.
    const excerpts = (await pool.query<{ e: string | null }>(
      `SELECT payload->'payload'->>'excerpt' AS e FROM integration_schema.outbox_events WHERE event_type IN ('core.chat.message', 'core.chat.mention')`,
    )).rows;
    expect(excerpts.every((row) => !row.e || row.e.startsWith('enc:v1:'))).toBe(true);
  });

  it('vị trí: toạ độ và nhãn chỉ có bản mã (location_meta.sealed, location_points.coords); xem, cập nhật, hành trình như cũ', async () => {
    on();
    const group = await chat.createGroup(an, { title: 'Giao hàng mã hoá', memberIds: [ids.binh] });
    const sent = await chat.send(an, group.id, { body: '', location: { lat: 21.0285, lng: 105.8542, accuracy: 9, label: 'Kho Gia Lâm', liveMinutes: 60 } });
    const mid = sent.message.id;
    expect(sent.message.location).toMatchObject({ lat: 21.0285, lng: 105.8542, accuracy: 9, label: 'Kho Gia Lâm', live: true });
    const meta = (await pool.query<{ m: Record<string, unknown>; t: string }>(`SELECT location_meta AS m, location_meta::text AS t FROM chat_schema.messages WHERE id = $1`, [mid])).rows[0]!;
    expect(String(meta.m.sealed).startsWith('enc:v1:')).toBe(true);
    expect(meta.m).not.toHaveProperty('lat');
    expect(meta.t).not.toMatch(/21\.02|105\.85|Gia Lâm/);
    expect(meta.m.liveUntil).toEqual(expect.any(String));
    const points = async () =>
      (await pool.query<{ lat: number | null; lng: number | null; coords: string | null }>(`SELECT lat, lng, coords FROM chat_schema.location_points WHERE message_id = $1 ORDER BY seq`, [mid])).rows;
    expect(await points()).toEqual([{ lat: null, lng: null, coords: expect.stringMatching(/^enc:v1:/) }]);

    // Cập nhật (lùi `updatedAt` để vượt nhịp tối thiểu): thêm điểm mã hoá, hành trình đọc ra bản rõ.
    await pool.query(`UPDATE chat_schema.messages SET location_meta = jsonb_set(location_meta, '{updatedAt}', to_jsonb((now() - interval '2 minutes')::text)) WHERE id = $1`, [mid]);
    expect(await chat.updateLiveLocation(an, group.id, mid, { lat: 21.0385, lng: 105.8542, accuracy: 5 })).toEqual({ live: true });
    const trail = await chat.locationTrail(binh, group.id, mid);
    expect(trail.points.map((p) => p.lat)).toEqual([21.0285, 21.0385]);
    expect(trail.location).toMatchObject({ lat: 21.0385, accuracy: 5, label: 'Kho Gia Lâm', live: true });
    expect((await points()).every((p) => p.lat === null && p.coords?.startsWith('enc:v1:'))).toBe(true);
    const listed = await chat.messages(binh, group.id, {});
    expect(listed.messages.find((m) => m.id === mid)?.location).toMatchObject({ lat: 21.0385, label: 'Kho Gia Lâm' });
    const stopped = await chat.stopLiveLocation(an, group.id, mid);
    expect(stopped.location).toMatchObject({ live: false, lat: 21.0385 });

    // Tin vị trí bản rõ cũ (trước khi bật) vẫn đọc được; job ở bước sau sẽ mã hoá nó.
    off();
    const legacy = await chat.send(an, group.id, { body: '', location: { lat: 10.5, lng: 106.5, label: 'Cũ', liveMinutes: 15 } });
    on();
    const legacyRow = (await pool.query<{ m: Record<string, unknown> }>(`SELECT location_meta AS m FROM chat_schema.messages WHERE id = $1`, [legacy.message.id])).rows[0]!;
    expect(legacyRow.m.lat).toBe(10.5);
    expect((await chat.locationTrail(binh, group.id, legacy.message.id)).points).toEqual([expect.objectContaining({ lat: 10.5, lng: 106.5 })]);
  });

  it('job chuyển dữ liệu cũ: dừng giữa chừng rồi chạy tiếp, mã hoá hết và dựng chỉ mục tìm kiếm', async () => {
    off();
    const direct = await chat.openDirect(an, ids.chi);
    const legacy: string[] = [];
    for (let i = 0; i < 25; i += 1) legacy.push((await chat.send(an, direct.id, { body: `Tin cũ số ${i} về nghiệm thu công trình` })).message.id);
    expect((await raw(legacy[0])).body).toBe('Tin cũ số 0 về nghiệm thu công trình');
    // Tin bản rõ cũ vẫn tìm được (ILIKE) trước khi chuyển.
    on();
    expect((await chat.searchMessages(chi, direct.id, { q: 'nghiệm thu' })).messages).toHaveLength(20);

    // Chỉ đủ thời gian cho MỘT lô (đồng hồ giả tăng 1 mỗi lần hỏi).
    let tick = 0;
    const partial = await runMessageEncryptionJob(pool, { targets: MESSAGE_ENCRYPTION_TARGETS, mode: 'encrypt', batchSize: 10, budgetMs: 3, now: () => (tick += 1) });
    expect(partial.state).toBe('working');
    const progress = await pool.query<{ last_id: string | null; done_at: Date | null }>(
      `SELECT last_id, done_at FROM core_schema.message_encryption_jobs WHERE target = 'chat_schema.messages' AND mode = 'encrypt'`,
    );
    expect(progress.rows[0].last_id).not.toBeNull();
    expect(progress.rows[0].done_at).toBeNull();
    const plainLeft = async () => Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM chat_schema.messages WHERE body <> '' AND body NOT LIKE 'enc:%'`)).rows[0].n);
    expect(await plainLeft()).toBeGreaterThan(0);

    await runUntilDone({ mode: 'encrypt' });
    expect(await plainLeft()).toBe(0);
    for (const id of legacy) {
      const row = await raw(id);
      expect(row.body.startsWith('enc:v1:1:')).toBe(true);
      expect(row.search_tokens).not.toBeNull();
    }
    const page = await chat.messages(chi, direct.id, { limit: 50 });
    expect(page.messages.map((m) => m.body)).toEqual(legacy.map((_, i) => `Tin cũ số ${i} về nghiệm thu công trình`));
    const found = await chat.searchMessages(chi, direct.id, { q: 'nghiệm thu' });
    expect(found.messages).toHaveLength(20);
    expect(found.hasMore).toBe(true);
    const next = await chat.searchMessages(chi, direct.id, { q: 'nghiệm thu', before: found.messages[19].id });
    expect(next.messages).toHaveLength(5);
    expect(next.hasMore).toBe(false);
    expect((await chat.searchMessages(chi, direct.id, { q: 'số 13' })).messages.map((m) => m.body)).toEqual(['Tin cũ số 13 về nghiệm thu công trình']);
    // Mọi bảng đích đã xong.
    const states = await pool.query<{ target: string; done_at: Date | null }>(`SELECT target, done_at FROM core_schema.message_encryption_jobs WHERE mode = 'encrypt' AND key_version = 1`);
    expect(states.rows.every((row) => row.done_at !== null)).toBe(true);
    const leftovers = await pool.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM chat_schema.group_notes WHERE body NOT LIKE 'enc:%') + (SELECT count(*) FROM chat_schema.attachments WHERE file_name NOT LIKE 'enc:%') AS n`,
    );
    expect(Number(leftovers.rows[0].n)).toBe(0);
    // Toạ độ cũ (bản rõ) cũng đã mã hoá: location_meta có `sealed`, điểm hành trình chỉ còn `coords`.
    const plainLocations = await pool.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM chat_schema.messages WHERE location_meta IS NOT NULL AND (location_meta ? 'lat' OR NOT location_meta ? 'sealed'))
            + (SELECT count(*) FROM chat_schema.location_points WHERE lat IS NOT NULL OR coords IS NULL) AS n`,
    );
    expect(Number(plainLocations.rows[0].n)).toBe(0);
  });

  it('xoay khoá chủ (bọc lại DEK) và xoay khoá dữ liệu (mã hoá lại về phiên bản mới)', async () => {
    on(`v1:${KEK1},v2:${KEK2}`);
    const before = await runUntilDone({ mode: 'encrypt' });
    expect(before.state).toBe('done');
    const wrapped = await pool.query<{ kek_version: string }>(`SELECT kek_version FROM core_schema.message_encryption_keys`);
    expect(wrapped.rows.every((row) => row.kek_version === 'v2')).toBe(true);
    // Bỏ khoá chủ cũ: vẫn đọc được.
    on(`v2:${KEK2}`);
    const direct = await chat.openDirect(an, ids.binh);
    expect((await chat.messages(an, direct.id)).messages[0]?.body).toBe('Báo giá hợp đồng tháng 12 https://erp.vn/bg');

    const first = await runMessageEncryptionJob(pool, { targets: MESSAGE_ENCRYPTION_TARGETS, mode: 'rotate', rotateId: '2026-12-r2', rotationDelayMs: 0 });
    expect(first.createdVersion).toBe(2);
    await runUntilDone({ mode: 'rotate', rotateId: '2026-12-r2', rotationDelayMs: 0 });
    const keyRows = await pool.query<{ version: number; is_active: boolean }>(`SELECT version, is_active FROM core_schema.message_encryption_keys ORDER BY version`);
    expect(keyRows.rows).toEqual([{ version: 1, is_active: false }, { version: 2, is_active: true }]);
    const versions = await pool.query<{ v: string; n: string }>(
      `SELECT split_part(body, ':', 3) AS v, count(*) AS n FROM chat_schema.messages WHERE body LIKE 'enc:%' GROUP BY 1`,
    );
    expect(versions.rows.map((row) => row.v)).toEqual(['2']);
    // Chạy lại cùng nhãn không tạo thêm phiên bản.
    expect((await runMessageEncryptionJob(pool, { targets: MESSAGE_ENCRYPTION_TARGETS, mode: 'rotate', rotateId: '2026-12-r2', rotationDelayMs: 0 })).createdVersion).toBeUndefined();
    on(`v2:${KEK2}`);
    const after = await chat.messages(an, direct.id);
    expect(after.messages[0]?.body).toBe('Báo giá hợp đồng tháng 12 https://erp.vn/bg');
    expect((await chat.searchMessages(an, direct.id, { q: 'hợp đồng' })).messages).toHaveLength(1);
    const sent = await chat.send(an, direct.id, { body: 'Sau khi xoay khoá' });
    expect((await raw(sent.message.id)).body.startsWith('enc:v1:2:')).toBe(true);
  });

  it('giải mã ngược (rollback): CHAT_ENCRYPTION=off, job decrypt đưa DB về bản rõ, xoá chỉ mục mù', async () => {
    expect((await runMessageEncryptionJob(pool, { targets: MESSAGE_ENCRYPTION_TARGETS, mode: 'decrypt' })).state).toBe('skipped');
    off(`v2:${KEK2}`);
    await runUntilDone({ mode: 'decrypt' });
    const left = await pool.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM chat_schema.messages WHERE body LIKE 'enc:%' OR search_tokens IS NOT NULL)
            + (SELECT count(*) FROM chat_schema.attachments WHERE file_name LIKE 'enc:%')
            + (SELECT count(*) FROM chat_schema.group_notes WHERE title LIKE 'enc:%' OR body LIKE 'enc:%')
            + (SELECT count(*) FROM chat_schema.reminders WHERE title LIKE 'enc:%')
            + (SELECT count(*) FROM chat_schema.messages WHERE system_event->>'title' LIKE 'enc:%' OR system_event->>'question' LIKE 'enc:%')
            + (SELECT count(*) FROM chat_schema.messages WHERE location_meta ? 'sealed')
            + (SELECT count(*) FROM chat_schema.location_points WHERE coords IS NOT NULL OR lat IS NULL) AS n`,
    );
    expect(Number(left.rows[0].n)).toBe(0);
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({}));
    const direct = await chat.openDirect(an, ids.binh);
    expect((await chat.messages(an, direct.id)).messages.map((m) => m.body)).toContain('Báo giá hợp đồng tháng 12 https://erp.vn/bg');
    expect((await chat.searchMessages(an, direct.id, { q: 'hợp đồng' })).messages).toHaveLength(1);
  });
});
