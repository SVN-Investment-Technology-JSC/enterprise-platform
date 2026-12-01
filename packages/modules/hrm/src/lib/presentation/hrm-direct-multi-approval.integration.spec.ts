import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import { HrmApprovalRouteController } from './hrm-approval-route.controller';
import { HrmApprovalPolicyService } from '../infrastructure/hrm-approval-policy';
import { directApprovalSummaries, recordDirectApprovalFor } from '../infrastructure/hrm-direct-approval';
import { fakeOrgScope } from '../infrastructure/hrm-test-support';

jest.mock('../infrastructure/hrm-context.service.js', () => ({
  HrmContextService: class {},
}));

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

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
    ...pathsBetween('  hrm: [', '  inventory: ['),
  ];
}

/**
 * Duyệt trực tiếp có 2 người duyệt (chức danh chỉ định + chức danh dự phòng), chế độ "tất cả phải duyệt" trên PostgreSQL
 * thật: ghi lượt duyệt từng suất, đơn chỉ đủ khi cả hai đã duyệt, bấm lại không tính trùng, hai người bấm cùng lúc không
 * ai bị mất lượt, sửa đơn làm lượt duyệt cũ hết hiệu lực, chế độ mặc định ANY giữ nguyên hành vi cũ.
 *
 * Sơ đồ như hrm-direct-approver-source: Giám đốc (D) > Trưởng phòng (M) > Nhân viên (A); Trưởng phòng HC (H), Chức danh khác (X).
 */
integration('Duyệt trực tiếp nhiều người: một người là đủ / tất cả phải duyệt (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const req = { headers: {} } as Request;
  let pool: ReturnType<typeof createPostgresPool>;
  let admin: ReturnType<typeof createPostgresPool>;

  const user = { d: randomUUID(), m: randomUUID(), a: randomUUID(), h: randomUUID(), x: randomUUID() };
  const emp = { d: randomUUID(), m: randomUUID(), a: randomUUID(), h: randomUUID(), x: randomUUID() };
  const pos = { d: randomUUID(), m: randomUUID(), a: randomUUID(), h: randomUUID(), x: randomUUID() };
  const leaveTypes: Record<string, string> = {};
  let mk: () => Promise<string>;
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const route = () =>
    new HrmApprovalRouteController({
      getContext: async () => ({ pool, tenantId, principal: { userId: user.m, permissions: ['hrm.manage'] } }),
      procedureAvailable: async () => false,
    } as any);
  const setRoute = (body: Record<string, unknown>) => route().putConfig(req, body);
  const policy = new HrmApprovalPolicyService(fakeOrgScope([]));
  const who = (userId: string, permissions: string[] = []) => ({ pool, tenantId, principal: { userId, permissions } });
  /** Đúng thứ tự ở controller: kiểm phạm vi rồi ghi lượt duyệt. */
  const approve = async (userId: string, requestId: string, permissions: string[] = []) => {
    await policy.assertCanDecide(who(userId, permissions), requestId, 'leave', 'approve');
    return recordDirectApprovalFor(policy, who(userId, permissions), requestId, 'leave');
  };
  const statusOf = async (requestId: string) =>
    (await directApprovalSummaries(pool, tenantId, 'leave', user.h)).find((item) => item.requestId === requestId);

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname))
      throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));

    for (const key of ['d', 'm', 'a', 'h', 'x'] as const) {
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test')`, [
        user[key],
        `Người ${key.toUpperCase()}`,
        `${key}@example.test`,
      ]);
      await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,$4)`, [
        emp[key],
        tenantId,
        user[key],
        `Người ${key.toUpperCase()}`,
      ]);
      await pool.query(
        `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,$3,'2026-01-01')`,
        [emp[key], tenantId, `NV_${key.toUpperCase()}`],
      );
    }
    const tree = randomUUID();
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1,'main','Sơ đồ chính',true)`, [tree]);
    const nodes: [string, string, string, string | null][] = [
      [pos.d, 'GD', 'Giám đốc khối', null],
      [pos.m, 'TP', 'Trưởng phòng', pos.d],
      [pos.a, 'NV', 'Nhân viên', pos.m],
      [pos.h, 'HC', 'Trưởng phòng HC', null],
      [pos.x, 'KH', 'Chức danh khác', null],
    ];
    for (const [id, code, name, reportsTo] of nodes)
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name, reports_to_position_id) VALUES ($1,$2,'position',$3,$4,$5)`,
        [id, tree, code, name, reportsTo],
      );
    for (const key of ['d', 'm', 'a', 'h', 'x'] as const)
      await pool.query(
        `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status, start_date) VALUES ($1,$2,$3,true,'active','2026-01-01')`,
        [randomUUID(), pos[key], user[key]],
      );
    for (const code of ['AL', 'SP'])
      leaveTypes[code] = (
        await pool.query(
          `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance) VALUES ($1,$2,$2,'DAYS',true,false) RETURNING id`,
          [tenantId, code],
        )
      ).rows[0].id as string;
    const mkLeave = async (code: string) =>
      (
        await pool.query(
          `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status)
           VALUES ($1,$2,$3,'2026-10-05','2026-10-05',1,'Việc riêng','PENDING') RETURNING id`,
          [tenantId, emp.a, leaveTypes[code]],
        )
      ).rows[0].id as string;
    mk = () => mkLeave('AL');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(() => q(`DELETE FROM hrm_schema.request_procedure_bindings WHERE tenant_id=$1`, [tenantId]));

  const allMode = () =>
    setRoute({
      requestKind: 'leave',
      mode: 'DIRECT',
      directApprover: 'POSITION',
      approverPositionId: pos.h,
      fallbackPositionId: pos.x,
      directApprovalMode: 'ALL',
    });

  it('lưu và đọc lại cách duyệt; một người duyệt (không có dự phòng) luôn lưu ANY', async () => {
    await allMode();
    const items = (await route().getConfig(req)).data.items;
    expect(items.find((item: any) => item.requestKind === 'leave' && !item.reasonCode)?.directApprovalMode).toBe('ALL');
    await setRoute({ requestKind: 'leave', mode: 'DIRECT', directApprover: 'POSITION', approverPositionId: pos.h, directApprovalMode: 'ALL' });
    const single = (await route().getConfig(req)).data.items.find((item: any) => item.requestKind === 'leave' && !item.reasonCode);
    expect(single?.directApprovalMode).toBe('ANY');
  });

  it('tất cả phải duyệt: người thứ nhất chỉ ghi lượt (1/2), bấm lại bị chặn; người thứ hai đủ thì đơn đi tiếp', async () => {
    await allMode();
    const leave = await mk();
    const first = await approve(user.h, leave);
    expect(first?.data).toMatchObject({ partial: true, approvedCount: 1, requiredCount: 2 });
    expect(first?.data.message).toContain('Chức danh khác');
    const pending = await statusOf(leave);
    expect(pending).toMatchObject({ approvedCount: 1, requiredCount: 2, approvedByMe: true });
    expect(pending?.approvers.map((item) => [item.slotId, item.status])).toEqual([
      ['PRIMARY', 'approved'],
      ['FALLBACK', 'pending'],
    ]);
    await expect(approve(user.h, leave)).rejects.toMatchObject({ response: { code: 'HRM_DIRECT_APPROVAL_RECORDED' } });
    // Người giữ chức danh dự phòng là người duyệt ngang hàng: duyệt được ngay, không chờ số ngày chuyển dự phòng.
    expect(await approve(user.x, leave)).toBeNull();
    // Lần chuyển trạng thái trước lỗi thì gọi lại vẫn cho đi tiếp.
    expect(await approve(user.x, leave)).toBeNull();
    const rows = await q(`SELECT slot FROM hrm_schema.direct_approval_decisions WHERE request_id=$1 ORDER BY slot`, [leave]);
    expect(rows.map((row) => row.slot)).toEqual(['FALLBACK', 'PRIMARY']);
  });

  it('hai người bấm cùng lúc: cả hai lượt được ghi, đúng một người làm đơn đủ', async () => {
    await allMode();
    const leave = await mk();
    const results = await Promise.all([approve(user.h, leave), approve(user.x, leave)]);
    expect(results.filter((item) => item === null)).toHaveLength(1);
    expect(results.filter((item) => item?.data.partial)).toHaveLength(1);
    const rows = await q(`SELECT slot FROM hrm_schema.direct_approval_decisions WHERE request_id=$1`, [leave]);
    expect(rows).toHaveLength(2);
  });

  it('sửa nội dung đơn: lượt duyệt cũ hết hiệu lực, phải duyệt lại', async () => {
    await allMode();
    const leave = await mk();
    await approve(user.h, leave);
    await q(`UPDATE hrm_schema.leave_requests SET reason='Sửa lý do', updated_at=now() + interval '1 second' WHERE id=$1`, [leave]);
    expect((await statusOf(leave))?.approvedCount).toBe(0);
    expect((await approve(user.x, leave))?.data.partial).toBe(true);
  });

  it('người duyệt toàn tenant không giữ suất nào: duyệt thay các suất còn chờ', async () => {
    await allMode();
    const leave = await mk();
    await approve(user.h, leave);
    expect(await approve(user.d, leave, ['hrm.request.approve.all'])).toBeNull();
    const rows = await q(`SELECT slot, override FROM hrm_schema.direct_approval_decisions WHERE request_id=$1 ORDER BY slot`, [leave]);
    expect(rows).toEqual([
      { slot: 'FALLBACK', override: true },
      { slot: 'PRIMARY', override: false },
    ]);
  });

  it('mặc định một người là đủ: không ghi lượt nào, đi thẳng như cũ', async () => {
    await setRoute({ requestKind: 'leave', mode: 'DIRECT', directApprover: 'POSITION', approverPositionId: pos.h, fallbackPositionId: pos.x });
    const leave = await mk();
    expect(await approve(user.h, leave)).toBeNull();
    expect(await q(`SELECT 1 FROM hrm_schema.direct_approval_decisions WHERE request_id=$1`, [leave])).toEqual([]);
  });
});
