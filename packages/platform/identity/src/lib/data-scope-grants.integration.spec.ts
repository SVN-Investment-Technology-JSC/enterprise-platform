import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement';
import { DataScopeGrantService } from './data-scope-grants.js';
import { TenantAuthorizationService } from './tenant-authorization.js';

// Opt-in: tạo và xoá DB tên ngẫu nhiên data_scope_grants_test_*.
const integration = process.env.RBAC_TEST_ADMIN_URL ? describe : describe.skip;

integration('cấu hình phạm vi xem theo nhánh (Postgres thật)', () => {
  const name = `data_scope_grants_test_${randomUUID().replace(/-/g, '')}`;
  let server: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let service: DataScopeGrantService;
  const tenantId = randomUUID();
  const ids = {
    admin: randomUUID(),
    scopeManager: randomUUID(),
    plain: randomUUID(),
    y: randomUUID(),
    tree: randomUUID(),
    company: randomUUID(),
    south: randomUUID(),
    southLab: randomUUID(),
    removed: randomUUID(),
    posLab: randomUUID(),
    role: randomUUID(),
  };

  const statusOf = async (promise: Promise<unknown>) =>
    promise.then(
      () => 200,
      (error: { getStatus?: () => number }) => error.getStatus?.() ?? 500,
    );

  beforeAll(async () => {
    const url = new URL(process.env.RBAC_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    server = createPostgresPool(url.toString());
    await server.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    pool = createPostgresPool(url.toString(), { max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));

    for (const [key, full] of [
      ['admin', 'Quản trị'],
      ['scopeManager', 'Người cấu hình phạm vi'],
      ['plain', 'Nhân viên thường'],
      ['y', 'Nguyễn Minh Ý'],
    ] as const) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, system_role, status, is_active)
         VALUES ($1, $2, $3, $2, 'x', 'tenant-user', 'active', true)`,
        [ids[key], `${key}@test.local`, full],
      );
      await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1, $2, $1, $3)`, [
        ids[key],
        tenantId,
        full,
      ]);
    }
    await pool.query(
      `INSERT INTO core_schema.user_roles (user_id, role_id) SELECT $1, id FROM core_schema.roles WHERE key = 'tenant-admin'`,
      [ids.admin],
    );
    await pool.query(`INSERT INTO core_schema.user_permission_grants (user_id, action_key) VALUES ($1, 'core.data_scope.manage')`, [
      ids.scopeManager,
    ]);
    await pool.query(`INSERT INTO core_schema.roles (id, key, name) VALUES ($1, $2, 'Trưởng văn phòng')`, [ids.role, `custom-${ids.role}`]);

    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, 'main', 'Chính', true)`, [ids.tree]);
    const node = (id: string, parent: string | null, category: string, code: string) =>
      pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, $4, $5, $5)`,
        [id, ids.tree, parent, category, code],
      );
    await node(ids.company, null, 'unit', 'Công ty');
    await node(ids.south, ids.company, 'unit', 'VPĐD miền Nam');
    await node(ids.southLab, ids.south, 'unit', 'Đội thí nghiệm');
    await node(ids.removed, ids.company, 'unit', 'Đơn vị đã xoá');
    await node(ids.posLab, ids.southLab, 'position', 'Kỹ sư');
    await pool.query(`UPDATE core_schema.organization_nodes SET deleted_at = now() WHERE id = $1`, [ids.removed]);
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status) VALUES ($1, $2, $3, true, 'active')`,
      [randomUUID(), ids.posLab, ids.y],
    );

    const authorization = new TenantAuthorizationService(async (_tenant, operation) => operation(pool));
    service = new DataScopeGrantService(authorization, async (_tenant, operation) => operation(pool));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (server) {
      await server.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await server.end();
    }
  });

  const southForY = { granteeType: 'user', granteeId: ids.y, targetType: 'UNITS', unitIds: [ids.south], areas: ['hrm.request'] };

  it('quản trị tạo phạm vi: trả tên người và đơn vị, ghi nhật ký, tăng revision quyền', async () => {
    const revision = async () =>
      (await pool.query<{ revision: string }>('SELECT revision::text FROM core_schema.authorization_state')).rows[0].revision;
    const before = await revision();
    const grant = await service.save(tenantId, ids.admin, { ...southForY, note: '  Theo yêu cầu A.Thành  ' });
    expect(grant).toMatchObject({
      granteeType: 'user',
      granteeId: ids.y,
      granteeName: 'Nguyễn Minh Ý',
      targetType: 'UNITS',
      unitIds: [ids.south],
      unitNames: ['VPĐD miền Nam'],
      areas: ['hrm.request'],
      note: 'Theo yêu cầu A.Thành',
      createdBy: ids.admin,
    });
    expect(await revision()).not.toBe(before);
    const audit = await pool.query(
      `SELECT operation, subject_id::text FROM core_schema.authorization_audit WHERE operation = 'data_scope.save'`,
    );
    expect(audit.rows).toEqual([{ operation: 'data_scope.save', subject_id: ids.y }]);
    expect(await service.list(tenantId, { granteeType: 'user', granteeId: ids.y })).toHaveLength(1);
    expect(await service.list(tenantId, { granteeType: 'role' })).toHaveLength(0);
  });

  it('người được cấp core.data_scope.manage làm được; người thường bị chặn', async () => {
    const created = await service.save(tenantId, ids.scopeManager, {
      granteeType: 'role',
      granteeId: ids.role,
      targetType: 'OWN_UNIT',
      unitIds: [ids.south],
      areas: ['hrm.attendance', 'hrm.request'],
    });
    // Đơn vị của chính người đó: bỏ danh sách đơn vị gửi kèm; loại dữ liệu xếp theo danh mục.
    expect(created).toMatchObject({ granteeName: 'Trưởng văn phòng', unitIds: [], areas: ['hrm.request', 'hrm.attendance'] });
    expect(await statusOf(service.save(tenantId, ids.plain, southForY))).toBe(403);
    expect(await statusOf(service.remove(tenantId, ids.plain, created.id))).toBe(403);
  });

  it('từ chối dữ liệu sai: loại dữ liệu lạ, thiếu đơn vị, đơn vị đã xoá, người không tồn tại', async () => {
    expect(await statusOf(service.save(tenantId, ids.admin, { ...southForY, areas: ['hrm.payroll'] }))).toBe(400);
    expect(await statusOf(service.save(tenantId, ids.admin, { ...southForY, unitIds: [] }))).toBe(400);
    expect(await statusOf(service.save(tenantId, ids.admin, { ...southForY, unitIds: [ids.removed] }))).toBe(400);
    expect(await statusOf(service.save(tenantId, ids.admin, { ...southForY, unitIds: [ids.posLab] }))).toBe(400);
    expect(await statusOf(service.save(tenantId, ids.admin, { ...southForY, granteeId: randomUUID() }))).toBe(400);
  });

  it('sửa và xoá đều ghi nhật ký; xoá rồi thì không còn', async () => {
    const [grant] = await service.list(tenantId, { granteeType: 'user', granteeId: ids.y });
    const updated = await service.save(tenantId, ids.admin, { ...southForY, areas: ['hrm.request', 'workspace.project'] }, grant.id);
    expect(updated.areas).toEqual(['hrm.request', 'workspace.project']);
    expect(updated.updatedBy).toBe(ids.admin);
    await service.remove(tenantId, ids.admin, grant.id);
    expect(await service.list(tenantId, { granteeId: ids.y })).toHaveLength(0);
    expect(await statusOf(service.remove(tenantId, ids.admin, grant.id))).toBe(404);
    const ops = await pool.query<{ operation: string }>(
      `SELECT operation FROM core_schema.authorization_audit WHERE subject_id = $1 ORDER BY created_at`,
      [ids.y],
    );
    expect(ops.rows.map((r) => r.operation)).toEqual(['data_scope.save', 'data_scope.save', 'data_scope.delete']);
  });

  it('xem trước nhánh và phạm vi của chính người gọi', async () => {
    expect(await service.preview(tenantId, [ids.south])).toEqual({ unitCount: 2, memberCount: 1 });
    await service.save(tenantId, ids.admin, southForY);
    const mine = await service.mine(tenantId, ids.y);
    expect(mine.areas).toHaveLength(1);
    expect(mine.areas[0].area).toBe('hrm.request');
    expect(mine.areas[0].units.map((u) => u.name).sort()).toEqual(['VPĐD miền Nam', 'Đội thí nghiệm']);
    expect((await service.mine(tenantId, ids.plain)).areas).toEqual([]);
  });

  it('danh mục khu vực theo phân hệ (lọc theo ứng dụng đang bật) và khu vực mới lưu được', async () => {
    const options = await service.options(tenantId, ['hrm', 'procedure-engine']);
    expect(options.areaGroups.map((g) => [g.module, g.enabled])).toEqual([
      ['hrm', true],
      ['procedure-engine', true],
      ['workspace', false],
      ['crm', false],
    ]);
    expect(options.areaGroups[0].areas.map((a) => a.key)).toEqual(
      expect.arrayContaining(['hrm.employee', 'hrm.contract', 'hrm.decision', 'hrm.request', 'hrm.attendance']),
    );
    const grant = await service.save(tenantId, ids.admin, { ...southForY, areas: ['procedure.instance', 'hrm.contract'] });
    expect(grant.areas).toEqual(['hrm.employee', 'hrm.contract', 'procedure.instance']);
    const mine = await service.mine(tenantId, ids.y);
    // Phạm vi "Đơn từ" của bước trước vẫn còn: mọi khu vực xếp theo thứ tự danh mục.
    expect(mine.areas.map((a) => a.area)).toEqual(['hrm.employee', 'hrm.contract', 'hrm.request', 'procedure.instance']);
    const scope = await service.resolveFor(tenantId, ids.y, 'procedure.instance');
    expect(scope?.userIds).toEqual([ids.y]);
    expect(await statusOf(service.resolveFor(tenantId, ids.y, 'hrm.payroll'))).toBe(400);
    await service.remove(tenantId, ids.admin, grant.id);
  });
});
