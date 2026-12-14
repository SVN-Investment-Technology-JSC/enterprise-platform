import { payrollOvertimeInputs, readOvertimeCompSnapshot } from './hrm-overtime-month.js';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  evaluatePayroll,
  type PayrollComponent,
} from '../domain/payroll-formula.js';
import { displayDate, isoDate, resolvePolicy } from './hrm-time.js';
import { dayCapacityUnits, resolveStandardWork, standardWorkSetting } from '../domain/standard-workdays.js';
import { PAYROLL_TIMESHEET_INPUT_NAMES, payrollTimesheetInputs } from '../domain/payroll-timesheet-facts.js';
import { loadPayrollTimesheetFactsBatch } from './hrm-payroll-timesheet-facts.js';
import { payrollSettledDeductionStatus } from '../domain/payroll-run-workflow.js';
import { loadEmployeeAllowanceExtras } from './hrm-employee-allowances.js';
import { loadDecisionPayrollAmounts, NO_DECISION_AMOUNT } from './hrm-decision-payroll.js';
import { decisionAmountIssues } from '../domain/personnel-decision.js';
import {
  calculatePolicyEmployee,
  loadPolicyPayrollContext,
  PAY_POLICY_CALCULATION_VERSION,
  payrollPolicyModeEnabled,
} from './hrm-payroll-policy-calculation.js';

const vnd = (n: number) =>
  `${new Intl.NumberFormat('vi-VN').format(Math.round(n))} VND`;
/** Names the employee and the offending components instead of a generic error. */
export function negativePayrollMessage(
  employee: { employee_code?: string; full_name?: string } | undefined,
  employeeId: string,
  negatives: ReadonlyArray<{ code: string; name: string; type: string; amount: number }>,
  advanceDue: number,
): string {
  const who = employee?.full_name
    ? `${employee.full_name}${employee.employee_code ? ` (${employee.employee_code})` : ''}`
    : employeeId;
  const detail = negatives
    .map((c) => `${c.name || c.code} = ${vnd(c.amount)}`)
    .join('; ');
  const hint =
    advanceDue > 0
      ? ` Khoản thu hồi tạm ứng trong kỳ là ${vnd(advanceDue)} có thể vượt thu nhập khả dụng; hãy giảm/chuyển lịch thu hồi sang kỳ sau tại Tạm ứng rồi tính lại.`
      : ' Kiểm tra khoản khấu trừ hoặc điều chỉnh thủ công của nhân viên này rồi tính lại.';
  return `Không thể tính lương cho ${who}: thành phần không được âm (${detail}).${hint}`;
}


export const payrollItemTypes = [
  'EARNING',
  'ALLOWANCE',
  'OVERTIME',
  'STATUTORY_DEDUCTION',
  'TAX_DEDUCTION',
  'ADVANCE_DEDUCTION',
  'OTHER_DEDUCTION',
  'NET_PAY',
];
export const payrollSystemInputs = [
  'BASE_SALARY',
  'PRORATED_BASE_PAY',
  'SCHEDULED_MINUTES',
  'STANDARD_PERIOD_MINUTES',
  'STANDARD_WORKDAYS',
  'PAID_MINUTES',
  'WORKED_MINUTES',
  'OT_MINUTES',
  'WEIGHTED_OT_MINUTES',
  'OT_COUNTED_MINUTES',
  'NIGHT_MINUTES',
  'OT_EXCESS_MINUTES',
  'NIGHT_REST_DAYS',
  'LATE_MINUTES',
  'EARLY_MINUTES',
  'WORKDAY_UNITS',
  'ADVANCE_DUE',
  'LEAVE_RECOVERY_DUE',
  'MANUAL_EARNINGS',
  'MANUAL_DEDUCTIONS',
  'REGISTERED_DEPENDENT_COUNT',
  'TRIP_ALLOWANCE_AMOUNT',
  // Tiền khen thưởng / kỷ luật của quyết định nhân sự đã áp dụng có ngày hiệu lực trong kỳ (hrm-decision-payroll.ts).
  'BONUS_AMOUNT',
  'PENALTY_AMOUNT',
  // GĐ4: số liệu từ bảng công đã khoá (ngày nghỉ theo nhóm tính lương, lần đi muộn/về sớm...); chỉ thêm biến.
  ...PAYROLL_TIMESHEET_INPUT_NAMES,
];

/**
 * Dấu vân tay bảng công của kỳ lúc tính lương (số dòng, lần cập nhật mới nhất, tổng phút công/OT/công tác phí).
 * Chốt lương so sánh lại: bảng công đổi sau khi tính thì phải tính lương lại.
 */
export async function timesheetFingerprint(
  db: Pick<PoolClient, 'query'>,
  tenant: string,
  periodId: string,
): Promise<string> {
  const r = await db.query(
    `SELECT count(*)::int AS n,
            COALESCE(max(updated_at)::text,'') AS last_update,
            COALESCE(sum(paid_minutes),0)::text AS paid,
            COALESCE(sum(worked_minutes),0)::text AS worked,
            COALESCE(sum(ot_minutes),0)::text AS ot,
            COALESCE(sum(COALESCE((calculation_snapshot->>'tripAllowanceAmount')::numeric,0)),0)::text AS trip
       FROM hrm_schema.timesheets WHERE tenant_id=$1 AND period_id=$2`,
    [tenant, periodId],
  );
  const x = r.rows[0] ?? {};
  const parts = [x.n, x.last_update, x.paid, x.worked, x.ot, x.trip];
  // Ảnh chụp chính sách làm thêm của kỳ (chỉ có khi đã chốt sau khi bật quy tắc): đổi ảnh thì phải tính lương lại.
  const snapshot = await db.query(
    `SELECT md5((to_jsonb(p)->'policy_snapshot')::text) AS hash FROM hrm_schema.timesheet_periods p WHERE p.tenant_id=$1 AND p.id=$2 AND to_jsonb(p)->'policy_snapshot' IS NOT NULL AND to_jsonb(p)->'policy_snapshot' <> 'null'::jsonb`,
    [tenant, periodId],
  );
  if (snapshot.rows[0]?.hash) parts.push(snapshot.rows[0].hash);
  return parts.join('|');
}

/** Gom lỗi của nhiều nhân viên để người dùng sửa một lần thay vì dừng ở lỗi đầu tiên. */
function aggregatedError(errors: { employee: string; message: string }[]): BadRequestException {
  const shown = errors.slice(0, 20);
  return new BadRequestException({
    code: 'HRM_PAYROLL_EMPLOYEE_ERRORS',
    message:
      errors.length === 1
        ? errors[0].message
        : `Không tính được lương cho ${errors.length} nhân viên: ${shown.map((e) => e.message).join(' | ')}${errors.length > shown.length ? ` | và ${errors.length - shown.length} nhân viên khác` : ''}`,
    errors: errors.map((e) => ({ employeeId: e.employee, message: e.message })),
  });
}

export async function calculatePayroll(
  db: PoolClient,
  tenant: string,
  runId: string,
) {
  const result = await db.query(
    `SELECT r.*,p.timesheet_period_id,p.from_date,p.to_date,t.status AS timesheet_status,to_jsonb(t)->'policy_snapshot' AS overtime_snapshot FROM hrm_schema.payroll_runs r JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id LEFT JOIN hrm_schema.timesheet_periods t ON t.id=p.timesheet_period_id AND t.tenant_id=p.tenant_id WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF r,p`,
    [tenant, runId],
  );
  const run = result.rows[0];
  if (!run) throw new NotFoundException('Không tìm thấy lần tính lương');
  if (['FINALIZED', 'APPROVED', 'IN_REVIEW', 'CANCELLED'].includes(run.status))
    throw new BadRequestException(
      'Lần lương đang chờ duyệt, đã duyệt hoặc đã chốt không được tính lại',
    );
  // Lần điều chỉnh sau chốt: tạm ứng/thu hồi phép đã trừ ở bản chốt được tính lại y như cũ để chênh lệch không hoàn
  // lại hay trừ lần hai; lịch mới chưa trừ (SCHEDULED) để cho kỳ sau. Đường chính sách dùng cùng quy tắc.
  const settledStatus = payrollSettledDeductionStatus(run.run_kind);
  if (run.timesheet_status !== 'LOCKED')
    throw new BadRequestException('Cần bảng công đã khóa');
  const from = isoDate(run.from_date),
    to = isoDate(run.to_date);
  const employees = await db.query(
    `SELECT DISTINCT t.employee_id,e.join_date,e.inactive_from FROM hrm_schema.timesheets t JOIN hrm_schema.employee_profiles e ON e.tenant_id=t.tenant_id AND e.employee_id=t.employee_id WHERE t.tenant_id=$1 AND t.period_id=$2 ORDER BY t.employee_id`,
    [tenant, run.timesheet_period_id],
  );
  if (!employees.rowCount)
    throw new BadRequestException('Bảng công không có nhân viên');
  await db.query(
    `DELETE FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND source_type<>'MANUAL_ADJUSTMENT'`,
    [tenant, runId],
  );
  await db.query(
    `DELETE FROM hrm_schema.payroll_employee_totals WHERE tenant_id=$1 AND payroll_run_id=$2`,
    [tenant, runId],
  );
  // Công chuẩn của kỳ: lớn nhất trong các nhân viên có công cả kỳ; dùng làm mẫu số tính lương theo ngày cho người nghỉ việc giữa kỳ.
  const periodStandard = Number(
    (
      await db.query(
        `SELECT COALESCE(max(total),0) AS standard FROM (SELECT sum(scheduled_minutes) AS total FROM hrm_schema.timesheets WHERE tenant_id=$1 AND period_id=$2 GROUP BY employee_id) x`,
        [tenant, run.timesheet_period_id],
      )
    ).rows[0]?.standard ?? 0,
  );
  const overtimeSnapshot = readOvertimeCompSnapshot(run.overtime_snapshot);
  // Số liệu công đã khoá (biến GĐ4), đọc một lượt cho cả lần tính.
  const timesheetFacts = await loadPayrollTimesheetFactsBatch(
    db,
    tenant,
    run.timesheet_period_id,
    employees.rows.map((e) => e.employee_id),
  );
  // Tenant có phân công chính sách lương ACTIVE: mọi nhân viên tính theo chính sách; không thì công thức cũ.
  const policyContext = (await payrollPolicyModeEnabled(db, tenant))
    ? await loadPolicyPayrollContext(db, tenant, {
        timesheetPeriodId: run.timesheet_period_id,
        from,
        to,
        employeeIds: employees.rows.map((e) => e.employee_id),
        facts: timesheetFacts,
        periodStandardMinutes: periodStandard,
      })
    : null;
  // Tiền khen thưởng / kỷ luật theo quyết định đã áp dụng (đường chính sách nạp trong policyContext).
  const decisionAmounts = policyContext
    ? new Map()
    : await loadDecisionPayrollAmounts(db, tenant, from, to, employees.rows.map((e) => e.employee_id));
  const employeeErrors: { employee: string; message: string }[] = [];
  for (const employee of employees.rows) {
    const employeeId = employee.employee_id;
    try {
    if (policyContext) {
      await calculatePolicyEmployee(
        db,
        policyContext,
        {
          id: runId,
          payroll_period_id: run.payroll_period_id,
          timesheet_period_id: run.timesheet_period_id,
          run_kind: run.run_kind ?? null,
        },
        employee,
        overtimeSnapshot,
        negativePayrollMessage,
      );
      continue;
    }
    const policy = await resolvePolicy(db, tenant, 'PAYROLL', from, employeeId),
      endPolicy = await resolvePolicy(db, tenant, 'PAYROLL', to, employeeId);
    if (!policy && !endPolicy)
      throw new BadRequestException(
        'Không tìm thấy chính sách lương hiệu lực cho nhân viên',
      );
    const activePolicy = (endPolicy || policy)!;
    const config = activePolicy.config_json;
    const components = config.components as PayrollComponent[];
    if (
      !Array.isArray(components) ||
      components.some((c) => !payrollItemTypes.includes(c.type))
    )
      throw new BadRequestException('Thành phần công thức lương không hợp lệ');
    if (components.filter((c) => c.type === 'NET_PAY').length !== 1)
      throw new BadRequestException('Cần đúng một công thức NET_PAY');
    const inputsResult = await db.query(
      `SELECT inputs FROM hrm_schema.payroll_employee_inputs WHERE tenant_id=$1 AND employee_id=$2 AND effective_from<=$3::date ORDER BY effective_from DESC LIMIT 1`,
      [tenant, employeeId, from],
    );
    const custom = (inputsResult.rows[0]?.inputs || {}) as Record<
      string,
      number | string
    >;
    const defaults = (config.inputs || {}) as Record<string, number | string>;
    for (const values of [custom, defaults])
      if (Object.keys(values).some((k) => payrollSystemInputs.includes(k)))
        throw new BadRequestException(
          'Tham số tùy chỉnh không được ghi đè dữ liệu công/lương hệ thống',
        );
    const rows = await db.query(
      `SELECT * FROM hrm_schema.timesheets WHERE tenant_id=$1 AND period_id=$2 AND employee_id=$3 ORDER BY work_date`,
      [tenant, run.timesheet_period_id, employeeId],
    );
    const salary = await db.query(
      `SELECT * FROM hrm_schema.employee_salary_profiles WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('ACTIVE','SUPERSEDED') AND effective_from<=$4::date AND (effective_to IS NULL OR effective_to>=$3::date)`,
      [tenant, employeeId, from, to],
    );
    const sum = (key: string) =>
      rows.rows.reduce((n, r) => n + Number(r[key] || 0), 0);
    const scheduled = sum('scheduled_minutes');
    if (!scheduled)
      throw new BadRequestException(
        `Nhân viên ${employeeId} thiếu định mức công trong kỳ`,
      );
    let weightedSalary = 0,
      prorated = 0;
    // Công chuẩn theo cấu hình lương: động (theo ngày công thực tế của tháng) hoặc cố định (số ngày công / số phút).
    // Công chuẩn động của người vào hoặc nghỉ việc giữa kỳ lấy theo công chuẩn của kỳ để trả theo ngày làm thực tế.
    const partialPeriod =
      isoDate(employee.join_date) > from ||
      (Boolean(employee.inactive_from) && isoDate(employee.inactive_from) <= to);
    const standard = resolveStandardWork(standardWorkSetting(config), {
      scheduledMinutes: scheduled,
      scheduledDays: rows.rows.filter((r) => Number(r.scheduled_minutes) > 0).length,
      scheduledUnits: rows.rows.reduce((n, r) => n + dayCapacityUnits(Number(r.scheduled_minutes)), 0),
      partialPeriod,
      periodStandardMinutes: periodStandard,
    });
    const standardMinutes = standard.minutes;
    if (!Number.isInteger(standardMinutes) || standardMinutes <= 0)
      throw new BadRequestException(
        'Định mức phút chuẩn kỳ lương không hợp lệ',
      );
    for (const day of rows.rows) {
      if (!Number(day.scheduled_minutes)) continue;
      const date = isoDate(day.work_date),
        profiles = salary.rows.filter(
          (p) =>
            isoDate(p.effective_from) <= date &&
            (!p.effective_to || isoDate(p.effective_to) >= date),
        );
      if (profiles.length !== 1)
        throw new BadRequestException(
          `Hồ sơ lương bị thiếu/trùng cho nhân viên ${employeeId}, ngày ${displayDate(date)}`,
        );
      if (profiles[0].currency !== 'VND')
        throw new BadRequestException(
          'Kỳ tính hiện tại yêu cầu VND; cần tách kỳ theo tiền tệ',
        );
      if (config.salaryType !== profiles[0].salary_type)
        throw new BadRequestException(
          'Loại GROSS/NET của hồ sơ lương không khớp cấu hình công thức',
        );
      weightedSalary +=
        (Number(profiles[0].base_salary) * Number(day.scheduled_minutes)) /
        scheduled;
      prorated +=
        (Number(profiles[0].base_salary) * Number(day.paid_minutes)) /
        standardMinutes;
    }
    const advances = await db.query(
      `SELECT COALESCE(sum(d.scheduled_amount),0) AS due FROM hrm_schema.salary_advance_deductions d JOIN hrm_schema.salary_advance_requests a ON a.id=d.advance_request_id AND a.tenant_id=d.tenant_id WHERE d.tenant_id=$1 AND d.payroll_period_id=$2 AND a.employee_id=$3 AND d.status=$4`,
      [tenant, run.payroll_period_id, employeeId, settledStatus],
    );
    const manual = await db.query(
      `SELECT item_type,amount FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3 AND source_type='MANUAL_ADJUSTMENT'`,
      [tenant, runId, employeeId],
    );
    // Thu hồi phép dùng vượt khi nghỉ việc: cộng vào khấu trừ khác của kỳ.
    const leaveRecoveries = await db.query(
      `SELECT id,excess_days,recovery_amount FROM hrm_schema.leave_settlements WHERE tenant_id=$1 AND payroll_period_id=$2 AND employee_id=$3 AND status=$4 ORDER BY id`,
      [tenant, run.payroll_period_id, employeeId, settledStatus],
    );
    const leaveRecoveryDue =
      Math.round(
        leaveRecoveries.rows.reduce(
          (n, r) => n + Number(r.recovery_amount),
          0,
        ) * 100,
      ) / 100;
    const deductions = [
      'STATUTORY_DEDUCTION',
      'TAX_DEDUCTION',
      'ADVANCE_DEDUCTION',
      'OTHER_DEDUCTION',
    ];
    const dependents = await db.query(
      `SELECT id FROM hrm_schema.employee_dependents WHERE tenant_id=$1 AND employee_id=$2 AND effective_from<=$3::date AND (effective_to IS NULL OR effective_to>=$3::date) ORDER BY id`,
      [tenant, employeeId, to],
    );
    const beneficiary = (
      await db.query(
        `SELECT employee_code,full_name,bank_account_number,bank_name,bank_branch FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id=$2`,
        [tenant, employeeId],
      )
    ).rows[0];
    // Công tác phí đã tính khi chốt công (đóng băng theo ngày); thiếu mức hoặc công thức chưa có thành phần thì báo lỗi, không bỏ sót.
    const tripAllowanceTotal = rows.rows.reduce(
      (n, r) => n + Number(r.calculation_snapshot?.tripAllowanceAmount || 0),
      0,
    );
    const missingRate = [
      ...new Set(
        rows.rows.flatMap((r) =>
          Array.isArray(r.calculation_snapshot?.tripAllowanceMissingRate)
            ? (r.calculation_snapshot.tripAllowanceMissingRate as string[])
            : [],
        ),
      ),
    ];
    if (missingRate.length)
      throw new BadRequestException(
        `Chưa cấu hình mức công tác phí cho hình thức ${missingRate.join(', ')}; cấu hình mức rồi tính lại công và lương.`,
      );
    const decisionAmount = decisionAmounts.get(employeeId) ?? NO_DECISION_AMOUNT;
    const decisionIssues = decisionAmountIssues(decisionAmount, components.map((c) => c.formula));
    if (decisionIssues.length)
      throw new BadRequestException(`${beneficiary?.full_name ?? employeeId}: ${decisionIssues.join('; ')}.`);
    const hasTripAllowance = rows.rows.some((r) => Number(r.calculation_snapshot?.tripAllowanceAmount || 0) > 0);
    if (hasTripAllowance && !components.some((c) => String(c.formula ?? '').includes('TRIP_ALLOWANCE_AMOUNT')))
      throw new BadRequestException(
        'Có công tác phí trong kỳ nhưng công thức lương chưa có thành phần dùng TRIP_ALLOWANCE_AMOUNT; thêm thành phần phụ cấp công tác vào công thức rồi tính lại.',
      );
    const input: Record<string, number | string> = {
      ...defaults,
      ...custom,
      REGISTERED_DEPENDENT_COUNT: dependents.rowCount || 0,
      BASE_SALARY: Math.round(weightedSalary * 100) / 100,
      PRORATED_BASE_PAY: Math.round(prorated * 100) / 100,
      SCHEDULED_MINUTES: scheduled,
      STANDARD_PERIOD_MINUTES: standardMinutes,
      STANDARD_WORKDAYS: standard.workdays,
      PAID_MINUTES: sum('paid_minutes'),
      WORKED_MINUTES: sum('worked_minutes'),
      OT_MINUTES: sum('ot_minutes'),
      // Làm thêm tính lương và ca đêm theo chính sách đã chụp khi chốt công; chưa bật quy tắc thì bằng số cũ.
      ...payrollOvertimeInputs(overtimeSnapshot, employeeId, sum('ot_minutes')),
      WEIGHTED_OT_MINUTES:
        Math.round(
          rows.rows.reduce(
            (n, r) =>
              n + Number(r.calculation_snapshot?.weightedOtMinutes || 0),
            0,
          ) * 100,
        ) / 100,
      TRIP_ALLOWANCE_AMOUNT: tripAllowanceTotal,
      LATE_MINUTES: sum('late_minutes'),
      EARLY_MINUTES: sum('early_leave_minutes'),
      WORKDAY_UNITS: Math.round(sum('workday_units') * 100) / 100,
      ADVANCE_DUE: Number(advances.rows[0].due),
      MANUAL_EARNINGS: manual.rows
        .filter((r) => !deductions.includes(r.item_type))
        .reduce((n, r) => n + Number(r.amount), 0),
      LEAVE_RECOVERY_DUE: leaveRecoveryDue,
      MANUAL_DEDUCTIONS:
        manual.rows
          .filter((r) => deductions.includes(r.item_type))
          .reduce((n, r) => n + Number(r.amount), 0) + leaveRecoveryDue,
      BONUS_AMOUNT: decisionAmount.bonus,
      PENALTY_AMOUNT: decisionAmount.penalty,
      ...payrollTimesheetInputs(timesheetFacts.get(employeeId)!.totals),
    };
    let calculated: ReturnType<typeof evaluatePayroll>;
    try {
      calculated = evaluatePayroll(components, input);
    } catch (error) {
      throw new BadRequestException(
        `Công thức nhân viên ${employeeId}: ${error instanceof Error ? error.message : 'không hợp lệ'}`,
      );
    }
    const negatives = calculated.filter((c) => c.amount < 0);
    if (negatives.length)
      throw new BadRequestException(
        negativePayrollMessage(
          beneficiary,
          employeeId,
          negatives,
          Number(input.ADVANCE_DUE),
        ),
      );
    const total = (types: string[]) =>
      Math.round(
        calculated
          .filter((c) => types.includes(c.type))
          .reduce((n, c) => n + c.amount, 0) * 100,
      ) / 100;
    // Phụ cấp riêng của chính nhân viên này (nhập trong bảng Mức lương nhân viên) khi công ty chưa dùng chính sách lương:
    // cộng thẳng vào thu nhập và thực lĩnh, KHÔNG đổi công thức, thuế, bảo hiểm hay kết quả của người khác. Không có thì bằng 0.
    const extras = await loadEmployeeAllowanceExtras(
      db,
      tenant,
      employeeId,
      from,
      to,
      rows.rows.map((r) => ({ date: isoDate(r.work_date), scheduledMinutes: Number(r.scheduled_minutes || 0) })),
    );
    const extraTotal = Math.round(extras.reduce((n, e) => n + e.amount, 0) * 100) / 100;
    const gross =
        total(['EARNING', 'ALLOWANCE', 'OVERTIME']) +
        Number(input.MANUAL_EARNINGS) +
        extraTotal,
      deduction = total(deductions) + Number(input.MANUAL_DEDUCTIONS),
      net = total(['NET_PAY']) + extraTotal;
    if (Math.abs(gross - deduction - net) > 0.011)
      throw new BadRequestException(
        'NET_PAY không khớp tổng thu nhập trừ khấu trừ',
      );
    if (
      Math.abs(total(['ADVANCE_DEDUCTION']) - Number(input.ADVANCE_DUE)) > 0.011
    )
      throw new BadRequestException(
        'Công thức khấu trừ ứng lương không khớp lịch thu hồi',
      );
    for (const item of calculated)
      await db.query(
        `INSERT INTO hrm_schema.payroll_items (tenant_id,payroll_run_id,employee_id,item_code,item_type,description,amount,source_type,policy_version_id,calculation_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,'FORMULA',$8,$9)`,
        [
          tenant,
          runId,
          employeeId,
          item.code,
          item.type,
          item.name,
          item.amount,
          activePolicy.id,
          JSON.stringify({
            formula: item.formula,
            inputs: input,
            components: calculated,
            dependentIds: dependents.rows.map((r) => r.id),
            dependentCutoff: to,
            // Nguồn của công: các đơn đã duyệt tác động tới bảng công của kỳ (truy vết về đơn gốc).
            sources: {
              leaveIds: uniqueIds(rows.rows, 'leaveIds'),
              otIds: uniqueIds(rows.rows, 'otIds'),
              tripIds: uniqueIds(rows.rows, 'tripIds'),
              tripAllowance: rows.rows.flatMap((r) =>
                Array.isArray(r.calculation_snapshot?.tripAllowance)
                  ? (r.calculation_snapshot.tripAllowance as unknown[]).map((t) => ({
                      date: isoDate(r.work_date),
                      ...(t as Record<string, unknown>),
                    }))
                  : [],
              ),
            },
          }),
        ],
      );
    for (const extra of extras)
      await db.query(
        `INSERT INTO hrm_schema.payroll_items (tenant_id,payroll_run_id,employee_id,item_code,item_type,description,amount,source_type,source_id,calculation_snapshot) VALUES ($1,$2,$3,$4,'ALLOWANCE',$5,$6,'EMPLOYEE_ALLOWANCE',$7,$8)`,
        [
          tenant,
          runId,
          employeeId,
          extra.code,
          extra.name,
          extra.amount,
          extra.payItemId,
          JSON.stringify({ employeeAllowance: true, taxed: false, insured: false }),
        ],
      );
    for (const recovery of leaveRecoveries.rows)
      await db.query(
        `INSERT INTO hrm_schema.payroll_items (tenant_id,payroll_run_id,employee_id,item_code,item_type,description,quantity,rate,amount,source_type,source_id) VALUES ($1,$2,$3,'LEAVE_RECOVERY','OTHER_DEDUCTION',$4,$5,$6,$7,'LEAVE_RECOVERY',$8)`,
        [
          tenant,
          runId,
          employeeId,
          `Thu hồi ${Number(recovery.excess_days)} ngày phép dùng vượt khi nghỉ việc`,
          Number(recovery.excess_days),
          Number(recovery.excess_days)
            ? Number(recovery.recovery_amount) / Number(recovery.excess_days)
            : 0,
          Number(recovery.recovery_amount),
          recovery.id,
        ],
      );
    await db.query(
      `INSERT INTO hrm_schema.payroll_employee_totals (tenant_id,payroll_run_id,employee_id,gross_salary,total_allowance,total_ot_pay,total_statutory_deductions,personal_income_tax,advance_deductions,other_deductions,net_salary,beneficiary_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        tenant,
        runId,
        employeeId,
        gross,
        total(['ALLOWANCE']) + extraTotal,
        total(['OVERTIME']),
        total(['STATUTORY_DEDUCTION']),
        total(['TAX_DEDUCTION']),
        total(['ADVANCE_DEDUCTION']),
        total(['OTHER_DEDUCTION']) + Number(input.MANUAL_DEDUCTIONS),
        net,
        JSON.stringify(beneficiary),
      ],
    );
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      const response = error.getResponse();
      employeeErrors.push({
        employee: employeeId,
        message: typeof response === 'string' ? response : String((response as { message?: unknown }).message ?? error.message),
      });
    }
  }
  if (employeeErrors.length) throw aggregatedError(employeeErrors);
  const fingerprint = await timesheetFingerprint(db, tenant, run.timesheet_period_id);
  const updated = await db.query(
    `UPDATE hrm_schema.payroll_runs SET status='CALCULATED',calculation_version=$4,calculated_at=now(),timesheet_fingerprint=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenant, runId, fingerprint, policyContext ? PAY_POLICY_CALCULATION_VERSION : 'HRM_FORMULA_V1'],
  );
  return updated.rows[0];
}

function uniqueIds(rows: Record<string, any>[], key: string): string[] {
  return [
    ...new Set(
      rows.flatMap((r) => (Array.isArray(r.calculation_snapshot?.[key]) ? (r.calculation_snapshot[key] as string[]) : [])),
    ),
  ];
}
