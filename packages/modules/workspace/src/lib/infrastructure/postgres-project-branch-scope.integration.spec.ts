import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { ProjectDataScopeReader } from '../application/project-data-scope.port.js';
import { ProjectService } from '../application/project.service.js';
import { StandaloneTaskService } from '../application/standalone-task.service.js';
import { ProjectForbiddenError, StandaloneTaskNotFoundError } from '../domain/workspace.error.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';
import { REPORT_TEMPLATES } from '@enterprise-platform/contracts-report';
import type { DirectoryService } from '../application/directory.service.js';
import { WorkspaceReportSourcesController } from '../presentation/report-sources.controller.js';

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
 * Phạm vi xem dự án theo nhánh: chị Ý (không là thành viên dự án nào) được cấp nhánh miền Nam. Thấy dự án do đơn vị
 * miền Nam phụ trách và dự án chưa gắn đơn vị mà chủ nhiệm ở miền Nam; chỉ xem, không sửa.
 */
integration('Workspace: xem dự án theo nhánh sơ đồ tổ chức (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const y = randomUUID();
  const southOwner = randomUUID();
  const northOwner = randomUUID();
  const south = randomUUID();
  const north = randomUUID();
  const actor = (userId: string): WorkspaceActor => ({
    tenantId,
    userId,
    displayName: 'Người xem',
    isTenantAdmin: false,
    canManage: false,
    canWriteTasks: true,
    canWriteDocuments: true,
    canDeleteDocuments: false,
  });
  const reader: ProjectDataScopeReader = {
    projectScope: async (_tenant, userId) => (userId === y ? { unitIds: [south], userIds: [y, southOwner] } : null),
  };
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  const ids: Record<string, string> = {};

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
    const project = async (key: string, owner: string, unit: string | null) => {
      ids[key] = (await store.project.create(tenantId, owner, { code: key, name: `Dự án ${key}` } as never)).id;
      await pool.query(`UPDATE workspace_schema.projects SET org_unit_id = $2 WHERE id = $1`, [ids[key], unit]);
    };
    await project('MN-DONVI', northOwner, south);
    await project('MB-DONVI', southOwner, north);
    await project('MN-CHUNHIEM', southOwner, null);
    await project('MB-CHUNHIEM', northOwner, null);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  it('danh sách: dự án của đơn vị trong nhánh và dự án chưa gắn đơn vị có chủ nhiệm trong nhánh, vai viewer', async () => {
    const projects = new ProjectService(store, undefined, undefined, undefined, undefined, undefined, reader);
    const page = await projects.list(actor(y), {});
    expect(page.items.map((p) => p.code).sort()).toEqual(['MN-CHUNHIEM', 'MN-DONVI']);
    for (const item of page.items) {
      expect(item.myRole).toBe('viewer');
      expect(item.myPermissions).toEqual(['project.view_all', 'project.view_related', 'work_item.view_all_items']);
    }
  });

  it('mở dự án trong nhánh được (chỉ xem); ngoài nhánh bị chặn; không sửa được', async () => {
    const projects = new ProjectService(store, undefined, undefined, undefined, undefined, undefined, reader);
    const access = await projects.access(actor(y), ids['MN-DONVI']);
    expect(access.role).toBe('viewer');
    await expect(projects.access(actor(y), ids['MB-DONVI'])).rejects.toBeInstanceOf(ProjectForbiddenError);
    await expect(projects.update(actor(y), ids['MN-DONVI'], { name: 'Đổi tên' } as never)).rejects.toBeDefined();
    const after = await store.project.findById(tenantId, ids['MN-DONVI']);
    expect(after?.name).toBe('Dự án MN-DONVI');
  });

  it('không có phạm vi (hoặc không đọc được phạm vi) thì như cũ: chỉ dự án mình là thành viên', async () => {
    const withoutReader = new ProjectService(store);
    expect((await withoutReader.list(actor(y), {})).items).toHaveLength(0);
    const owner = new ProjectService(store, undefined, undefined, undefined, undefined, undefined, reader);
    expect((await owner.list(actor(northOwner), {})).items.map((p) => p.code).sort()).toEqual(['MB-CHUNHIEM', 'MN-DONVI']);
  });

  describe('Công việc ngoài dự án theo nhánh (khu vực workspace.task)', () => {
    const taskReader: ProjectDataScopeReader = {
      ...reader,
      taskScope: async (_tenant, userId) => (userId === y ? { unitIds: [south], userIds: [y, southOwner] } : null),
    };
    const tasks = () => new StandaloneTaskService(store, {} as DirectoryService, undefined, undefined, taskReader);
    const task = async (code: string, createdBy: string, assignee: string) => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO workspace_schema.standalone_tasks (id, root_id, code, title, assignee_user_id, created_by)
         VALUES ($1, $1, $2, $3, $4, $5)`,
        [id, code, `Việc ${code}`, assignee, createdBy],
      );
      return id;
    };
    beforeAll(async () => {
      ids['T-MN'] = await task('T-MN', northOwner, southOwner);
      ids['T-MB'] = await task('T-MB', northOwner, northOwner);
    });

    it('ngăn "Trong nhánh": việc có người phụ trách trong nhánh, vai người xem; ngăn khác báo có phạm vi', async () => {
      const branch = await tasks().list(actor(y), 'branch');
      expect(branch.branchAvailable).toBe(true);
      expect(branch.items.map((i) => [i.task.code, i.myRole])).toEqual([['T-MN', 'viewer']]);
      expect((await tasks().list(actor(y), 'assigned_to_me')).branchAvailable).toBe(true);
      const none = await tasks().list(actor(northOwner), 'branch');
      expect(none).toEqual({ items: [], branchAvailable: false });
      expect((await tasks().list(actor(northOwner), 'assigned_by_me')).branchAvailable).toBeUndefined();
    });

    it('mở việc trong nhánh được (chỉ xem, không đổi trạng thái được); ngoài nhánh 404', async () => {
      const detail = await tasks().detail(actor(y), ids['T-MN']);
      expect(detail.myRole).toBe('viewer');
      expect(detail.allowedStatuses).toEqual([]);
      expect(detail.canAddChild).toBe(false);
      await expect(tasks().detail(actor(y), ids['T-MB'])).rejects.toBeInstanceOf(StandaloneTaskNotFoundError);
      await expect(tasks().changeStatus(actor(y), ids['T-MN'], { status: 'in_progress' } as never)).rejects.toBeDefined();
      const after = await store.standaloneTask.findById(tenantId, ids['T-MN']);
      expect(after?.status).toBe('todo');
    });
  });

  describe('nguồn Báo cáo tuỳ biến', () => {
    const directory = {
      list: async () => ({
        degraded: false,
        people: [{ userId: southOwner, displayName: 'Chủ nhiệm miền Nam', unitNames: [], orgNodeIds: [] }],
        orgNodes: [{ id: south, name: 'VPĐD miền Nam', kind: 'unit' }],
      }),
    } as unknown as DirectoryService;
    const controller = () =>
      new WorkspaceReportSourcesController(store, new ProjectService(store, undefined, undefined, undefined, undefined, undefined, reader), directory);
    const request = (userId: string, extra: Partial<WorkspaceActor> = {}) => ({
      workspaceActor: { ...actor(userId), canUseReportSource: true, ...extra },
    });

    it('theo nhánh: thấy dự án miền Nam, tên đơn vị và chủ nhiệm được tra từ danh bạ', async () => {
      const result = await controller().query(request(y), 'workspace.projects', { columns: ['code', 'unit_name', 'owner_name'] });
      expect(result.scope).toBe('Dự án bạn tham gia và dự án thuộc nhánh được cấp');
      expect(result.rows.map((r) => r[0]).sort()).toEqual(['MN-CHUNHIEM', 'MN-DONVI']);
      expect(result.rows.find((r) => r[0] === 'MN-DONVI')?.[1]).toBe('VPĐD miền Nam');
      expect(result.rows.find((r) => r[0] === 'MN-CHUNHIEM')?.[2]).toBe('Chủ nhiệm miền Nam');
    });

    it('không có quyền dùng nguồn thì bị chặn; lọc theo trường tra tên thì báo dùng bộ lọc của trang', async () => {
      expect(() => controller().list(request(y, { canUseReportSource: false }))).toThrow(/chưa được dùng nguồn/);
      await expect(
        controller().query(request(y), 'workspace.projects', { columns: ['code'], filters: [{ field: 'owner_name', op: 'eq', value: 'x' }] }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('mọi khối của mẫu hệ thống (nguồn Workspace) chạy được trên CSDL thật', async () => {
      const blocks = REPORT_TEMPLATES.flatMap((t) => t.body.blocks).filter((b) => b.source.startsWith('workspace.'));
      expect(blocks.length).toBeGreaterThan(2);
      for (const block of blocks) {
        const result = await controller().query(request(y, { isTenantAdmin: true }), block.source, block.query);
        expect(result.scope).toBe('Toàn công ty');
        expect(result.columns.length).toBeGreaterThan(0);
      }
    });
  });
});
