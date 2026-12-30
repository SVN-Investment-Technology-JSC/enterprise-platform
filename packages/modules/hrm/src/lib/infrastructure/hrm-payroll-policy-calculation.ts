/**
 * Tính lương theo chính sách lương chọn sẵn (GĐ4): một bộ máy tính, một nơi lưu kết quả.
 *
 * Chế độ: tenant có ít nhất một phân công chính sách ACTIVE thì MỌI nhân viên của lần tính đi đường chính sách; ngược lại
 * `calculatePayroll` đi đúng đường công thức PAYROLL cũ.
 *
 * Đường chính sách, cho từng nhân viên:
 * 1. Công lấy từ bảng công đã khoá (`loadPayrollTimesheetFactsBatch`), không tính lại công.
 * 2. Đoạn ngày = đoạn chính sách (`resolveEmployeePaySegments`) cắt thêm theo hồ sơ lương hiệu lực (`buildPolicyPaySegments`).
 * 3. Công chuẩn theo cấu hình công chuẩn tháng của Bảng công (`timesheet_standard_policies`), quy đổi như công thức cũ.
 * 4. Dịch chính sách (`compilePayPolicy`), số nhập tháng (KPI_/INPUT_) từ `payroll_variable_inputs`, chạy `evaluatePayroll`.
 * 5. Lưu thành phần khác INFO vào payroll_items (snapshot: công thức, inputs, đoạn ngày, nguồn phân công, phiên bản, diễn giải),
 *    tổng vào payroll_employee_totals (taxable_income, input_snapshot).
 * Thiếu cấu hình (không có chính sách, xung đột, thiếu hồ sơ lương, thiếu %KPI / số bắt buộc) thì báo lỗi nêu tên nhân viên,
 * không tự đoán. `preparePolicyEmployee` dùng chung cho bước Kiểm tra trước khi tính.
 */
import type { HrmPayItem, HrmPayrollPrecheckCode } from '@enterprise-platform/contracts-hrm';
import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  buildSegmentInputs,
  compilePayPolicy,
  PAY_POLICY_CALCULATION_VERSION,
  persistedComponents,
  type PayCompileResult,
} from '../domain/pay-policy-compiler.js';
import { resolveEmployeePaySegments, type PayLineSource } from '../domain/pay-policy.js';
import { buildPolicyPaySegments, type PolicySegmentsResult, type SalaryProfileFact } from '../domain/payroll-policy-segments.js';
import { payrollTimesheetInputs, summarizePayrollTimesheet } from '../domain/payroll-timesheet-facts.js';
import { tieredPenalty } from '../domain/attendance-penalty-tiers.js';
import { evaluatePayroll } from '../domain/payroll-formula.js';
import { payrollSettledDeductionStatus } from '../domain/payroll-run-workflow.js';
import {
  dayCapacityUnits,
  monthStandardSetting,
  resolveStandardWork,
  type StandardWorkResult,
  type StandardWorkSetting,
} from '../domain/standard-workdays.js';
import { payrollOvertimeInputs, type OvertimeCompSnapshot } from './hrm-overtime-month.js';
import { PERSONAL_POLICY_MARK } from '../domain/salary-table.js';
import { loadEmployeePayFacts } from './hrm-pay-policies.js';
import { loadPayrollTimesheetFactsBatch, type PayrollTimesheetFacts } from './hrm-payroll-timesheet-facts.js';
import { loadMonthVariableInputs, type StoredVariableInput } from './hrm-payroll-variable-inputs.js';
import { decisionAmountIssues, type DecisionPayrollAmount } from '../domain/personnel-decision.js';
import { loadDecisionPayrollAmounts, NO_DECISION_AMOUNT } from './hrm-decision-payroll.js';
import { isoDate } from './hrm-time.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

type Db = Pick<PoolClient, 'query'>;

export { PAY_POLICY_CALCULATION_VERSION };

/**
 * Chế độ chính sách: tenant có ít nhất một phân công chính sách lương ACTIVE. Chưa có bảng (schema cũ, chưa chạy hrm 0102)
 * thì là chế độ công thức cũ.
 */
export async function payrollPolicyModeEnabled(db: Db, tenantId: string): Promise<boolean> {
  if (!(await schemaReady(db, `SELECT to_regclass('hrm_schema.pay_policy_assignments') IS NOT NULL AS ready`))) return false;
  // Chính sách cá nhân do bảng "Mức lương nhân viên" tự tạo (phụ cấp riêng từng người) không bật chế độ chính sách cho cả công ty.
  const res = await db.query(
    `SELECT 1 FROM hrm_schema.pay_policy_assignments a JOIN hrm_schema.pay_policies p ON p.id=a.policy_id AND p.tenant_id=a.tenant_id
      WHERE a.tenant_id=$1 AND a.status='ACTIVE' AND p.description IS DISTINCT FROM $2 LIMIT 1`,
    [tenantId, PERSONAL_POLICY_MARK],
  );
  return Boolean(res.rowCount);
}

/**
 * Công chuẩn ở chế độ chính sách: cấu hình công chuẩn tháng của Bảng công (hrm 0052, như màn Bảng công) quy đổi sang
 * cách tính phút chuẩn của công thức cũ (`resolveStandardWork`): FIXED = số ngày cố định × phút trung bình một ngày công,
 * DYNAMIC = tổng phút theo ca (người vào/nghỉ giữa kỳ lấy công chuẩn của kỳ).
 */
export async function payrollStandardSetting(db: Db, tenantId: string, month: string): Promise<StandardWorkSetting> {
  const row = (
    await db.query(
      `SELECT mode, workdays FROM hrm_schema.timesheet_standard_policies
        WHERE tenant_id = $1 AND effective_month <= $2 ORDER BY effective_month DESC LIMIT 1`,
      [tenantId, month],
    )
  ).rows[0];
  const setting = monthStandardSetting(row);
  return { mode: setting.mode, workdays: setting.workdays, minutes: null };
}

export interface PolicyPayrollContext {
  readonly tenantId: string;
  readonly from: string;
  readonly to: string;
  /** Tháng của kỳ lương (tháng ngày cuối kỳ), dùng cho số nhập tháng và công chuẩn. */
  readonly month: string;
  readonly periodStandardMinutes: number;
  readonly standardSetting: StandardWorkSetting;
  readonly facts: ReadonlyMap<string, PayrollTimesheetFacts>;
  readonly variableInputs: ReadonlyMap<string, ReadonlyMap<string, StoredVariableInput>>;
  /** Tiền khen thưởng / kỷ luật theo quyết định đã áp dụng trong kỳ (BONUS_AMOUNT / PENALTY_AMOUNT); thiếu = 0. */
  readonly decisionAmounts?: ReadonlyMap<string, DecisionPayrollAmount>;
}

/** Nạp một lần cho cả lần tính / bước kiểm tra. */
export async function loadPolicyPayrollContext(
  db: Db,
  tenantId: string,
  input: {
    timesheetPeriodId: string;
    from: string;
    to: string;
    employeeIds: readonly string[];
    /** Đã nạp sẵn ở bên gọi thì truyền vào để không đọc lại. */
    facts?: ReadonlyMap<string, PayrollTimesheetFacts>;
    periodStandardMinutes?: number;
  },
): Promise<PolicyPayrollContext> {
  const month = input.to.slice(0, 7);
  const periodStandardMinutes =
    input.periodStandardMinutes ??
    Number(
      (
        await db.query(
          `SELECT COALESCE(max(total),0) AS standard FROM (SELECT sum(scheduled_minutes) AS total FROM hrm_schema.timesheets WHERE tenant_id=$1 AND period_id=$2 GROUP BY employee_id) x`,
          [tenantId, input.timesheetPeriodId],
        )
      ).rows[0]?.standard ?? 0,
    );
  return {
    tenantId,
    from: input.from,
    to: input.to,
    month,
    periodStandardMinutes,
    standardSetting: await payrollStandardSetting(db, tenantId, month),
    facts: input.facts ?? (await loadPayrollTimesheetFactsBatch(db, tenantId, input.timesheetPeriodId, input.employeeIds)),
    variableInputs: await loadMonthVariableInputs(db, tenantId, month, input.employeeIds),
    decisionAmounts: await loadDecisionPayrollAmounts(db, tenantId, input.from, input.to, input.employeeIds),
  };
}

export interface PolicyEmployeeRef {
  readonly employee_id: string;
  readonly join_date?: unknown;
  readonly inactive_from?: unknown;
}

export interface PolicyEmployeeIssue {
  readonly severity: 'ERROR' | 'WARNING';
  readonly code: HrmPayrollPrecheckCode;
  readonly message: string;
}

export interface VariableInputUse {
  readonly name: string;
  readonly payItemId: string;
  readonly payItemName: string;
  readonly kind: 'KPI' | 'ACTUAL';
  readonly required: boolean;
  /** Số đã nhập; null = chưa nhập (tính 0 nếu không bắt buộc). */
  readonly value: number | null;
}

export interface PreparedPolicyEmployee {
  readonly employeeId: string;
  readonly issues: readonly PolicyEmployeeIssue[];
  readonly timesheet: PayrollTimesheetFacts;
  readonly scheduledMinutes: number;
  readonly standard: StandardWorkResult | null;
  readonly segments: PolicySegmentsResult | null;
  readonly items: readonly HrmPayItem[];
  readonly compiled: PayCompileResult | null;
  readonly variables: readonly VariableInputUse[];
  readonly salaryProfiles: readonly (SalaryProfileFact & { salaryType: string })[];
}

const vnMonth = (month: string) => `${month.slice(5, 7)}/${month.slice(0, 4)}`;

/**
 * Chuẩn bị tính lương theo chính sách cho một nhân viên (chỉ đọc). Lỗi cấu hình trả trong `issues` (ERROR) để bước Kiểm tra
 * liệt kê và bước Tính gộp thành lỗi; cảnh báo (đổi lương/chính sách giữa kỳ, hồ sơ NET) là WARNING.
 * `extras`: tổng công tác phí và thu hồi tạm ứng của kỳ (bỏ trống ở bước Kiểm tra).
 */
export async function preparePolicyEmployee(
  db: Db,
  ctx: PolicyPayrollContext,
  employee: PolicyEmployeeRef,
  extras: { tripAllowanceAmount?: number; advanceDue?: number } = {},
): Promise<PreparedPolicyEmployee> {
  const employeeId = employee.employee_id;
  const issues: PolicyEmployeeIssue[] = [];
  const error = (code: HrmPayrollPrecheckCode, message: string) => issues.push({ severity: 'ERROR', code, message });
  const warn = (code: HrmPayrollPrecheckCode, message: string) => issues.push({ severity: 'WARNING', code, message });
  const timesheet = ctx.facts.get(employeeId) ?? { employeeId, days: [], totals: summarizePayrollTimesheet([]) };
  const days = timesheet.days;
  const scheduledMinutes = days.reduce((n, d) => n + Number(d.scheduledMinutes || 0), 0);
  const base = {
    employeeId,
    issues,
    timesheet,
    scheduledMinutes,
    standard: null,
    segments: null,
    items: [] as HrmPayItem[],
    compiled: null,
    variables: [] as VariableInputUse[],
    salaryProfiles: [] as (SalaryProfileFact & { salaryType: string })[],
  };
  if (!scheduledMinutes) {
    error('MISSING_SCHEDULE', 'Thiếu định mức công trong kỳ (không có ngày nào có ca)');
    return base;
  }
  const partialPeriod =
    isoDate(employee.join_date) > ctx.from ||
    (Boolean(employee.inactive_from) && isoDate(employee.inactive_from) <= ctx.to);
  const standard = resolveStandardWork(ctx.standardSetting, {
    scheduledMinutes,
    scheduledDays: days.filter((d) => Number(d.scheduledMinutes) > 0).length,
    scheduledUnits: days.reduce((n, d) => n + dayCapacityUnits(Number(d.scheduledMinutes)), 0),
    partialPeriod,
    periodStandardMinutes: ctx.periodStandardMinutes,
  });
  if (!Number.isInteger(standard.minutes) || standard.minutes <= 0)
    error('POLICY_INVALID', 'Công chuẩn của kỳ không hợp lệ (kiểm tra cấu hình công chuẩn tháng của Bảng công)');

  const profileRows = await db.query(
    `SELECT id, effective_from, effective_to, base_salary, currency, salary_type FROM hrm_schema.employee_salary_profiles
      WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('ACTIVE','SUPERSEDED') AND effective_from<=$4::date AND (effective_to IS NULL OR effective_to>=$3::date)
      ORDER BY effective_from, id`,
    [ctx.tenantId, employeeId, ctx.from, ctx.to],
  );
  const salaryProfiles = profileRows.rows.map((row) => ({
    id: row.id as string,
    effectiveFrom: isoDate(row.effective_from),
    effectiveTo: row.effective_to ? isoDate(row.effective_to) : null,
    baseSalary: Number(row.base_salary),
    currency: String(row.currency ?? 'VND'),
    salaryType: String(row.salary_type ?? ''),
  }));
  const { facts, items } = await loadEmployeePayFacts(db, ctx.tenantId, employeeId, ctx.from, ctx.to);
  const defs = new Map(items.map((item) => [item.id, item]));
  const policySegments = resolveEmployeePaySegments(facts, ctx.from, ctx.to, defs);
  const segments = buildPolicyPaySegments({
    from: ctx.from,
    to: ctx.to,
    policySegments,
    profiles: salaryProfiles,
    days,
    standardMinutes: standard.minutes,
  });
  for (const issue of segments.issues) error(issue.code, issue.message);
  if (segments.salaryProfileIds.length > 1) warn('MID_PERIOD_CHANGE', 'Đổi mức lương giữa kỳ: mỗi đoạn ngày tính theo mức hiệu lực của đoạn');
  if (policySegments.length > 1)
    warn('MID_PERIOD_CHANGE', 'Đổi chính sách, chức vụ hoặc đơn vị giữa kỳ: mỗi đoạn ngày tính theo dòng của đoạn');
  if (salaryProfiles.some((p) => p.salaryType === 'NET'))
    warn(
      'NET_SALARY_PROFILE',
      'Hồ sơ lương loại NET: chính sách lương tính từ mức trong hồ sơ như lương gộp (trước khấu trừ); kiểm tra lại mức lương',
    );

  let compiled: PayCompileResult | null = null;
  const variables: VariableInputUse[] = [];
  if (!issues.some((i) => i.severity === 'ERROR')) {
    try {
      compiled = compilePayPolicy({
        items,
        segments: segments.segments.map((s) => ({ from: s.from, to: s.to, lines: s.lines })),
        tripAllowanceAmount: extras.tripAllowanceAmount,
        advanceDue: extras.advanceDue,
      });
    } catch (e) {
      error('POLICY_INVALID', e instanceof Error ? e.message : 'Chính sách lương không hợp lệ');
    }
    const stored = ctx.variableInputs.get(employeeId);
    for (const v of compiled?.variableInputs ?? []) {
      const value = stored?.get(v.payItemId)?.value ?? null;
      variables.push({ ...v, value });
      if (value === null && v.kind === 'KPI')
        error('MISSING_KPI', `Thiếu %KPI của khoản "${v.payItemName}" tháng ${vnMonth(ctx.month)}`);
      else if (value === null && v.required)
        error('MISSING_REQUIRED_INPUT', `Thiếu số tiền bắt buộc của khoản "${v.payItemName}" tháng ${vnMonth(ctx.month)}`);
    }
    if (compiled)
      for (const message of decisionAmountIssues(
        ctx.decisionAmounts?.get(employeeId),
        compiled.components.map((c) => c.formula),
      ))
        error('POLICY_INVALID', message);
  }
  return { ...base, standard, segments, items, compiled, variables, salaryProfiles };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function uniqueIds(rows: Record<string, any>[], key: string): string[] {
  return [
    ...new Set(
      rows.flatMap((r) => (Array.isArray(r.calculation_snapshot?.[key]) ? (r.calculation_snapshot[key] as string[]) : [])),
    ),
  ];
}

const DEDUCTION_TYPES = ['STATUTORY_DEDUCTION', 'TAX_DEDUCTION', 'ADVANCE_DEDUCTION', 'OTHER_DEDUCTION'];

/** Tên hiển thị của nhân viên trong thông báo lỗi. */
function who(person: { employee_code?: string; full_name?: string } | undefined, employeeId: string) {
  return person?.full_name ? `${person.full_name}${person.employee_code ? ` (${person.employee_code})` : ''}` : employeeId;
}

/**
 * Tính và lưu lương theo chính sách cho một nhân viên trong transaction của `calculatePayroll`.
 * Lỗi của nhân viên ném BadRequestException có tên nhân viên (bên gọi gộp lỗi của cả lần tính).
 */
export async function calculatePolicyEmployee(
  db: Db,
  ctx: PolicyPayrollContext,
  run: { id: string; payroll_period_id: string; timesheet_period_id: string; run_kind?: string | null },
  employee: PolicyEmployeeRef,
  overtimeSnapshot: OvertimeCompSnapshot | null,
  negativeMessage: (
    person: { employee_code?: string; full_name?: string } | undefined,
    employeeId: string,
    negatives: { code: string; name: string; type: string; amount: number }[],
    advanceDue: number,
  ) => string,
): Promise<void> {
  const tenant = ctx.tenantId;
  const runId = run.id;
  const employeeId = employee.employee_id;
  const beneficiary = (
    await db.query(
      `SELECT employee_code,full_name,bank_account_number,bank_name,bank_branch FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id=$2`,
      [tenant, employeeId],
    )
  ).rows[0];
  const name = who(beneficiary, employeeId);
  // Lần điều chỉnh sau chốt đọc tạm ứng / thu hồi phép đã trừ ở bản chốt (như đường công thức cũ).
  const settledStatus = payrollSettledDeductionStatus(run.run_kind);
  const fail = (message: string): never => {
    throw new BadRequestException(`${name}: ${message}`);
  };
  // Dòng công đã khoá (nguồn đơn từ, công tác phí), giống công thức cũ.
  const rows = await db.query(
    `SELECT * FROM hrm_schema.timesheets WHERE tenant_id=$1 AND period_id=$2 AND employee_id=$3 ORDER BY work_date`,
    [tenant, run.timesheet_period_id, employeeId],
  );
  const advances = await db.query(
    `SELECT COALESCE(sum(d.scheduled_amount),0) AS due FROM hrm_schema.salary_advance_deductions d JOIN hrm_schema.salary_advance_requests a ON a.id=d.advance_request_id AND a.tenant_id=d.tenant_id WHERE d.tenant_id=$1 AND d.payroll_period_id=$2 AND a.employee_id=$3 AND d.status=$4`,
    [tenant, run.payroll_period_id, employeeId, settledStatus],
  );
  const advanceDue = Number(advances.rows[0].due);
  const manual = await db.query(
    `SELECT item_type,amount FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3 AND source_type='MANUAL_ADJUSTMENT'`,
    [tenant, runId, employeeId],
  );
  const leaveRecoveries = await db.query(
    `SELECT id,excess_days,recovery_amount FROM hrm_schema.leave_settlements WHERE tenant_id=$1 AND payroll_period_id=$2 AND employee_id=$3 AND status=$4 ORDER BY id`,
    [tenant, run.payroll_period_id, employeeId, settledStatus],
  );
  const leaveRecoveryDue = round2(leaveRecoveries.rows.reduce((n, r) => n + Number(r.recovery_amount), 0));
  const dependents = await db.query(
    `SELECT id FROM hrm_schema.employee_dependents WHERE tenant_id=$1 AND employee_id=$2 AND effective_from<=$3::date AND (effective_to IS NULL OR effective_to>=$3::date) ORDER BY id`,
    [tenant, employeeId, ctx.to],
  );
  const tripAllowanceTotal = rows.rows.reduce((n, r) => n + Number(r.calculation_snapshot?.tripAllowanceAmount || 0), 0);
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
    fail(`Chưa cấu hình mức công tác phí cho hình thức ${missingRate.join(', ')}; cấu hình mức rồi tính lại công và lương.`);

  const prepared = await preparePolicyEmployee(db, ctx, employee, { tripAllowanceAmount: tripAllowanceTotal, advanceDue });
  const errors = prepared.issues.filter((i) => i.severity === 'ERROR');
  if (errors.length) fail(errors.map((e) => e.message).join('; '));
  const compiled = prepared.compiled!;
  const segments = prepared.segments!;
  const standard = prepared.standard!;
  const totals = prepared.timesheet.totals;
  const days = prepared.timesheet.days;
  const sum = (pick: (d: (typeof days)[number]) => number) => days.reduce((n, d) => n + Number(pick(d) || 0), 0);
  const otMinutes = sum((d) => d.otMinutes);
  const manualEarnings = manual.rows.filter((r) => !DEDUCTION_TYPES.includes(r.item_type)).reduce((n, r) => n + Number(r.amount), 0);
  const manualDeductions =
    manual.rows.filter((r) => DEDUCTION_TYPES.includes(r.item_type)).reduce((n, r) => n + Number(r.amount), 0) + leaveRecoveryDue;
  const variableValues = Object.fromEntries(prepared.variables.map((v) => [v.name, v.value ?? 0]));
  // Khoản trừ theo bậc số lần (đi muộn theo khung phút, quên chấm công): tính từ thứ tự các ngày đã khoá.
  const penalties = compiled.computedInputs.map((c) => ({ ...c, result: tieredPenalty(days, c.params) }));
  const penaltyInputs = Object.fromEntries(penalties.map((p) => [p.name, p.result.amount]));
  const decisionAmount = ctx.decisionAmounts?.get(employeeId) ?? NO_DECISION_AMOUNT;
  // Biến hệ thống tính giống công thức cũ (cùng tên, cùng nghĩa), cộng biến công GĐ4, tham số dòng, số liệu đoạn, số nhập tháng.
  const input: Record<string, number> = {
    REGISTERED_DEPENDENT_COUNT: dependents.rowCount || 0,
    BASE_SALARY: segments.weightedSalary,
    PRORATED_BASE_PAY: segments.proratedSalary,
    SCHEDULED_MINUTES: prepared.scheduledMinutes,
    STANDARD_PERIOD_MINUTES: standard.minutes,
    STANDARD_WORKDAYS: standard.workdays,
    PAID_MINUTES: sum((d) => d.paidMinutes),
    WORKED_MINUTES: sum((d) => d.workedMinutes),
    OT_MINUTES: otMinutes,
    ...payrollOvertimeInputs(overtimeSnapshot, employeeId, otMinutes),
    WEIGHTED_OT_MINUTES: round2(sum((d) => d.weightedOtMinutes)),
    TRIP_ALLOWANCE_AMOUNT: tripAllowanceTotal,
    LATE_MINUTES: sum((d) => d.lateMinutes),
    EARLY_MINUTES: sum((d) => d.earlyLeaveMinutes),
    WORKDAY_UNITS: round2(sum((d) => d.workdayUnits)),
    ADVANCE_DUE: advanceDue,
    MANUAL_EARNINGS: manualEarnings,
    LEAVE_RECOVERY_DUE: leaveRecoveryDue,
    MANUAL_DEDUCTIONS: manualDeductions,
    BONUS_AMOUNT: decisionAmount.bonus,
    PENALTY_AMOUNT: decisionAmount.penalty,
    ...payrollTimesheetInputs(totals),
    ...compiled.paramInputs,
    ...penaltyInputs,
    ...buildSegmentInputs(segments.segments.map((s) => s.facts)),
    ...variableValues,
  };
  let calculated: ReturnType<typeof evaluatePayroll>;
  try {
    calculated = evaluatePayroll(compiled.components, input);
  } catch (e) {
    return fail(`Chính sách lương: ${e instanceof Error ? e.message : 'không hợp lệ'}`);
  }
  const negatives = calculated.filter((c) => c.amount < 0);
  if (negatives.length) throw new BadRequestException(negativeMessage(beneficiary, employeeId, negatives, advanceDue));
  const saved = persistedComponents(calculated);
  const total = (types: string[]) => round2(saved.filter((c) => types.includes(c.type)).reduce((n, c) => n + c.amount, 0));
  const gross = total(['EARNING', 'ALLOWANCE', 'OVERTIME']) + manualEarnings;
  const deduction = total(DEDUCTION_TYPES) + manualDeductions;
  const net = total(['NET_PAY']);
  if (Math.abs(gross - deduction - net) > 0.011) fail('NET_PAY không khớp tổng thu nhập trừ khấu trừ');
  if (Math.abs(total(['ADVANCE_DEDUCTION']) - advanceDue) > 0.011) fail('Công thức khấu trừ ứng lương không khớp lịch thu hồi');
  const taxableIncome = compiled.taxableIncomeCode
    ? round2(calculated.find((c) => c.code === compiled.taxableIncomeCode)?.amount ?? 0)
    : 0;

  const segmentSnapshot = segments.segments.map((s) => ({
    from: s.from,
    to: s.to,
    salaryProfileId: s.salaryProfileId,
    positionName: s.positionName,
    unitName: s.unitName,
    facts: s.facts,
  }));
  const compiledByCode = new Map(compiled.components.map((c) => [c.code, c]));
  const timesheetSources = {
    leaveIds: uniqueIds(rows.rows, 'leaveIds'),
    otIds: uniqueIds(rows.rows, 'otIds'),
    tripIds: uniqueIds(rows.rows, 'tripIds'),
    tripAllowance: rows.rows.flatMap((r) =>
      Array.isArray(r.calculation_snapshot?.tripAllowance)
        ? (r.calculation_snapshot.tripAllowance as unknown[]).map((t) => ({ date: isoDate(r.work_date), ...(t as Record<string, unknown>) }))
        : [],
    ),
  };
  const lineSources = (sources: readonly (PayLineSource & { segment: number })[] | undefined) =>
    (sources ?? []).map((source) => ({
      ...source,
      from: segments.segments[source.segment - 1]?.from ?? null,
      to: segments.segments[source.segment - 1]?.to ?? null,
    }));
  for (const item of saved) {
    const component = compiledByCode.get(item.code);
    await db.query(
      `INSERT INTO hrm_schema.payroll_items (tenant_id,payroll_run_id,employee_id,item_code,item_type,description,amount,source_type,policy_version_id,calculation_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,'FORMULA',NULL,$8)`,
      [
        tenant,
        runId,
        employeeId,
        item.code,
        item.type,
        item.name,
        item.amount,
        JSON.stringify({
          calculationVersion: PAY_POLICY_CALCULATION_VERSION,
          formula: item.formula,
          explanation: component?.explanation ?? null,
          role: component?.role ?? null,
          payItemId: component?.payItemId ?? null,
          // Nguồn phân công của khoản: mức áp dụng, chính sách, phiên bản (versionId) theo từng đoạn ngày.
          policySources: lineSources(component?.sources),
          segments: segmentSnapshot,
          inputs: input,
          components: calculated.map((c) => ({ ...c, explanation: compiledByCode.get(c.code)?.explanation ?? null })),
          dependentIds: dependents.rows.map((r) => r.id),
          dependentCutoff: ctx.to,
          sources: timesheetSources,
        }),
      ],
    );
  }
  for (const recovery of leaveRecoveries.rows)
    await db.query(
      `INSERT INTO hrm_schema.payroll_items (tenant_id,payroll_run_id,employee_id,item_code,item_type,description,quantity,rate,amount,source_type,source_id) VALUES ($1,$2,$3,'LEAVE_RECOVERY','OTHER_DEDUCTION',$4,$5,$6,$7,'LEAVE_RECOVERY',$8)`,
      [
        tenant,
        runId,
        employeeId,
        `Thu hồi ${Number(recovery.excess_days)} ngày phép dùng vượt khi nghỉ việc`,
        Number(recovery.excess_days),
        Number(recovery.excess_days) ? Number(recovery.recovery_amount) / Number(recovery.excess_days) : 0,
        Number(recovery.recovery_amount),
        recovery.id,
      ],
    );
  // Đầu vào đã dùng: lần lương đã chốt giữ nguyên số này dù hồ sơ lương, chính sách hay số nhập đổi về sau.
  const inputSnapshot = {
    calculationVersion: PAY_POLICY_CALCULATION_VERSION,
    period: { from: ctx.from, to: ctx.to, month: ctx.month },
    standard: { mode: standard.mode, minutes: standard.minutes, workdays: standard.workdays },
    salaryProfiles: prepared.salaryProfiles.filter((p) => segments.salaryProfileIds.includes(p.id)),
    segments: segments.segments.map((s) => ({
      ...segmentSnapshot.find((x) => x.from === s.from)!,
      lines: s.lines.map((line) => ({
        payItemId: line.payItemId,
        payItemName: prepared.items.find((i) => i.id === line.payItemId)?.name ?? null,
        method: line.method,
        params: line.params,
        source: line.source,
      })),
      excluded: s.excluded.map((line) => ({ payItemId: line.payItemId, source: line.source })),
    })),
    variableInputs: prepared.variables,
    // Từng lần bị trừ của khoản trừ theo bậc (ngày, số phút muộn, lần thứ mấy, số tiền) để giải thích trên phiếu lương.
    penalties: penalties.map((p) => ({ payItemId: p.payItemId, payItemName: p.payItemName, amount: p.result.amount, events: p.result.events })),
    // Quyết định khen thưởng / kỷ luật đã đưa tiền vào kỳ (BONUS_AMOUNT / PENALTY_AMOUNT).
    decisionAmounts: decisionAmount,
    timesheet: { totals, days: days.length },
  };
  await db.query(
    `INSERT INTO hrm_schema.payroll_employee_totals (tenant_id,payroll_run_id,employee_id,gross_salary,total_allowance,total_ot_pay,total_statutory_deductions,personal_income_tax,advance_deductions,other_deductions,net_salary,taxable_income,beneficiary_snapshot,input_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      tenant,
      runId,
      employeeId,
      gross,
      total(['ALLOWANCE']),
      total(['OVERTIME']),
      total(['STATUTORY_DEDUCTION']),
      total(['TAX_DEDUCTION']),
      total(['ADVANCE_DEDUCTION']),
      total(['OTHER_DEDUCTION']) + manualDeductions,
      net,
      taxableIncome,
      JSON.stringify(beneficiary),
      JSON.stringify(inputSnapshot),
    ],
  );
}

/**
 * Số nhập tháng đã dùng khi tính (input_snapshot.variableInputs) còn khớp số hiện tại không. Chốt lương gọi hàm này:
 * số nhập đổi sau khi tính thì phải tính lại (dấu vân tay bảng công giữ nguyên, kiểm tra riêng).
 */
export async function variableInputsChangedSinceCalculation(db: Db, tenantId: string, runId: string, month: string): Promise<boolean> {
  const totals = await db.query(
    `SELECT employee_id, input_snapshot->'variableInputs' AS used FROM hrm_schema.payroll_employee_totals
      WHERE tenant_id=$1 AND payroll_run_id=$2 AND input_snapshot IS NOT NULL`,
    [tenantId, runId],
  );
  if (!totals.rowCount) return false;
  const current = await loadMonthVariableInputs(
    db,
    tenantId,
    month,
    totals.rows.map((row) => row.employee_id as string),
  );
  for (const row of totals.rows) {
    const used = Array.isArray(row.used) ? (row.used as VariableInputUse[]) : [];
    for (const v of used) {
      const now = current.get(row.employee_id)?.get(v.payItemId)?.value ?? null;
      if (now !== (v.value === null ? null : Number(v.value))) return true;
    }
  }
  return false;
}
