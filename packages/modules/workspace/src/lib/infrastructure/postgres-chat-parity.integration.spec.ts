import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool, resetSchemaProbeCache } from '@enterprise-platform/adapter-database';
import { MAX_CHAT_PINS } from '@enterprise-platform/contracts-workspace';
import { ProjectService } from '../application/project.service.js';
import { WorkItemService } from '../application/work-item.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';

const adminUrl = process.env.WORKSPACE_TEST_ADMIN_URL;
const integration = adminUrl ? describe : describe.skip;

/** Migration của tenant theo thứ tự đăng ký: core, integration, rồi workspace (như khi bật phân hệ). */
async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'),
    'utf8',
  );
  const pathsBetween = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...pathsBetween('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...pathsBetween('  workspace: [', '  shared: ['),
  ];
}

/** Trao đổi công việc ngang chat nội bộ ở cấp tin nhắn: trích dẫn, cảm xúc, tìm tin, ghim tin (SQL thật, PostgreSQL). */
integration('Workspace: trích dẫn, cảm xúc, tìm tin và ghim tin trong trao đổi công việc (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, mate, other] = Array.from({ length: 3 }, () => randomUUID());
  const actor: WorkspaceActor = {
    tenantId,
    userId: owner,
    displayName: 'Chủ nhiệm',
    isTenantAdmin: false,
    canManage: false,
    canWriteTasks: true,
    canWriteDocuments: true,
    canDeleteDocuments: true,
  };
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let items: WorkItemService;
  let projectId: string;

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => pool } as never);
    items = new WorkItemService(store, new ProjectService(store));
    projectId = (await store.project.create(tenantId, owner, { code: 'QA-PAR', name: 'Ngang chat' } as never)).id;
    await store.member.replaceAll(tenantId, projectId, owner, [
      { userId: owner, role: 'owner' },
      { userId: mate, role: 'member' },
      { userId: other, role: 'member' },
    ]);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  /** Mỗi test một công việc riêng (kênh riêng) để không lẫn tin. */
  async function newChannel(title: string) {
    const task = await items.create(actor, { projectId, title, assigneeUserId: owner } as never);
    const channel = await store.chat.ensureChannel(tenantId, owner, { entityType: 'work_item', entityId: task.id, projectId });
    return channel.id;
  }
  const say = (channelId: string, sender: string, body: string, extra: { quotedMessageId?: string; parentId?: string } = {}) =>
    store.chat.sendMessage(tenantId, sender, { channelId, body, mentions: [], ...extra });
  const messagesOf = async (channelId: string) => (await store.chat.listMessages(tenantId, channelId, 50)).messages;
  const outboxCount = async (messageId: string) =>
    Number(
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM integration_schema.outbox_events
            WHERE event_type = 'workspace.chat.changed' AND aggregate_id = $1 AND payload->'payload'->>'change' = 'edited'`,
          [messageId],
        )
      ).rows[0].n,
    );

  it('trích dẫn: tin trả lời mang dòng trích đúng tin được bấm; trích tin đã xoá thì báo đã xoá', async () => {
    const channel = await newChannel('Trích dẫn');
    const root = await say(channel, owner, '  Báo cáo\n  tuần   này  đã xong chưa?  ');
    const reply = await say(channel, mate, 'Đã xong rồi', { quotedMessageId: root.id, parentId: root.id });
    // Tin trả lời của một câu trả lời: gắn vào tin gốc nhưng trích đúng câu được bấm.
    const nested = await say(channel, other, 'Cảm ơn', { quotedMessageId: reply.id, parentId: root.id });
    expect(reply.replyTo).toEqual({ id: root.id, createdBy: owner, excerpt: 'Báo cáo tuần này đã xong chưa?', isDeleted: false, hasAttachment: false });
    expect(nested.replyTo).toMatchObject({ id: reply.id, createdBy: mate, excerpt: 'Đã xong rồi' });
    expect(nested.parentId).toBe(root.id);

    const listed = await messagesOf(channel);
    expect(listed.find((entry) => entry.id === root.id)?.replyTo).toBeNull();
    expect(listed.find((entry) => entry.id === nested.id)?.replyTo?.id).toBe(reply.id);

    // Tin được trích có tệp đính kèm: dòng trích báo có tệp (nội dung cột mảng, không cần tài liệu thật).
    await pool.query(`UPDATE workspace_schema.chat_messages SET attachment_document_ids = ARRAY[gen_random_uuid()] WHERE id = $1`, [reply.id]);
    expect((await messagesOf(channel)).find((entry) => entry.id === nested.id)?.replyTo?.hasAttachment).toBe(true);

    // Tin được trích bị xoá: dòng trích còn nhưng không lộ nội dung.
    await store.chat.softDeleteMessage(tenantId, mate, reply.id);
    const after = (await messagesOf(channel)).find((entry) => entry.id === nested.id);
    expect(after?.replyTo).toEqual({ id: reply.id, createdBy: mate, excerpt: '', isDeleted: true, hasAttachment: false });
  });

  it('cảm xúc: mỗi người một cảm xúc, đổi thì ghi đè, bỏ thì mất, gom theo loại theo thứ tự thả', async () => {
    const channel = await newChannel('Cảm xúc');
    const message = await say(channel, owner, 'Làm tốt lắm');
    const ref = { id: message.id, channelId: channel, createdBy: owner };
    expect(message.reactions).toEqual([]);

    await store.chat.setReaction(tenantId, mate, ref, 'like');
    await store.chat.setReaction(tenantId, other, ref, 'love');
    const third = await store.chat.setReaction(tenantId, owner, ref, 'like');
    expect(third.reactions).toEqual([
      { reaction: 'like', userIds: [mate, owner] },
      { reaction: 'love', userIds: [other] },
    ]);
    // Đổi cảm xúc: ghi đè, không thành hai dòng.
    const changed = await store.chat.setReaction(tenantId, mate, ref, 'haha');
    expect((changed.reactions ?? []).flatMap((entry) => entry.userIds.filter((id) => id === mate)).length).toBe(1);
    expect(changed.reactions?.find((entry) => entry.reaction === 'haha')?.userIds).toEqual([mate]);
    expect(changed.reactions?.find((entry) => entry.reaction === 'like')?.userIds).toEqual([owner]);
    // Bỏ cảm xúc.
    const removed = await store.chat.setReaction(tenantId, other, ref, null);
    expect((removed.reactions ?? []).map((entry) => entry.reaction).sort()).toEqual(['haha', 'like']);
    // Có trong luồng và phát tín hiệu `edited` cho các thành viên khác (dịch vụ realtime tải lại luồng).
    expect((await messagesOf(channel)).find((entry) => entry.id === message.id)?.reactions).toHaveLength(2);
    expect(await outboxCount(message.id)).toBeGreaterThanOrEqual(4);
    // Loại cảm xúc ngoài bộ bị CSDL chặn.
    await expect(
      pool.query(`INSERT INTO workspace_schema.chat_message_reactions (message_id, user_id, reaction) VALUES ($1, $2, 'poop')`, [message.id, randomUUID()]),
    ).rejects.toBeTruthy();
    // Tin đã xoá không còn hiện cảm xúc.
    await store.chat.softDeleteMessage(tenantId, owner, message.id);
    expect((await messagesOf(channel)).find((entry) => entry.id === message.id)).toBeUndefined();
  });

  it('xoá tin là xoá luôn: nội dung, tài liệu đính kèm, dòng trích, cảm xúc và ghim đều bị dọn; tin trích dẫn nó vẫn hiện đã xoá', async () => {
    const channel = await newChannel('Xoá sạch');
    const root = await say(channel, owner, 'Gốc để trích');
    const doomed = await say(channel, mate, 'Sắp xoá https://savina.vn/xoa', { quotedMessageId: root.id, parentId: root.id });
    const quoting = await say(channel, other, 'Tôi trích tin này', { quotedMessageId: doomed.id, parentId: root.id });
    await pool.query(`UPDATE workspace_schema.chat_messages SET attachment_document_ids = ARRAY[gen_random_uuid(), gen_random_uuid()] WHERE id = $1`, [doomed.id]);
    const ref = { id: doomed.id, channelId: channel, createdBy: mate };
    await store.chat.setReaction(tenantId, owner, ref, 'like');
    await store.chat.setReaction(tenantId, other, ref, 'love');
    await store.chat.pinMessage(tenantId, owner, ref, MAX_CHAT_PINS);
    const count = async (sql: string) => Number((await pool.query<{ n: string }>(sql, [doomed.id])).rows[0]?.n);
    expect(await count(`SELECT count(*) n FROM workspace_schema.chat_message_reactions WHERE message_id = $1`)).toBe(2);
    expect(await count(`SELECT count(*) n FROM workspace_schema.chat_pinned_messages WHERE message_id = $1`)).toBe(1);

    await store.chat.softDeleteMessage(tenantId, mate, doomed.id);

    const row = (await pool.query<{ body: string; is_deleted: boolean; attachment_document_id: string | null; attachment_document_ids: string[]; quoted_message_id: string | null; mentions: string[] }>(
      `SELECT body, is_deleted, attachment_document_id, attachment_document_ids, quoted_message_id, mentions FROM workspace_schema.chat_messages WHERE id = $1`,
      [doomed.id],
    )).rows[0]!;
    expect(row).toEqual({ body: '', is_deleted: true, attachment_document_id: null, attachment_document_ids: [], quoted_message_id: null, mentions: [] });
    expect(await count(`SELECT count(*) n FROM workspace_schema.chat_message_reactions WHERE message_id = $1`)).toBe(0);
    expect(await count(`SELECT count(*) n FROM workspace_schema.chat_pinned_messages WHERE message_id = $1`)).toBe(0);
    expect(await store.chat.isDocumentAttached(tenantId, '00000000-0000-4000-8000-000000000001')).toBe(false);
    // Tin khác trích dẫn tin đã xoá: dòng trích còn, hiện đã xoá, không lộ nội dung.
    const after = (await messagesOf(channel)).find((entry) => entry.id === quoting.id);
    expect(after?.replyTo).toEqual({ id: doomed.id, createdBy: mate, excerpt: '', isDeleted: true, hasAttachment: false });
    // Tin đã xoá không còn trong luồng.
    expect((await messagesOf(channel)).some((entry) => entry.id === doomed.id)).toBe(false);
  });

  it('migration 0048: chỉ mục parent_id một phần thay chỉ mục đầy đủ, trigram nếu có (không thì fillfactor 90); chạy lại an toàn', async () => {
    const indexes = (await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'workspace_schema' AND tablename = 'chat_messages'`,
    )).rows;
    const names = indexes.map((entry) => entry.indexname);
    expect(names).toContain('idx_chat_messages_parent_partial');
    expect(names).not.toContain('idx_chat_messages_parent');
    expect(indexes.find((entry) => entry.indexname === 'idx_chat_messages_parent_partial')?.indexdef).toMatch(/WHERE \(parent_id IS NOT NULL\)/);
    const options = (await pool.query<{ reloptions: string[] | null }>(`SELECT reloptions FROM pg_class WHERE oid = 'workspace_schema.chat_messages'::regclass`)).rows[0]?.reloptions ?? [];
    const trigramAvailable = (await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm'`)).rowCount === 1;
    expect(names.includes('idx_chat_messages_body_trgm')).toBe(trigramAvailable);
    // Có trigram thì giữ fillfactor mặc định (HOT vô ích vì `body` được đánh chỉ mục); không có thì chừa chỗ 10% cho HOT.
    expect(options.includes('fillfactor=90')).toBe(!trigramAvailable);
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/workspace/0048-chat-storage-optimizations.sql'), 'utf8'));
    // Tìm tin (ILIKE) vẫn chạy đúng với chỉ mục trigram.
    const channel = await newChannel('Tìm trigram');
    await say(channel, owner, 'Hợp đồng số 42/2026 đã ký');
    expect((await store.chat.searchMessages(tenantId, channel, 'đồng số 42', 10)).messages.length).toBe(1);
  });

  it('tìm tin: không phân biệt hoa thường, ký tự % _ \\ là chữ thường, mới → cũ, phân trang, bỏ tin xoá và tin trước mốc xoá hội thoại', async () => {
    const channel = await newChannel('Tìm tin');
    const a = await say(channel, owner, 'Hợp đồng ABC đã ký');
    const b = await say(channel, mate, 'Gửi lại hợp đồng abc giúp mình');
    const c = await say(channel, owner, 'Tăng 50% chi phí');
    const d = await say(channel, owner, 'Tên file là bao_cao_1');
    const e = await say(channel, mate, 'Đường dẫn C:\\kho\\bao_cao');
    const f = await say(channel, owner, 'Hợp đồng ABC (bản nháp)');
    await store.chat.softDeleteMessage(tenantId, owner, f.id);

    const ids = async (query: string, extra: { limit?: number; before?: string; since?: string } = {}) =>
      (await store.chat.searchMessages(tenantId, channel, query, extra.limit ?? 20, extra.before, extra.since)).messages.map((entry) => entry.id);
    expect(await ids('HỢP ĐỒNG abc')).toEqual([b.id, a.id]);
    // Ký tự đặc biệt không thành mẫu so khớp.
    expect(await ids('50%')).toEqual([c.id]);
    expect(await ids('%')).toEqual([c.id]);
    expect(await ids('bao_cao')).toEqual([e.id, d.id]);
    expect(await ids('_')).toEqual([e.id, d.id]);
    expect(await ids('C:\\kho')).toEqual([e.id]);
    expect(await ids('không có')).toEqual([]);

    // Phân trang: trang đầu 1 kết quả, trang kế bằng `before`.
    const first = await store.chat.searchMessages(tenantId, channel, 'abc', 1);
    expect(first.messages.map((entry) => entry.id)).toEqual([b.id]);
    expect(first.hasMore).toBe(true);
    const second = await store.chat.searchMessages(tenantId, channel, 'abc', 1, b.id);
    expect(second.messages.map((entry) => entry.id)).toEqual([a.id]);
    expect(second.hasMore).toBe(false);

    // Mốc xoá hội thoại: chỉ tìm thấy tin sau mốc.
    // (Mốc thật có micro giây, như `channelClearedAt`; `createdAt` của tin chỉ có mili giây.)
    const stamp = (
      await pool.query(
        `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM workspace_schema.chat_messages WHERE id = $1`,
        [a.id],
      )
    ).rows[0].at as string;
    expect(await ids('hợp đồng', { since: stamp })).toEqual([b.id]);
    // Tin của kênh khác không lẫn vào.
    const elsewhere = await newChannel('Kênh khác');
    await say(elsewhere, owner, 'Hợp đồng ở kênh khác');
    expect(await ids('khác')).toEqual([]);
  });

  it('ghim tin: đủ số tin thì từ chối, ghim lại là đã có, mới ghim trước, tin xoá không hiện, bỏ ghim', async () => {
    const channel = await newChannel('Ghim tin');
    const sent = [];
    for (let i = 0; i < MAX_CHAT_PINS + 1; i += 1) sent.push(await say(channel, owner, `Tin số ${i}`));
    const ref = (id: string) => ({ id, channelId: channel, createdBy: owner });

    for (let i = 0; i < MAX_CHAT_PINS; i += 1) {
      expect(await store.chat.pinMessage(tenantId, mate, ref(sent[i].id), MAX_CHAT_PINS)).toBe('pinned');
    }
    expect(await store.chat.pinMessage(tenantId, mate, ref(sent[0].id), MAX_CHAT_PINS)).toBe('exists');
    expect(await store.chat.pinMessage(tenantId, mate, ref(sent[MAX_CHAT_PINS].id), MAX_CHAT_PINS)).toBe('full');

    let pins = await store.chat.listPins(tenantId, channel);
    expect(pins.map((entry) => entry.message.id)).toEqual(sent.slice(0, MAX_CHAT_PINS).map((entry) => entry.id).reverse());
    expect(pins[0]).toMatchObject({ pinnedBy: mate, message: { body: `Tin số ${MAX_CHAT_PINS - 1}` } });

    // Tin ghim bị xoá thì không hiện và không chiếm chỗ; bỏ ghim thì có chỗ cho tin khác.
    await store.chat.softDeleteMessage(tenantId, owner, sent[0].id);
    pins = await store.chat.listPins(tenantId, channel);
    expect(pins.map((entry) => entry.message.id)).not.toContain(sent[0].id);
    expect(await store.chat.pinMessage(tenantId, other, ref(sent[MAX_CHAT_PINS].id), MAX_CHAT_PINS)).toBe('pinned');
    await store.chat.unpinMessage(tenantId, other, ref(sent[1].id));
    await store.chat.unpinMessage(tenantId, other, ref(sent[1].id));
    expect((await store.chat.listPins(tenantId, channel)).map((entry) => entry.message.id)).not.toContain(sent[1].id);
    expect(await outboxCount(sent[1].id)).toBeGreaterThanOrEqual(2);
    // Kênh khác không thấy tin ghim.
    expect(await store.chat.listPins(tenantId, await newChannel('Kênh trống'))).toEqual([]);
  });

  it('tenant chưa chạy migration 0045: luồng, gửi tin, trả lời vẫn chạy; cảm xúc và ghim báo chưa sẵn sàng; tin ghim rỗng', async () => {
    const channel = await newChannel('Chưa migrate');
    const root = await say(channel, owner, 'Tin gốc');
    await pool.query(`ALTER TABLE workspace_schema.chat_messages RENAME COLUMN quoted_message_id TO quoted_message_id_off`);
    await pool.query(`ALTER TABLE workspace_schema.chat_message_reactions RENAME TO chat_message_reactions_off`);
    await pool.query(`ALTER TABLE workspace_schema.chat_pinned_messages RENAME TO chat_pinned_messages_off`);
    // Kiểm tra schema được nhớ theo DB trong tiến trình: giả "chưa migrate" thì xoá phần đã nhớ, trả bảng xong xoá lại.
    resetSchemaProbeCache();
    try {
      const reply = await say(channel, mate, 'Trả lời khi chưa có cột trích', { quotedMessageId: root.id, parentId: root.id });
      expect(reply.parentId).toBe(root.id);
      expect(reply.replyTo).toBeNull();
      expect(reply.reactions).toEqual([]);
      expect((await messagesOf(channel)).map((entry) => entry.id)).toEqual([root.id, reply.id]);
      expect((await store.chat.searchMessages(tenantId, channel, 'gốc', 20)).messages).toHaveLength(1);
      expect(await store.chat.listPins(tenantId, channel)).toEqual([]);
      await expect(store.chat.setReaction(tenantId, owner, { id: root.id, channelId: channel, createdBy: owner }, 'like')).rejects.toMatchObject({
        code: 'CHAT_FEATURE_NOT_READY',
        statusCode: 503,
      });
      await expect(store.chat.pinMessage(tenantId, owner, { id: root.id, channelId: channel, createdBy: owner }, 5)).rejects.toMatchObject({
        code: 'CHAT_FEATURE_NOT_READY',
      });
      // Bỏ ghim khi chưa có bảng: không lỗi.
      await expect(store.chat.unpinMessage(tenantId, owner, { id: root.id, channelId: channel, createdBy: owner })).resolves.toBeUndefined();
    } finally {
      await pool.query(`ALTER TABLE workspace_schema.chat_messages RENAME COLUMN quoted_message_id_off TO quoted_message_id`);
      await pool.query(`ALTER TABLE workspace_schema.chat_message_reactions_off RENAME TO chat_message_reactions`);
      await pool.query(`ALTER TABLE workspace_schema.chat_pinned_messages_off RENAME TO chat_pinned_messages`);
      resetSchemaProbeCache();
    }
  });
});
