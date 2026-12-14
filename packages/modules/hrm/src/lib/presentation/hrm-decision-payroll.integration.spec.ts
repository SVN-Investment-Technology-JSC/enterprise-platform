import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { createPayItem, createPayPolicy, createPayPolicyAssignment } from '../infrastructure/hrm-pay-policies';
import { approveDecision, cancelDecision, createDecision } from '../infrastructure/hrm-personnel-decisions';
import { hrmTransaction } from '../infrastructure/hrm-transaction';
import { HrmPayrollController } from './hrm-payroll.controller';
import { HrmPayrollInputController } from './hrm-payroll-inputs.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));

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
 * Tiền khen thưởng / kỷ luật của quyết định nhân sự vào bảng lương (biến BONUS_AMOUNT / PENALTY_AMOUNT), chế độ chính sách,
 * trên PostgreSQL thật: thiếu khoản dùng biến thì precheck và tính lương báo lỗi; có khoản thì phiếu lương nhận đúng số cộng dồn.
 */
integration('Quyết định khen thưởng / kỷ luật vào bảng lương (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const actor = randomUUID();
  const approver = randomUUID();
  const emp = randomUUID();
  const req = { headers: {} } as Request;
  const core = { apply: jest.fn() };
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let payrollPeriodId: string;
  let runId: string;
  const ids: Record<string, string> = {};

  const ctx = () =>
    ({
      has: () => true,
      getContext: async () => ({ pool, tenantId, principal: { userId: actor, permissions: ['hrm.manage'] } }),
      resolveEmployee: async () => ({ employeeId: emp }),
    }) as any;
  const payroll = () => new HrmPayrollController(ctx());
  const inputs = () => new HrmPayrollInputController(ctx());
  const tx = <T>(work: (db: PoolClient) => Promise<T>) => hrmTransaction(pool as unknown as Pool, work);
  const items = async () =>
    Object.fromEntries(
      (
        await pool.query(
          `SELECT item_code, amount::float AS amount FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3`,
          [tenantId, runId, emp],
        )
      ).rows.map((r) => [r.item_code, r.amount]),
    ) as Record<string, number>;
  const decide = async (type: 'REWARD' | 'DISCIPLINE', amount: number, date: string) => {
    const created = await createDecision(pool as unknown as Pool, tenantId, actor, {
      decisionType: type,
      employeeId: emp,
      members: [{ employeeId: emp, amount }],
      decisionForm: type === 'REWARD' ? 'CASH' : 'FINE',
      payrollMode: 'PAYROLL',
      effectiveDate: date,
      reason: type === 'REWARD' ? 'Thưởng' : 'Phạt',
    } as never);
    return approveDecision(pool as unknown as Pool, tenantId, approver, created.id, { org: core });
  };

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    const user = randomUUID();
    await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,'Lê Văn Cường',$2,'test')`, [
      user,
      `${user}@example.test`,
    ]);
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,'Lê Văn Cường')`, [
      emp,
      tenantId,
      user,
    ]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,'NV010','2026-01-01')`,
      [emp, tenantId],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id,employee_id,salary_type,base_salary,effective_from,status)
       VALUES ($1,$2,'GROSS',10000000,'2026-01-01','ACTIVE')`,
      [tenantId, emp],
    );
    const timesheetPeriodId = (
      await pool.query(
        `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status,calculated_at) VALUES ($1,'2026-11','2026-11-01','2026-11-30','LOCKED',now()) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO hrm_schema.timesheets (tenant_id,period_id,employee_id,work_date,scheduled_minutes,worked_minutes,paid_minutes,ot_minutes,late_minutes,early_leave_minutes,workday_units,status,calculation_snapshot)
       SELECT $1,$2,$3,d::date,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
              0, 0, 0,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 1 END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'NORMAL' END,
              jsonb_build_object('dayKind', CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'WORK' END)
         FROM generate_series('2026-11-01'::date,'2026-11-30'::date,'1 day') d`,
      [tenantId, timesheetPeriodId, emp],
    );
    await tx(async (db) => {
      ids.base = (await createPayItem(db, tenantId, actor, { name: 'Lương theo công', category: 'EARNING' })).id;
      const policy = await createPayPolicy(db, tenantId, actor, {
        name: 'Chính sách chung',
        effectiveFrom: '2026-01-01',
        lines: [{ payItemId: ids.base, method: 'SALARY_PROFILE', params: { prorate: 'NONE' } }],
      } as never);
      ids.policy = policy.id;
      await createPayPolicyAssignment(db, tenantId, actor, { policyId: policy.id, scopeType: 'COMPANY', effectiveFrom: '2026-01-01' });
    });
    payrollPeriodId = (
      await payroll().createPeriod(req, {
        periodCode: 'L-2026-11',
        fromDate: '2026-11-01',
        toDate: '2026-11-30',
        paymentDate: '2026-12-05',
        timesheetPeriodId,
      } as never)
    ).data.id;
    runId = (await payroll().createRun(req, payrollPeriodId)).data.id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 30_000);

  it('có tiền thưởng mà chính sách chưa có khoản dùng BONUS_AMOUNT: precheck và tính lương đều báo, không bỏ sót tiền', async () => {
    expect((await decide('REWARD', 1_000_000, '2026-11-10')).status).toBe('APPLIED');
    const check = (await inputs().precheck(req, payrollPeriodId)).data;
    expect(check.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ severity: 'ERROR', code: 'POLICY_INVALID', message: expect.stringContaining('BONUS_AMOUNT') })]),
    );
    await expect(payroll().calculateRun(req, runId)).rejects.toMatchObject({
      response: { message: expect.stringContaining('BONUS_AMOUNT') },
    });
  });

  it('có khoản dùng BONUS_AMOUNT / PENALTY_AMOUNT: phiếu lương nhận tổng cộng dồn; hủy quyết định thì gỡ khi tính lại', async () => {
    await tx(async (db) => {
      ids.bonus = (await createPayItem(db, tenantId, actor, { name: 'Thưởng theo quyết định', category: 'EARNING' })).id;
      ids.penalty = (await createPayItem(db, tenantId, actor, { name: 'Phạt theo quyết định', category: 'DEDUCTION' })).id;
      const policy = await createPayPolicy(db, tenantId, actor, {
        name: 'Thưởng phạt quyết định',
        effectiveFrom: '2026-01-01',
        lines: [
          { payItemId: ids.bonus, method: 'FORMULA', params: { expression: 'BONUS_AMOUNT' } },
          { payItemId: ids.penalty, method: 'FORMULA', params: { expression: 'PENALTY_AMOUNT' } },
        ],
      } as never);
      await createPayPolicyAssignment(db, tenantId, actor, { policyId: policy.id, scopeType: 'EMPLOYEE', scopeRef: emp, effectiveFrom: '2026-01-01' });
    });
    await decide('REWARD', 500_000, '2026-11-20');
    const fine = await decide('DISCIPLINE', 200_000, '2026-11-25');
    // Ngoài kỳ: không tính.
    await decide('REWARD', 9_000_000, '2026-12-01');

    expect((await payroll().calculateRun(req, runId)).data.status).toBe('CALCULATED');
    const codes = Object.fromEntries(
      (await pool.query(`SELECT id, code FROM hrm_schema.pay_items WHERE id = ANY($1::uuid[])`, [[ids.bonus, ids.penalty]])).rows.map(
        (r) => [r.id, r.code],
      ),
    );
    let paid = await items();
    expect(paid[codes[ids.bonus]]).toBe(1_500_000);
    expect(paid[codes[ids.penalty]]).toBe(200_000);
    const snapshot = (
      await pool.query(`SELECT input_snapshot FROM hrm_schema.payroll_employee_totals WHERE payroll_run_id=$1 AND employee_id=$2`, [runId, emp])
    ).rows[0].input_snapshot;
    expect(snapshot.decisionAmounts).toMatchObject({ bonus: 1_500_000, penalty: 200_000 });
    expect(snapshot.decisionAmounts.sources).toHaveLength(3);

    // Hủy phạt: lần tính quay về nháp, tính lại thì hết khoản phạt.
    await cancelDecision(pool as unknown as Pool, tenantId, actor, fine.id);
    expect((await pool.query(`SELECT status FROM hrm_schema.payroll_runs WHERE id=$1`, [runId])).rows[0].status).toBe('DRAFT');
    await payroll().calculateRun(req, runId);
    paid = await items();
    expect(paid[codes[ids.penalty]] ?? 0).toBe(0);
    expect(paid[codes[ids.bonus]]).toBe(1_500_000);
  });
});
