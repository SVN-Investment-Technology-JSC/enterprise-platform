/**
 * Kiểm tra trước khi tính lương (`GET payroll-periods/:id/precheck`): liệt kê lỗi (chặn tính) và cảnh báo của từng nhân viên
 * để kế toán sửa một lần. Chỉ đọc; dùng lại đúng các hàm nạp và chuẩn bị của bước tính lương (không lặp logic):
 * - số liệu công đã khoá: `loadPayrollTimesheetFactsBatch`;
 * - chế độ chính sách: `preparePolicyEmployee` (thiếu chính sách / hồ sơ lương, xung đột, thiếu %KPI / số bắt buộc);
 * - công thức cũ: chính sách PAYROLL hiệu lực (`resolvePolicy`) và hồ sơ lương từng ngày có ca (`buildPolicyPaySegments`).
 */
import type {
  HrmPayrollPrecheckCode,
  HrmPayrollPrecheckIssue,
  HrmPayrollPrecheckResult,
  HrmPayrollPrecheckSeverity,
} from '@enterprise-platform/contracts-hrm';
import { NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { buildPolicyPaySegments } from '../domain/payroll-policy-segments.js';
import {
  loadPolicyPayrollContext,
  payrollPolicyModeEnabled,
  preparePolicyEmployee,
} from './hrm-payroll-policy-calculation.js';
import { loadPayrollTimesheetFactsBatch } from './hrm-payroll-timesheet-facts.js';
import { decisionAmountIssues } from '../domain/personnel-decision.js';
import { loadDecisionPayrollAmounts } from './hrm-decision-payroll.js';
import { displayDate, isoDate, resolvePolicy } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'>;

export async function payrollPrecheck(db: Db, tenantId: string, periodId: string): Promise<HrmPayrollPrecheckResult> {
  const period = (
    await db.query(
      `SELECT p.id, p.from_date, p.to_date, p.timesheet_period_id, t.status AS timesheet_status
         FROM hrm_schema.payroll_periods p
         LEFT JOIN hrm_schema.timesheet_periods t ON t.id = p.timesheet_period_id AND t.tenant_id = p.tenant_id
        WHERE p.tenant_id=$1 AND p.id=$2`,
      [tenantId, periodId],
    )
  ).rows[0];
  if (!period)
    throw new NotFoundException({ statusCode: 404, code: 'HRM_PAYROLL_PERIOD_NOT_FOUND', message: 'Không tìm thấy kỳ lương' });
  const from = isoDate(period.from_date);
  const to = isoDate(period.to_date);
  const month = to.slice(0, 7);
  const issues: HrmPayrollPrecheckIssue[] = [];
  const add = (
    severity: HrmPayrollPrecheckSeverity,
    code: HrmPayrollPrecheckCode,
    message: string,
    employee?: { id: string; name: string },
  ) => issues.push({ severity, code, employeeId: employee?.id ?? null, employeeName: employee?.name ?? null, message });

  if (period.timesheet_status !== 'LOCKED')
    add('ERROR', 'TIMESHEET_NOT_LOCKED', 'Bảng công của kỳ chưa khoá; khoá bảng công trước khi tính lương');

  const employees = period.timesheet_period_id
    ? (
        await db.query(
          `SELECT DISTINCT t.employee_id, e.join_date, e.inactive_from, d.employee_code, d.full_name, d.bank_account_number
             FROM hrm_schema.timesheets t
             JOIN hrm_schema.employee_profiles e ON e.tenant_id=t.tenant_id AND e.employee_id=t.employee_id
             LEFT JOIN hrm_schema.employee_directory d ON d.tenant_id=t.tenant_id AND d.employee_id=t.employee_id
            WHERE t.tenant_id=$1 AND t.period_id=$2
            ORDER BY d.employee_code, t.employee_id`,
          [tenantId, period.timesheet_period_id],
        )
      ).rows
    : [];
  const ids = employees.map((e) => e.employee_id as string);
  const policyMode = await payrollPolicyModeEnabled(db, tenantId);
  const facts = await loadPayrollTimesheetFactsBatch(db, tenantId, period.timesheet_period_id, ids);
  const context = policyMode
    ? await loadPolicyPayrollContext(db, tenantId, {
        timesheetPeriodId: period.timesheet_period_id,
        from,
        to,
        employeeIds: ids,
        facts,
      })
    : null;
  const decisions = ids.length
    ? await db.query(
        `SELECT employee_id, decision_no, effective_date FROM hrm_schema.personnel_decisions
          WHERE tenant_id=$1 AND employee_id = ANY($2::uuid[]) AND status IN ('APPROVED','APPLY_PENDING')
            AND effective_date BETWEEN $3::date AND $4::date
          ORDER BY effective_date`,
        [tenantId, ids, from, to],
      )
    : { rows: [] as Record<string, any>[] };
  // Công thức cũ: tiền khen thưởng / kỷ luật trong kỳ phải có công thức dùng BONUS_AMOUNT / PENALTY_AMOUNT (đường chính sách
  // kiểm trong preparePolicyEmployee).
  const decisionAmounts = context ? new Map() : await loadDecisionPayrollAmounts(db, tenantId, from, to, ids);

  for (const employee of employees) {
    const id = employee.employee_id as string;
    const who = {
      id,
      name: employee.full_name ? `${employee.full_name}${employee.employee_code ? ` (${employee.employee_code})` : ''}` : id,
    };
    const totals = facts.get(id)!.totals;
    if (context) {
      const prepared = await preparePolicyEmployee(db, context, employee);
      for (const issue of prepared.issues) add(issue.severity, issue.code, issue.message, who);
    } else {
      const policy =
        (await resolvePolicy(db as PoolClient, tenantId, 'PAYROLL', to, id)) ??
        (await resolvePolicy(db as PoolClient, tenantId, 'PAYROLL', from, id));
      if (!policy) add('ERROR', 'MISSING_POLICY', 'Không có công thức lương (chính sách PAYROLL) hiệu lực trong kỳ', who);
      const components = Array.isArray(policy?.config_json?.components) ? (policy.config_json.components as { formula?: string }[]) : [];
      if (policy)
        for (const message of decisionAmountIssues(decisionAmounts.get(id), components.map((c) => c.formula)))
          add('ERROR', 'POLICY_INVALID', message, who);
      const days = facts.get(id)!.days;
      if (!days.some((d) => d.scheduledMinutes > 0))
        add('ERROR', 'MISSING_SCHEDULE', 'Thiếu định mức công trong kỳ (không có ngày nào có ca)', who);
      const profiles = await db.query(
        `SELECT id, effective_from, effective_to, base_salary, currency, salary_type FROM hrm_schema.employee_salary_profiles
          WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('ACTIVE','SUPERSEDED') AND effective_from<=$4::date AND (effective_to IS NULL OR effective_to>=$3::date)`,
        [tenantId, id, from, to],
      );
      // Cùng quy tắc hồ sơ lương từng ngày có ca với bước tính (bỏ phần chính sách, chế độ này dùng công thức cũ).
      const coverage = buildPolicyPaySegments({
        from,
        to,
        policySegments: [],
        profiles: profiles.rows.map((row) => ({
          id: row.id,
          effectiveFrom: isoDate(row.effective_from),
          effectiveTo: row.effective_to ? isoDate(row.effective_to) : null,
          baseSalary: Number(row.base_salary),
          currency: String(row.currency ?? 'VND'),
          salaryType: String(row.salary_type ?? ''),
        })),
        days,
        standardMinutes: 0,
      });
      for (const issue of coverage.issues.filter((i) => i.code !== 'MISSING_POLICY')) add('ERROR', issue.code, issue.message, who);
      if (coverage.salaryProfileIds.length > 1)
        add('WARNING', 'MID_PERIOD_CHANGE', 'Đổi mức lương giữa kỳ: lương tháng tính bình quân theo ngày có ca', who);
    }
    if (totals.abnormalZeroDays > 0)
      add('WARNING', 'ABNORMAL_ZERO_DAYS', `Có ${totals.abnormalZeroDays} ngày bất thường đang tính 0 công`, who);
    if (isoDate(employee.join_date) > from)
      add('WARNING', 'MID_PERIOD_EMPLOYMENT', `Vào làm ngày ${displayDate(employee.join_date)}, giữa kỳ lương`, who);
    if (employee.inactive_from && isoDate(employee.inactive_from) <= to)
      add('WARNING', 'MID_PERIOD_EMPLOYMENT', `Nghỉ việc từ ngày ${displayDate(employee.inactive_from)}, trong kỳ lương`, who);
    if (!String(employee.bank_account_number ?? '').trim())
      add('WARNING', 'MISSING_BANK_ACCOUNT', 'Chưa có số tài khoản ngân hàng để chi lương', who);
    for (const decision of decisions.rows.filter((d) => d.employee_id === id))
      add(
        'WARNING',
        'PENDING_PERSONNEL_DECISION',
        `Quyết định ${decision.decision_no} hiệu lực ngày ${displayDate(decision.effective_date)} chưa được áp dụng`,
        who,
      );
  }
  add(
    'INFO',
    'EMPLOYEE_COUNT',
    `Kỳ có ${employees.length} nhân viên; cách tính: ${policyMode ? 'theo chính sách lương' : 'theo công thức lương'}`,
  );
  const count = (severity: HrmPayrollPrecheckSeverity) => issues.filter((i) => i.severity === severity).length;
  const order: Record<HrmPayrollPrecheckSeverity, number> = { ERROR: 0, WARNING: 1, INFO: 2 };
  return {
    periodId: period.id,
    month,
    mode: policyMode ? 'POLICY' : 'FORMULA',
    issues: issues.sort((a, b) => order[a.severity] - order[b.severity]),
    summary: {
      employees: employees.length,
      errors: count('ERROR'),
      warnings: count('WARNING'),
      infos: count('INFO'),
      ready: count('ERROR') === 0,
    },
  };
}
