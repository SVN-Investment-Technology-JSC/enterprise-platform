import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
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

/** "Xong tuần này": danh sách việc tôi đã hoàn thành khớp số đếm (PostgreSQL thật). */
integration('Workspace: việc tôi đã hoàn thành trong tuần (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const owner = randomUUID();
  const stranger = randomUUID();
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
    for (const path of await registeredMigrations()) {
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    }
    store = new PostgresWorkspaceStore(
      { require: () => ({}) } as never,
      { forTenant: async () => pool } as never,
    );
    items = new WorkItemService(store, new ProjectService(store));
    projectId = (await store.project.create(tenantId, owner, { code: 'QA-DONE', name: 'Dự án xong tuần' } as never)).id;
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  const window = () => ({ from: new Date(Date.now() - 3_600_000), to: new Date(Date.now() + 3_600_000) });
  const completeNewItem = async (title: string) => {
    const created = await items.create(actor, { projectId, title, assigneeUserId: owner } as never);
    await items.changeStatus(actor, created.id, { status: 'in_progress' });
    await items.changeStatus(actor, created.id, { status: 'done' });
    return created;
  };

  it('danh sách gồm đúng các việc mà số đếm đếm, kèm nhãn dự án, mới cập nhật trước', async () => {
    const first = await completeNewItem('Việc xong 1');
    const second = await completeNewItem('Việc xong 2');
    const { from, to } = window();
    const listed = await store.myWork.completedItems(tenantId, owner, from, to);
    expect(listed.map((row) => row.item.id).sort()).toEqual([first.id, second.id].sort());
    expect(listed).toHaveLength(await store.myWork.completedCount(tenantId, owner, from, to));
    expect(listed[0]).toMatchObject({ projectCode: 'QA-DONE', projectName: 'Dự án xong tuần' });
    expect(listed.every((row) => row.item.status === 'done')).toBe(true);
  });

  it('mở lại rồi đóng lại vẫn chỉ một dòng', async () => {
    const created = await completeNewItem('Việc xong hai lần');
    await items.changeStatus(actor, created.id, { status: 'in_progress' });
    await items.changeStatus(actor, created.id, { status: 'done' });
    const { from, to } = window();
    const listed = await store.myWork.completedItems(tenantId, owner, from, to);
    expect(listed.filter((row) => row.item.id === created.id)).toHaveLength(1);
    expect(listed).toHaveLength(await store.myWork.completedCount(tenantId, owner, from, to));
  });

  it('chỉ việc do chính tôi bấm hoàn thành; người khác hỏi thì không thấy', async () => {
    const { from, to } = window();
    expect(await store.myWork.completedItems(tenantId, stranger, from, to)).toEqual([]);
    const created = await items.create(actor, { projectId, title: 'Người khác đóng', assigneeUserId: owner } as never);
    await pool.query(
      `INSERT INTO workspace_schema.work_item_status_history (work_item_id, project_id, from_status, to_status, created_by)
       VALUES ($1, $2, 'in_progress', 'done', $3)`,
      [created.id, projectId, stranger],
    );
    const mine = await store.myWork.completedItems(tenantId, owner, from, to);
    expect(mine.map((row) => row.item.id)).not.toContain(created.id);
  });

  it('ngoài cửa sổ thời gian thì không có', async () => {
    const past = { from: new Date('2020-01-01T00:00:00Z'), to: new Date('2020-01-07T00:00:00Z') };
    expect(await store.myWork.completedItems(tenantId, owner, past.from, past.to)).toEqual([]);
    expect(await store.myWork.completedCount(tenantId, owner, past.from, past.to)).toBe(0);
  });

  it('việc tôi đã xong: theo người làm, gồm việc ngoài dự án, bỏ việc đã mở lại và việc của dự án đã rời', async () => {
    const worker = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by) VALUES ($1, $2, 'member', $3)`,
      [projectId, worker, owner],
    );
    const doneByManager = async (title: string) => {
      const created = await items.create(actor, {
        projectId,
        title,
        assigneeUserId: worker,
        plannedEnd: '2026-12-04',
      } as never);
      await items.changeStatus(actor, created.id, { status: 'in_progress' });
      await items.changeStatus(actor, created.id, { status: 'done' });
      return created;
    };
    const first = await doneByManager('Quản lý duyệt xong');
    const reopened = await doneByManager('Xong rồi mở lại');
    await items.changeStatus(actor, reopened.id, { status: 'in_progress' });
    await pool.query(
      `INSERT INTO workspace_schema.standalone_tasks (id, root_id, code, title, status, assignee_user_id, created_by)
       VALUES ($1, $1, 'GV-XONG', 'Việc lẻ đã xong', 'done', $3, $4), ($2, $2, 'GV-MO', 'Việc lẻ đang mở', 'todo', $3, $4)`,
      [randomUUID(), randomUUID(), worker, owner],
    );

    const { from, to } = window();
    const listed = await store.myWork.doneItems(tenantId, worker, from, to);
    const doneAt = expect.any(String);
    expect(listed).toEqual([
      { code: first.code, title: 'Quản lý duyệt xong', projectName: 'Dự án xong tuần', dueDate: '2026-12-04', doneAt },
      { code: 'GV-XONG', title: 'Việc lẻ đã xong', projectName: 'Công việc khác', dueDate: undefined, doneAt },
    ]);
    expect(await store.myWork.completedItems(tenantId, worker, from, to)).toEqual([]);
    expect(await store.myWork.doneItems(tenantId, worker, new Date(0), new Date(1))).toEqual([]);

    await pool.query('DELETE FROM workspace_schema.project_members WHERE user_id = $1', [worker]);
    expect((await store.myWork.doneItems(tenantId, worker, from, to)).map((row) => row.code)).toEqual(['GV-XONG']);
  });

  it('người đã rời dự án không còn thấy việc của dự án đó trong danh sách', async () => {
    const { from, to } = window();
    expect((await store.myWork.completedItems(tenantId, owner, from, to)).length).toBeGreaterThan(0);
    await pool.query('DELETE FROM workspace_schema.project_members WHERE project_id = $1 AND user_id = $2', [
      projectId,
      owner,
    ]);
    expect(await store.myWork.completedItems(tenantId, owner, from, to)).toEqual([]);
  });
});
