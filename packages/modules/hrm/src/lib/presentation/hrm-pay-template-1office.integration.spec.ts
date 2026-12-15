import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { createPayPolicyFromTemplate } from '../infrastructure/hrm-pay-policies';
import { HRM_PAY_POLICY_TEMPLATE_SUGGESTION } from '@enterprise-platform/contracts-hrm';
import { hrmTransaction } from '../infrastructure/hrm-transaction';
import { HrmPayrollController } from './hrm-payroll.controller';
import { payslipLines } from '../domain/payroll-run-workflow';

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
 * Mẫu "Tạo nhanh" theo logic 1Office trên PostgreSQL thật: tạo khoản (BHXH/BHYT/BHTN tách, phạt đi muộn theo lần, cơm ca, tăng
 * ca theo loại ngày, thưởng/phạt quyết định) rồi tính lương từ bảng công đã khoá: phạt đi muộn tăng dần theo lần trong tháng,
 * tăng ca ngày nghỉ tuần nhân 200%, cơm ca theo ngày đi làm.
 */
integration('Mẫu lương chuẩn 1Office: tạo nhanh rồi tính lương (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const actor = randomUUID();
  const emp = randomUUID();
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let runId: string;

  const ctx = () =>
    ({
      has: () => true,
      getContext: async () => ({ pool, tenantId, principal: { userId: actor, permissions: ['hrm.manage'] } }),
      resolveEmployee: async () => ({ employeeId: emp }),
    }) as any;
  const payroll = () => new HrmPayrollController(ctx());
  const tx = <T>(work: (db: PoolClient) => Promise<T>) => hrmTransaction(pool as unknown as Pool, work);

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
    await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,'Trần Thị Mai',$2,'test')`, [
      user,
      `${user}@example.test`,
    ]);
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,'Trần Thị Mai')`, [emp, tenantId, user]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,'NV020','2026-01-01')`,
      [emp, tenantId],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id,employee_id,salary_type,base_salary,effective_from,status)
       VALUES ($1,$2,'GROSS',20000000,'2026-01-01','ACTIVE')`,
      [tenantId, emp],
    );
    const timesheetPeriodId = (
      await pool.query(
        `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status,calculated_at) VALUES ($1,'2026-11','2026-11-01','2026-11-30','LOCKED',now()) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    // Ngày thường đủ công; đi muộn 5' (2/11), 8' (3/11), 15' (4/11); thứ Bảy 7/11 (ngày nghỉ) tăng ca 240 phút.
    await pool.query(
      `INSERT INTO hrm_schema.timesheets (tenant_id,period_id,employee_id,work_date,scheduled_minutes,worked_minutes,paid_minutes,ot_minutes,late_minutes,early_leave_minutes,workday_units,status,calculation_snapshot)
       SELECT $1,$2,$3,d::date,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
              CASE WHEN d::date = '2026-11-07' THEN 240 ELSE 0 END,
              CASE d::date WHEN '2026-11-02' THEN 5 WHEN '2026-11-03' THEN 8 WHEN '2026-11-04' THEN 15 ELSE 0 END,
              0,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 1 END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'NORMAL' END,
              jsonb_build_object('dayKind', CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'WORK' END)
         FROM generate_series('2026-11-01'::date,'2026-11-30'::date,'1 day') d`,
      [tenantId, timesheetPeriodId, emp],
    );
    await tx((db) =>
      createPayPolicyFromTemplate(db, tenantId, actor, { ...HRM_PAY_POLICY_TEMPLATE_SUGGESTION, effectiveFrom: '2026-01-01' } as never),
    );
    const payrollPeriodId = (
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

  it('mẫu tạo đủ khoản (bảo hiểm tách 3, phạt theo lần, thưởng/phạt quyết định); tính lương ra đúng phạt, tăng ca, cơm ca', async () => {
    const keys = (await pool.query(`SELECT system_key, code FROM hrm_schema.pay_items WHERE tenant_id=$1`, [tenantId])).rows;
    const code = Object.fromEntries(keys.map((r) => [r.system_key, r.code])) as Record<string, string>;
    for (const key of ['BASE_PAY', 'LUNCH', 'DILIGENCE', 'OT_PAY', 'LATE_PENALTY', 'MISSING_PUNCH_PENALTY', 'DECISION_BONUS', 'DECISION_PENALTY', 'BHXH', 'BHYT', 'BHTN', 'PIT'])
      expect(code[key]).toBeTruthy();
    expect(code['SOCIAL_INSURANCE']).toBeUndefined();

    expect((await payroll().calculateRun(req, runId)).data.status).toBe('CALCULATED');
    const paid = Object.fromEntries(
      (
        await pool.query(`SELECT item_code, amount::float AS amount FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3`, [
          tenantId,
          runId,
          emp,
        ])
      ).rows.map((r) => [r.item_code, r.amount]),
    ) as Record<string, number>;
    // Muộn 5' (khung 1 lần 1: 10k), 8' (khung 1 lần 2: 20k), 15' (khung 2 lần 1: 20k).
    expect(paid[code['LATE_PENALTY']]).toBe(50_000);
    expect(paid[code['MISSING_PUNCH_PENALTY']] ?? 0).toBe(0);
    // 21 ngày đi làm trong tháng 11/2026 × 30.000.
    expect(paid[code['LUNCH']]).toBe(21 * 30_000);
    const totals = (
      await pool.query(`SELECT input_snapshot FROM hrm_schema.payroll_employee_totals WHERE payroll_run_id=$1 AND employee_id=$2`, [runId, emp])
    ).rows[0].input_snapshot;
    const standardMinutes = Number(totals.standard.minutes);
    // Tăng ca thứ Bảy (ngày nghỉ tuần) 240 phút × 200%.
    expect(paid[code['OT_PAY']]).toBeCloseTo((20_000_000 * 240 * 2) / standardMinutes, 1);
    expect(totals.penalties.find((p: { payItemName: string }) => p.payItemName === 'Phạt đi muộn').events).toHaveLength(3);
    // Chi tiết từng lần phạt: HR xem ở khoản của bảng lương, phiếu lương lấy từ snapshot đã lưu (cùng cách phát hành phiếu).
    const late = (await payroll().listItems(req, runId)).data.find((i) => i.employeeId === emp && i.itemCode === code['LATE_PENALTY'])!;
    expect((late.calculationSnapshot as { penaltyEvents?: unknown[] }).penaltyEvents).toEqual([
      expect.objectContaining({ minutes: 5, occurrence: 1, amount: 10_000 }),
      expect.objectContaining({ minutes: 8, occurrence: 2, amount: 20_000 }),
      expect.objectContaining({ minutes: 15, occurrence: 1, amount: 20_000 }),
    ]);
    const items = (
      await pool.query(`SELECT item_code,item_type,description,amount,calculation_snapshot FROM hrm_schema.payroll_items WHERE payroll_run_id=$1 AND employee_id=$2`, [
        runId,
        emp,
      ])
    ).rows;
    const lines = payslipLines({ total: { input_snapshot: totals }, items });
    expect(lines.find((l) => l.name === 'Phạt đi muộn')?.penaltyEvents?.map((e) => e.amount)).toEqual([10_000, 20_000, 20_000]);
    expect(lines.filter((l) => l.penaltyEvents).map((l) => l.name)).toEqual(['Phạt đi muộn']);
    // BHXH 8% / BHYT 1,5% / BHTN 1% trên lương hồ sơ.
    expect(paid[code['BHXH']]).toBe(1_600_000);
    expect(paid[code['BHYT']]).toBe(300_000);
    expect(paid[code['BHTN']]).toBe(200_000);
  });
});
