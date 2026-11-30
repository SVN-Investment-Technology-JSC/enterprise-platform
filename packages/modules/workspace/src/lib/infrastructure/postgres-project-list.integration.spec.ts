import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { FinanceService } from '../application/finance.service.js';
import { ProjectRoleService } from '../application/project-role.service.js';
import { ProjectService } from '../application/project.service.js';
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

/**
 * Danh sách dự án ở quy mô lớn: trang tới 500 dòng, tổng đếm cùng câu lấy trang, thứ tự ổn định khi nhiều dự án cùng
 * `created_at` (nhập lô), vai lấy theo lô. Trình duyệt tải song song các trang rồi ghép lại, nên trùng / sót một dòng
 * giữa hai trang là lỗi thật.
 */
integration('Workspace: danh sách dự án nhiều trang (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const user = randomUUID();
  const creator = randomUUID();
  const base = { tenantId, displayName: 'x', canManage: false, canWriteTasks: true, canWriteDocuments: true, canDeleteDocuments: false };
  const member: WorkspaceActor = { ...base, userId: user, isTenantAdmin: false };
  const admin: WorkspaceActor = { ...base, userId: randomUUID(), isTenantAdmin: true, canManage: true };
  const MEMBER_OF = 620;
  const OTHERS = 80;
  let adminPool: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let finance: FinanceService;

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    adminPool = createPostgresPool(url.toString());
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString(), { max: 10 });
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    // Mọi dự án CÙNG created_at (như nhập lô một lần): chỉ còn `id` phân định thứ tự.
    await pool.query(
      `INSERT INTO workspace_schema.projects (code, name, owner_user_id, created_by, contract_value, created_at)
       SELECT 'L-' || lpad(g::text, 4, '0'), 'Dự án ' || g, $1::uuid, $1::uuid, g * 1000, timestamptz '2026-11-01 08:00+07'
         FROM generate_series(1, $2::int) g`,
      [creator, MEMBER_OF + OTHERS],
    );
    await pool.query(
      `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by)
       SELECT id, $1::uuid, CASE WHEN code <= 'L-0100' THEN 'manager' ELSE 'viewer' END, $1::uuid
         FROM workspace_schema.projects WHERE code <= 'L-' || lpad($2::text, 4, '0')`,
      [user, MEMBER_OF],
    );
    await pool.query(
      `INSERT INTO workspace_schema.work_items (project_id, code, title, status, planned_end, created_by)
       SELECT p.id, 'W-' || i, 'Việc ' || i, CASE WHEN i = 1 THEN 'done' ELSE 'todo' END, date '2020-01-01', $1::uuid
         FROM workspace_schema.projects p CROSS JOIN generate_series(1, 3) i`,
      [creator],
    );
    store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => pool } as never);
    const projects = new ProjectService(store, undefined, new ProjectRoleService(store));
    finance = new FinanceService(store, projects);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminPool?.end();
  });

  /** Tải mọi trang song song như trình duyệt, ghép theo số trang. */
  async function everyPage(actor: WorkspaceActor, pageSize: number) {
    const first = await finance.listWithContractValue(actor, { page: 1, pageSize });
    const pages = Math.ceil(first.total / first.pageSize);
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, index) => finance.listWithContractValue(actor, { page: index + 2, pageSize })),
    );
    return { first, items: [first, ...rest].flatMap((page) => page.items) };
  }

  it('người thường: 620 dự án qua 2 trang × 500, không trùng không sót dù cùng created_at', async () => {
    const { first, items } = await everyPage(member, 500);
    expect(first.pageSize).toBe(500);
    expect(first.total).toBe(MEMBER_OF);
    expect(items).toHaveLength(MEMBER_OF);
    expect(new Set(items.map((item) => item.id)).size).toBe(MEMBER_OF);
  });

  it('trang nhỏ (60) cũng ghép đủ; thứ tự giữ nguyên giữa các lần gọi', async () => {
    const big = (await everyPage(member, 500)).items.map((item) => item.id);
    const small = (await everyPage(member, 60)).items.map((item) => item.id);
    expect(small).toEqual(big);
  });

  it('vai, quyền, số liệu, giá trị HĐ theo đúng từng dự án', async () => {
    const { items } = await everyPage(member, 500);
    const byCode = new Map(items.map((item) => [item.code, item]));
    const manager = byCode.get('L-0007');
    const viewer = byCode.get('L-0500');
    expect(manager).toMatchObject({ myRole: 'manager', totalItems: 3, closedItems: 1, overdueItems: 2, contractValue: 7000 });
    expect(manager?.myPermissions).toContain('project.update_all');
    expect(viewer?.myRole).toBe('viewer');
    // Không được xem tài chính thì vắng hẳn trường.
    expect(viewer && 'contractValue' in viewer).toBe(false);
  });

  it('quản trị tenant thấy mọi dự án qua trang 500 (2 trang)', async () => {
    const { first, items } = await everyPage(admin, 500);
    expect(first.total).toBe(MEMBER_OF + OTHERS);
    expect(new Set(items.map((item) => item.id)).size).toBe(MEMBER_OF + OTHERS);
    expect(items.every((item) => item.myPermissions?.includes('project.update_all'))).toBe(true);
  });

  it('trang vượt quá cuối: không có dòng nhưng vẫn trả đúng tổng', async () => {
    const page = await finance.listWithContractValue(member, { page: 9, pageSize: 500 });
    expect(page.items).toEqual([]);
    expect(page.total).toBe(MEMBER_OF);
  });

  it('member.rolesIn: một câu cho cả lô, bỏ qua dự án không tham gia', async () => {
    const ids = (await pool.query<{ id: string; code: string }>(`SELECT id, code FROM workspace_schema.projects ORDER BY code`)).rows;
    const roles = await store.member.rolesIn(tenantId, user, ids.map((row) => row.id));
    expect(roles.size).toBe(MEMBER_OF);
    expect(roles.get(ids[0]?.id as string)).toBe('manager');
    expect(roles.has(ids[ids.length - 1]?.id as string)).toBe(false);
    expect((await store.member.rolesIn(tenantId, user, [])).size).toBe(0);
  });
});
