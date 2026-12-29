import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool, resetSchemaProbeCache } from '@enterprise-platform/adapter-database';
import { ChatService } from '../application/chat.service.js';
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

/** "Đánh dấu đã đọc tất cả" của hộp thư (kênh công việc và kênh chung của dự án): một lô SQL, không phụ thuộc trang/bộ lọc. */
integration('Workspace: đánh dấu đã đọc tất cả hộp thư chat (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, member, other, outsider, loader] = Array.from({ length: 5 }, () => randomUUID());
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
  const as = (userId: string): WorkspaceActor => ({ ...actor, userId });
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let items: WorkItemService;
  /** Mỗi test dùng một ChatService mới: bộ nhớ chống bấm đúp (2 giây) nằm trong từng thể hiện. */
  const freshChat = () => new ChatService(store, new ProjectService(store));
  let project: string;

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
    project = await newProject('RA-A', 'Dự án đọc tất cả');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  async function newProject(code: string, name: string, extraMembers: string[] = []) {
    const id = (await store.project.create(tenantId, owner, { code, name } as never)).id;
    await store.member.replaceAll(tenantId, id, owner, [
      { userId: owner, role: 'owner' },
      { userId: member, role: 'member' },
      { userId: other, role: 'member' },
      ...extraMembers.map((userId) => ({ userId, role: 'member' as const })),
    ]);
    return id;
  }

  async function say(entityType: 'project' | 'work_item', entityId: string, projectId: string, body: string, mentions: string[] = []) {
    const channel = await store.chat.ensureChannel(tenantId, owner, { entityType, entityId, projectId });
    await store.chat.sendMessage(tenantId, owner, { channelId: channel.id, body, mentions });
    return channel.id;
  }

  const outbox = async () =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'workspace.chat.changed' ORDER BY occurred_at, id`,
    )).rows.map((row) => row.payload.payload);

  it('đọc tới tin mới nhất ở mọi kênh (kênh công việc, kênh chung dự án, kênh tắt thông báo, kênh đánh dấu chưa đọc); kênh ẩn không tính; người khác không bị ảnh hưởng', async () => {
    const tasks: string[] = [];
    for (const title of ['Việc 1', 'Việc 2', 'Việc 3 (tắt)', 'Việc 4 (ẩn)', 'Việc 5 (đánh dấu tay)']) {
      tasks.push((await items.create(actor, { projectId: project, title, assigneeUserId: owner } as never)).id);
    }
    const [t1, t2, t3, t4, t5] = tasks as [string, string, string, string, string];
    await say('work_item', t1, project, 'Một', [member]);
    await say('work_item', t1, project, 'Một nữa');
    await say('work_item', t2, project, 'Hai');
    await say('work_item', t3, project, 'Ba');
    await say('work_item', t4, project, 'Bốn trước khi ẩn');
    await say('work_item', t5, project, 'Năm');
    await say('project', project, project, 'Họp tuần này');

    const chat = freshChat();
    await chat.updateInboxPrefs(as(member), t3, { muted: true });
    await chat.updateInboxPrefs(as(member), t4, { hidden: true });
    // Việc 5: đọc xong rồi tự "đánh dấu chưa đọc" (không còn tin chưa đọc, chỉ còn dấu đánh tay).
    await chat.markInboxRead(as(member), t5);
    await chat.updateInboxPrefs(as(member), t5, { markedUnread: true });

    const before = await chat.inboxUnread(as(member));
    expect(before.total).toBeGreaterThan(0);
    const otherBefore = await chat.inboxUnread(as(other));
    expect(otherBefore.total).toBeGreaterThan(0);
    await pool.query('DELETE FROM integration_schema.outbox_events');

    // t1, t2, t3 (tắt), t5 (đánh dấu tay), kênh chung = 5; kênh ẩn t4 không tính vào số đếm.
    expect(await chat.markAllInboxRead(as(member))).toEqual({ count: 5 });

    const after = await chat.inboxUnread(as(member));
    expect(after).toEqual({ total: 0, mentions: 0, channels: 0 });
    const inbox = await chat.inbox(as(member), { page: 1, limit: 50 });
    expect(inbox.items).toHaveLength(5);
    for (const entry of inbox.items) {
      expect(entry.unread).toBe(0);
      expect(entry.markedUnread).toBeFalsy();
    }
    // Người khác không bị ảnh hưởng.
    expect(await chat.inboxUnread(as(other))).toEqual(otherBefore);
    // Mốc đọc nằm đúng tại tin mới nhất (giữ nguyên micro giây): không còn tin nào bị sót.
    const left = await pool.query<{ n: string }>(
      `SELECT count(*) AS n
         FROM workspace_schema.chat_messages m
         JOIN workspace_schema.chat_reads r ON r.channel_id = m.channel_id AND r.user_id = $1
        WHERE m.created_by <> $1 AND NOT m.is_deleted AND m.created_at > r.last_read_at`,
      [member],
    );
    expect(Number(left.rows[0]?.n)).toBe(0);

    // Đúng MỘT tín hiệu `prefs` cho chính người đó, không có tín hiệu 'read' nào cho người khác.
    const signals = await outbox();
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ change: 'prefs', recipientUserIds: [member], actorUserId: member });

    // Kênh ẩn vẫn được đánh dấu đọc: hiện lại vì có tin mới thì chỉ có 1 tin chưa đọc.
    await say('work_item', t4, project, 'Bốn sau khi ẩn');
    const revived = (await chat.inbox(as(member), { page: 1, limit: 50 })).items.find((entry) => entry.workItemId === t4);
    expect(revived?.unread).toBe(1);
  }, 120_000);

  it('bấm lại trong vài giây trả 0; người ngoài dự án không có gì để đánh dấu', async () => {
    const task = (await items.create(actor, { projectId: project, title: 'Việc bấm đúp', assigneeUserId: owner } as never)).id;
    await say('work_item', task, project, 'Tin mới');
    const chat = freshChat();
    expect((await chat.markAllInboxRead(as(other))).count).toBeGreaterThanOrEqual(1);
    expect(await chat.markAllInboxRead(as(other))).toEqual({ count: 0 });
    // Người ngoài dự án: không có kênh nào trong phạm vi.
    expect(await freshChat().markAllInboxRead(as(outsider))).toEqual({ count: 0 });
    expect((await chat.inboxUnread(as(other))).total).toBe(0);
  }, 60_000);

  it('doanh nghiệp chưa có bảng tuỳ chọn kênh (migration 0044): vẫn đánh dấu đọc được, không lỗi 500', async () => {
    const task = (await items.create(actor, { projectId: project, title: 'Việc tenant cũ', assigneeUserId: owner } as never)).id;
    await say('work_item', task, project, 'Tin cho tenant cũ');
    const chat = freshChat();
    await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs RENAME TO chat_channel_prefs_tam');
    // Kiểm tra schema được nhớ theo DB trong tiến trình: giả "chưa migrate" thì xoá phần đã nhớ, trả bảng xong xoá lại.
    resetSchemaProbeCache();
    try {
      expect((await chat.markAllInboxRead(as(member))).count).toBeGreaterThanOrEqual(1);
      expect((await chat.inboxUnread(as(member))).total).toBe(0);
    } finally {
      await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs_tam RENAME TO chat_channel_prefs');
      resetSchemaProbeCache();
    }
  }, 60_000);

  it('hiệu năng: 500 kênh công việc, 8000 tin chưa đọc: đánh dấu hết dưới 300 ms', async () => {
    const heavyProjects: string[] = [];
    for (let index = 0; index < 20; index += 1) heavyProjects.push(await newProject(`RA-P${index}`, `Dự án tải ${index}`, [loader]));
    for (const projectId of heavyProjects) {
      for (let index = 0; index < 25; index += 1) {
        const task = (await items.create(actor, { projectId, title: `Việc tải ${index}`, assigneeUserId: owner } as never)).id;
        await store.chat.ensureChannel(tenantId, owner, { entityType: 'work_item', entityId: task, projectId });
      }
    }
    await pool.query(
      `INSERT INTO workspace_schema.chat_messages (channel_id, body, created_by, created_at)
       SELECT ch.id, 'tin ' || n, $1, now() + (n || ' milliseconds')::interval
         FROM workspace_schema.chat_channels ch
        CROSS JOIN generate_series(1, 16) n
        WHERE ch.project_id = ANY($2::uuid[])`,
      [owner, heavyProjects],
    );
    await pool.query(
      `UPDATE workspace_schema.chat_channels ch
          SET last_message_at = (SELECT max(m.created_at) FROM workspace_schema.chat_messages m WHERE m.channel_id = ch.id)
        WHERE ch.project_id = ANY($1::uuid[])`,
      [heavyProjects],
    );
    await pool.query('ANALYZE workspace_schema.chat_messages');
    await pool.query('ANALYZE workspace_schema.chat_channels');
    const chat = freshChat();
    expect((await chat.inboxUnread(as(loader))).total).toBe(8000);
    const startedAt = process.hrtime.bigint();
    const result = await chat.markAllInboxRead(as(loader));
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    // eslint-disable-next-line no-console
    console.log(`markAllInboxRead 500 kênh / 8000 tin: ${elapsedMs.toFixed(1)} ms (count ${result.count})`);
    expect(result.count).toBe(500);
    expect(elapsedMs).toBeLessThan(300);
    expect((await chat.inboxUnread(as(loader))).total).toBe(0);
  }, 300_000);
});
