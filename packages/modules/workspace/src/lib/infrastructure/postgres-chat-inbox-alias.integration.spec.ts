import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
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

/** Tên gợi nhớ riêng của người dùng cho cuộc trao đổi công việc: SQL thật (PostgreSQL). */
integration('Workspace: tên gợi nhớ riêng của cuộc trao đổi công việc (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, assignee, coWorker, bystander, mentioned, outsider] = Array.from({ length: 6 }, () => randomUUID());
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
    projectId = await newProject('QA-IB', 'Hộp thư');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  async function newProject(code: string, name: string, members: string[] = [assignee, coWorker, bystander, mentioned]) {
    const id = (await store.project.create(tenantId, owner, { code, name } as never)).id;
    await store.member.replaceAll(tenantId, id, owner, [
      { userId: owner, role: 'owner' },
      ...members.map((userId) => ({ userId, role: 'member' as const })),
    ]);
    return id;
  }
  const work = (project: string, title: string, over: Record<string, unknown> = {}) =>
    items.create(actor, { projectId: project, title, assigneeUserId: assignee, ...over } as never);
  const say = async (
    entityType: 'project' | 'work_item',
    entityId: string,
    project: string,
    sender: string,
    body: string,
    mentions: string[] = [],
  ) => {
    const channel = await store.chat.ensureChannel(tenantId, sender, { entityType, entityId, projectId: project });
    return store.chat.sendMessage(tenantId, sender, { channelId: channel.id, body, mentions });
  };
  const inbox = (userId: string, query: { before?: string; limit?: number; allProjects?: boolean } = {}) =>
    store.chat.listInbox(tenantId, userId, { limit: query.limit ?? 30, before: query.before, allProjects: query.allProjects ?? false });
  const titles = async (userId: string, allProjects = false) =>
    (await inbox(userId, { limit: 100, allProjects })).items.map((entry) => entry.workItemTitle);

  const as = (userId: string): WorkspaceActor => ({ ...actor, userId });
  const service = () => new ChatService(store, new ProjectService(store));
  const row = async (userId: string, workItemId: string) =>
    (await inbox(userId, { limit: 100 })).items.find((entry) => entry.workItemId === workItemId);

  it('đặt tên gợi nhớ: chỉ người đặt thấy, tên công việc thật không đổi; chuẩn hoá khoảng trắng; đổi và xoá được', async () => {
    const project = await newProject('QA-AL1', 'Tên gợi nhớ');
    const task = await work(project, 'Thanh toán vé máy bay', { participantUserIds: [coWorker] });
    await say('work_item', task.id, project, owner, 'Nhờ hai bạn xem giúp');
    expect(await row(assignee, task.id)).toMatchObject({ alias: null, workItemTitle: 'Thanh toán vé máy bay' });

    const svc = service();
    const saved = await svc.updateInboxPrefs(as(assignee), task.id, { alias: '  Vé  bay Hà Nội ' });
    expect(saved).toMatchObject({ alias: 'Vé bay Hà Nội', workItemTitle: 'Thanh toán vé máy bay' });
    expect((await row(assignee, task.id))?.alias).toBe('Vé bay Hà Nội');
    // Người khác cùng kênh không thấy tên gợi nhớ của mình, và đặt tên của họ không ảnh hưởng mình.
    expect((await row(coWorker, task.id))?.alias).toBeNull();
    await svc.updateInboxPrefs(as(coWorker), task.id, { alias: 'Vé của anh Cường' });
    expect((await row(assignee, task.id))?.alias).toBe('Vé bay Hà Nội');
    expect((await row(coWorker, task.id))?.alias).toBe('Vé của anh Cường');

    // Đổi alias không làm mất các tuỳ chọn khác (ghim).
    await svc.updateInboxPrefs(as(assignee), task.id, { pinned: true });
    expect(await svc.updateInboxPrefs(as(assignee), task.id, { alias: 'Vé bay' })).toMatchObject({ alias: 'Vé bay', pinnedAt: expect.any(String) });
    // Ghim/tắt thông báo không làm mất tên gợi nhớ.
    expect(await svc.updateInboxPrefs(as(assignee), task.id, { muted: true })).toMatchObject({ alias: 'Vé bay', muted: true });

    // Rỗng hoặc null là xoá.
    expect(await svc.updateInboxPrefs(as(assignee), task.id, { alias: '   ' })).toMatchObject({ alias: null });
    await svc.updateInboxPrefs(as(assignee), task.id, { alias: 'Lại đặt' });
    expect(await svc.updateInboxPrefs(as(assignee), task.id, { alias: null })).toMatchObject({ alias: null });
  });

  it('kiểm tra đầu vào: kiểu sai hoặc quá 100 ký tự bị từ chối; người không liên quan nhận 404', async () => {
    const project = await newProject('QA-AL2', 'Kiểm tra');
    const task = await work(project, 'Việc kiểm tra');
    await say('work_item', task.id, project, owner, 'Xin chào');
    const svc = service();
    await expect(svc.updateInboxPrefs(as(assignee), task.id, { alias: 'x'.repeat(101) })).rejects.toMatchObject({ statusCode: 400 });
    await expect(svc.updateInboxPrefs(as(assignee), task.id, { alias: 5 as never })).rejects.toMatchObject({ statusCode: 400 });
    await expect(svc.updateInboxPrefs(as(bystander), task.id, { alias: 'Lén' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await row(assignee, task.id))?.alias).toBeNull();
    expect(await svc.updateInboxPrefs(as(assignee), task.id, { alias: 'x'.repeat(100) })).toMatchObject({ alias: 'x'.repeat(100) });
  });

  it('tenant chưa chạy migration 0046: hộp thư vẫn chạy (không có tên gợi nhớ), đặt tên trả 503', async () => {
    const project = await newProject('QA-AL3', 'Thiếu cột');
    const task = await work(project, 'Việc thiếu cột');
    await say('work_item', task.id, project, owner, 'một');
    await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs DROP CONSTRAINT IF EXISTS chat_channel_prefs_alias_length');
    await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs RENAME COLUMN alias TO alias_off');
    try {
      expect(await row(assignee, task.id)).toMatchObject({ alias: null, unread: 1 });
      await expect(service().updateInboxPrefs(as(assignee), task.id, { alias: 'Tên' })).rejects.toMatchObject({ statusCode: 503 });
      // Tuỳ chọn khác vẫn dùng được.
      expect(await service().updateInboxPrefs(as(assignee), task.id, { pinned: true })).toMatchObject({ pinnedAt: expect.any(String) });
    } finally {
      await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs RENAME COLUMN alias_off TO alias');
    }
  });
});
