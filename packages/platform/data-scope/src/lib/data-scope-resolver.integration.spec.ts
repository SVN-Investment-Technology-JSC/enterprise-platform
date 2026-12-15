import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement';
import { DataScopeResolver, membersOfUnits, resolveDataScope, resolveScopeUnitIds } from './data-scope-resolver.js';

const integration = process.env.DATA_SCOPE_TEST_ADMIN_URL ? describe : describe.skip;

integration('phạm vi xem theo nhánh (Postgres thật)', () => {
  const databaseName = `data_scope_test_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  let admin: Pool;
  let pool: Pool;
  const id = () => randomUUID();
  const ids = {
    tree: id(),
    company: id(),
    south: id(),
    southLab: id(),
    north: id(),
    removed: id(),
    posSouth: id(),
    posLab: id(),
    posNorth: id(),
    posRemoved: id(),
    y: id(),
    vuong: id(),
    labStaff: id(),
    northStaff: id(),
    formerLab: id(),
    roleBranchHead: id(),
    noAccountEmployee: id(),
  };

  async function user(userId: string, name: string) {
    await pool.query(
      `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
       VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
      [userId, `${name}@test.local`, name],
    );
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1, $2, $3, $4)`, [
      userId,
      tenantId,
      userId,
      name,
    ]);
  }
  async function node(nodeId: string, parentId: string | null, category: 'unit' | 'position', code: string) {
    await pool.query(
      `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, $4, $5, $5)`,
      [nodeId, ids.tree, parentId, category, code],
    );
  }
  async function assign(nodeId: string, who: { userId?: string; employeeId?: string }, extra: { endDate?: string } = {}) {
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, employee_id, is_primary, status, end_date)
       VALUES ($1, $2, $3, $4, true, 'active', $5)`,
      [id(), nodeId, who.userId ?? null, who.employeeId ?? null, extra.endDate ?? null],
    );
  }
  async function grant(input: {
    granteeType: 'user' | 'role';
    granteeId: string;
    targetType: 'UNITS' | 'OWN_UNIT';
    unitIds?: string[];
    areas: string[];
  }) {
    await pool.query(
      `INSERT INTO core_schema.data_scope_grants (id, grantee_type, grantee_id, target_type, unit_ids, areas)
       VALUES ($1, $2, $3, $4, $5::uuid[], $6::text[])`,
      [id(), input.granteeType, input.granteeId, input.targetType, input.unitIds ?? [], input.areas],
    );
  }

  beforeAll(async () => {
    const url = new URL(process.env.DATA_SCOPE_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    // Chạy lại migration mới không được lỗi.
    await pool.query(await readFile(resolve(root, 'tenant/core/0051-data-scope-grants.sql'), 'utf8'));

    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, 'main', 'Chính', true)`, [ids.tree]);
    await node(ids.company, null, 'unit', 'CTY');
    await node(ids.south, ids.company, 'unit', 'VPMN');
    await node(ids.southLab, ids.south, 'unit', 'VPMN-TN');
    await node(ids.north, ids.company, 'unit', 'VPMB');
    await node(ids.removed, ids.south, 'unit', 'VPMN-CU');
    await node(ids.posSouth, ids.south, 'position', 'P-VPMN');
    await node(ids.posLab, ids.southLab, 'position', 'P-TN');
    await node(ids.posNorth, ids.north, 'position', 'P-VPMB');
    await node(ids.posRemoved, ids.removed, 'position', 'P-CU');
    await pool.query(`UPDATE core_schema.organization_nodes SET deleted_at = now() WHERE id = $1`, [ids.removed]);

    for (const [key, name] of [
      ['y', 'Nguyễn Minh Ý'],
      ['vuong', 'Trần Quốc Vương'],
      ['labStaff', 'Nhân viên thí nghiệm'],
      ['northStaff', 'Nhân viên miền Bắc'],
      ['formerLab', 'Người đã chuyển đi'],
    ] as const)
      await user(ids[key], name);
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1, $2, NULL, 'Chưa có tài khoản')`, [
      ids.noAccountEmployee,
      tenantId,
    ]);
    await assign(ids.posSouth, { userId: ids.y });
    await assign(ids.posLab, { userId: ids.vuong });
    await assign(ids.posLab, { userId: ids.labStaff });
    await assign(ids.posLab, { employeeId: ids.noAccountEmployee });
    await assign(ids.posLab, { userId: ids.formerLab }, { endDate: '2020-01-01' });
    await assign(ids.posNorth, { userId: ids.northStaff });
    await assign(ids.posRemoved, { userId: ids.northStaff });

    await pool.query(`INSERT INTO core_schema.roles (id, key, name) VALUES ($1, $2, 'Trưởng văn phòng')`, [
      ids.roleBranchHead,
      `custom-${ids.roleBranchHead}`,
    ]);
    await pool.query(`INSERT INTO core_schema.user_roles (user_id, role_id) VALUES ($1, $2)`, [ids.northStaff, ids.roleBranchHead]);

    await grant({ granteeType: 'user', granteeId: ids.y, targetType: 'UNITS', unitIds: [ids.south], areas: ['hrm.request', 'workspace.project'] });
    await grant({ granteeType: 'role', granteeId: ids.roleBranchHead, targetType: 'OWN_UNIT', areas: ['hrm.attendance'] });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  it('cấp theo đơn vị chọn sẵn: gồm đơn vị con, bỏ đơn vị đã xoá', async () => {
    const units = await resolveScopeUnitIds(pool, ids.y, 'hrm.request');
    expect(new Set(units)).toEqual(new Set([ids.south, ids.southLab]));
  });

  it('nhân sự trong nhánh gồm người chưa có tài khoản, bỏ phân công đã hết hạn và người ở nhánh khác', async () => {
    const scope = await resolveDataScope(pool, ids.y, 'hrm.request');
    expect(scope).not.toBeNull();
    expect(new Set(scope?.employeeIds)).toEqual(new Set([ids.y, ids.vuong, ids.labStaff, ids.noAccountEmployee]));
    expect(new Set(scope?.userIds)).toEqual(new Set([ids.y, ids.vuong, ids.labStaff]));
    expect(scope?.employeeIds).not.toContain(ids.northStaff);
    expect(scope?.employeeIds).not.toContain(ids.formerLab);
  });

  it('chỉ áp cho đúng loại dữ liệu được cấp; không có phạm vi thì trả null', async () => {
    expect(await resolveScopeUnitIds(pool, ids.y, 'hrm.attendance')).toBeNull();
    expect(await resolveScopeUnitIds(pool, ids.labStaff, 'hrm.request')).toBeNull();
    expect(await resolveScopeUnitIds(pool, ids.y, 'workspace.project')).not.toBeNull();
  });

  it('cấp cho vai trò với "đơn vị của chính người đó": lấy đơn vị theo chức danh đang giữ, bỏ đơn vị đã xoá', async () => {
    const scope = await resolveDataScope(pool, ids.northStaff, 'hrm.attendance');
    expect(scope?.unitIds).toEqual([ids.north]);
    expect(scope?.employeeIds).toEqual([ids.northStaff]);
  });

  it('nhánh rỗng và danh sách đơn vị rỗng', async () => {
    expect(await membersOfUnits(pool, [])).toEqual({ employeeIds: [], userIds: [] });
    expect(await membersOfUnits(pool, [ids.company])).toEqual({ employeeIds: [], userIds: [] });
  });

  it('bộ đệm: dùng chung một lần tính trong thời hạn, tính lại sau khi hết hạn', async () => {
    let now = 1_000;
    const resolver = new DataScopeResolver(10_000, () => now);
    const first = await resolver.resolve(tenantId, pool, ids.y, 'hrm.request');
    await pool.query(`DELETE FROM core_schema.data_scope_grants WHERE grantee_id = $1`, [ids.y]);
    expect(await resolver.resolve(tenantId, pool, ids.y, 'hrm.request')).toEqual(first);
    now += 10_001;
    expect(await resolver.resolve(tenantId, pool, ids.y, 'hrm.request')).toBeNull();
  });
});
