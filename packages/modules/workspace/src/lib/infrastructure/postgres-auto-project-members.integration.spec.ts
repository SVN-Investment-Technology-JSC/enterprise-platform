import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { DirectoryPerson, DirectoryResponse } from '@enterprise-platform/contracts-workspace';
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

/**
 * Tự thêm vào dự án mới (phòng ban trừ người loại + nhân viên cụ thể) trên PostgreSQL thật: cấu hình lưu trong JSON
 * `workspace_settings` (không migration), cấu hình cũ chưa có trường mới vẫn chạy, chỉ dự án tạo SAU khi cấu hình mới có
 * thành viên tự thêm, vai cá nhân thắng, người loại không được thêm, trần 300 và người đã nghỉ bị bỏ.
 */
integration('Workspace: tự thêm thành viên vào dự án mới (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const creator = randomUUID();
  const unitKt = randomUUID();
  const unitGd = randomUUID();
  const person = (name: string, nodes: string[]): DirectoryPerson => ({
    userId: randomUUID(),
    displayName: name,
    unitNames: [],
    orgNodeIds: nodes,
  });
  const an = person('An', [unitKt]);
  const binh = person('Bình', [unitKt]);
  const chi = person('Chi', [unitGd]);
  const dung = person('Dũng', [unitGd]);
  const ex = person('Đã nghỉ', []);
  const crowd = Array.from({ length: 320 }, (_, n) => person(`Đông ${String(n).padStart(3, '0')}`, [unitGd]));
  let people: DirectoryPerson[] = [an, binh, chi, dung];
  const base = { tenantId, displayName: 'x', canWriteTasks: true, canWriteDocuments: true, canDeleteDocuments: false };
  const admin: WorkspaceActor = { ...base, userId: creator, isTenantAdmin: true, canManage: true };
  const staff: WorkspaceActor = { ...base, userId: randomUUID(), isTenantAdmin: false, canManage: false };
  let adminPool: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let projects: ProjectService;
  let seq = 0;

  const directory = {
    list: async (): Promise<DirectoryResponse> => ({
      degraded: false,
      orgNodes: [
        { id: unitKt, name: 'Kế toán', kind: 'unit' },
        { id: unitGd, name: 'Giám đốc', kind: 'unit' },
      ],
      people,
    }),
    isOrgUnit: async (_t: string, id: string) => id === unitKt || id === unitGd,
    unknownUserIds: async (_t: string, ids: string[]) => {
      const known = new Set(people.map((p) => p.userId));
      return ids.filter((id) => !known.has(id));
    },
  } as unknown as DirectoryService;
  const workItems = { create: async () => ({ id: 'w' }) } as unknown as WorkItemService;

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    adminPool = createPostgresPool(url.toString());
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString(), { max: 5 });
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    const store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => pool } as never);
    projects = new ProjectService(store, directory);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminPool?.end();
  });

  const createProject = async () => {
    seq += 1;
    return createProjectWithInitialTasks(projects, workItems, admin, { name: `Dự án ${seq}`, code: `DA-${seq}`, initialTasks: [] });
  };
  const rolesOf = async (projectId: string) =>
    new Map<string, string>(
      (await pool.query(`SELECT user_id, role FROM workspace_schema.project_members WHERE project_id = $1`, [projectId])).rows.map(
        (row: { user_id: string; role: string }) => [row.user_id, row.role],
      ),
    );
  const rawConfig = async () =>
    (await pool.query(`SELECT value FROM workspace_schema.workspace_settings WHERE key = 'auto_project_units'`)).rows[0]?.value;

  it('chưa cấu hình: dự án chỉ có chủ nhiệm', async () => {
    const created = await createProject();
    expect(created.autoMembers).toBeUndefined();
    expect([...(await rolesOf(created.id)).entries()]).toEqual([[creator, 'owner']]);
  });

  it('cấu hình CŨ (chỉ units, không trường mới) ghi thẳng vào DB vẫn chạy như trước', async () => {
    await pool.query(
      `INSERT INTO workspace_schema.workspace_settings (key, value, updated_by, updated_at)
       VALUES ('auto_project_units', $1::jsonb, $2, now())`,
      [JSON.stringify({ units: [{ unitId: unitKt, projectRoleId: 'member', includeChildren: false }] }), creator],
    );
    const created = await createProject();
    expect(created.autoMembers).toEqual({ added: 2, truncated: false });
    const roles = await rolesOf(created.id);
    expect(roles.get(an.userId)).toBe('member');
    expect(roles.get(binh.userId)).toBe('member');
    expect(roles.get(creator)).toBe('owner');
    const view = await projects.archiveSettings(admin);
    expect(view.autoProjectUsers).toEqual([]);
    expect(view.autoProjectUnits[0].excludedUserIds).toBeUndefined();
  });

  let before: { id: string };

  it('lưu cấu hình mới (người loại + nhân viên cụ thể) vào cùng khoá JSON; staff bị 403', async () => {
    before = await createProject(); // dự án tạo TRƯỚC khi đổi cấu hình
    await expect(
      projects.saveArchiveSettings(staff, { autoProjectUsers: [{ userId: chi.userId, projectRoleId: 'viewer' }] }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await projects.saveArchiveSettings(admin, {
      autoProjectUnits: [
        { unitId: unitKt, projectRoleId: 'member', includeChildren: false, excludedUserIds: [binh.userId] },
        { unitId: unitGd, projectRoleId: 'viewer', includeChildren: false, excludedUserIds: [chi.userId] },
      ],
      autoProjectUsers: [
        { userId: chi.userId, projectRoleId: 'manager' },
        { userId: an.userId, projectRoleId: 'viewer' },
      ],
    });
    expect(await rawConfig()).toEqual({
      units: [
        { unitId: unitKt, projectRoleId: 'member', includeChildren: false, excludedUserIds: [binh.userId] },
        { unitId: unitGd, projectRoleId: 'viewer', includeChildren: false, excludedUserIds: [chi.userId] },
      ],
      users: [
        { userId: chi.userId, projectRoleId: 'manager' },
        { userId: an.userId, projectRoleId: 'viewer' },
      ],
    });
    // dự án cũ không bị đụng
    expect([...(await rolesOf(before.id)).keys()].sort()).toEqual([creator, an.userId, binh.userId].sort());
    const roles = await rolesOf(before.id);
    expect(roles.get(an.userId)).toBe('member');
  });

  it('dự án mới: phòng ban trừ người loại + cá nhân, bỏ trùng, vai cá nhân thắng', async () => {
    const created = await createProject();
    const roles = await rolesOf(created.id);
    expect(roles.get(creator)).toBe('owner');
    expect(roles.get(an.userId)).toBe('viewer'); // thuộc Kế toán (member) nhưng cá nhân viewer thắng
    expect(roles.has(binh.userId)).toBe(false); // bị loại khỏi Kế toán
    expect(roles.get(chi.userId)).toBe('manager'); // bị loại khỏi Giám đốc nhưng được chọn cá nhân
    expect(roles.get(dung.userId)).toBe('viewer'); // Giám đốc, không bị loại
    expect(roles.size).toBe(4);
    expect(created.autoMembers).toEqual({ added: 3, truncated: false });
    const dup = await pool.query(
      `SELECT user_id FROM workspace_schema.project_members WHERE project_id = $1 GROUP BY user_id HAVING count(*) > 1`,
      [created.id],
    );
    expect(dup.rows).toEqual([]);
  });

  it('người đã nghỉ (không còn trong danh bạ) bị bỏ qua dù đang nằm trong cấu hình', async () => {
    await pool.query(
      `UPDATE workspace_schema.workspace_settings SET value = value || $1::jsonb WHERE key = 'auto_project_units'`,
      [JSON.stringify({ users: [{ userId: ex.userId, projectRoleId: 'member' }, { userId: dung.userId, projectRoleId: 'manager' }] })],
    );
    const created = await createProject();
    const roles = await rolesOf(created.id);
    expect(roles.has(ex.userId)).toBe(false);
    expect(roles.get(dung.userId)).toBe('manager');
  });

  it('vượt trần 300: cắt, báo truncated, nhân viên cụ thể không bị cắt trước phòng ban', async () => {
    people = [...crowd, an, chi];
    await pool.query(
      `UPDATE workspace_schema.workspace_settings SET value = $1::jsonb WHERE key = 'auto_project_units'`,
      [
        JSON.stringify({
          units: [{ unitId: unitGd, projectRoleId: 'member', includeChildren: false }],
          users: [{ userId: crowd[319].userId, projectRoleId: 'manager' }],
        }),
      ],
    );
    const created = await createProject();
    const roles = await rolesOf(created.id);
    expect(roles.size).toBe(301); // 300 tự thêm + chủ nhiệm
    expect(created.autoMembers).toEqual({ added: 300, truncated: true });
    expect(roles.get(crowd[319].userId)).toBe('manager');
  });

  it('xoá hết cá nhân và người loại bằng API: dự án mới quay lại chỉ theo phòng ban', async () => {
    people = [an, binh, chi, dung];
    await projects.saveArchiveSettings(admin, {
      autoProjectUnits: [{ unitId: unitKt, projectRoleId: 'member', includeChildren: false }],
      autoProjectUsers: [],
    });
    expect(await rawConfig()).toEqual({ units: [{ unitId: unitKt, projectRoleId: 'member', includeChildren: false }] });
    const created = await createProject();
    expect([...(await rolesOf(created.id)).keys()].sort()).toEqual([creator, an.userId, binh.userId].sort());
  });

  it('400 tiếng Việt khi lưu nhân viên không còn làm việc', async () => {
    await expect(
      projects.saveArchiveSettings(admin, { autoProjectUsers: [{ userId: ex.userId, projectRoleId: 'member' }] }),
    ).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('không còn làm việc') });
  });
});
