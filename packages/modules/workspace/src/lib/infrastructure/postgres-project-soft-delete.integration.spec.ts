import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { ProjectDeletionService } from '../application/project-deletion.service.js';
import { ProjectService } from '../application/project.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';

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

/**
 * Xoá mềm dự án đã huỷ trên PostgreSQL thật: dự án bị ẩn khỏi MỌI truy vấn đọc ở server (danh sách, nhóm, công việc, lịch,
 * tài liệu, báo cáo, hộp thư chat, Công việc của tôi), dữ liệu vẫn nằm trong DB, khôi phục đảo lại được, mã không bị cấp
 * lại, có nhật ký và thông báo.
 */
integration('Workspace: xoá mềm dự án đã huỷ (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const owner = randomUUID();
  const other = randomUUID();
  const base = { tenantId, displayName: 'x', canManage: true, canWriteTasks: true, canWriteDocuments: true, canDeleteDocuments: false };
  const ownerActor: WorkspaceActor = { ...base, userId: owner, isTenantAdmin: false, canCancelProjects: true };
  const admin: WorkspaceActor = { ...base, userId: randomUUID(), isTenantAdmin: true, canCancelProjects: true };
  let adminPool: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let deletion: ProjectDeletionService;
  let projects: ProjectService;
  // `gone` bị huỷ rồi xoá; `live` đang chạy và phải luôn hiện.
  const gone = randomUUID();
  const live = randomUUID();
  const goneItem = randomUUID();
  const liveItem = randomUUID();
  const goneFolder = randomUUID();
  const day = new Date();

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    adminPool = createPostgresPool(url.toString());
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString(), { max: 5 });
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    await pool.query(
      `INSERT INTO workspace_schema.projects (id, code, name, status, owner_user_id, created_by, project_type)
       VALUES ($1, 'DA-GONE', 'Dự án sẽ xoá', 'cancelled', $3, $3, NULL),
              ($2, 'DA-LIVE', 'Dự án đang chạy', 'active', $3, $3, NULL)`,
      [gone, live, owner],
    );
    await pool.query(
      `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by)
       VALUES ($1, $3, 'owner', $3), ($1, $4, 'member', $3), ($2, $3, 'owner', $3), ($2, $4, 'member', $3)`,
      [gone, live, owner, other],
    );
    await pool.query(
      `INSERT INTO workspace_schema.work_items (id, project_id, code, title, status, assignee_user_id, created_by)
       VALUES ($1, $3, 'CV001', 'Việc dự án xoá', 'todo', $5, $5), ($2, $4, 'CV001', 'Việc dự án sống', 'todo', $5, $5)`,
      [goneItem, liveItem, gone, live, other],
    );
    await pool.query(
      `INSERT INTO workspace_schema.document_folders (id, project_id, name, depth, created_by)
       VALUES ($1, $2, 'Kho dự án xoá', 0, $3), (gen_random_uuid(), $4, 'Kho dự án sống', 0, $3)`,
      [goneFolder, gone, owner, live],
    );
    await pool.query(
      `INSERT INTO workspace_schema.calendar_events (project_id, title, start_at, end_at, organizer_user_id, created_by)
       VALUES ($1, 'Họp dự án xoá', now() + interval '1 hour', now() + interval '2 hours', $3, $3),
              ($2, 'Họp dự án sống', now() + interval '1 hour', now() + interval '2 hours', $3, $3)`,
      [gone, live, owner],
    );
    await pool.query(
      `INSERT INTO workspace_schema.chat_channels (entity_type, entity_id, project_id, created_by, last_message_at)
       VALUES ('project', $1, $1, $3, now()), ('project', $2, $2, $3, now())`,
      [gone, live, owner],
    );
    store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => pool } as never);
    projects = new ProjectService(store);
    deletion = new ProjectDeletionService(store, projects);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminPool?.end();
  });

  const codes = async (actor: WorkspaceActor) => (await projects.list(actor, {})).items.map((item) => item.code).sort();

  it('trước khi xoá: dự án hiện ở mọi nơi', async () => {
    expect(await codes(admin)).toEqual(['DA-GONE', 'DA-LIVE']);
    expect((await store.chat.listInboxProjects(tenantId, owner, { allProjects: true })).map((p) => p.code).sort()).toEqual([
      'DA-GONE',
      'DA-LIVE',
    ]);
    expect(await store.workItem.findById(tenantId, goneItem)).toBeDefined();
    const from = new Date(day.getTime() - 3_600_000);
    const to = new Date(day.getTime() + 86_400_000);
    expect(await store.calendar.listCandidates(tenantId, { from, to })).toHaveLength(2);
  });

  it('dự án chưa huỷ không xoá được; dự án đã huỷ thì xoá mềm, ghi lý do, nhật ký và thông báo', async () => {
    await expect(deletion.delete(ownerActor, live, { reason: 'x', confirmCode: 'DA-LIVE' })).rejects.toMatchObject({
      code: 'PROJECT_DELETE_BLOCKED',
    });
    const deleted = await deletion.delete(ownerActor, gone, { reason: 'Nhập nhầm', confirmCode: 'DA-GONE' });
    expect(deleted.deletedAt).toBeDefined();
    expect(deleted.deleteReason).toBe('Nhập nhầm');
    expect(deleted.deletedBy).toBe(owner);

    const log = await pool.query(`SELECT action, reason, actor_id, project_code FROM workspace_schema.project_deletion_log`);
    expect(log.rows).toEqual([{ action: 'delete', reason: 'Nhập nhầm', actor_id: owner, project_code: 'DA-GONE' }]);

    const events = await pool.query(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'workspace.project.deleted'`,
    );
    expect(events.rows).toHaveLength(1);
    const recipients = events.rows[0].payload.payload.recipientUserIds as string[];
    expect([...recipients].sort()).toEqual([owner, other].sort());
  });

  it('dữ liệu vẫn nằm trong DB', async () => {
    const row = await pool.query(`SELECT deleted_at, status FROM workspace_schema.projects WHERE id = $1`, [gone]);
    expect(row.rows[0].deleted_at).not.toBeNull();
    expect(row.rows[0].status).toBe('cancelled');
    expect((await pool.query(`SELECT 1 FROM workspace_schema.work_items WHERE project_id = $1`, [gone])).rowCount).toBe(1);
    expect((await pool.query(`SELECT 1 FROM workspace_schema.project_members WHERE project_id = $1`, [gone])).rowCount).toBe(2);
  });

  it('ẩn khỏi danh sách, truy cập trực tiếp là 404, nhóm và lựa chọn dự án', async () => {
    expect(await codes(admin)).toEqual(['DA-LIVE']);
    expect(await codes({ ...ownerActor, isTenantAdmin: false })).toEqual(['DA-LIVE']);
    expect((await projects.list(admin, { search: 'GONE' })).items).toHaveLength(0);
    await expect(projects.access(admin, gone)).rejects.toMatchObject({ statusCode: 404 });
    expect(await store.project.findById(tenantId, gone)).toBeUndefined();
    expect((await store.project.openOptions(tenantId, owner, false)).map((p) => p.code)).toEqual(['DA-LIVE']);
  });

  it('ẩn công việc, lịch, tài liệu, báo cáo, hộp thư chat và Công việc của tôi', async () => {
    expect(await store.workItem.findById(tenantId, goneItem)).toBeUndefined();
    expect(await store.workItem.findById(tenantId, liveItem)).toBeDefined();
    const from = new Date(day.getTime() - 3_600_000);
    const to = new Date(day.getTime() + 86_400_000);
    const events = await store.calendar.listCandidates(tenantId, { from, to });
    expect(events.map((event) => event.title)).toEqual(['Họp dự án sống']);
    const folders = await store.document.listFolders(tenantId);
    expect(folders.map((folder) => folder.name)).toEqual(['Kho dự án sống']);
    expect(await store.document.findFolder(tenantId, goneFolder)).toBeUndefined();
    const scoped = await store.report.scopedProjectIds(tenantId, { level: 'tenant', userId: owner, includeCancelled: true });
    expect(scoped).toEqual([live]);
    expect((await store.chat.listInboxProjects(tenantId, owner, { allProjects: true })).map((p) => p.code)).toEqual(['DA-LIVE']);
    const block = await store.report.myBlock(tenantId, other, new Date(0), new Date(), '2099-01-01');
    expect(block.openItems).toBe(1);
  });

  it('mã dự án đã xoá không được cấp lại', async () => {
    expect(await store.project.findByCode(tenantId, 'DA-GONE')).toBeDefined();
    await expect(
      projects.create(admin, { code: 'DA-GONE', name: 'Trùng mã' } as never),
    ).rejects.toMatchObject({ code: 'PROJECT_CODE_CONFLICT' });
    expect(await store.project.codesMatching(tenantId, { prefix: 'DA-', suffix: '', digits: 4 } as never)).toContain('DA-GONE');
  });

  it('Thùng rác: chỉ quản trị đọc được; khôi phục đưa dự án về như cũ, ghi nhật ký', async () => {
    await expect(deletion.listDeleted(ownerActor, {})).rejects.toMatchObject({ statusCode: 403 });
    const trash = await deletion.listDeleted(admin, {});
    expect(trash.total).toBe(1);
    expect(trash.items[0]).toMatchObject({ code: 'DA-GONE', deleteReason: 'Nhập nhầm', totalItems: 1 });

    const restored = await deletion.restore(admin, gone);
    expect(restored.deletedAt).toBeUndefined();
    expect(restored.status).toBe('cancelled');
    expect(await codes(admin)).toEqual(['DA-GONE', 'DA-LIVE']);
    expect(await store.workItem.findById(tenantId, goneItem)).toBeDefined();
    const log = await pool.query(`SELECT action FROM workspace_schema.project_deletion_log ORDER BY created_at`);
    expect(log.rows.map((row) => row.action)).toEqual(['delete', 'restore']);
    await expect(deletion.restore(admin, gone)).rejects.toMatchObject({ statusCode: 404 });
  });
});
