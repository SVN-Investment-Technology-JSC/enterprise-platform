import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement';
import { ReportService } from './report.service';

jest.mock('@enterprise-platform/platform-identity', () => ({ TenantCoreAccess: class {}, PlatformIdentityModule: class {} }));

const integration = process.env.REPORT_TEST_ADMIN_URL ? describe : describe.skip;

integration('Báo cáo tuỳ biến: lưu, chia sẻ, quyền (Postgres thật)', () => {
  const databaseName = `report_test_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  let admin: Pool;
  let pool: Pool;
  let service: ReportService;
  const ids = {
    tree: randomUUID(),
    company: randomUUID(),
    south: randomUUID(),
    lab: randomUUID(),
    north: randomUUID(),
    posLab: randomUUID(),
    posNorth: randomUUID(),
    owner: randomUUID(),
    labStaff: randomUUID(),
    northStaff: randomUUID(),
    roleUser: randomUUID(),
    manager: randomUUID(),
    role: randomUUID(),
  };
  const who = (userId: string, permissions: string[]): TenantUserPrincipal =>
    ({ kind: 'tenant-user', tenantId, userId, roles: ['tenant-user'], permissions }) as unknown as TenantUserPrincipal;
  const VIEW = ['report.access'];
  const CREATE = ['report.access', 'report.create', 'report.share'];
  const body = {
    name: 'Vắng mặt miền Nam',
    category: 'requests',
    body: { period: 'today', blocks: [{ id: 'b1', title: 'Danh sách', kind: 'table', source: 'hrm.whereabouts', query: { columns: ['employee_name'] } }] },
  };

  beforeAll(async () => {
    const url = new URL(process.env.REPORT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const m of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, m.path), 'utf8'));
    await pool.query(await readFile(resolve(root, 'tenant/core/0052-reports.sql'), 'utf8'));

    for (const key of ['owner', 'labStaff', 'northStaff', 'roleUser', 'manager'] as const)
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash) VALUES ($1, $2, $2, $2, 'x')`, [
        ids[key],
        `${key}@t.test`,
      ]);
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, 'main', 'Chính', true)`, [ids.tree]);
    for (const [id, parent, category, code] of [
      [ids.company, null, 'unit', 'Công ty'],
      [ids.south, ids.company, 'unit', 'VPĐD miền Nam'],
      [ids.lab, ids.south, 'unit', 'Đội thí nghiệm'],
      [ids.north, ids.company, 'unit', 'VP miền Bắc'],
      [ids.posLab, ids.lab, 'position', 'Kỹ sư'],
      [ids.posNorth, ids.north, 'position', 'Nhân viên MB'],
    ] as const)
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, $4, $5, $5)`,
        [id, ids.tree, parent, category, code],
      );
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status)
       VALUES (gen_random_uuid(), $1, $2, true, 'active'), (gen_random_uuid(), $3, $4, true, 'active')`,
      [ids.posLab, ids.labStaff, ids.posNorth, ids.northStaff],
    );
    await pool.query(`INSERT INTO core_schema.roles (id, key, name) VALUES ($1, $2, 'Ban giám đốc')`, [ids.role, `custom-${ids.role}`]);
    await pool.query(`INSERT INTO core_schema.user_roles (user_id, role_id) VALUES ($1, $2)`, [ids.roleUser, ids.role]);
    service = new ReportService({ pool: async () => pool });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  let reportId = '';

  it('không có report.access thì không vào được; mẫu hệ thống ai vào cũng thấy', async () => {
    await expect(service.list(who(ids.labStaff, []))).rejects.toMatchObject({ status: 403 });
    const list = await service.list(who(ids.labStaff, VIEW));
    expect(list.filter((r) => r.isTemplate).map((r) => r.id)).toContain('tpl-vang-mat-cong-tac');
    expect(list.every((r) => r.isTemplate)).toBe(true);
  });

  it('tạo cần report.create; người khác chưa được chia sẻ thì không thấy', async () => {
    await expect(service.create(who(ids.owner, VIEW), body)).rejects.toMatchObject({ status: 403 });
    const created = await service.create(who(ids.owner, CREATE), body);
    reportId = created.id;
    expect(created).toMatchObject({ mine: true, canEdit: true, canShare: true, canDelete: true, blockKinds: ['table'] });
    expect((await service.list(who(ids.labStaff, VIEW))).some((r) => r.id === reportId)).toBe(false);
    await expect(service.detail(who(ids.labStaff, VIEW), reportId)).rejects.toMatchObject({ status: 404 });
  });

  it('chia sẻ cho đơn vị (gồm đơn vị con) và vai trò: đúng người thấy; người miền Bắc không thấy', async () => {
    const shares = await service.setShares(who(ids.owner, CREATE), reportId, {
      shares: [
        { targetType: 'unit', targetId: ids.south, includeChildren: true },
        { targetType: 'role', targetId: ids.role, canEdit: true },
      ],
    });
    expect(shares.map((s) => s.targetName).sort()).toEqual(['Ban giám đốc', 'VPĐD miền Nam']);
    const lab = await service.detail(who(ids.labStaff, VIEW), reportId);
    expect(lab).toMatchObject({ canEdit: false, canShare: false, canDelete: false, shares: [] });
    await expect(service.detail(who(ids.northStaff, VIEW), reportId)).rejects.toMatchObject({ status: 404 });
    // Không gồm đơn vị con: người ở Đội thí nghiệm hết thấy.
    await service.setShares(who(ids.owner, CREATE), reportId, { shares: [{ targetType: 'unit', targetId: ids.south, includeChildren: false }, { targetType: 'role', targetId: ids.role, canEdit: true }] });
    await expect(service.detail(who(ids.labStaff, VIEW), reportId)).rejects.toMatchObject({ status: 404 });
  });

  it('được chia sẻ quyền sửa: sửa được nếu có report.create, không xoá, không chia sẻ lại', async () => {
    expect((await service.detail(who(ids.roleUser, VIEW), reportId)).canEdit).toBe(false);
    const editor = who(ids.roleUser, ['report.access', 'report.create', 'report.share']);
    const updated = await service.update(editor, reportId, { ...body, name: 'Vắng mặt miền Nam (sửa)' });
    expect(updated.name).toBe('Vắng mặt miền Nam (sửa)');
    await expect(service.remove(editor, reportId)).rejects.toMatchObject({ status: 403 });
    await expect(service.setShares(editor, reportId, { shares: [] })).rejects.toMatchObject({ status: 403 });
  });

  it('mẫu hệ thống không sửa được; ghim được; report.manage thấy và xoá mọi báo cáo', async () => {
    await expect(service.update(who(ids.owner, CREATE), 'tpl-vang-mat-cong-tac', body)).rejects.toMatchObject({ status: 403 });
    await service.pin(who(ids.owner, CREATE), 'tpl-vang-mat-cong-tac', true);
    expect((await service.list(who(ids.owner, CREATE))).find((r) => r.id === 'tpl-vang-mat-cong-tac')?.pinned).toBe(true);
    const manager = who(ids.manager, ['report.access', 'report.manage']);
    expect((await service.list(manager)).some((r) => r.id === reportId)).toBe(true);
    await service.remove(manager, reportId);
    expect((await service.list(who(ids.owner, CREATE))).some((r) => r.id === reportId)).toBe(false);
  });

  it('dữ liệu sai bị từ chối', async () => {
    await expect(service.create(who(ids.owner, CREATE), { ...body, name: ' ' })).rejects.toMatchObject({ status: 400 });
    await expect(service.create(who(ids.owner, CREATE), { ...body, category: 'xyz' })).rejects.toMatchObject({ status: 400 });
    await expect(service.create(who(ids.owner, CREATE), { ...body, body: { period: 'today', blocks: [] } })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('danh mục cho bộ lọc: đơn vị kèm đường dẫn, người kèm đơn vị', async () => {
    const options = await service.options(who(ids.labStaff, VIEW));
    expect(options.units.find((u) => u.id === ids.lab)?.path).toBe('Công ty › VPĐD miền Nam › Đội thí nghiệm');
    expect(options.people.find((p) => p.userId === ids.labStaff)?.unitId).toBe(ids.lab);
  });
});
