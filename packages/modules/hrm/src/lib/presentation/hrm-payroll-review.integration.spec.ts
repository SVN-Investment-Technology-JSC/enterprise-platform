import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { invalidatePayrollRange } from '../infrastructure/hrm-payroll-lifecycle';
import { hasOpenAdjustmentRun, isPayrollLockedForInputs } from '../infrastructure/hrm-payroll-review';
import { reopenTimesheetPeriod } from '../infrastructure/hrm-timesheet-period';
import { hrmTransaction } from '../infrastructure/hrm-transaction';
import { HrmPayrollController } from './hrm-payroll.controller';
import { HrmPayrollSettingsController } from './hrm-payroll-settings.controller';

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

/** 20 ngày làm việc của tháng 7/2026 (480 phút/ngày). */
const WORKDAYS = Array.from({ length: 31 }, (_, i) => `2026-07-${String(i + 1).padStart(2, '0')}`)
  .filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()))
  .slice(0, 20);
const BASE = 20_000_000;

integration('Bảng lương: gửi duyệt, duyệt, chốt, điều chỉnh sau chốt (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [calcUser, approverUser, finalizerUser, payerUser, userA, userB] = Array.from({ length: 6 }, () => randomUUID());
  const empA = randomUUID();
  const empB = randomUUID();
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let timesheetPeriodId: string;
  let payrollPeriodId: string;
  let runId: string;
  let adjustmentRunId: string;
  let advanceId: string;

  const tx = <T>(work: (db: PoolClient) => Promise<T>) => hrmTransaction(pool as unknown as Pool, work);
  const ctx = (userId: string, permissions: string[] = ['hrm.manage'], employeeId = empA) =>
    ({
      has: (_c: unknown, permission: string) => permissions.includes('hrm.manage') || permissions.includes(permission),
      getContext: async (_req: unknown, permission: string) => {
        if (permission !== 'hrm.read' && !permissions.includes('hrm.manage') && !permissions.includes(permission))
          throw Object.assign(new Error('forbidden'), { status: 403 });
        return { pool, tenantId, principal: { userId, permissions } };
      },
      resolveEmployee: async () => ({ employeeId }),
    }) as any;
  const pay = (userId: string) => new HrmPayrollController(ctx(userId));
  const runRow = async (id: string) =>
    (await pool.query(`SELECT * FROM hrm_schema.payroll_runs WHERE id=$1`, [id])).rows[0];
  const totalsOf = async (id: string) =>
    Object.fromEntries(
      (
        await pool.query(
          `SELECT employee_id, net_salary::float AS net, advance_deductions::float AS adv, adjustment_delta FROM hrm_schema.payroll_employee_totals WHERE payroll_run_id=$1`,
          [id],
        )
      ).rows.map((r) => [r.employee_id, r]),
    );

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));

    for (const [user, name] of [
      [calcUser, 'Người tính'],
      [approverUser, 'Người duyệt'],
      [finalizerUser, 'Người chốt'],
      [payerUser, 'Người chi'],
      [userA, 'Nguyễn Văn An'],
      [userB, 'Trần Thị Bình'],
    ] as const)
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test')`, [
        user,
        name,
        `${user}@example.test`,
      ]);
    for (const [emp, user, name, code] of [
      [empA, userA, 'Nguyễn Văn An', 'NV001'],
      [empB, userB, 'Trần Thị Bình', 'NV002'],
    ] as const) {
      await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,$4)`, [emp, tenantId, user, name]);
      await pool.query(
        `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,$3,'2026-01-01')`,
        [emp, tenantId, code],
      );
      await pool.query(
        `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id,employee_id,salary_type,base_salary,effective_from) VALUES ($1,$2,'GROSS',$3,'2026-01-01')`,
        [tenantId, emp, BASE],
      );
    }
    const policy = await pool.query(
      `INSERT INTO hrm_schema.policies (tenant_id,code,name,policy_type) VALUES ($1,'PAYROLL','PAYROLL','PAYROLL') RETURNING id`,
      [tenantId],
    );
    await pool.query(
      `INSERT INTO hrm_schema.policy_versions (policy_id,version_no,effective_from,config_json,status) VALUES ($1,1,'2026-01-01',$2,'ACTIVE')`,
      [
        policy.rows[0].id,
        JSON.stringify({
          salaryType: 'GROSS',
          components: [
            { code: 'SALARY', name: 'Lương theo công', type: 'EARNING', formula: 'PRORATED_BASE_PAY' },
            { code: 'ADV', name: 'Thu hồi tạm ứng', type: 'ADVANCE_DEDUCTION', formula: 'ADVANCE_DUE' },
            { code: 'NET', name: 'Thực lĩnh', type: 'NET_PAY', formula: 'SALARY + MANUAL_EARNINGS - ADV - MANUAL_DEDUCTIONS' },
          ],
        }),
      ],
    );
    timesheetPeriodId = (
      await pool.query(
        `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status,calculated_at,locked_at) VALUES ($1,'KC-2026-07','2026-07-01','2026-07-31','LOCKED',now(),now()) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    for (const emp of [empA, empB])
      for (const day of WORKDAYS)
        await pool.query(
          `INSERT INTO hrm_schema.timesheets (tenant_id,period_id,employee_id,work_date,scheduled_minutes,worked_minutes,paid_minutes,workday_units) VALUES ($1,$2,$3,$4,480,480,480,1)`,
          [tenantId, timesheetPeriodId, emp, day],
        );
    // Tenant bật đủ: bắt buộc duyệt, tách người tính/duyệt/chốt/chi.
    await pool.query(
      `INSERT INTO hrm_schema.payroll_sod_settings (tenant_id,separate_calc_finalize,separate_finalize_publish,require_review,separate_calc_approve) VALUES ($1,true,true,true,true)`,
      [tenantId],
    );
    payrollPeriodId = (
      await pay(calcUser).createPeriod(req, {
        periodCode: 'PAY-2026-07',
        fromDate: '2026-07-01',
        toDate: '2026-07-31',
        timesheetPeriodId,
        paymentDate: '2026-08-05',
      })
    ).data.id;
    // Tạm ứng 1.000.000 của An, thu hồi trong kỳ này.
    advanceId = (
      await pool.query(
        `INSERT INTO hrm_schema.salary_advance_requests (tenant_id,employee_id,request_date,requested_amount,approved_amount,disbursed_amount,remaining_balance,reason,status)
         VALUES ($1,$2,'2026-07-10',1000000,1000000,1000000,1000000,'Tạm ứng','DISBURSED') RETURNING id`,
        [tenantId, empA],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO hrm_schema.salary_advance_deductions (tenant_id,advance_request_id,payroll_period_id,installment_no,scheduled_amount) VALUES ($1,$2,$3,1,1000000)`,
      [tenantId, advanceId, payrollPeriodId],
    );
    runId = (await pay(calcUser).createRun(req, payrollPeriodId)).data.id;
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('tạo kỳ và lần tính có nhật ký', async () => {
    const actions = (
      await pool.query(`SELECT action FROM hrm_schema.audit_log WHERE tenant_id=$1 ORDER BY created_at`, [tenantId])
    ).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['PAYROLL_PERIOD_CREATED', 'PAYROLL_RUN_CREATED']));
  });

  it('bắt buộc duyệt: tính xong không chốt thẳng được; đang chờ duyệt thì không tính lại, không sửa, không hủy', async () => {
    const calculated = (await pay(calcUser).calculateRun(req, runId)).data;
    expect(calculated.status).toBe('CALCULATED');
    await expect(pay(finalizerUser).finalizeRun(req, runId)).rejects.toMatchObject({
      response: { code: 'HRM_PAYROLL_REVIEW_REQUIRED' },
    });
    const submitted = (await pay(calcUser).submitRun(req, runId, { note: 'Gửi kế toán trưởng' })).data;
    expect(submitted).toMatchObject({ status: 'IN_REVIEW', submittedBy: calcUser });
    await expect(pay(calcUser).calculateRun(req, runId)).rejects.toMatchObject({ status: 400 });
    await expect(
      pay(calcUser).addAdjustment(req, runId, { employeeId: empB, itemCode: 'BONUS', itemType: 'EARNING', amount: 1, reason: 'x' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      (pay(calcUser) as any).cancelRun(req, runId, { reason: 'Hủy', expectedUpdatedAt: submitted.updatedAt }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('người tính không tự duyệt; từ chối bắt buộc lý do; bị từ chối thì sửa và tính lại được', async () => {
    await expect(pay(calcUser).approveRun(req, runId, {})).rejects.toMatchObject({
      status: 403,
      response: { code: 'SEGREGATION_OF_DUTIES' },
    });
    await expect(pay(approverUser).rejectRun(req, runId, { reason: '' })).rejects.toMatchObject({ status: 400 });
    const rejected = (await pay(approverUser).rejectRun(req, runId, { reason: 'Thiếu thưởng tháng của Bình' })).data;
    expect(rejected).toMatchObject({ status: 'REJECTED', rejectedBy: approverUser, rejectionReason: 'Thiếu thưởng tháng của Bình' });
    await pay(calcUser).addAdjustment(req, runId, {
      employeeId: empB,
      itemCode: 'BONUS',
      itemType: 'EARNING',
      amount: 500_000,
      reason: 'Thưởng tháng 7',
    });
    expect((await runRow(runId)).status).toBe('DRAFT');
    await pay(calcUser).calculateRun(req, runId);
    await pay(calcUser).submitRun(req, runId, {});
    const approved = (await pay(approverUser).approveRun(req, runId, { note: 'Đồng ý' })).data;
    expect(approved).toMatchObject({ status: 'APPROVED', approvedBy: approverUser });
  });

  it('đầu vào đổi sau khi đã duyệt: lần tính về nháp và mất dấu gửi duyệt/duyệt', async () => {
    await tx((db) => invalidatePayrollRange(db, tenantId, '2026-07-01', '2026-07-31'));
    const row = await runRow(runId);
    expect(row).toMatchObject({ status: 'DRAFT', submitted_by: null, approved_by: null, approved_at: null });
    await pay(calcUser).calculateRun(req, runId);
    await pay(calcUser).submitRun(req, runId, {});
    await pay(approverUser).approveRun(req, runId, {});
  });

  it('gửi duyệt/duyệt khi bảng công đã đổi sau lúc tính: 409 cần tính lại', async () => {
    const other = (await pay(calcUser).createRun(req, payrollPeriodId)).data.id;
    const calc = (await pay(calcUser).calculateRun(req, other)).data;
    const day = (await pool.query(`SELECT id,paid_minutes FROM hrm_schema.timesheets WHERE period_id=$1 LIMIT 1`, [timesheetPeriodId])).rows[0];
    await pool.query(`UPDATE hrm_schema.timesheets SET paid_minutes=paid_minutes-1, updated_at=clock_timestamp() WHERE id=$1`, [day.id]);
    await expect(pay(calcUser).submitRun(req, other, {})).rejects.toMatchObject({ response: { code: 'HRM_PAYROLL_STALE' } });
    await pool.query(`UPDATE hrm_schema.timesheets SET paid_minutes=$2, updated_at=clock_timestamp() WHERE id=$1`, [day.id, day.paid_minutes]);
    await (pay(calcUser) as any).cancelRun(req, other, { reason: 'Lần thử', expectedUpdatedAt: calc.updatedAt });
    // Bảng công đổi rồi đổi lại: lần đã duyệt không tính lại trực tiếp được và chốt bị chặn vì lệch bảng công.
    await expect(pay(calcUser).calculateRun(req, runId)).rejects.toMatchObject({ status: 400 });
    await expect(pay(finalizerUser).finalizeRun(req, runId)).rejects.toMatchObject({ response: { code: 'HRM_PAYROLL_STALE' } });
  });

  it('chốt từ APPROVED: thu hồi tạm ứng một lần; người chốt không tự ghi nhận chi trả', async () => {
    // Thu hồi duyệt (từ chối từ APPROVED) để tính lại theo bảng công hiện tại.
    await pay(approverUser).rejectRun(req, runId, { reason: 'Bảng công vừa cập nhật, tính lại' });
    await pay(calcUser).calculateRun(req, runId);
    await pay(calcUser).submitRun(req, runId, {});
    await pay(approverUser).approveRun(req, runId, {});
    const finalized = (await pay(finalizerUser).finalizeRun(req, runId)).data;
    expect(finalized.status).toBe('FINALIZED');
    const advance = (await pool.query(`SELECT remaining_balance::float AS r FROM hrm_schema.salary_advance_requests WHERE id=$1`, [advanceId])).rows[0];
    expect(advance.r).toBe(0);
    const totals = await totalsOf(runId);
    expect(totals[empA]).toMatchObject({ net: BASE - 1_000_000, adv: 1_000_000 });
    expect(totals[empB].net).toBe(BASE + 500_000);
    const totalA = (await pool.query(`SELECT id FROM hrm_schema.payroll_employee_totals WHERE payroll_run_id=$1 AND employee_id=$2`, [runId, empA])).rows[0].id;
    const settings = new HrmPayrollSettingsController(ctx(finalizerUser));
    await expect(settings.payment(req, totalA, { reference: 'UNC-1' })).rejects.toMatchObject({
      status: 403,
      response: { code: 'SEGREGATION_OF_DUTIES' },
    });
    await new HrmPayrollSettingsController(ctx(payerUser)).payment(req, totalA, { reference: 'UNC-1' });
    await pay(payerUser).generatePayslips(req, runId);
    const actions = (await pool.query(`SELECT action FROM hrm_schema.audit_log WHERE entity_id=$1`, [runId])).rows.map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'PAYROLL_RUN_CALCULATED',
        'PAYROLL_RUN_SUBMITTED',
        'PAYROLL_RUN_APPROVED',
        'PAYROLL_RUN_REJECTED',
        'PAYROLL_RUN_FINALIZED',
        'PAYROLL_PAYSLIPS_PUBLISHED',
      ]),
    );
  });

  it('kỳ đã chốt, chưa mở điều chỉnh: không mở lại được bảng công', async () => {
    await expect(tx((db) => reopenTimesheetPeriod(db, tenantId, timesheetPeriodId, calcUser, 'Sửa công'))).rejects.toMatchObject({
      status: 400,
    });
    expect(await isPayrollLockedForInputs(pool, tenantId, '2026-07')).toBe(true);
  });

  it('mở điều chỉnh: bắt buộc lý do, chỉ từ bản chốt, chép điều chỉnh tay, bản gốc giữ nguyên, mỗi lúc một lần', async () => {
    await expect(pay(finalizerUser).openAdjustmentRun(req, runId, { reason: '' })).rejects.toMatchObject({ status: 400 });
    const adjustment = (await pay(finalizerUser).openAdjustmentRun(req, runId, { reason: 'Sửa công ngày 6/7, tăng lương hồi tố' })).data;
    adjustmentRunId = adjustment.id;
    expect(adjustment).toMatchObject({ status: 'DRAFT', runKind: 'ADJUSTMENT', adjustsRunId: runId, runNo: 3 });
    const copied = (
      await pool.query(`SELECT item_code, amount::float AS amount FROM hrm_schema.payroll_items WHERE payroll_run_id=$1`, [adjustmentRunId])
    ).rows;
    expect(copied).toEqual([{ item_code: 'BONUS', amount: 500_000 }]);
    expect((await runRow(runId)).status).toBe('FINALIZED');
    await expect(pay(finalizerUser).openAdjustmentRun(req, runId, { reason: 'Lần hai' })).rejects.toMatchObject({
      response: { code: 'HRM_PAYROLL_ADJUSTMENT_OPEN' },
    });
    expect(await hasOpenAdjustmentRun(pool, tenantId, payrollPeriodId)).toBe(true);
    expect(await hasOpenAdjustmentRun(pool, tenantId, '2026-07')).toBe(true);
    expect(await hasOpenAdjustmentRun(pool, tenantId, '2026-08')).toBe(false);
    expect(await isPayrollLockedForInputs(pool, tenantId, '2026-07')).toBe(false);
  });

  it('đang điều chỉnh: mở lại bảng công được, bản chốt không về nháp; chốt điều chỉnh chỉ lưu chênh lệch, không trừ tạm ứng lần hai', async () => {
    await tx((db) => reopenTimesheetPeriod(db, tenantId, timesheetPeriodId, calcUser, 'Sửa công cho lần điều chỉnh'));
    expect((await runRow(runId)).status).toBe('FINALIZED');
    // An nghỉ không lương nửa ngày 6/7; khóa lại bảng công.
    await pool.query(
      `UPDATE hrm_schema.timesheets SET paid_minutes=240, updated_at=clock_timestamp() WHERE period_id=$1 AND employee_id=$2 AND work_date='2026-07-06'`,
      [timesheetPeriodId, empA],
    );
    await pool.query(`UPDATE hrm_schema.timesheet_periods SET status='LOCKED', calculated_at=now() WHERE id=$1`, [timesheetPeriodId]);
    // Bình được tăng lương hồi tố: nhập khoản điều chỉnh tay vào lần điều chỉnh (kỳ đã khóa vẫn nhận).
    await pay(calcUser).addAdjustment(req, adjustmentRunId, {
      employeeId: empB,
      itemCode: 'RETRO',
      itemType: 'EARNING',
      amount: 1_000_000,
      reason: 'Tăng lương hồi tố tháng 7',
    });
    await pay(calcUser).calculateRun(req, adjustmentRunId);
    await expect(pay(finalizerUser).finalizeRun(req, adjustmentRunId)).rejects.toMatchObject({
      response: { code: 'HRM_PAYROLL_REVIEW_REQUIRED' },
    });
    await pay(calcUser).submitRun(req, adjustmentRunId, {});
    await pay(approverUser).approveRun(req, adjustmentRunId, {});
    const finalized = (await pay(finalizerUser).finalizeRun(req, adjustmentRunId)).data;
    expect(finalized).toMatchObject({ status: 'FINALIZED', runKind: 'ADJUSTMENT' });

    const base = await totalsOf(runId);
    expect(base[empA].net).toBe(BASE - 1_000_000);
    expect(base[empA].adjustment_delta).toBeNull();
    const after = await totalsOf(adjustmentRunId);
    // Lần điều chỉnh có đủ số (kể cả tạm ứng đã trừ), chênh lệch chỉ phần công thiếu.
    expect(after[empA].adv).toBe(1_000_000);
    const halfDay = Math.round(((BASE * 240) / (480 * 20)) * 100) / 100;
    expect(after[empA].adjustment_delta).toMatchObject({ baseRunId: runId, advanceDeductions: 0, netSalary: -halfDay });
    expect(after[empA].adjustment_delta.items).toEqual([
      expect.objectContaining({ itemCode: 'SALARY', delta: -halfDay }),
    ]);
    expect(after[empB].adjustment_delta).toMatchObject({ netSalary: 1_000_000, grossSalary: 1_000_000 });
    const advance = (await pool.query(`SELECT remaining_balance::float AS r, total_deducted_amount::float AS d FROM hrm_schema.salary_advance_requests WHERE id=$1`, [advanceId])).rows[0];
    expect(advance).toEqual({ r: 0, d: 1_000_000 });
    expect(await hasOpenAdjustmentRun(pool, tenantId, payrollPeriodId)).toBe(false);
    await expect(tx((db) => reopenTimesheetPeriod(db, tenantId, timesheetPeriodId, calcUser, 'Lần nữa'))).rejects.toMatchObject({
      status: 400,
    });
  });

  it('phát hành phiếu điều chỉnh chỉ chứa chênh lệch; nhân viên thấy dòng đã lọc, phiếu gốc giữ nguyên', async () => {
    const result = await pay(payerUser).generatePayslips(req, adjustmentRunId);
    expect(result.data.count).toBe(2);
    const own = await new HrmPayrollController(ctx(userB, ['hrm.self.payslip'], empB)).myPayslips(req);
    expect(own.data).toHaveLength(2);
    const [adjustmentSlip, regularSlip] = [
      own.data.find((p) => p.kind === 'ADJUSTMENT')!,
      own.data.find((p) => p.kind === 'REGULAR')!,
    ];
    expect(adjustmentSlip.adjustsPayslipId).toBe(regularSlip.id);
    expect((adjustmentSlip.snapshotJson as any).total.net_salary).toBe(1_000_000);
    expect(adjustmentSlip.lines).toEqual([
      expect.objectContaining({ name: 'Tăng lương hồi tố tháng 7', type: 'EARNING', amount: 1_000_000, change: 'INCREASE' }),
    ]);
    // Phiếu thường: giữ các khoá cũ, thêm lines, không còn snapshot tính toán.
    const snapshot = regularSlip.snapshotJson as any;
    expect(snapshot.period).toMatchObject({ periodCode: 'PAY-2026-07', fromDate: '2026-07-01', toDate: '2026-07-31' });
    expect(Number(snapshot.total.net_salary)).toBe(BASE + 500_000);
    expect(snapshot.items.every((i: Record<string, unknown>) => !('calculation_snapshot' in i))).toBe(true);
    expect(snapshot.items[0]).toEqual(expect.objectContaining({ description: expect.any(String), amount: expect.anything() }));
    expect(regularSlip.lines?.map((l) => l.name)).toEqual(
      expect.arrayContaining(['Lương theo công', 'Thu hồi tạm ứng', 'Thưởng tháng 7']),
    );
    expect(regularSlip.lines?.some((l) => l.type === 'NET_PAY')).toBe(false);
    const viewed = await new HrmPayrollController(ctx(userB, ['hrm.self.payslip'], empB)).markPayslipViewed(req, regularSlip.id);
    expect(viewed.data.status).toBe('VIEWED');
    await expect(
      new HrmPayrollController(ctx(userA, ['hrm.self.payslip'], empA)).markPayslipViewed(req, regularSlip.id),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('xem theo đơn vị: chỉ lần đã chốt, chỉ nhân viên trong phạm vi, không có số tài khoản', async () => {
    const unit = new HrmPayrollController(ctx(userA, ['hrm.payroll.read.unit'], empA));
    const unitSettings = new HrmPayrollSettingsController(ctx(userA, ['hrm.payroll.read.unit'], empA));
    const runs = (await unitSettings.runs(req, payrollPeriodId)).data;
    expect(runs.every((r: Record<string, unknown>) => r.status === 'FINALIZED')).toBe(true);
    const totals = (await unitSettings.totals(req, runId)).data;
    expect(totals.map((t: Record<string, unknown>) => t.employee_id)).toEqual([empA]);
    expect('beneficiary_snapshot' in totals[0]).toBe(false);
    const items = (await unit.listItems(req, runId)).data;
    expect(new Set(items.map((i) => i.employeeId))).toEqual(new Set([empA]));
    expect(items.every((i) => Object.keys(i.calculationSnapshot).length === 0)).toBe(true);
    const slips = (await unit.listPayslips(req, runId)).data;
    expect(slips.map((s) => s.employeeId)).toEqual([empA]);
    expect((slips[0].snapshotJson as any).total.beneficiary_snapshot).toBeUndefined();
    const cancelled = (await pool.query(`SELECT id FROM hrm_schema.payroll_runs WHERE payroll_period_id=$1 AND status='CANCELLED' LIMIT 1`, [payrollPeriodId])).rows[0];
    await expect(unit.getRun(req, cancelled.id)).rejects.toMatchObject({ status: 404 });
    await expect(unit.listItems(req, cancelled.id)).rejects.toMatchObject({ status: 404 });
    await expect(new HrmPayrollController(ctx(userA, ['hrm.self.payslip'], empA)).listPeriods(req)).rejects.toMatchObject({
      status: 403,
    });
    // Màn Bảng lương: theo đơn vị chỉ lần đã chốt, số người và tổng tính trên thuộc cấp.
    const unitView = (await unit.overview(req)).data;
    expect(unitView.scope).toBe('unit');
    const unitRuns = unitView.periods.find((p) => p.id === payrollPeriodId)!.runs;
    expect(unitRuns.length).toBeGreaterThan(0);
    expect(unitRuns.every((r) => r.status === 'FINALIZED' && r.employeeCount === 1)).toBe(true);
    await expect(new HrmPayrollController(ctx(userA, ['hrm.self.payslip'], empA)).overview(req)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('danh sách kỳ của màn Bảng lương: mọi lần tính, người tính/duyệt/chốt, tổng và chênh lệch lần điều chỉnh', async () => {
    const view = (await pay(calcUser).overview(req)).data;
    expect(view.scope).toBe('company');
    const period = view.periods.find((p) => p.id === payrollPeriodId)!;
    expect(period).toMatchObject({ month: '2026-07', fromDate: '2026-07-01' });
    expect(period.runs.map((r) => r.runNo)).toEqual([...period.runs.map((r) => r.runNo)].sort((a, b) => b - a));
    const regular = period.runs.find((r) => r.id === runId)!;
    expect(regular).toMatchObject({
      runKind: 'REGULAR',
      status: 'FINALIZED',
      employeeCount: 2,
      calculatedBy: { userId: calcUser },
      approvedBy: { userId: approverUser },
      finalizedBy: { userId: finalizerUser },
      totalNetDelta: null,
    });
    expect(regular.totalNet).toBeGreaterThan(0);
    const adjustment = period.runs.find((r) => r.id === adjustmentRunId)!;
    expect(adjustment).toMatchObject({ runKind: 'ADJUSTMENT', adjustsRunId: runId, status: 'FINALIZED' });
    expect(typeof adjustment.totalNetDelta).toBe('number');
  });
});

integration('Migration 0104: tenant cũ giữ luồng chốt thẳng, chạy lại không ghi đè (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const legacyTenant = randomUUID();
  const settingsTenant = randomUUID();
  const newTenant = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  const file = 'tenant/hrm/0104-hrm-payroll-review-adjustment.sql';

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of (await registeredMigrations()).filter((p) => p !== file))
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('đặt require_review=false cho tenant đã chốt lương, giữ mặc định bật cho tenant khác; trùng phiếu thì bỏ qua chỉ mục', async () => {
    const period = async (tenant: string, code: string) =>
      (
        await pool.query(
          `INSERT INTO hrm_schema.payroll_periods (tenant_id,period_code,from_date,to_date,payment_date) VALUES ($1,$2,'2025-01-01','2025-01-31','2025-02-05') RETURNING id`,
          [tenant, code],
        )
      ).rows[0].id;
    const legacyRun = (
      await pool.query(
        `INSERT INTO hrm_schema.payroll_runs (tenant_id,payroll_period_id,run_no,status) VALUES ($1,$2,1,'FINALIZED') RETURNING id`,
        [legacyTenant, await period(legacyTenant, 'OLD')],
      )
    ).rows[0].id;
    // Tenant có dòng cấu hình (từ 0026) nhưng chưa chốt lương lần nào.
    await pool.query(`INSERT INTO hrm_schema.payroll_sod_settings (tenant_id,separate_calc_finalize,separate_finalize_publish) VALUES ($1,false,false)`, [
      settingsTenant,
    ]);
    const employee = randomUUID();
    for (const no of ['PS-A', 'PS-B'])
      await pool.query(
        `INSERT INTO hrm_schema.payslips (tenant_id,payroll_run_id,employee_id,payslip_no) VALUES ($1,$2,$3,$4)`,
        [legacyTenant, legacyRun, employee, no],
      );
    const sql = await readFile(resolve(process.cwd(), '../../../migrations', file), 'utf8');
    await pool.query(sql);
    const settings = async () =>
      Object.fromEntries(
        (await pool.query(`SELECT tenant_id, require_review, separate_calc_approve FROM hrm_schema.payroll_sod_settings`)).rows.map((r) => [
          r.tenant_id,
          r,
        ]),
      );
    let rows = await settings();
    expect(rows[legacyTenant]).toMatchObject({ require_review: false, separate_calc_approve: true });
    expect(rows[settingsTenant]).toMatchObject({ require_review: true });
    expect(rows[newTenant]).toBeUndefined();
    expect((await pool.query(`SELECT run_kind FROM hrm_schema.payroll_runs WHERE id=$1`, [legacyRun])).rows[0].run_kind).toBe('REGULAR');
    expect((await pool.query(`SELECT to_regclass('hrm_schema.uq_hrm_payslips_run_employee') AS idx`)).rows[0].idx).toBeNull();
    // Quản trị bật lại bắt buộc duyệt; chạy lại migration không ghi đè.
    await pool.query(`UPDATE hrm_schema.payroll_sod_settings SET require_review=true WHERE tenant_id=$1`, [legacyTenant]);
    await pool.query(`DELETE FROM hrm_schema.payslips WHERE payslip_no='PS-B'`);
    await pool.query(sql);
    rows = await settings();
    expect(rows[legacyTenant].require_review).toBe(true);
    expect((await pool.query(`SELECT to_regclass('hrm_schema.uq_hrm_payslips_run_employee') AS idx`)).rows[0].idx).not.toBeNull();
    // Lần điều chỉnh phải trỏ bản gốc.
    await expect(
      pool.query(`INSERT INTO hrm_schema.payroll_runs (tenant_id,payroll_period_id,run_no,status,run_kind) SELECT tenant_id,payroll_period_id,2,'DRAFT','ADJUSTMENT' FROM hrm_schema.payroll_runs WHERE id=$1`, [
        legacyRun,
      ]),
    ).rejects.toThrow(/payroll_runs_run_kind_check/);
  });
});
