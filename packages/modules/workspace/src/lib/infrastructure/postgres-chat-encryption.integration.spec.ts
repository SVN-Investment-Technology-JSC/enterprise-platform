import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { WORKSPACE_CHAT_REMINDER_DUE_EVENT } from '@enterprise-platform/contracts-workspace';
import {
  OUTBOX_SEALED_PAYLOAD_KEYS,
  parseMessageCryptoConfig,
  runMessageEncryptionJob,
  setMessageCryptoConfigForTests,
  type MessageEncryptionJobOptions,
} from '@enterprise-platform/contracts-integration/message-crypto';
import { ProjectService } from '../application/project.service.js';
import { WorkItemService } from '../application/work-item.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { PostgresWorkspaceChatReminderStore } from './postgres-workspace-chat-reminder.store.js';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';
import { WORKSPACE_MESSAGE_ENCRYPTION_TARGETS } from './workspace-message-encryption.js';

const adminUrl = process.env.WORKSPACE_TEST_ADMIN_URL;
const integration = adminUrl ? describe : describe.skip;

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

const KEK = randomBytes(32).toString('base64');
const on = () => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${KEK}` }));
const off = () => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'off', CHAT_ENCRYPTION_KEYS: `v1:${KEK}` }));

/** Mã hoá khi lưu cho chat công việc/dự án: DB chỉ có bản mã, API trả bản rõ, tìm tin qua chỉ mục mù, job chuyển dữ liệu cũ và giải mã ngược. */
integration('Workspace: mã hoá tin nhắn khi lưu (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, mate] = Array.from({ length: 2 }, () => randomUUID());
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

  const raw = async (id: string) =>
    (await pool.query<{ body: string; search_tokens: string[] | null }>(`SELECT body, search_tokens FROM workspace_schema.chat_messages WHERE id = $1`, [id]))
      .rows[0]!;
  const runUntilDone = async (options: Omit<MessageEncryptionJobOptions, 'targets'>) => {
    for (let i = 0; i < 100; i += 1) {
      const result = await runMessageEncryptionJob(pool, { targets: WORKSPACE_MESSAGE_ENCRYPTION_TARGETS, batchSize: 3, ...options });
      if (result.state === 'done') return result;
      if (result.state === 'skipped') throw new Error(result.reason);
    }
    throw new Error('Job không xong');
  };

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
    projectId = (await store.project.create(tenantId, owner, { code: 'QA-ENC', name: 'Mã hoá' } as never)).id;
    await store.member.replaceAll(tenantId, projectId, owner, [
      { userId: owner, role: 'owner' },
      { userId: mate, role: 'member' },
    ]);
  }, 180_000);

  afterAll(async () => {
    setMessageCryptoConfigForTests(null);
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  async function newChannel(title: string) {
    const task = await items.create(actor, { projectId, title, assigneeUserId: owner } as never);
    const channel = await store.chat.ensureChannel(tenantId, owner, { entityType: 'work_item', entityId: task.id, projectId });
    return { channelId: channel.id, workItemId: task.id };
  }
  const say = (channelId: string, sender: string, body: string, extra: { quotedMessageId?: string; parentId?: string; mentions?: string[] } = {}) =>
    store.chat.sendMessage(tenantId, sender, { channelId, body, mentions: [], ...extra });

  it('gửi, trích dẫn, sửa, ghim, tìm, hộp thư, nhắc tên: DB chỉ có bản mã, API trả bản rõ như cũ', async () => {
    on();
    const { channelId, workItemId } = await newChannel('Báo giá tháng 12');
    const first = await say(channelId, owner, 'Báo giá hợp đồng tháng 12 cho Phương Nam', { mentions: [mate] });
    expect(first.body).toBe('Báo giá hợp đồng tháng 12 cho Phương Nam');
    const stored = await raw(first.id);
    expect(stored.body.startsWith('enc:v1:1:')).toBe(true);
    expect(stored.body).not.toMatch(/Báo|hợp|Phương/);
    expect(stored.search_tokens?.length).toBeGreaterThan(10);

    const reply = await say(channelId, mate, 'Đã nhận, cảm ơn anh', { quotedMessageId: first.id, parentId: first.id });
    expect(reply.replyTo?.excerpt).toBe('Báo giá hợp đồng tháng 12 cho Phương Nam');
    const edited = await store.chat.editMessage(tenantId, mate, reply.id, 'Đã nhận báo giá', [], []);
    expect(edited.body).toBe('Đã nhận báo giá');
    expect((await raw(reply.id)).body.startsWith('enc:v1:1:')).toBe(true);

    const listed = (await store.chat.listMessages(tenantId, channelId, 50)).messages;
    expect(listed.map((m) => m.body)).toEqual(['Báo giá hợp đồng tháng 12 cho Phương Nam', 'Đã nhận báo giá']);
    expect((await store.chat.findMessage(tenantId, first.id))?.body).toBe('Báo giá hợp đồng tháng 12 cho Phương Nam');
    await store.chat.pinMessage(tenantId, owner, { id: first.id, channelId, createdBy: owner }, 5);
    expect((await store.chat.listPins(tenantId, channelId))[0]?.message.body).toBe('Báo giá hợp đồng tháng 12 cho Phương Nam');

    // Tìm trong kênh: như ILIKE cũ (không phân biệt hoa thường, phân biệt dấu); gõ dở vẫn ra.
    const search = async (q: string) => (await store.chat.searchMessages(tenantId, channelId, q, 20)).messages.map((m) => m.id);
    expect(await search('hợp đồ')).toEqual([first.id]);
    expect(await search('HỢP ĐỒNG THÁNG')).toEqual([first.id]);
    expect(await search('báo')).toEqual([reply.id, first.id]);
    expect(await search('bao gia')).toEqual([]);
    expect(await search('tháng 13')).toEqual([]);

    // Dòng thời gian dự án (lọc theo nội dung) và trang trao đổi của dự án (tìm theo nội dung tin).
    const timeline = await store.chat.listProjectTimeline(tenantId, projectId, 20, undefined, { q: 'phương nam' });
    expect(timeline.items.map((item) => item.message.id)).toEqual([first.id]);
    expect(timeline.items[0]?.message.body).toBe('Báo giá hợp đồng tháng 12 cho Phương Nam');
    const all = await store.chat.listProjectTimeline(tenantId, projectId, 20);
    expect(all.items.find((item) => item.message.id === reply.id)?.parent?.body).toBe('Báo giá hợp đồng tháng 12 cho Phương Nam');
    const feed = await store.chat.listProjectFeedPage(tenantId, projectId, 1, 20, { search: 'nhận báo' });
    expect(feed.items.map((item) => item.workItemId)).toEqual([workItemId]);
    expect(feed.items[0]?.latestBody).toBe('Đã nhận báo giá');

    // Hộp thư và trang "nhắc tôi".
    const inbox = await store.chat.listInboxPage(tenantId, owner, { page: 1, limit: 20, allProjects: true, search: '', filter: 'all' });
    expect(inbox.items.find((item) => item.channelId === channelId)?.lastMessage?.body).toBe('Đã nhận báo giá');
    const mentions = await store.myWork.mentions(tenantId, mate, 10);
    expect(mentions.find((m) => m.messageId === first.id)?.excerpt).toBe('Báo giá hợp đồng tháng 12 cho Phương Nam');

    // Bản sao đoạn trích trong outbox (nhắc tên, tin mới): chỉ bản mã; tên loại sự kiện khớp danh sách khoá được mã hoá.
    const excerpts = (await pool.query<{ type: string; e: string | null }>(
      `SELECT event_type AS type, payload->'payload'->>'excerpt' AS e FROM integration_schema.outbox_events
        WHERE event_type IN ('workspace.mention.created', 'workspace.chat.message.created')`,
    )).rows;
    expect(excerpts.map((row) => row.type)).toContain('workspace.mention.created');
    expect(excerpts.every((row) => !row.e || row.e.startsWith('enc:v1:'))).toBe(true);
    expect(OUTBOX_SEALED_PAYLOAD_KEYS[WORKSPACE_CHAT_REMINDER_DUE_EVENT]).toEqual(['title']);

    // Thu hồi: chuỗi rỗng, xoá luôn HMAC.
    await store.chat.softDeleteMessage(tenantId, mate, reply.id);
    expect(await raw(reply.id)).toEqual({ body: '', search_tokens: null });
  });

  it('nhắc hẹn: nội dung lưu bản mã, đọc ra bản rõ', async () => {
    on();
    const { workItemId } = await newChannel('Nhắc hẹn');
    const reminders = new PostgresWorkspaceChatReminderStore(async () => pool);
    const id = randomUUID();
    const when = new Date(Date.now() + 3_600_000);
    expect(
      await reminders.insert(
        tenantId,
        {
          id,
          entityType: 'work_item',
          entityId: workItemId,
          projectId,
          messageId: null,
          title: 'Gọi lại cho anh Bình về báo giá',
          anchorAt: when,
          remindAt: when,
          repeat: 'NONE',
          audience: 'SELF',
          createdBy: owner,
          createdByName: 'Chủ nhiệm',
        } as never,
        10,
      ),
    ).toBe(true);
    const row = (await pool.query<{ title: string }>(`SELECT title FROM workspace_schema.chat_reminders WHERE id = $1`, [id])).rows[0]!;
    expect(row.title.startsWith('enc:v1:')).toBe(true);
    expect((await reminders.find(tenantId, id))?.title).toBe('Gọi lại cho anh Bình về báo giá');
    await reminders.update(tenantId, id, { title: 'Gọi lại chiều nay' });
    expect((await reminders.find(tenantId, id))?.title).toBe('Gọi lại chiều nay');
  });

  it('job: chuyển tin bản rõ cũ sang bản mã (kèm HMAC, tìm được), rồi giải mã ngược về bản rõ', async () => {
    off();
    const { channelId } = await newChannel('Dữ liệu cũ');
    const olds = [];
    for (const body of ['Tin cũ số một về kho', 'Tin cũ số hai về xe', 'Tin cũ số ba về kho', 'Tin cũ số bốn']) olds.push(await say(channelId, owner, body));
    expect((await raw(olds[0]!.id)).body).toBe('Tin cũ số một về kho');
    on();
    await runUntilDone({ mode: 'encrypt' });
    for (const message of olds) {
      const stored = await raw(message.id);
      expect(stored.body.startsWith('enc:v1:')).toBe(true);
      expect(stored.search_tokens?.length).toBeGreaterThan(0);
    }
    expect(
      (await pool.query(`SELECT count(*)::int AS n FROM workspace_schema.chat_reminders WHERE title NOT LIKE 'enc:%'`)).rows[0].n,
    ).toBe(0);
    expect((await store.chat.searchMessages(tenantId, channelId, 'về kho', 20)).messages.map((m) => m.body)).toEqual([
      'Tin cũ số ba về kho',
      'Tin cũ số một về kho',
    ]);

    off();
    await runUntilDone({ mode: 'decrypt' });
    expect(await raw(olds[1]!.id)).toEqual({ body: 'Tin cũ số hai về xe', search_tokens: null });
    expect((await pool.query(`SELECT count(*)::int AS n FROM workspace_schema.chat_messages WHERE body LIKE 'enc:%'`)).rows[0].n).toBe(0);
    expect((await store.chat.searchMessages(tenantId, channelId, 'về kho', 20)).messages).toHaveLength(2);
  });
});
