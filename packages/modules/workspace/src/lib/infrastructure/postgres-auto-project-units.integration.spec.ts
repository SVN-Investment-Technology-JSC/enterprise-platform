import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { DirectoryService } from '../application/directory.service.js';
import { createProjectWithInitialTasks } from '../application/project-initial-tasks.js';
import { ProjectService } from '../application/project.service.js';
import type { WorkItemService } from '../application/work-item.service.js';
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

/** Tự thêm phòng ban vào dự án mới: SQL thật, quy tắc không hạ vai và sự kiện thông báo cùng transaction (PostgreSQL). */
integration('Workspace: tự thêm phòng ban vào dự án mới (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const creator = randomUUID();
  const unitId = randomUUID();
  const peers = [randomUUID(), randomUUID(), creator];
  const actor: WorkspaceActor = {
    tenantId,
    userId: creator,
    displayName: 'Người tạo',
    isTenantAdmin: true,
    canManage: true,
    canWriteTasks: true,
    canWriteDocuments: true,
    canDeleteDocuments: true,
  };
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let projects: ProjectService;
  let oldProjectId: string;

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
    const directory = {
      list: async () => ({
        degraded: false,
        orgNodes: [{ id: unitId, name: 'Kế toán', kind: 'unit' }],
        people: peers.map((userId, index) => ({
          userId,
          displayName: `Người ${index}`,
          unitNames: ['Kế toán'],
          orgNodeIds: [unitId],
        })),
      }),
      isOrgUnit: async () => true,
    } as unknown as DirectoryService;
    projects = new ProjectService(store, directory);
    // Dự án cũ tạo TRƯỚC khi có cấu hình: không bị đụng tới.
    oldProjectId = (await store.project.create(tenantId, creator, { code: 'CU-1', name: 'Dự án cũ' } as never)).id;
    await projects.saveArchiveSettings(actor, {
      autoProjectUnits: [{ unitId, projectRoleId: 'member', includeChildren: false }],
    });
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  it('dự án mới có nhân sự phòng ban làm thành viên, người tạo vẫn là chủ nhiệm, có đúng một sự kiện thông báo', async () => {
    const created = await createProjectWithInitialTasks(projects, {} as WorkItemService, actor, {
      code: 'MOI-1',
      name: 'Dự án mới',
    } as never);
    expect(created.autoMembers).toEqual({ added: 2, truncated: false });
    const members = await store.member.list(tenantId, created.id);
    expect(members.find((m) => m.userId === creator)?.role).toBe('owner');
    expect(members.filter((m) => m.role === 'member').map((m) => m.userId).sort()).toEqual(
      peers.filter((id) => id !== creator).sort(),
    );
    const events = await pool.query(
      `SELECT payload FROM integration_schema.outbox_events
        WHERE event_type = 'workspace.project.members-added' AND aggregate_id = $1`,
      [created.id],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].payload.payload.recipientUserIds.sort()).toEqual(peers.filter((id) => id !== creator).sort());
  });

  it('addMissing không hạ hay đổi vai người đã có và gọi lại là idempotent', async () => {
    const project = await store.project.create(tenantId, creator, { code: 'MOI-2', name: 'Dự án khác' } as never);
    const added = await store.member.addMissing(tenantId, project.id, creator, [
      { userId: creator, role: 'viewer' },
      { userId: peers[0], role: 'member' },
    ]);
    expect(added).toEqual([peers[0]]);
    expect(await store.member.addMissing(tenantId, project.id, creator, [{ userId: peers[0], role: 'viewer' }])).toEqual([]);
    const members = await store.member.list(tenantId, project.id);
    expect(members.find((m) => m.userId === creator)?.role).toBe('owner');
    expect(members.find((m) => m.userId === peers[0])?.role).toBe('member');
  });

  it('dự án tạo trước khi cấu hình không có thêm thành viên', async () => {
    const members = await store.member.list(tenantId, oldProjectId);
    expect(members.map((m) => m.userId)).toEqual([creator]);
  });
});
