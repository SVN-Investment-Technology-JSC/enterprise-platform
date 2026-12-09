import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { createPayItem, createPayPolicy, createPayPolicyAssignment } from '../infrastructure/hrm-pay-policies';
import { testApprovalPolicy } from '../infrastructure/hrm-test-support';
import { hrmTransaction } from '../infrastructure/hrm-transaction';
import { HrmLeaveController } from './hrm-leave.controller';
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
 * Chế độ chính sách (GĐ4) trên PostgreSQL thật: bảng công đã khoá → chính sách → evaluatePayroll → payroll_items/totals.
 * Tháng 12/2026: 23 ngày làm việc (thứ Hai đến thứ Sáu).
 */
integration('Tính lương theo chính sách lương từ bảng công đã khoá (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const actor = randomUUID();
  const empA = randomUUID();
  const empB = randomUUID();
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let timesheetPeriodId: string;
  let payrollPeriodId: string;
  let runId: string;
  const ids: Record<string, string> = {};

  /** Người chốt khác người tính (phân tách nhiệm vụ). */
  const finalizer = randomUUID();
  const ctx = (userId = actor) =>
    ({
      has: () => true,
      getContext: async () => ({ pool, tenantId, principal: { userId, permissions: ['hrm.manage'] } }),
      resolveEmployee: async () => ({ employeeId: empA }),
    }) as any;
  const payroll = (userId = actor) => new HrmPayrollController(ctx(userId));
  const inputs = () => new HrmPayrollInputController(ctx());
  const tx = <T>(work: (db: PoolClient) => Promise<T>) => hrmTransaction(pool as unknown as Pool, work);
  const items = async (employeeId: string) =>
    Object.fromEntries(
      (
        await pool.query(
          `SELECT item_code, amount::float AS amount FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3`,
          [tenantId, runId, employeeId],
        )
      ).rows.map((r) => [r.item_code, r.amount]),
    ) as Record<string, number>;
  const codeOf = async (id: string) =>
    (await pool.query('SELECT code FROM hrm_schema.pay_items WHERE id=$1', [id])).rows[0].code as string;

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    // Chạy lại migration 0103 lần nữa: phải an toàn.
    await pool.query(
      await readFile(resolve(process.cwd(), '../../../migrations/tenant/hrm/0103-hrm-payroll-timesheet-link.sql'), 'utf8'),
    );

    for (const [emp, name, code] of [
      [empA, 'Nguyễn Văn An', 'NV001'],
      [empB, 'Trần Thị Bình', 'NV002'],
    ] as const) {
      const user = randomUUID();
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test')`, [
        user,
        name,
        `${user}@example.test`,
      ]);
      await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,$4)`, [
        emp,
        tenantId,
        user,
        name,
      ]);
      await pool.query(
        `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,$3,'2026-01-01')`,
        [emp, tenantId, code],
      );
    }
    // A đổi lương từ 16/12: 10 triệu → 12 triệu. B 8 triệu cả tháng.
    await pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id,employee_id,salary_type,base_salary,effective_from,effective_to,status) VALUES
        ($1,$2,'GROSS',10000000,'2026-01-01','2026-12-15','SUPERSEDED'),
        ($1,$2,'GROSS',12000000,'2026-12-16',NULL,'ACTIVE'),
        ($1,$3,'GROSS',8000000,'2026-01-01',NULL,'ACTIVE')`,
      [tenantId, empA, empB],
    );
    // Loại nghỉ: chế độ BHXH (cờ cũ chỉ là không lương, chọn nhóm tính lương) và việc riêng có lương (để tự động).
    const bhxh = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance,payroll_category) VALUES ($1,'BHXH','Ốm đau BHXH','DAYS',false,false,'SOCIAL_INSURANCE') RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    const personal = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance) VALUES ($1,'VR','Việc riêng có lương','DAYS',true,false) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    const leave = async (employeeId: string, typeId: string, date: string, paidMinutes: number) => {
      const id = (
        await pool.query(
          `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status) VALUES ($1,$2,$3,$4,$4,1,'test','APPROVED') RETURNING id`,
          [tenantId, employeeId, typeId, date],
        )
      ).rows[0].id as string;
      await pool.query(
        `INSERT INTO hrm_schema.leave_request_days (request_id,tenant_id,work_date,quantity,paid_minutes) VALUES ($1,$2,$3,1,$4)`,
        [id, tenantId, date, paidMinutes],
      );
      return id;
    };
    ids.bhxh = bhxh;
    ids.personal = personal;
    ids.leaveA = await leave(empA, bhxh, '2026-12-03', 0);
    ids.leaveB = await leave(empB, personal, '2026-12-04', 480);

    // Bảng công tháng 12 ĐÃ KHOÁ (dòng đã lưu, không tính lại công).
    timesheetPeriodId = (
      await pool.query(
        `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status,calculated_at) VALUES ($1,'2026-12','2026-12-01','2026-12-31','LOCKED',now()) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    for (const emp of [empA, empB])
      await pool.query(
        `INSERT INTO hrm_schema.timesheets (tenant_id,period_id,employee_id,work_date,scheduled_minutes,worked_minutes,paid_minutes,ot_minutes,late_minutes,early_leave_minutes,workday_units,status,calculation_snapshot)
         SELECT $1,$2,$3,d::date,
                CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
                CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
                CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 480 END,
                0,
                CASE WHEN d::date = '2026-12-07' THEN 10 ELSE 0 END,
                0,
                CASE WHEN extract(isodow FROM d) >= 6 THEN 0 ELSE 1 END,
                CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'NORMAL' END,
                jsonb_build_object('dayKind', CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'WORK' END)
           FROM generate_series('2026-12-01'::date,'2026-12-31'::date,'1 day') d`,
        [tenantId, timesheetPeriodId, emp],
      );
    // A nghỉ chế độ BHXH ngày 3/12 (không lương); B nghỉ việc riêng có lương ngày 4/12.
    await pool.query(
      `UPDATE hrm_schema.timesheets SET status='LEAVE',worked_minutes=0,paid_minutes=0,workday_units=0,calculation_snapshot=jsonb_build_object('dayKind','WORK','leaveIds',jsonb_build_array($3::text))
        WHERE tenant_id=$1 AND employee_id=$2 AND work_date='2026-12-03'`,
      [tenantId, empA, ids.leaveA],
    );
    await pool.query(
      `UPDATE hrm_schema.timesheets SET status='LEAVE',worked_minutes=0,paid_minutes=480,workday_units=1,calculation_snapshot=jsonb_build_object('dayKind','WORK','leaveIds',jsonb_build_array($3::text))
        WHERE tenant_id=$1 AND employee_id=$2 AND work_date='2026-12-04'`,
      [tenantId, empB, ids.leaveB],
    );

    payrollPeriodId = (
      await payroll().createPeriod(req, {
        periodCode: 'L-2026-12',
        fromDate: '2026-12-01',
        toDate: '2026-12-31',
        paymentDate: '2027-01-05',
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

  it('chưa có phân công chính sách: chế độ công thức cũ (precheck báo FORMULA và thiếu công thức PAYROLL)', async () => {
    const result = (await inputs().precheck(req, payrollPeriodId)).data;
    expect(result.mode).toBe('FORMULA');
    expect(result.issues.filter((i) => i.code === 'MISSING_POLICY')).toHaveLength(2);
    expect(result.summary.ready).toBe(false);
  });

  it('phân công chính sách: precheck liệt kê thiếu %KPI theo tên nhân viên; tính lương báo lỗi gộp, không tự lấy 100%', async () => {
    await tx(async (db) => {
      ids.base = (await createPayItem(db, tenantId, actor, { name: 'Lương theo công', category: 'EARNING' })).id;
      ids.lunch = (await createPayItem(db, tenantId, actor, { name: 'Ăn trưa', category: 'ALLOWANCE', taxable: false })).id;
      ids.kpi = (await createPayItem(db, tenantId, actor, { name: 'Thưởng KPI', category: 'EARNING' })).id;
      ids.fuel = (await createPayItem(db, tenantId, actor, { name: 'Xăng xe', category: 'ALLOWANCE' })).id;
      ids.diligence = (await createPayItem(db, tenantId, actor, { name: 'Chuyên cần', category: 'ALLOWANCE' })).id;
      const policy = await createPayPolicy(db, tenantId, actor, {
        name: 'Chính sách chung',
        effectiveFrom: '2026-01-01',
        lines: [
          { payItemId: ids.base, method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } },
          { payItemId: ids.lunch, method: 'PER_WORKDAY', params: { amount: 30_000 } },
          { payItemId: ids.kpi, method: 'KPI', params: { amount: 2_000_000 } },
          { payItemId: ids.fuel, method: 'ACTUAL_INPUT', params: { required: false } },
          { payItemId: ids.diligence, method: 'ATTENDANCE_RULE', params: { amount: 500_000, maxUnpaidLeaveDays: 0 } },
        ],
      } as never);
      await createPayPolicyAssignment(db, tenantId, actor, { policyId: policy.id, scopeType: 'COMPANY', effectiveFrom: '2026-01-01' });
    });
    const result = (await inputs().precheck(req, payrollPeriodId)).data;
    expect(result.mode).toBe('POLICY');
    const kpi = result.issues.filter((i) => i.code === 'MISSING_KPI');
    expect(kpi.map((i) => i.employeeName).sort()).toEqual(['Nguyễn Văn An (NV001)', 'Trần Thị Bình (NV002)']);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'WARNING', code: 'MID_PERIOD_CHANGE', employeeId: empA }),
        expect.objectContaining({ severity: 'WARNING', code: 'MISSING_BANK_ACCOUNT' }),
        expect.objectContaining({ severity: 'INFO', code: 'EMPLOYEE_COUNT' }),
      ]),
    );
    await expect(payroll().calculateRun(req, runId)).rejects.toMatchObject({
      response: { code: 'HRM_PAYROLL_EMPLOYEE_ERRORS', message: expect.stringContaining('Nguyễn Văn An (NV001): Thiếu %KPI') },
    });
  });

  it('bảng nhập tháng liệt kê đúng khoản KPI / số thực tế theo chính sách; lưu theo lô', async () => {
    const sheet = (await inputs().sheet(req, '2026-12')).data;
    expect(sheet.locked).toBe(false);
    expect(sheet.items.map((i) => [i.payItemId, i.kind, i.required])).toEqual(
      expect.arrayContaining([
        [ids.kpi, 'KPI', true],
        [ids.fuel, 'ACTUAL', false],
      ]),
    );
    expect(sheet.rows.map((r) => r.employeeId).sort()).toEqual([empA, empB].sort());
    const saved = (
      await inputs().save(req, {
        month: '2026-12',
        rows: [
          { employeeId: empA, payItemId: ids.kpi, value: 80 },
          { employeeId: empB, payItemId: ids.kpi, value: 100 },
          { employeeId: empA, payItemId: ids.fuel, value: 300_000, note: 'Đi công trình' },
        ],
      })
    ).data;
    expect(saved).toMatchObject({ month: '2026-12', saved: 3, deleted: 0 });
    const audit = await pool.query(
      `SELECT count(*)::int AS n FROM hrm_schema.audit_log WHERE tenant_id=$1 AND action='PAYROLL_VARIABLE_INPUTS_UPDATED'`,
      [tenantId],
    );
    expect(audit.rows[0].n).toBe(2);
  });

  it('tính theo chính sách: đổi lương 16/12 chia đoạn, nghỉ BHXH không làm mất chuyên cần, nghỉ có lương không cộng trùng', async () => {
    const run = (await payroll().calculateRun(req, runId)).data;
    expect(run.status).toBe('CALCULATED');
    const version = await pool.query('SELECT calculation_version FROM hrm_schema.payroll_runs WHERE id=$1', [runId]);
    expect(version.rows[0].calculation_version).toBe('HRM_POLICY_V1');
    const [base, lunch, kpi, fuel, diligence] = await Promise.all(
      [ids.base, ids.lunch, ids.kpi, ids.fuel, ids.diligence].map(codeOf),
    );
    const a = await items(empA);
    const b = await items(empB);
    // Phần từng đoạn (INFO) không lưu thành payroll_items.
    expect(Object.keys(a).some((code) => /_S\d+$/.test(code))).toBe(false);
    const STANDARD = 23 * 480;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    // A: 01–15/12 có 11 ngày làm (nghỉ BHXH 3/12 không lương) × 10tr; 16–31/12 có 12 ngày × 12tr.
    expect(a[base]).toBeCloseTo(r2((10_000_000 * 10 * 480) / STANDARD) + r2((12_000_000 * 12 * 480) / STANDARD), 2);
    expect(a[lunch]).toBeCloseTo(30_000 * 22, 2);
    expect(a[kpi]).toBeCloseTo(1_600_000, 0);
    expect(a[fuel]).toBe(300_000);
    expect(a[diligence]).toBeCloseTo(500_000, 0);
    // B: nghỉ việc riêng có lương 4/12 đã nằm trong công hưởng lương: đủ 8tr, ăn trưa 23 công (không phải 24).
    expect(b[base]).toBe(8_000_000);
    expect(b[lunch]).toBe(30_000 * 23);
    expect(b[kpi]).toBe(2_000_000);
    // Khoản nhập thực tế không bắt buộc, chưa nhập: 0.
    expect(b[fuel]).toBe(0);
    expect(b.NET_PAY).toBe(8_000_000 + 690_000 + 2_000_000 + 500_000);

    const totals = (
      await pool.query(
        `SELECT net_salary::float AS net, gross_salary::float AS gross, taxable_income::float AS taxable, input_snapshot FROM hrm_schema.payroll_employee_totals WHERE payroll_run_id=$1 AND employee_id=$2`,
        [runId, empA],
      )
    ).rows[0];
    expect(totals.net).toBeCloseTo(a.NET_PAY, 2);
    expect(totals.input_snapshot.segments.map((s: { from: string; to: string }) => [s.from, s.to])).toEqual([
      ['2026-12-01', '2026-12-15'],
      ['2026-12-16', '2026-12-31'],
    ]);
    expect(totals.input_snapshot.salaryProfiles).toHaveLength(2);
    expect(totals.input_snapshot.segments[0].lines[0].source).toMatchObject({ scopeType: 'COMPANY', versionNo: 1 });
    expect(totals.input_snapshot.variableInputs).toEqual(
      expect.arrayContaining([expect.objectContaining({ payItemId: ids.kpi, kind: 'KPI', value: 80 })]),
    );
    expect(totals.input_snapshot.timesheet.totals).toMatchObject({
      SOCIAL_INSURANCE_LEAVE_DAYS: 1,
      UNPAID_LEAVE_DAYS: 0,
      LATE_TIMES: 1,
    });
    const snapshot = (
      await pool.query(
        `SELECT calculation_snapshot FROM hrm_schema.payroll_items WHERE payroll_run_id=$1 AND employee_id=$2 AND item_code=$3`,
        [runId, empA, base],
      )
    ).rows[0].calculation_snapshot;
    expect(snapshot).toMatchObject({
      calculationVersion: 'HRM_POLICY_V1',
      formula: `${base}_S1 + ${base}_S2`,
      inputs: expect.objectContaining({ PAID_MINUTES: 22 * 480, SOCIAL_INSURANCE_LEAVE_DAYS: 1 }),
    });
    expect(snapshot.policySources[0]).toMatchObject({ scopeLabel: 'Toàn công ty', versionId: expect.any(String) });
    expect(snapshot.components.find((c: { code: string }) => c.code === `${base}_S2`)).toMatchObject({ type: 'INFO' });
    // Truy vết lương vẫn khớp bảng công.
    const trace = (await payroll().trace(req, runId, empA)).data;
    expect(trace.reconciled).toBe(true);
  });

  it('số nhập đổi sau khi tính: chốt bị chặn, phải tính lại; nhập qua API thì lần tính về DRAFT', async () => {
    await pool.query(
      `UPDATE hrm_schema.payroll_variable_inputs SET value=90 WHERE tenant_id=$1 AND employee_id=$2 AND pay_item_id=$3`,
      [tenantId, empA, ids.kpi],
    );
    await expect(payroll(finalizer).finalizeRun(req, runId)).rejects.toMatchObject({ response: { code: 'HRM_PAYROLL_STALE' } });
    const saved = (await inputs().save(req, { month: '2026-12', rows: [{ employeeId: empA, payItemId: ids.kpi, value: 85 }] })).data;
    expect(saved.invalidatedRuns).toBe(1);
    expect((await pool.query('SELECT status FROM hrm_schema.payroll_runs WHERE id=$1', [runId])).rows[0].status).toBe('DRAFT');
    await payroll().calculateRun(req, runId);
    // GĐ5: mặc định bắt buộc gửi duyệt và duyệt (người duyệt khác người tính) trước khi chốt.
    await payroll().submitRun(req, runId, {});
    await payroll(finalizer).approveRun(req, runId, {});
    const finalized = (await payroll(finalizer).finalizeRun(req, runId)).data;
    expect(finalized.status).toBe('FINALIZED');
  });

  it('tháng đã chốt lương: không sửa được số nhập (409), bảng nhập báo khoá; hồ sơ lương xem theo năm', async () => {
    await expect(
      inputs().save(req, { month: '2026-12', rows: [{ employeeId: empA, payItemId: ids.kpi, value: 50 }] }),
    ).rejects.toMatchObject({ status: 409, response: { statusCode: 409, code: 'HRM_PAYROLL_MONTH_FINALIZED' } });
    const sheet = (await inputs().sheet(req, '2026-12')).data;
    expect(sheet.locked).toBe(true);
    const yearly = (await inputs().employeeInputs(req, empA, '2026')).data;
    expect(yearly).toEqual(
      expect.arrayContaining([expect.objectContaining({ month: '2026-12', payItemId: ids.kpi, value: 85, locked: true })]),
    );
    // Tháng khác vẫn nhập được trước khi lập bảng lương.
    await expect(
      inputs().save(req, { month: '2027-01', rows: [{ employeeId: empA, payItemId: ids.kpi, value: 70 }] }),
    ).resolves.toMatchObject({ data: { saved: 1, invalidatedRuns: 0 } });
  });

  it('điều chỉnh sau chốt ở chế độ chính sách: mở khoá số nhập, tính, duyệt, chốt chỉ chênh lệch, không trừ lịch tạm ứng mới', async () => {
    // Lịch tạm ứng MỚI của B cho kỳ đã chốt (chưa trừ): lần điều chỉnh không được trừ (để dành kỳ sau).
    const advance = (
      await pool.query(
        `INSERT INTO hrm_schema.salary_advance_requests (tenant_id,employee_id,request_date,requested_amount,approved_amount,disbursed_amount,remaining_balance,reason,status)
         VALUES ($1,$2,'2026-12-20',300000,300000,300000,300000,'Tạm ứng','DISBURSED') RETURNING id`,
        [tenantId, empB],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO hrm_schema.salary_advance_deductions (tenant_id,advance_request_id,payroll_period_id,installment_no,scheduled_amount) VALUES ($1,$2,$3,1,300000)`,
      [tenantId, advance, payrollPeriodId],
    );
    const adjustment = (await payroll().openAdjustmentRun(req, runId, { reason: 'Bổ sung KPI tháng 12' })).data;
    expect(adjustment).toMatchObject({ runKind: 'ADJUSTMENT', status: 'DRAFT', adjustsRunId: runId });
    // Tháng đã chốt nhưng đang điều chỉnh: bảng nhập mở khoá, sửa được.
    expect((await inputs().sheet(req, '2026-12')).data.locked).toBe(false);
    await inputs().save(req, { month: '2026-12', rows: [{ employeeId: empA, payItemId: ids.kpi, value: 95 }] });
    expect((await inputs().precheck(req, payrollPeriodId)).data).toMatchObject({ mode: 'POLICY', summary: { ready: true } });

    const calculated = (await payroll().calculateRun(req, adjustment.id)).data;
    expect(calculated).toMatchObject({ status: 'CALCULATED', calculationVersion: 'HRM_POLICY_V1' });
    const advB = (
      await pool.query(
        `SELECT advance_deductions::float AS adv FROM hrm_schema.payroll_employee_totals WHERE payroll_run_id=$1 AND employee_id=$2`,
        [adjustment.id, empB],
      )
    ).rows[0].adv;
    expect(advB).toBe(0);
    await payroll().submitRun(req, adjustment.id, {});
    // Đang chờ duyệt: không tính lại.
    await expect(payroll().calculateRun(req, adjustment.id)).rejects.toMatchObject({ status: 400 });
    await payroll(finalizer).approveRun(req, adjustment.id, {});
    await expect(payroll().calculateRun(req, adjustment.id)).rejects.toMatchObject({ status: 400 });
    expect((await payroll(finalizer).finalizeRun(req, adjustment.id)).data.status).toBe('FINALIZED');
    const deltas = Object.fromEntries(
      (
        await pool.query(`SELECT employee_id, adjustment_delta FROM hrm_schema.payroll_employee_totals WHERE payroll_run_id=$1`, [
          adjustment.id,
        ])
      ).rows.map((r) => [r.employee_id, r.adjustment_delta]),
    );
    // KPI 85% → 95% của 2.000.000: chi thêm 200.000; B không đổi (lịch tạm ứng mới không trừ vào lần điều chỉnh).
    expect(deltas[empA].netSalary).toBeCloseTo(200_000, 2);
    expect(deltas[empB].netSalary).toBe(0);
    expect(
      (await pool.query(`SELECT status FROM hrm_schema.salary_advance_deductions WHERE advance_request_id=$1`, [advance])).rows[0].status,
    ).toBe('SCHEDULED');
    // Chốt xong lần điều chỉnh: tháng khoá lại.
    expect((await inputs().sheet(req, '2026-12')).data.locked).toBe(true);
  });

  it('loại nghỉ nhận/trả nhóm tính lương; bỏ trống = tự động; giá trị lạ bị từ chối; luật phép không đổi', async () => {
    const leaves = new HrmLeaveController(ctx(), { startOrResume: jest.fn() } as never, testApprovalPolicy());
    const version = async (id: string) =>
      (await pool.query('SELECT updated_at FROM hrm_schema.leave_types WHERE id=$1', [id])).rows[0].updated_at.toISOString();
    const list = (await leaves.listLeaveTypes(req)).data;
    expect(list.find((t) => t.id === ids.bhxh)?.payrollCategory).toBe('SOCIAL_INSURANCE');
    expect(list.find((t) => t.id === ids.personal)?.payrollCategory).toBeNull();
    const updated = (await leaves.updateLeaveType(req, ids.personal, { payrollCategory: 'UNPAID', reason: 'Đổi nhóm tính lương', expectedUpdatedAt: await version(ids.personal) })).data;
    expect(updated).toMatchObject({ payrollCategory: 'UNPAID', paid: true, deductBalance: false });
    // Lần lương đã chốt giữ nguyên.
    expect((await pool.query('SELECT status FROM hrm_schema.payroll_runs WHERE id=$1', [runId])).rows[0].status).toBe('FINALIZED');
    const auto = (await leaves.updateLeaveType(req, ids.personal, { payrollCategory: null, reason: 'Về tự động', expectedUpdatedAt: await version(ids.personal) })).data;
    expect(auto.payrollCategory).toBeNull();
    const untouched = (await leaves.updateLeaveType(req, ids.bhxh, { name: 'Ốm đau (BHXH)', reason: 'Đổi tên', expectedUpdatedAt: await version(ids.bhxh) })).data;
    expect(untouched.payrollCategory).toBe('SOCIAL_INSURANCE');
    await expect(
      leaves.updateLeaveType(req, ids.personal, { payrollCategory: 'BONUS' as never, reason: 'Sai', expectedUpdatedAt: await version(ids.personal) }),
    ).rejects.toMatchObject({ status: 400 });
    const created = (
      await leaves.createLeaveType(req, { code: 'THAI_SAN', name: 'Thai sản', paid: false, payrollCategory: 'SOCIAL_INSURANCE' })
    ).data;
    expect(created.payrollCategory).toBe('SOCIAL_INSURANCE');
  });
});
