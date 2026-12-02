import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { assignedKindsWithoutPermission, assignedRequestIds, HrmApprovalPolicyService } from './hrm-approval-policy';
import { pendingDirectApproverNames } from './hrm-direct-approver-names';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
  const between = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...between('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...between('  hrm: [', '  inventory: ['),
  ];
}

/**
 * QLTT (quản lý trực tiếp tạm thời) trong danh sách "Chờ tôi duyệt", năng lực "được giao duyệt" và kiểm quyền duyệt:
 * QLTT thấy và duyệt đơn có ngày trong khoảng điều động; quản lý cũ chỉ XEM; người có quyền duyệt toàn tenant không đổi gì.
 */
integration('Phạm vi duyệt đơn với quản lý trực tiếp tạm thời (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let tenantId: string;
  let staff: { employeeId: string; userId: string };
  let lead: { employeeId: string; userId: string };
  let pm: { employeeId: string; userId: string };
  let hr: { employeeId: string; userId: string };
  let inside: string;
  let outside: string;

  /** Cổng phạm vi cấp dưới của Core giả: chỉ quản lý cũ (lead) có `staff` là cấp dưới theo "Báo cáo cho". */
  const service = () =>
    new HrmApprovalPolicyService({
      subordinateUserIds: async (_tenant: string, actor: string) => new Set(actor === lead.userId ? [staff.userId] : []),
    } as never);
  const principalOf = (userId: string, permissions: string[]) => ({ userId, permissions });
  const ctxOf = (userId: string, permissions: string[]) => ({
    pool: pool as never,
    tenantId,
    principal: principalOf(userId, permissions),
  });

  const person = async (name: string, positionId: string) => {
    const userId = randomUUID();
    const employeeId = randomUUID();
    await pool.query(`INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$3,$4,'x')`, [
      userId,
      `u-${userId.slice(0, 8)}`,
      name,
      `${userId}@t.local`,
    ]);
    await pool.query(`INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,$4,$5)`, [
      employeeId,
      tenantId,
      userId,
      name,
      `${userId}@t.local`,
    ]);
    await pool.query(`INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,$3,'2020-01-01')`, [
      employeeId,
      tenantId,
      'NV' + userId.slice(0, 6),
    ]);
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id,node_id,user_id,is_primary,status) VALUES (gen_random_uuid(),$1,$2,true,'active')`,
      [positionId, userId],
    );
    return { employeeId, userId };
  };

  const insertLeave = async (day: string) => {
    const leaveType = (
      await pool.query(`INSERT INTO hrm_schema.leave_types (tenant_id, code, name) VALUES ($1, $2, 'Phép năm') RETURNING id`, [
        tenantId,
        `PN-${randomUUID().slice(0, 6)}`,
      ])
    ).rows[0].id as string;
    return (
      await pool.query(
        `INSERT INTO hrm_schema.leave_requests (tenant_id, employee_id, leave_type_id, from_date, to_date, duration, status, reason)
         VALUES ($1, $2, $3, $4, $4, 1, 'PENDING', 'Nghỉ') RETURNING id`,
        [tenantId, staff.employeeId, leaveType, day],
      )
    ).rows[0].id as string;
  };

  const listedFor = async (userId: string, permissions: string[]): Promise<string[]> => {
    const scope = await service().listFilter(ctxOf(userId, permissions), 'leave', 'lr', 2);
    const res = await pool.query(
      `SELECT lr.id FROM hrm_schema.leave_requests lr WHERE lr.tenant_id = $1 AND lr.status = 'PENDING' AND ${scope.sql}`,
      [tenantId, ...scope.params],
    );
    return res.rows.map((row) => row.id as string);
  };
  const canDecide = async (userId: string, permissions: string[], requestId: string): Promise<boolean> => {
    try {
      await service().assertCanDecide(ctxOf(userId, permissions), requestId, 'leave', 'approve');
      return true;
    } catch {
      return false;
    }
  };

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);

    tenantId = randomUUID();
    const tree = randomUUID();
    const unit = randomUUID();
    const [posStaff, posLead, posPm, posHr] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, $2, 'Chính', false)`, [
      tree,
      `t-${tree.slice(0, 8)}`,
    ]);
    await pool.query(`INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name) VALUES ($1, $2, 'unit', $3, 'Kỹ thuật')`, [
      unit,
      tree,
      `u-${unit.slice(0, 8)}`,
    ]);
    for (const [id, name] of [
      [posLead, 'Trưởng phòng'],
      [posStaff, 'Nhân viên'],
      [posPm, 'Chủ nhiệm dự án'],
      [posHr, 'HCNS'],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, 'position', $4, $5)`,
        [id, tree, unit, `p-${id.slice(0, 8)}`, name],
      );
    await pool.query(`UPDATE core_schema.organization_nodes SET reports_to_position_id = $1 WHERE id = $2`, [posLead, posStaff]);
    staff = await person('Nhân viên A', posStaff);
    lead = await person('Trưởng phòng B', posLead);
    pm = await person('Chủ nhiệm C', posPm);
    hr = await person('HCNS D', posHr);
    // Lệnh điều động hiệu lực 05/12 → 20/12: Chủ nhiệm C là QLTT của Nhân viên A (bản ghi Core như lệnh đã hoàn thành).
    await pool.query(
      `INSERT INTO core_schema.acting_managers (user_id, manager_user_id, from_date, to_date, source_type, source_id, status)
       VALUES ($1, $2, '2026-12-05', '2026-12-20', 'hrm_secondment', $3, 'active')`,
      [staff.userId, pm.userId, randomUUID()],
    );
    inside = await insertLeave('2026-12-12');
    outside = await insertLeave('2026-12-02');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  const QLTT_PERMISSIONS = ['hrm.read'];
  const MANAGER_PERMISSIONS = ['hrm.read', 'hrm.request.approve'];
  const APPROVE_ALL_PERMISSIONS = ['hrm.read', 'hrm.request.approve.all'];

  it('QLTT (chưa có quyền duyệt HRM) được giao đúng đơn có ngày trong khoảng điều động, không có đơn ngoài khoảng', async () => {
    const ids = await assignedRequestIds(pool as never, tenantId, 'leave', pm.userId);
    expect(ids).toContain(inside);
    expect(ids).not.toContain(outside);
    // Năng lực "được giao duyệt": có loại nghỉ phép; tính từ cơ sở dữ liệu, không cần hỏi Procedure.
    const kinds = await assignedKindsWithoutPermission(pool as never, tenantId, principalOf(pm.userId, QLTT_PERMISSIONS), { procedure: false });
    expect(kinds).toContain('leave');
  });

  it('danh sách "Chờ tôi duyệt" của QLTT chỉ gồm đơn trong khoảng, và QLTT duyệt được đơn đó', async () => {
    expect(await listedFor(pm.userId, QLTT_PERMISSIONS)).toEqual([inside]);
    expect(await canDecide(pm.userId, QLTT_PERMISSIONS, inside)).toBe(true);
    expect(await canDecide(pm.userId, QLTT_PERMISSIONS, outside)).toBe(false);
  });

  it('quản lý cũ (có quyền duyệt trong phạm vi): vẫn XEM mọi đơn của cấp dưới nhưng chỉ duyệt được đơn ngoài khoảng điều động', async () => {
    const listed = await listedFor(lead.userId, MANAGER_PERMISSIONS);
    expect(new Set(listed)).toEqual(new Set([inside, outside]));
    expect(await canDecide(lead.userId, MANAGER_PERMISSIONS, inside)).toBe(false);
    expect(await canDecide(lead.userId, MANAGER_PERMISSIONS, outside)).toBe(true);
    // Không còn là người được giao đơn trong khoảng.
    expect(await assignedRequestIds(pool as never, tenantId, 'leave', lead.userId)).toEqual([outside]);
  });

  it('đếm cho Bàn làm việc (decidableOnly): quản lý cũ chỉ đếm đơn ngoài khoảng, QLTT đếm đơn trong khoảng, HCNS đếm cả hai', async () => {
    const countedFor = async (userId: string, permissions: string[]): Promise<string[]> => {
      const scope = await service().listFilter(ctxOf(userId, permissions), 'leave', 'lr', 2, { decidableOnly: true });
      const res = await pool.query(
        `SELECT lr.id FROM hrm_schema.leave_requests lr WHERE lr.tenant_id = $1 AND lr.status = 'PENDING' AND ${scope.sql}`,
        [tenantId, ...scope.params],
      );
      return res.rows.map((row) => row.id as string);
    };
    expect(await countedFor(lead.userId, MANAGER_PERMISSIONS)).toEqual([outside]);
    expect(await countedFor(pm.userId, QLTT_PERMISSIONS)).toEqual([inside]);
    expect(new Set(await countedFor(hr.userId, APPROVE_ALL_PERMISSIONS))).toEqual(new Set([inside, outside]));
  });

  it('người có quyền duyệt TOÀN TENANT (HCNS): thấy và duyệt mọi đơn, trong và ngoài khoảng điều động, như mọi đơn khác', async () => {
    expect(new Set(await listedFor(hr.userId, APPROVE_ALL_PERMISSIONS))).toEqual(new Set([inside, outside]));
    expect(await canDecide(hr.userId, APPROVE_ALL_PERMISSIONS, inside)).toBe(true);
    expect(await canDecide(hr.userId, APPROVE_ALL_PERMISSIONS, outside)).toBe(true);
  });

  it('người duyệt dự kiến: đơn trong khoảng ghi QLTT (giao diện ẩn nút duyệt của quản lý cũ), đơn ngoài khoảng không có QLTT', async () => {
    const entries = await pendingDirectApproverNames(pool as never, tenantId, 'leave');
    const of = (id: string) => entries.find((entry) => entry.requestId === id);
    expect(of(inside)?.actingManagerUserId).toBe(pm.userId);
    expect(of(inside)?.names).toEqual(['Chủ nhiệm C']);
    expect(of(outside)?.actingManagerUserId).toBeUndefined();
    expect(of(outside)?.names).toEqual(['Trưởng phòng B']);
  });

  it('hết hạn điều động: QLTT không còn được giao đơn nào (ngày đơn sau khoảng hiệu lực)', async () => {
    const late = await insertLeave('2026-12-25');
    expect(await assignedRequestIds(pool as never, tenantId, 'leave', pm.userId)).not.toContain(late);
    expect(await assignedRequestIds(pool as never, tenantId, 'leave', lead.userId)).toContain(late);
  });
});
