import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { Pool, type PoolClient } from 'pg';
import { CHAT_GROUP_AVATAR_MAX_BYTES, CHAT_MENTION_ALL_ID } from '@enterprise-platform/contracts-chat';
import { OfficePreviewError, officePreviewKey, type OfficePreviewConverter } from '@enterprise-platform/adapter-storage';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';
import { resolveVapid } from './push-config.js';
import { ChatPushDispatcher, type PushSender } from './push-dispatcher.js';
import { MAX_PUSH_SUBSCRIPTIONS_PER_USER, saveSubscription } from './push.store.js';
import { projectAdminUserIds } from './workspace-admins.js';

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
  readonly deleted: string[] = [];
  async createUploadUrl(input: { key: string }) {
    return `https://storage.test/upload/${input.key}`;
  }
  async createDownloadUrl(key: string, _ttl?: number, options?: { inline?: boolean }) {
    return `https://storage.test/download/${key}?inline=${options?.inline ? 1 : 0}`;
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
  readonly bodies = new Map<string, Uint8Array>();
  async getObject(key: string) {
    const body = this.bodies.get(key);
    if (!body) throw new Error('NotFound');
    return { body, contentType: 'application/octet-stream' };
  }
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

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

integration('Chat nội bộ của core (PostgreSQL)', () => {
  const databaseName = `core_chat_test_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let storage: FakeStorage;
  let chat: ChatService;
  let clock = new Date();

  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID(), off: randomUUID() };
  const an = principal(ids.an, 'Nguyễn Văn An');
  const binh = principal(ids.binh, 'Trần Thị Bình');
  const chi = principal(ids.chi, 'Lê Chi');
  const dung = principal(ids.dung, 'Phạm Dũng');

  const outbox = async (type: string) =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`,
      [type],
    )).rows.map((row) => row.payload.payload);
  const clearOutbox = () => pool.query('DELETE FROM integration_schema.outbox_events');
  const rejects = async (promise: Promise<unknown>, status: number, message?: RegExp) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
    if (message) expect(error?.message).toMatch(message);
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
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
         VALUES ($1, $2, $3, $2, 'x', $4, $5)`,
        [id, `${key}@test.local`, key === 'off' ? 'Người đã nghỉ' : [an, binh, chi, dung].find((p) => p.userId === id)?.displayName, key === 'off' ? 'disabled' : 'active', key !== 'off'],
      );
    }
    storage = new FakeStorage();
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): máy chủ không còn tự tạo cuộc chung nên dựng sẵn để thử các nhánh cũ.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => clock);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    clock = new Date();
    await clearOutbox();
  });

  it('cuộc chung toàn công ty có sẵn cho mọi người, đứng đầu danh sách, đếm cả người đang hoạt động', async () => {
    const list = await chat.conversations(an);
    expect(list.items[0]).toMatchObject({ kind: 'company', title: 'Tất cả nội bộ', memberCount: 4, myRole: null, unreadCount: 0 });
    const again = await chat.company(binh);
    expect(again.id).toBe(list.items[0].id);
  });

  it('chat 1-1: mỗi cặp một cuộc, mở hai chiều ra cùng một cuộc; không nhắn được cho mình hay người đã nghỉ', async () => {
    const first = await chat.openDirect(an, ids.binh);
    const second = await chat.openDirect(binh, ids.an);
    expect(second.id).toBe(first.id);
    expect(first).toMatchObject({ kind: 'direct', peerUserId: ids.binh, memberCount: 2, title: null });
    await rejects(chat.openDirect(an, ids.an), 400);
    await rejects(chat.openDirect(an, ids.off), 404);
  });

  it('gửi tin: tin chưa đọc của người nhận, tín hiệu cho người nhận, gửi lại cùng clientId không tạo tin trùng', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const sent = await chat.send(an, direct.id, { body: '  Chào Bình  ', clientId: 'c-1' });
    expect(sent.message).toMatchObject({ body: 'Chào Bình', senderId: ids.an, kind: 'text', isEdited: false });
    const retry = await chat.send(an, direct.id, { body: 'Chào Bình', clientId: 'c-1' });
    expect(retry.message.id).toBe(sent.message.id);

    const signals = await outbox('core.chat.changed');
    expect(signals).toEqual([
      expect.objectContaining({ conversationId: direct.id, messageId: sent.message.id, change: 'message.created', audience: 'members', recipientUserIds: [ids.binh] }),
    ]);
    const forBinh = (await chat.unread(binh)).unreadTotal;
    expect(forBinh).toBe(1);
    const forAn = (await chat.conversations(an)).items.find((c) => c.id === direct.id);
    expect(forAn).toMatchObject({ unreadCount: 0, lastMessage: expect.objectContaining({ excerpt: 'Chào Bình', senderId: ids.an }) });
  });

  it('đã nhận khi người nhận tải danh sách, đã xem khi người nhận đọc; tín hiệu báo về người gửi', async () => {
    const direct = await chat.openDirect(an, ids.chi);
    const sent = await chat.send(an, direct.id, { body: 'Có ở đó không?' });
    await clearOutbox();
    await chat.conversations(chi);
    expect(await outbox('core.chat.changed')).toEqual([expect.objectContaining({ change: 'delivered', recipientUserIds: [ids.an] })]);
    let page = await chat.messages(an, direct.id);
    const chiMark = page.members.find((m) => m.userId === ids.chi);
    expect(chiMark?.lastDeliveredAt).toBe(sent.message.createdAt);
    expect(chiMark?.lastReadAt).toBeNull();

    await clearOutbox();
    const read = await chat.markRead(chi, direct.id, sent.message.id);
    expect(read.unreadCount).toBe(0);
    expect(await outbox('core.chat.changed')).toEqual([expect.objectContaining({ change: 'read', messageId: sent.message.id, recipientUserIds: [ids.an] })]);
    page = await chat.messages(an, direct.id);
    expect(page.members.find((m) => m.userId === ids.chi)?.lastReadAt).toBe(sent.message.createdAt);
    // Đọc lại cùng tin: mốc không đổi, không phát tín hiệu nữa.
    await clearOutbox();
    await chat.markRead(chi, direct.id, sent.message.id);
    expect(await outbox('core.chat.changed')).toEqual([]);
  });

  it('nhóm: tạo, thêm người, mời ra, rời nhóm (chuyển trưởng nhóm), có tin hệ thống; người ngoài không xem được', async () => {
    const group = await chat.createGroup(an, { title: '  Dự án   A ', memberIds: [ids.binh, ids.off] });
    expect(group).toMatchObject({ kind: 'group', title: 'Dự án A', memberCount: 2, myRole: 'owner' });
    expect(group.memberIds).toEqual([ids.an, ids.binh]);
    await rejects(chat.messages(chi, group.id), 404);

    await chat.addMembers(binh, group.id, [ids.chi, ids.dung]);
    await rejects(chat.removeMember(binh, group.id, ids.chi), 403);
    await chat.removeMember(an, group.id, ids.dung);
    await rejects(chat.messages(dung, group.id), 404);

    await chat.leave(an, group.id);
    const afterLeave = await chat.conversation(binh, group.id);
    expect(afterLeave.memberIds).toEqual([ids.binh, ids.chi]);
    expect(afterLeave.myRole).toBe('owner');

    const page = await chat.messages(binh, group.id);
    expect(page.messages.map((m) => m.systemEvent?.type)).toEqual(['group.created', 'members.added', 'member.removed', 'member.left']);
    await rejects(chat.createGroup(an, { title: '', memberIds: [ids.binh] }), 400);
    await rejects(chat.createGroup(an, { title: 'Một mình', memberIds: [] }), 400);
  });

  it('nhắc tên: chỉ người trong cuộc, có sự kiện thông báo; số tin chưa đọc có nhắc tên', async () => {
    const group = await chat.createGroup(an, { title: 'Nhắc tên', memberIds: [ids.binh] });
    await clearOutbox();
    const sent = await chat.send(an, group.id, { body: '@Trần Thị Bình xem giúp', mentions: [ids.binh, ids.chi] });
    expect(sent.droppedMentions).toEqual([ids.chi]);
    expect(sent.message.mentions).toEqual([ids.binh]);
    expect(await outbox('core.chat.mention')).toEqual([
      expect.objectContaining({
        conversationId: group.id,
        messageId: sent.message.id,
        mentionedUserIds: [ids.binh],
        actorName: 'Nguyễn Văn An',
        conversationTitle: 'Nhắc tên',
        deepLink: `/chat/${group.id}`,
      }),
    ]);
    const mine = (await chat.conversations(binh)).items.find((c) => c.id === group.id);
    expect(mine).toMatchObject({ unreadCount: 1, unreadMentionCount: 1 });
  });

  it('thẻ @all: nhắc mọi thành viên (trừ người gửi, KỂ CẢ người đã tắt thông báo), tính vào số nhắc chưa đọc; sửa thêm @all chỉ báo một lần', async () => {
    const group = await chat.createGroup(an, { title: 'Họp cả nhóm', memberIds: [ids.binh, ids.chi, ids.dung] });
    await chat.updateConversation(chi, group.id, { muted: true });
    await clearOutbox();
    const sent = await chat.send(binh, group.id, { body: '@all họp lúc 9h', mentions: [CHAT_MENTION_ALL_ID] });
    expect(sent.message.mentions).toEqual([CHAT_MENTION_ALL_ID]);
    expect(sent.droppedMentions).toEqual([]);
    const events = await outbox('core.chat.mention');
    expect(events).toEqual([
      expect.objectContaining({ messageId: sent.message.id, mentionAll: true, actorName: 'Trần Thị Bình', conversationTitle: 'Họp cả nhóm' }),
    ]);
    // Người gửi (Bình) không nhận; An, Dũng và cả Chi (đã tắt thông báo, @all vẫn vượt qua) đều nhận.
    expect([...(events[0]?.mentionedUserIds as string[])].sort()).toEqual([ids.an, ids.chi, ids.dung].sort());
    const countFor = async (who: TenantUserPrincipal) => (await chat.conversations(who)).items.find((c) => c.id === group.id);
    expect(await countFor(an)).toMatchObject({ unreadCount: 1, unreadMentionCount: 1 });
    expect(await countFor(chi)).toMatchObject({ unreadCount: 1, unreadMentionCount: 1, muted: true });
    // Hội thoại đang tắt nhưng có tin @ thì xem trước tin cuối báo mentionsMe, tổng chưa đọc chỉ tính tin nhắc.
    expect((await countFor(chi))?.lastMessage?.mentionsMe).toBe(true);
    expect((await chat.unread(chi)).unreadTotal).toBe(1);
    expect(await countFor(binh)).toMatchObject({ unreadMentionCount: 0 });

    // Nhắc tên đích danh người đã tắt thông báo vẫn có hiệu lực và đi cùng @all.
    await clearOutbox();
    const both = await chat.send(binh, group.id, { body: '@all và @Lê Chi xem nhé', mentions: [CHAT_MENTION_ALL_ID, ids.chi] });
    expect(both.message.mentions).toEqual([ids.chi, CHAT_MENTION_ALL_ID]);
    const bothEvents = await outbox('core.chat.mention');
    expect([...(bothEvents[0]?.mentionedUserIds as string[])].sort()).toEqual([ids.an, ids.chi, ids.dung].sort());
    expect(await countFor(chi)).toMatchObject({ unreadMentionCount: 2 });

    // Sửa tin thường thành có @all: báo một lần; sửa lần nữa vẫn có @all thì không báo lại.
    const plain = await chat.send(an, group.id, { body: 'Thông báo' });
    await clearOutbox();
    await chat.edit(an, plain.message.id, { body: '@all Thông báo', mentions: [CHAT_MENTION_ALL_ID] });
    expect((await outbox('core.chat.mention')).length).toBe(1);
    await chat.edit(an, plain.message.id, { body: '@all Thông báo sửa', mentions: [CHAT_MENTION_ALL_ID] });
    expect((await outbox('core.chat.mention')).length).toBe(1);
  });

  it('thẻ @all bị bỏ qua êm: thiếu chữ @all, chat 1-1; người ngoài nhóm không dùng được; cuộc chung thì dùng được', async () => {
    const group = await chat.createGroup(an, { title: 'Nhóm nhỏ', memberIds: [ids.binh] });
    await clearOutbox();
    const noToken = await chat.send(an, group.id, { body: 'không có thẻ', mentions: [CHAT_MENTION_ALL_ID] });
    expect(noToken.message.mentions).toEqual([]);
    const embedded = await chat.send(an, group.id, { body: 'email@allhands.vn', mentions: [CHAT_MENTION_ALL_ID] });
    expect(embedded.message.mentions).toEqual([]);
    const direct = await chat.openDirect(an, ids.dung);
    const inDirect = await chat.send(an, direct.id, { body: '@all ơi', mentions: [CHAT_MENTION_ALL_ID] });
    expect(inDirect.message.mentions).toEqual([]);
    expect(await outbox('core.chat.mention')).toEqual([]);
    await rejects(chat.send(chi, group.id, { body: '@all xin chào', mentions: [CHAT_MENTION_ALL_ID] }), 404);
    // Cuộc chung toàn công ty cho @all: mọi người đang hoạt động (trừ người gửi), kể cả người đã tắt thông báo cuộc chung.
    const company = await chat.company(an);
    await chat.updateConversation(chi, company.id, { muted: true });
    await clearOutbox();
    const inCompany = await chat.send(an, company.id, { body: '@all cả công ty', mentions: [CHAT_MENTION_ALL_ID] });
    expect(inCompany.message.mentions).toEqual([CHAT_MENTION_ALL_ID]);
    expect(inCompany.droppedMentions).toEqual([]);
    const companyEvents = await outbox('core.chat.mention');
    expect(companyEvents).toEqual([expect.objectContaining({ messageId: inCompany.message.id, mentionAll: true })]);
    const everyone = companyEvents[0]?.mentionedUserIds as string[];
    expect(everyone).toContain(ids.chi);
    expect(everyone).not.toContain(ids.an);
    // Cuộc chỉ còn một người: không có ai để nhắc.
    await chat.leave(binh, group.id);
    const alone = await chat.send(an, group.id, { body: '@all còn ai không', mentions: [CHAT_MENTION_ALL_ID] });
    expect(alone.message.mentions).toEqual([]);
  });

  it('trả lời, sửa trong 15 phút (nhắc tên mới thì báo), thu hồi xoá nội dung và tệp; chỉ người gửi', async () => {
    const direct = await chat.openDirect(an, ids.dung);
    const first = await chat.send(an, direct.id, { body: 'Tin gốc' });
    const reply = await chat.send(dung, direct.id, { body: 'Trả lời', replyToId: first.message.id });
    expect(reply.message.replyTo).toMatchObject({ id: first.message.id, senderId: ids.an, excerpt: 'Tin gốc' });

    await rejects(chat.edit(dung, first.message.id, { body: 'Sửa trộm' }), 403);
    await clearOutbox();
    const edited = await chat.edit(an, first.message.id, { body: 'Tin gốc đã sửa @Phạm Dũng', mentions: [ids.dung] });
    expect(edited).toMatchObject({ body: 'Tin gốc đã sửa @Phạm Dũng', isEdited: true });
    expect((await outbox('core.chat.mention')).length).toBe(1);
    clock = new Date(Date.now() + 16 * 60_000);
    await rejects(chat.edit(an, first.message.id, { body: 'Quá giờ' }), 409);

    const upload = await chat.initiateAttachment(an, { conversationId: direct.id, fileName: 'C:\\tmp\\bao cao.pdf', contentType: 'application/pdf', sizeBytes: 10 });
    expect(upload.attachment.fileName).toBe('bao cao.pdf');
    storage.objects.set(upload.uploadUrl.replace('https://storage.test/upload/', ''), { sizeBytes: 10, contentType: 'application/pdf' });
    await chat.completeAttachment(an, upload.attachment.id);
    const withFile = await chat.send(an, direct.id, { body: '', attachmentIds: [upload.attachment.id] });
    expect(withFile.message.attachments).toEqual([expect.objectContaining({ fileName: 'bao cao.pdf', isImage: false })]);
    const url = await chat.attachmentUrl(dung, upload.attachment.id);
    expect(url.url).toContain('inline=1');

    const recalled = await chat.recall(an, withFile.message.id);
    expect(recalled).toMatchObject({ isDeleted: true, body: '', attachments: [] });
    expect(storage.deleted.some((key) => key.includes(upload.attachment.id))).toBe(true);
    await rejects(chat.attachmentUrl(dung, upload.attachment.id), 404);
    await rejects(chat.recall(an, withFile.message.id), 409);
  });

  it('tệp đính kèm: chặn loại lạ, quá dung lượng, chưa tải xong, của người khác', async () => {
    const direct = await chat.openDirect(binh, ids.chi);
    await rejects(chat.initiateAttachment(binh, { conversationId: direct.id, fileName: 'x.exe', contentType: 'application/x-msdownload', sizeBytes: 5 }), 400);
    await rejects(chat.initiateAttachment(binh, { conversationId: direct.id, fileName: 'x.zip', contentType: 'application/zip', sizeBytes: 101 * 1024 * 1024 }), 400);
    await rejects(chat.initiateAttachment(an, { conversationId: direct.id, fileName: 'a.png', contentType: 'image/png', sizeBytes: 5 }), 404);
    const upload = await chat.initiateAttachment(binh, { conversationId: direct.id, fileName: 'anh.png', contentType: 'image/png', sizeBytes: 5 });
    await rejects(chat.completeAttachment(binh, upload.attachment.id), 409);
    await rejects(chat.send(binh, direct.id, { body: 'kèm ảnh', attachmentIds: [upload.attachment.id] }), 400);
    await rejects(chat.completeAttachment(chi, upload.attachment.id), 404);
  });

  it('xem trước Office đời cũ: kiểm quyền như URL tải, chỉ nhận loại chuyển được, lỗi/tắt báo tiếng Việt', async () => {
    const direct = await chat.openDirect(an, ids.dung);
    const send = async (fileName: string, contentType: string) => {
      const upload = await chat.initiateAttachment(an, { conversationId: direct.id, fileName, contentType, sizeBytes: 10 });
      storage.objects.set(upload.uploadUrl.replace('https://storage.test/upload/', ''), { sizeBytes: 10, contentType });
      await chat.completeAttachment(an, upload.attachment.id);
      const sent = await chat.send(an, direct.id, { body: '', attachmentIds: [upload.attachment.id] });
      return { ...upload, messageId: sent.message.id, key: upload.uploadUrl.replace('https://storage.test/upload/', '') };
    };
    const doc = await send('Báo cáo.doc', 'application/msword');
    const pdf = await send('b.pdf', 'application/pdf');

    const calls: Array<{ key: string; fileName: string }> = [];
    const failure: { error?: OfficePreviewError } = {};
    const converter = {
      preview: async (input: { key: string; fileName: string }) => {
        calls.push(input);
        if (failure.error) throw failure.error;
        return { url: `https://storage.test/pdf/${input.key}`, expiresInSeconds: 300, contentType: 'application/pdf', fileName: 'Báo cáo.pdf' };
      },
    } as unknown as OfficePreviewConverter;
    const withOffice = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => clock, undefined, converter);

    const preview = await withOffice.attachmentPreview(dung, doc.attachment.id);
    expect(preview).toMatchObject({ contentType: 'application/pdf', fileName: 'Báo cáo.pdf' });
    expect(preview.url).toContain('/pdf/');
    expect(Date.parse(preview.expiresAt)).toBe(clock.getTime() + 300_000);
    expect(calls).toEqual([expect.objectContaining({ fileName: 'Báo cáo.doc' })]);

    // Người ngoài cuộc trò chuyện, tệp không có thật: 404 và không đụng tới bộ chuyển đổi.
    await rejects(withOffice.attachmentPreview(chi, doc.attachment.id), 404);
    await rejects(withOffice.attachmentPreview(an, randomUUID()), 404);
    // Loại không chuyển được (PDF đã xem thẳng được): 400.
    await rejects(withOffice.attachmentPreview(dung, pdf.attachment.id), 400, /không có bản xem trước PDF/);
    expect(calls).toHaveLength(1);

    // Chuyển lỗi: tiếng Việt kèm mã tương ứng; chưa bật: 503.
    failure.error = new OfficePreviewError('failed', 'Không chuyển được tệp để xem trước, hãy tải về.', 502);
    await rejects(withOffice.attachmentPreview(dung, doc.attachment.id), 502, /hãy tải về/);
    await rejects(chat.attachmentPreview(dung, doc.attachment.id), 503, /chưa bật xem trước/);

    // Thu hồi tin thì xoá cả bản PDF xem trước đã lưu.
    await withOffice.recall(an, doc.messageId);
    expect(storage.deleted).toEqual(expect.arrayContaining([doc.key, officePreviewKey(doc.key)]));
  });

  it('cảm xúc: thả, đổi, bỏ; mỗi người một cảm xúc mỗi tin', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const sent = await chat.send(an, direct.id, { body: 'Thả tim đi' });
    await chat.react(binh, sent.message.id, 'love');
    let view = await chat.react(an, sent.message.id, 'love');
    expect(view.reactions).toEqual([{ reaction: 'love', userIds: [ids.binh, ids.an] }]);
    view = await chat.react(binh, sent.message.id, 'haha');
    expect(view.reactions).toEqual(expect.arrayContaining([{ reaction: 'love', userIds: [ids.an] }, { reaction: 'haha', userIds: [ids.binh] }]));
    view = await chat.react(an, sent.message.id, null);
    expect(view.reactions).toEqual([{ reaction: 'haha', userIds: [ids.binh] }]);
    await rejects(chat.react(an, sent.message.id, 'party'), 400);
  });

  it('cuộc chung: tin gửi cho mọi phiên của công ty, ai cũng đọc được; người nhận "đang nhập" theo loại cuộc', async () => {
    const company = await chat.company(an);
    await clearOutbox();
    const sent = await chat.send(chi, company.id, { body: 'Chào cả nhà', mentions: [ids.an, ids.off] });
    expect(sent.droppedMentions).toEqual([ids.off]);
    expect(await outbox('core.chat.changed')).toEqual([expect.objectContaining({ audience: 'company', recipientUserIds: [] })]);
    expect((await chat.conversations(dung)).items[0].unreadCount).toBeGreaterThanOrEqual(1);
    await chat.markRead(dung, company.id, sent.message.id);
    expect((await chat.conversations(dung)).items[0].unreadCount).toBe(0);
    expect(await chat.typingRecipients(an, company.id)).toEqual({ audience: 'company' });
    const direct = await chat.openDirect(an, ids.binh);
    expect(await chat.typingRecipients(an, direct.id)).toEqual({ audience: 'members', userIds: [ids.binh] });
    await rejects(chat.typingRecipients(chi, direct.id), 404);
  });

  it('tắt thông báo một cuộc: không tính vào tổng chưa đọc', async () => {
    const direct = await chat.openDirect(dung, ids.chi);
    await chat.send(dung, direct.id, { body: 'Tin 1' });
    const before = (await chat.unread(chi)).unreadTotal;
    await chat.updateConversation(chi, direct.id, { muted: true });
    expect((await chat.unread(chi)).unreadTotal).toBe(before - 1);
    await rejects(chat.updateConversation(chi, direct.id, { title: 'Đổi tên 1-1' }), 400);
  });

  it('phân trang: trang mới nhất trước, lấy tiếp các tin cũ hơn theo mốc', async () => {
    const group = await chat.createGroup(binh, { title: 'Phân trang', memberIds: [ids.chi] });
    for (let index = 1; index <= 5; index += 1) await chat.send(binh, group.id, { body: `Tin ${index}` });
    const latest = await chat.messages(chi, group.id, { limit: 3 });
    expect(latest.messages.map((m) => m.body)).toEqual(['Tin 3', 'Tin 4', 'Tin 5']);
    expect(latest.hasMore).toBe(true);
    const older = await chat.messages(chi, group.id, { limit: 3, before: latest.messages[0].id });
    expect(older.messages.map((m) => m.body || m.systemEvent?.type)).toEqual(['group.created', 'Tin 1', 'Tin 2']);
    expect(older.hasMore).toBe(false);
  });

  /** Tải lên và xác nhận một tệp; `body` (nếu có) là nội dung thật trong kho giả. */
  const upload = async (who: TenantUserPrincipal, conversationId: string, fileName: string, contentType: string, body?: Uint8Array) => {
    const sizeBytes = body?.length ?? 10;
    const started = await chat.initiateAttachment(who, { conversationId, fileName, contentType, sizeBytes });
    const key = started.uploadUrl.replace('https://storage.test/upload/', '');
    storage.objects.set(key, { sizeBytes, contentType });
    if (body) storage.bodies.set(key, body);
    await chat.completeAttachment(who, started.attachment.id);
    return { id: started.attachment.id, key };
  };

  describe('xoá lịch sử trò chuyện phía mình', () => {
    it('người xoá chỉ thấy tin sau mốc; cuộc vẫn trong danh sách; người khác vẫn thấy đủ; không phát tín hiệu', async () => {
      const group = await chat.createGroup(binh, { title: 'Xoá lịch sử', memberIds: [ids.chi, ids.dung] });
      await chat.send(binh, group.id, { body: 'Tin cũ @Lê Chi', mentions: [ids.chi] });
      expect((await chat.conversation(chi, group.id)).unreadMentionCount).toBe(1);
      await clearOutbox();

      await chat.clearHistory(chi, group.id);
      expect(await outbox('core.chat.changed')).toEqual([]);
      const cleared = (await chat.conversations(chi)).items.find((c) => c.id === group.id);
      expect(cleared).toMatchObject({ lastMessage: null, lastMessageAt: null, unreadCount: 0, unreadMentionCount: 0 });
      expect(await chat.messages(chi, group.id)).toMatchObject({ messages: [], hasMore: false });
      const other = await chat.messages(dung, group.id);
      expect(other.messages.map((m) => m.body || m.systemEvent?.type)).toEqual(['group.created', 'Tin cũ @Lê Chi']);

      const fresh = await chat.send(binh, group.id, { body: 'Tin mới @Lê Chi', mentions: [ids.chi] });
      const after = await chat.conversation(chi, group.id);
      expect(after).toMatchObject({ unreadCount: 1, unreadMentionCount: 1, lastMessage: expect.objectContaining({ id: fresh.message.id }) });
      expect(after.lastMessageAt).toBe(fresh.message.createdAt);
      expect((await chat.messages(chi, group.id)).messages.map((m) => m.body)).toEqual(['Tin mới @Lê Chi']);
      expect((await chat.messages(dung, group.id)).messages).toHaveLength(3);
    });

    it('cuộc chung: ai cũng xoá được phía mình; người ngoài cuộc nhóm bị từ chối', async () => {
      const company = await chat.company(an);
      await chat.send(an, company.id, { body: 'Thông báo chung' });
      await chat.clearHistory(chi, company.id);
      expect((await chat.company(chi)).lastMessage).toBeNull();
      expect((await chat.messages(chi, company.id)).messages).toEqual([]);
      expect((await chat.company(dung)).lastMessage).toMatchObject({ excerpt: 'Thông báo chung' });

      const group = await chat.createGroup(an, { title: 'Riêng', memberIds: [ids.binh] });
      await rejects(chat.clearHistory(chi, group.id), 404);
      await rejects(chat.clearHistory(an, 'khong-phai-uuid'), 400);
    });
  });

  describe('mục chia sẻ trong hội thoại', () => {
    it('ảnh/video, tệp, liên kết: mới đến cũ, phân trang theo khoá, bỏ tin thu hồi và tin trước mốc xoá', async () => {
      const group = await chat.createGroup(an, { title: 'Chia sẻ', memberIds: [ids.binh] });
      const img1 = await upload(an, group.id, 'a1.png', 'image/png');
      const pdf = await upload(an, group.id, 'bao cao.pdf', 'application/pdf');
      const img2 = await upload(an, group.id, 'a2.jpg', 'image/jpeg');
      const first = await chat.send(an, group.id, {
        body: 'Xem https://a.vn/x. và https://b.vn',
        attachmentIds: [img1.id, pdf.id, img2.id],
      });
      const second = await chat.send(binh, group.id, { body: 'https://c.vn/z https://c.vn/z' });
      const img3 = await upload(an, group.id, 'a3.webp', 'image/webp');
      const third = await chat.send(an, group.id, { body: '', attachmentIds: [img3.id] });
      const gone = await upload(an, group.id, 'xoa.png', 'image/png');
      const recalled = await chat.send(an, group.id, { body: 'https://thu-hoi.vn', attachmentIds: [gone.id] });
      await chat.recall(an, recalled.message.id);

      let media = await chat.shared(binh, group.id, { kind: 'media', limit: 2 });
      expect(media.items.map((i) => [i.key, i.attachment?.fileName, i.isVideo, i.url])).toEqual([
        [`${third.message.id}:0`, 'a3.webp', false, null],
        [`${first.message.id}:0`, 'a1.png', false, null],
      ]);
      expect(media).toMatchObject({ hasMore: true, nextBefore: `${first.message.id}:0` });
      expect(media.items[0]).toMatchObject({ kind: 'media', messageId: third.message.id, senderId: ids.an, createdAt: third.message.createdAt });
      media = await chat.shared(binh, group.id, { kind: 'media', limit: 2, before: media.nextBefore as string });
      expect(media.items.map((i) => i.key)).toEqual([`${first.message.id}:2`]);
      expect(media).toMatchObject({ hasMore: false, nextBefore: null });

      // `after`: cùng tập ảnh nhưng đi từ mốc lên mới hơn, cũ đến mới; trong một tin vẫn theo thứ tự gửi.
      let newer = await chat.shared(binh, group.id, { kind: 'media', after: `${first.message.id}:0`, limit: 1 });
      expect(newer.items.map((i) => i.key)).toEqual([`${first.message.id}:2`]);
      expect(newer).toMatchObject({ hasMore: true, nextBefore: null, nextAfter: `${first.message.id}:2` });
      newer = await chat.shared(binh, group.id, { kind: 'media', after: newer.nextAfter as string, limit: 5 });
      expect(newer.items.map((i) => i.key)).toEqual([`${third.message.id}:0`]);
      expect(newer).toMatchObject({ hasMore: false, nextAfter: null });
      // Chỉ số -1 = trước mục đầu của tin: lấy cả tin đó (đủ ảnh anh em phía trước) rồi mới tới tin khác.
      expect((await chat.shared(binh, group.id, { kind: 'media', before: `${first.message.id}:-1` })).items.map((i) => i.key)).toEqual([
        `${first.message.id}:0`,
        `${first.message.id}:2`,
      ]);
      expect((await chat.shared(binh, group.id, { kind: 'media', after: `${first.message.id}:-1` })).items.map((i) => i.key)).toEqual([
        `${first.message.id}:0`,
        `${first.message.id}:2`,
        `${third.message.id}:0`,
      ]);
      await rejects(chat.shared(binh, group.id, { kind: 'media', after: `${first.message.id}:0`, before: `${first.message.id}:0` }), 400);
      await rejects(chat.shared(binh, group.id, { kind: 'link', after: `${first.message.id}:0` }), 400);

      const files = await chat.shared(binh, group.id, { kind: 'file' });
      expect(files.items).toEqual([
        expect.objectContaining({
          kind: 'file',
          key: `${first.message.id}:1`,
          attachment: { id: pdf.id, fileName: 'bao cao.pdf', contentType: 'application/pdf', sizeBytes: 10, isImage: false },
          url: null,
          isVideo: false,
        }),
      ]);

      let links = await chat.shared(an, group.id, { kind: 'link', limit: 2 });
      expect(links.items.map((i) => [i.key, i.url, i.senderId])).toEqual([
        [`${second.message.id}:0`, 'https://c.vn/z', ids.binh],
        [`${first.message.id}:0`, 'https://a.vn/x', ids.an],
      ]);
      expect(links).toMatchObject({ hasMore: true, nextBefore: `${first.message.id}:0` });
      links = await chat.shared(an, group.id, { kind: 'link', limit: 2, before: links.nextBefore as string });
      expect(links.items.map((i) => [i.key, i.url, i.attachment])).toEqual([[`${first.message.id}:1`, 'https://b.vn', null]]);
      expect(links.hasMore).toBe(false);

      await rejects(chat.shared(an, group.id, { kind: 'video' }), 400);
      await rejects(chat.shared(an, group.id, { kind: 'link', before: 'abc' }), 400);
      await rejects(chat.shared(chi, group.id, { kind: 'media' }), 404);

      await chat.clearHistory(binh, group.id);
      expect((await chat.shared(binh, group.id, { kind: 'media' })).items).toEqual([]);
      expect((await chat.shared(binh, group.id, { kind: 'link' })).items).toEqual([]);
      expect((await chat.shared(an, group.id, { kind: 'link' })).items).toHaveLength(3);
    });
  });

  describe('cuộc chung toàn công ty: đổi ảnh đại diện và tên (quyền core.chat.company.manage)', () => {
    const manager = { ...an, permissions: ['core.chat.company.manage'] } as TenantUserPrincipal;
    const tenantAdmin = { ...an, roles: ['tenant-admin'] } as TenantUserPrincipal;

    it('không có quyền: bị 403 (đặt, gỡ ảnh, đổi tên) và không thấy canManage; nhóm/1-1 giữ nguyên luật cũ', async () => {
      const company = await chat.company(binh);
      expect(company.canManage).toBe(false);
      const photo = await upload(binh, company.id, 'cty.png', 'image/png', PNG);
      await rejects(chat.setGroupAvatar(binh, company.id, photo.id), 403, /không có quyền đặt ảnh đại diện/);
      await rejects(chat.removeGroupAvatar(binh, company.id), 403, /không có quyền gỡ ảnh đại diện/);
      await rejects(chat.updateConversation(binh, company.id, { title: 'Tên mới' }), 403, /không có quyền đổi tên/);
      expect((await chat.conversation(binh, company.id)).title).toBe('Tất cả nội bộ');
      // Nhóm thường: thành viên vẫn đổi được như trước, và không có cờ canManage (chỉ cuộc chung mới có).
      const group = await chat.createGroup(an, { title: 'Nhóm thường', memberIds: [ids.binh] });
      expect(group.canManage).toBeUndefined();
      expect((await chat.updateConversation(binh, group.id, { title: 'Nhóm đổi tên' })).title).toBe('Nhóm đổi tên');
      const direct = await chat.openDirect(an, ids.binh);
      await rejects(chat.updateConversation(an, direct.id, { title: 'x' }), 400);
      await rejects(chat.removeGroupAvatar(an, direct.id), 400);
    });

    it('có quyền (hoặc quản trị tenant): đặt, gỡ ảnh và đổi tên; mọi người thấy; chỉ một tín hiệu cho cả công ty, không thông báo chuông', async () => {
      const company = await chat.company(manager);
      expect(company.canManage).toBe(true);
      expect((await chat.company(binh)).canManage).toBe(false);
      const photo = await upload(manager, company.id, 'cty.png', 'image/png', PNG);
      const doc = await upload(manager, company.id, 'cty.pdf', 'application/pdf');
      await rejects(chat.setGroupAvatar(manager, company.id, doc.id), 400, /PNG, JPEG, WebP hoặc GIF/);
      await clearOutbox();

      const set = await chat.setGroupAvatar(manager, company.id, photo.id);
      expect(set).toMatchObject({ kind: 'company', avatarVersion: 1, canManage: true });
      // Chỉ tín hiệu cập nhật cuộc chung (một dòng cho cả công ty) — không thông báo nhắc tên hay tin mới cho từng người.
      expect(await outbox('core.chat.changed')).toEqual([
        expect.objectContaining({ conversationId: company.id, change: 'conversation.updated', audience: 'company', recipientUserIds: [] }),
      ]);
      expect(await outbox('core.chat.message.created')).toEqual([]);
      expect(await outbox('core.chat.mention.created')).toEqual([]);
      const listed = (await chat.conversations(binh)).items.find((c) => c.kind === 'company');
      expect(listed).toMatchObject({ avatarVersion: 1, canManage: false });
      expect((await chat.conversation(dung, company.id)).lastMessage).toMatchObject({ kind: 'system', systemEvent: { type: 'avatar.changed' } });
      const content = await chat.groupAvatar(binh, company.id);
      expect(content).toMatchObject({ contentType: 'image/png', version: 1 });
      expect(Buffer.from(content?.body ?? []).equals(Buffer.from(PNG))).toBe(true);

      expect((await chat.updateConversation(manager, company.id, { title: '  Công ty   SVN  ' })).title).toBe('Công ty SVN');
      expect((await chat.conversation(binh, company.id)).title).toBe('Công ty SVN');
      const page = await chat.messages(binh, company.id);
      expect(page.messages[page.messages.length - 1]).toMatchObject({ kind: 'system', systemEvent: { type: 'title.changed', title: 'Công ty SVN' } });
      // Rỗng: quay về tên mặc định; đặt lại đúng tên đang dùng thì không thêm tin.
      await clearOutbox();
      expect((await chat.updateConversation(manager, company.id, { title: ' ' })).title).toBe('Tất cả nội bộ');
      await chat.updateConversation(manager, company.id, { title: '' });
      expect((await outbox('core.chat.changed')).length).toBe(1);

      expect((await chat.removeGroupAvatar(tenantAdmin, company.id)).avatarVersion).toBeNull();
      expect(await chat.groupAvatar(binh, company.id)).toBeNull();
      expect((await chat.updateConversation(tenantAdmin, company.id, { title: 'Do quản trị' })).title).toBe('Do quản trị');
      await chat.updateConversation(tenantAdmin, company.id, { title: '' });
      expect((await chat.company(binh)).title).toBe('Tất cả nội bộ');
    });
  });

  describe('ảnh đại diện nhóm', () => {
    it('thành viên đặt từ ảnh đã gửi trong nhóm; có tin hệ thống, tín hiệu; phục vụ byte ảnh cho thành viên', async () => {
      const group = await chat.createGroup(an, { title: 'Ảnh nhóm', memberIds: [ids.binh] });
      expect(group.avatarVersion).toBeNull();
      const photo = await upload(an, group.id, 'nhom.png', 'image/png', PNG);
      const doc = await upload(an, group.id, 'tai-lieu.pdf', 'application/pdf');
      const sent = await chat.send(an, group.id, { body: '', attachmentIds: [photo.id, doc.id] });
      await clearOutbox();

      const view = await chat.setGroupAvatar(binh, group.id, photo.id);
      expect(view.avatarVersion).toBe(1);
      expect(await outbox('core.chat.changed')).toEqual([
        expect.objectContaining({ conversationId: group.id, change: 'conversation.updated', recipientUserIds: [ids.an] }),
      ]);
      const page = await chat.messages(an, group.id);
      expect(page.messages[page.messages.length - 1]).toMatchObject({ kind: 'system', senderId: ids.binh, systemEvent: { type: 'avatar.changed' } });
      expect((await chat.conversation(an, group.id)).lastMessage).toMatchObject({ kind: 'system', systemEvent: { type: 'avatar.changed' } });
      const listed = (await chat.conversations(an)).items;
      expect(listed.find((c) => c.id === group.id)?.avatarVersion).toBe(1);
      expect(listed.filter((c) => c.kind !== 'group').every((c) => c.avatarVersion === null)).toBe(true);

      const content = await chat.groupAvatar(an, group.id);
      expect(content).toMatchObject({ contentType: 'image/png', version: 1 });
      expect(Buffer.from(content?.body ?? []).equals(Buffer.from(PNG))).toBe(true);
      await rejects(chat.groupAvatar(chi, group.id), 404);

      // Đặt lại đúng ảnh đang dùng: không đổi phiên bản, không thêm tin.
      expect((await chat.setGroupAvatar(an, group.id, photo.id)).avatarVersion).toBe(1);

      await rejects(chat.setGroupAvatar(an, group.id, doc.id), 400, /PNG, JPEG, WebP hoặc GIF/);
      await rejects(chat.setGroupAvatar(chi, group.id, photo.id), 404);
      const direct = await chat.openDirect(an, ids.binh);
      await rejects(chat.setGroupAvatar(an, direct.id, photo.id), 400);
      const other = await chat.createGroup(an, { title: 'Nhóm khác', memberIds: [ids.binh] });
      await rejects(chat.setGroupAvatar(an, other.id, photo.id), 400, /không còn trong nhóm/);

      await clearOutbox();
      const removed = await chat.removeGroupAvatar(an, group.id);
      expect(removed.avatarVersion).toBeNull();
      expect((await chat.conversation(an, group.id)).lastMessage?.systemEvent).toEqual({ type: 'avatar.changed', removed: true });
      expect(await outbox('core.chat.changed')).toEqual([expect.objectContaining({ change: 'conversation.updated', recipientUserIds: [ids.binh] })]);
      expect(await chat.groupAvatar(an, group.id)).toBeNull();
      // Gỡ khi chưa có ảnh: không làm gì.
      await clearOutbox();
      await chat.removeGroupAvatar(an, group.id);
      expect(await outbox('core.chat.changed')).toEqual([]);

      // Đặt lại: phiên bản không trùng với phiên bản trước khi gỡ (trình duyệt không dùng nhầm ảnh cache).
      expect((await chat.setGroupAvatar(an, group.id, photo.id)).avatarVersion).toBe(3);
      // Thu hồi tin chứa ảnh: tệp bị xoá, nhóm tự mất ảnh đại diện.
      await chat.recall(an, sent.message.id);
      expect((await chat.conversation(binh, group.id)).avatarVersion).toBeNull();
      expect(await chat.groupAvatar(binh, group.id)).toBeNull();
    });

    it('đặt từ ảnh vừa tải lên từ máy (chưa gửi kèm tin): chỉ ảnh của chính mình, đã tải xong, ảnh thật, tối đa 5 MB', async () => {
      const group = await chat.createGroup(an, { title: 'Ảnh từ máy', memberIds: [ids.binh] });
      const mine = await upload(binh, group.id, 'tu-may.png', 'image/png', PNG);
      const view = await chat.setGroupAvatar(binh, group.id, mine.id);
      expect(view.avatarVersion).toBe(1);
      expect((await chat.groupAvatar(an, group.id))?.contentType).toBe('image/png');
      // Ảnh nhóm tải riêng không lọt vào mục chia sẻ và không gửi kèm tin được nữa.
      expect((await chat.shared(an, group.id, { kind: 'media' })).items).toEqual([]);
      await rejects(chat.send(binh, group.id, { body: 'gửi lại', attachmentIds: [mine.id] }), 400);

      // Tệp người khác tải lên mà chưa gửi: không dùng được.
      const others = await upload(an, group.id, 'cua-an.png', 'image/png', PNG);
      await rejects(chat.setGroupAvatar(binh, group.id, others.id), 400, /không còn trong nhóm/);
      // Chưa xác nhận tải lên xong.
      const started = await chat.initiateAttachment(binh, { conversationId: group.id, fileName: 'dang-tai.png', contentType: 'image/png', sizeBytes: 12 });
      await rejects(chat.setGroupAvatar(binh, group.id, started.attachment.id), 400, /chưa tải lên xong/);
      // Không phải ảnh: khai loại khác, hoặc khai là ảnh nhưng nội dung không phải ảnh.
      const pdf = await upload(binh, group.id, 'tai-lieu.pdf', 'application/pdf');
      await rejects(chat.setGroupAvatar(binh, group.id, pdf.id), 400, /PNG, JPEG, WebP hoặc GIF/);
      const fake = await upload(binh, group.id, 'gia.png', 'image/png', new Uint8Array(Buffer.from('<svg onload="alert(1)"/>')));
      await rejects(chat.setGroupAvatar(binh, group.id, fake.id), 400, /PNG, JPEG, WebP hoặc GIF/);
      // Quá 5 MB.
      const big = new Uint8Array(CHAT_GROUP_AVATAR_MAX_BYTES + 1);
      big.set(PNG);
      const large = await upload(binh, group.id, 'lon.png', 'image/png', big);
      await rejects(chat.setGroupAvatar(binh, group.id, large.id), 400, /tối đa 5 MB/);
      expect((await chat.conversation(an, group.id)).avatarVersion).toBe(1);

      // Dọn tệp tải lên bỏ dở (khi người đó tải tệp mới): ảnh nhóm còn nguyên, tệp bỏ dở khác bị dọn.
      await pool.query(`UPDATE chat_schema.attachments SET created_at = now() - interval '2 days' WHERE uploaded_by = $1`, [ids.binh]);
      await upload(binh, group.id, 'kich-hoat-don.png', 'image/png', PNG);
      const left = await pool.query<{ id: string }>(`SELECT id FROM chat_schema.attachments WHERE id = ANY($1::uuid[])`, [[mine.id, pdf.id, fake.id]]);
      expect(left.rows.map((row) => row.id)).toEqual([mine.id]);
      expect(storage.deleted).toEqual(expect.arrayContaining([pdf.key, fake.key]));
      expect(storage.deleted).not.toContain(mine.key);
      expect((await chat.groupAvatar(an, group.id))?.version).toBe(1);

      // Đổi sang ảnh khác: ảnh tải riêng cũ bị xoá khỏi bảng và kho.
      const next = await upload(binh, group.id, 'moi.png', 'image/png', PNG);
      expect((await chat.setGroupAvatar(binh, group.id, next.id)).avatarVersion).toBe(2);
      expect((await pool.query(`SELECT 1 FROM chat_schema.attachments WHERE id = $1`, [mine.id])).rowCount).toBe(0);
      expect(storage.deleted).toContain(mine.key);
      // Gỡ ảnh: ảnh tải riêng cũng bị xoá.
      await chat.removeGroupAvatar(an, group.id);
      expect((await pool.query(`SELECT 1 FROM chat_schema.attachments WHERE id = $1`, [next.id])).rowCount).toBe(0);
      expect(storage.deleted).toContain(next.key);
    });

    it('đổi khỏi ảnh lấy từ tin đã gửi thì tệp của tin vẫn còn', async () => {
      const group = await chat.createGroup(an, { title: 'Giữ ảnh của tin', memberIds: [ids.binh] });
      const photo = await upload(an, group.id, 'trong-tin.png', 'image/png', PNG);
      await chat.send(an, group.id, { body: '', attachmentIds: [photo.id] });
      await chat.setGroupAvatar(an, group.id, photo.id);
      await chat.removeGroupAvatar(an, group.id);
      expect((await pool.query(`SELECT 1 FROM chat_schema.attachments WHERE id = $1`, [photo.id])).rowCount).toBe(1);
      expect((await chat.shared(binh, group.id, { kind: 'media' })).items).toHaveLength(1);
    });

    it('GET vẫn kiểm chữ ký: nội dung trong kho không phải ảnh thì không phục vụ', async () => {
      const group = await chat.createGroup(an, { title: 'Ảnh bị tráo', memberIds: [ids.binh] });
      const photo = await upload(an, group.id, 'anh.png', 'image/png', PNG);
      await chat.setGroupAvatar(an, group.id, photo.id);
      storage.bodies.set(photo.key, new Uint8Array(Buffer.from('<html>tráo sau khi kiểm</html>')));
      expect(await chat.groupAvatar(binh, group.id)).toBeNull();
    });
  });

  describe('thông báo đẩy (Web Push)', () => {
    const endpoint = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;
    const keys = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };
    const subscribe = (userId: string, name: string) =>
      saveSubscription(pool, { userId, endpoint: endpoint(name), p256dh: keys.p256dh, auth: keys.auth, userAgent: 'test' });
    const lastMessageEvent = async () => {
      const events = await outbox('core.chat.message');
      return events[events.length - 1];
    };

    it('tin mới ghi sự kiện cho người nhận: bỏ người gửi và người tắt thông báo, người được nhắc vẫn nhận', async () => {
      const group = await chat.createGroup(an, { title: 'Đẩy thông báo', memberIds: [ids.binh, ids.chi, ids.dung] });
      await chat.updateConversation(chi, group.id, { muted: true });
      await chat.updateConversation(dung, group.id, { muted: true });
      await clearOutbox();
      const sent = await chat.send(an, group.id, { body: 'Họp lúc 9h @Phạm Dũng', mentions: [ids.dung] });
      expect(await lastMessageEvent()).toEqual(
        expect.objectContaining({
          conversationId: group.id,
          conversationKind: 'group',
          conversationTitle: 'Đẩy thông báo',
          messageId: sent.message.id,
          actorName: 'Nguyễn Văn An',
          excerpt: 'Họp lúc 9h @Phạm Dũng',
          mentionedUserIds: [ids.dung],
        }),
      );
      expect(((await lastMessageEvent()).recipientUserIds as string[]).sort()).toEqual([ids.binh, ids.dung].sort());
    });

    it('gửi push cho mọi trình duyệt của người nhận; 410 thì xoá đăng ký, lỗi khác thì đếm, endpoint lạ thì bỏ', async () => {
      const direct = await chat.openDirect(an, ids.binh);
      await subscribe(ids.binh, 'binh-laptop');
      await subscribe(ids.binh, 'binh-gone');
      await subscribe(ids.binh, 'binh-flaky');
      await pool.query(
        `INSERT INTO core_schema.web_push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://evil.internal/x', $2, $3)`,
        [ids.binh, keys.p256dh, keys.auth],
      );
      await subscribe(ids.an, 'an-own');
      await clearOutbox();
      await chat.send(an, direct.id, { body: 'Bình ơi' });
      const event = await lastMessageEvent();

      const delivered: { endpoint: string; payload: Record<string, unknown>; topic: string }[] = [];
      const sender: PushSender = {
        send: async (subscription, payload, options) => {
          if (subscription.endpoint.endsWith('binh-gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
          if (subscription.endpoint.endsWith('binh-flaky')) throw Object.assign(new Error('Server'), { statusCode: 500 });
          delivered.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload), topic: options.topic });
        },
      };
      const outcome = await new ChatPushDispatcher(sender).handle(pool, event);
      expect(outcome).toEqual({ sent: 1, removed: 2, failed: 1 });
      expect(delivered).toEqual([
        {
          endpoint: endpoint('binh-laptop'),
          topic: direct.id.replace(/-/g, ''),
          payload: {
            type: 'chat.message',
            tag: `ep-chat-c:${direct.id}`,
            title: 'Nguyễn Văn An',
            body: 'Bình ơi',
            conversationId: direct.id,
            url: `/dashboard#chat/${direct.id}`,
            icon: '/brand-icon-192.png',
          },
        },
      ]);
      const left = await pool.query<{ endpoint: string; failure_count: number; last_success_at: Date | null }>(
        `SELECT endpoint, failure_count, last_success_at FROM core_schema.web_push_subscriptions WHERE user_id = $1 ORDER BY endpoint`,
        [ids.binh],
      );
      expect(left.rows.map((row) => [row.endpoint, row.failure_count, Boolean(row.last_success_at)])).toEqual([
        [endpoint('binh-flaky'), 1, false],
        [endpoint('binh-laptop'), 0, true],
      ]);
      expect(await new ChatPushDispatcher(null).handle(pool, event)).toEqual({ sent: 0, removed: 0, failed: 0 });
    });

    it('người được nhắc thấy "nhắc đến bạn"; tin chỉ có ảnh ghi "Đã gửi một ảnh"; cuộc chung ghi tên cuộc', async () => {
      await subscribe(ids.dung, 'dung-pc');
      const company = await chat.company(an);
      const titles: string[] = [];
      const sender: PushSender = { send: async (_s, payload) => void titles.push(JSON.parse(payload).title) };
      await clearOutbox();
      await chat.send(an, company.id, { body: '@Phạm Dũng xem nhé', mentions: [ids.dung] });
      await new ChatPushDispatcher(sender).handle(pool, await lastMessageEvent());
      expect(titles).toContain('Nguyễn Văn An · Tất cả nội bộ nhắc đến bạn');

      const direct = await chat.openDirect(an, ids.dung);
      const upload = await chat.initiateAttachment(an, { conversationId: direct.id, fileName: 'anh.png', contentType: 'image/png', sizeBytes: 4 });
      storage.objects.set(upload.uploadUrl.replace('https://storage.test/upload/', ''), { sizeBytes: 4, contentType: 'image/png' });
      await chat.completeAttachment(an, upload.attachment.id);
      await clearOutbox();
      const bodies: string[] = [];
      await chat.send(an, direct.id, { body: '', attachmentIds: [upload.attachment.id] });
      await new ChatPushDispatcher({ send: async (_s, payload) => void bodies.push(JSON.parse(payload).body) }).handle(pool, await lastMessageEvent());
      expect(bodies).toEqual(['Đã gửi một ảnh']);
    });

    it('thu hồi: sự kiện core.chat.message.recalled chỉ mang id, người nhận là người lúc gửi đã được đẩy; đẩy bản thay thế cùng thẻ', async () => {
      const late = randomUUID();
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
         VALUES ($1, 'late@test.local', 'Người vào sau', 'late@test.local', 'x', 'active', true)`,
        [late],
      );
      const group = await chat.createGroup(an, { title: 'Thu hồi nhắc tên', memberIds: [ids.binh, ids.chi, ids.dung] });
      await chat.updateConversation(chi, group.id, { muted: true });
      await subscribe(ids.binh, 'binh-recall');
      await subscribe(ids.dung, 'dung-recall');
      await subscribe(late, 'late-recall');
      await clearOutbox();
      const sent = await chat.send(an, group.id, { body: '@Phạm Dũng check tag tên web', mentions: [ids.dung] });
      const original = await lastMessageEvent();
      // Vào nhóm sau khi gửi thì chưa từng nhận đẩy tin này; rời nhóm sau khi gửi thì vẫn có thể đã nhận.
      await chat.addMembers(an, group.id, [late]);
      await chat.removeMember(an, group.id, ids.dung);
      await clearOutbox();

      await chat.recall(an, sent.message.id);
      const recalledEvents = await outbox('core.chat.message.recalled');
      expect(recalledEvents).toHaveLength(1);
      const recalled = recalledEvents[0];
      expect(recalled).toEqual({
        messageId: sent.message.id,
        conversationId: group.id,
        actorUserId: ids.an,
        recipientUserIds: expect.any(Array),
      });
      expect((recalled.recipientUserIds as string[]).sort()).toEqual((original.recipientUserIds as string[]).sort());
      expect((recalled.recipientUserIds as string[]).sort()).toEqual([ids.binh, ids.dung].sort());
      expect(JSON.stringify(recalled)).not.toContain('check tag');

      const delivered: { endpoint: string; payload: Record<string, unknown>; topic: string }[] = [];
      const sender: PushSender = {
        send: async (subscription, payload, options) =>
          void delivered.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload), topic: options.topic }),
      };
      // Hàng đợi còn tồn tin gốc mà tin đã thu hồi: không đẩy nội dung nữa.
      expect(await new ChatPushDispatcher(sender).handle(pool, original)).toEqual({ sent: 0, removed: 0, failed: 0 });
      expect(delivered).toEqual([]);

      await new ChatPushDispatcher(sender).handleRecall(pool, recalled);
      const endpoints = delivered.map((item) => item.endpoint);
      expect(endpoints).toEqual(expect.arrayContaining([endpoint('binh-recall'), endpoint('dung-recall')]));
      expect(endpoints.some((item) => /\/(late|chi|an|shared)-/.test(item))).toBe(false);
      for (const item of delivered) {
        expect(item.topic).toBe(group.id.replace(/-/g, ''));
        expect(item.payload).toEqual({
          type: 'chat.recalled',
          tag: `ep-chat-c:${group.id}`,
          title: 'Tin nhắn đã được thu hồi',
          body: '',
          conversationId: group.id,
          url: `/dashboard#chat/${group.id}`,
          icon: '/brand-icon-192.png',
        });
      }
    });

    describe('người nhận thông báo của tin (mọi thành viên trừ người gửi, tôn trọng tắt thông báo)', () => {
      const recipientsOfLast = async () => ((await lastMessageEvent()).recipientUserIds as string[]).sort();

      it('nhóm: MỌI thành viên đang ở trong nhóm (không cần được @nhắc), trừ người gửi và người đã rời', async () => {
        const group = await chat.createGroup(an, { title: 'Mọi thành viên', memberIds: [ids.binh, ids.chi, ids.dung] });
        await chat.removeMember(an, group.id, ids.dung);
        await clearOutbox();
        await chat.send(binh, group.id, { body: 'Tin thường, không nhắc ai' });
        // An (chủ nhóm) và Chi nhận; Bình là người gửi, Dũng đã rời.
        expect(await recipientsOfLast()).toEqual([ids.an, ids.chi].sort());
        expect((await lastMessageEvent()).mentionedUserIds).toEqual([]);
      });

      it('nhóm: tắt thông báo vô thời hạn thì không nhận, hết hạn thì nhận lại, @tên và @all vẫn vượt qua việc tắt', async () => {
        const group = await chat.createGroup(an, { title: 'Tắt thông báo', memberIds: [ids.binh, ids.chi, ids.dung] });
        await chat.updateConversation(chi, group.id, { muted: true });
        await chat.updateConversation(dung, group.id, { muted: true });
        await clearOutbox();
        await chat.send(an, group.id, { body: 'Chỉ người bật thông báo nhận' });
        expect(await recipientsOfLast()).toEqual([ids.binh]);

        await clearOutbox();
        await chat.send(an, group.id, { body: '@Lê Chi xem giúp', mentions: [ids.chi] });
        expect(await recipientsOfLast()).toEqual([ids.binh, ids.chi].sort());

        await clearOutbox();
        await chat.send(an, group.id, { body: '@all họp lúc 9h', mentions: [CHAT_MENTION_ALL_ID] });
        expect(await recipientsOfLast()).toEqual([ids.binh, ids.chi, ids.dung].sort());

        // Hạn tắt đã qua thì tự bật lại (không cần tác vụ nền).
        await pool.query(`UPDATE chat_schema.members SET muted = true, muted_until = now() - interval '1 minute' WHERE conversation_id = $1 AND user_id = $2`, [group.id, ids.dung]);
        await clearOutbox();
        await chat.send(an, group.id, { body: 'Dũng đã hết hạn tắt' });
        expect(await recipientsOfLast()).toEqual([ids.binh, ids.dung].sort());
      });

      it('nhóm mà mọi người khác đều tắt thông báo: không ai được báo, người tắt chỉ nhận gói đổi số trên biểu tượng app (silentUserIds)', async () => {
        const group = await chat.createGroup(an, { title: 'Cả nhóm tắt', memberIds: [ids.binh] });
        await chat.updateConversation(binh, group.id, { muted: true });
        await clearOutbox();
        await chat.send(an, group.id, { body: 'Không ai nhận đẩy' });
        const events = (await outbox('core.chat.message')) as Array<{ recipientUserIds: string[]; silentUserIds?: string[] }>;
        expect(events).toHaveLength(1);
        expect(events[0].recipientUserIds).toEqual([]);
        expect(events[0].silentUserIds).toEqual([ids.binh]);
      });

      it('cuộc chung toàn công ty: mọi người dùng đang hoạt động (kể cả người chưa từng mở), trừ người gửi, tài khoản đã nghỉ và người tắt thông báo', async () => {
        const company = await chat.company(an);
        await chat.updateConversation(chi, company.id, { muted: true });
        await clearOutbox();
        await chat.send(an, company.id, { body: 'Thông báo toàn công ty' });
        // Các test khác có thể đã thêm người dùng hoạt động: chỉ kiểm người có tên trong test này.
        const recipients = await recipientsOfLast();
        expect(recipients).toEqual(expect.arrayContaining([ids.binh, ids.dung]));
        expect(recipients).not.toEqual(expect.arrayContaining([ids.an]));
        expect(recipients).not.toContain(ids.chi);
        expect(recipients).not.toContain(ids.off);
        expect((await lastMessageEvent()).conversationKind).toBe('company');
      });

      it('thu hồi tin ở cuộc chung toàn công ty vẫn tính được người đã nhận đẩy (không lỗi SQL)', async () => {
        const company = await chat.company(an);
        await chat.updateConversation(chi, company.id, { muted: false });
        await clearOutbox();
        const sent = await chat.send(an, company.id, { body: 'Tin sẽ thu hồi' });
        await chat.recall(an, sent.message.id);
        const [recalled] = await outbox('core.chat.message.recalled');
        expect(recalled.recipientUserIds).toEqual(expect.arrayContaining([ids.binh, ids.chi, ids.dung]));
        expect(recalled.recipientUserIds).not.toContain(ids.an);
        expect(recalled.recipientUserIds).not.toContain(ids.off);
      });
    });

    it('người thấy mọi dự án: vai tenant-admin, vai có quyền workspace.project.admin hoặc quyền cấp trực tiếp; người thường và tài khoản đã nghỉ thì không', async () => {
      const role = async (key: string) => {
        await pool.query(`INSERT INTO core_schema.roles (id, key, name, is_system) VALUES ($1, $2, $2, false) ON CONFLICT (key) DO NOTHING`, [randomUUID(), key]);
        return (await pool.query<{ id: string }>(`SELECT id FROM core_schema.roles WHERE key = $1`, [key])).rows[0].id;
      };
      const adminRole = await role('tenant-admin');
      await pool.query(`INSERT INTO core_schema.user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ids.binh, adminRole]);
      // Vai tuỳ chỉnh có quyền `workspace.project.admin` qua nhóm quyền.
      const projectAdminRole = await role('quan-ly-du-an-test');
      const permissionId = randomUUID();
      await pool.query(`INSERT INTO core_schema.permissions (id, name) VALUES ($1, 'Quản lý mọi dự án (test)')`, [permissionId]);
      await pool.query(`INSERT INTO core_schema.permission_actions (permission_id, action_key) VALUES ($1, 'workspace.project.admin')`, [permissionId]);
      await pool.query(`INSERT INTO core_schema.role_permissions (role_id, permission_id) VALUES ($1, $2)`, [projectAdminRole, permissionId]);
      await pool.query(`INSERT INTO core_schema.user_roles (user_id, role_id) VALUES ($1, $2)`, [ids.chi, projectAdminRole]);
      // Quyền cấp trực tiếp cho một người; tài khoản đã nghỉ có vai admin thì vẫn không tính.
      await pool.query(`INSERT INTO core_schema.user_permission_grants (user_id, action_key) VALUES ($1, 'workspace.project.admin')`, [ids.dung]);
      await pool.query(`INSERT INTO core_schema.user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ids.off, adminRole]);
      // Người có quyền khác (không phải quản lý dự án) không tính.
      await pool.query(`INSERT INTO core_schema.user_permission_grants (user_id, action_key) VALUES ($1, 'workspace.read')`, [ids.an]);

      expect([...(await projectAdminUserIds(pool))].sort()).toEqual([ids.binh, ids.chi, ids.dung].sort());
    });

    it('khoá VAPID của công ty sinh một lần và giữ nguyên, kể cả khi api và worker cùng sinh', async () => {
      await pool.query(`DELETE FROM core_schema.web_push_keys`);
      const [first, second] = await Promise.all([resolveVapid(pool, {}), resolveVapid(pool, {})]);
      expect(second).toEqual(first);
      expect(await resolveVapid(pool, {})).toEqual(first);
      const rows = await pool.query(`SELECT count(*)::int AS n FROM core_schema.web_push_keys`);
      expect(rows.rows[0].n).toBe(1);
    });

    it('một trình duyệt chỉ thuộc một người: người khác đăng ký cùng endpoint thì chuyển chủ; mỗi người tối đa 10 trình duyệt', async () => {
      await subscribe(ids.chi, 'shared-pc');
      await subscribe(ids.an, 'shared-pc');
      const owner = await pool.query(`SELECT user_id FROM core_schema.web_push_subscriptions WHERE endpoint = $1`, [endpoint('shared-pc')]);
      expect(owner.rows).toEqual([{ user_id: ids.an }]);
      for (let index = 0; index < MAX_PUSH_SUBSCRIPTIONS_PER_USER + 3; index += 1) await subscribe(ids.chi, `chi-${index}`);
      const count = await pool.query(`SELECT count(*)::int AS n FROM core_schema.web_push_subscriptions WHERE user_id = $1`, [ids.chi]);
      expect(count.rows[0].n).toBe(MAX_PUSH_SUBSCRIPTIONS_PER_USER);
    });
  });
});
