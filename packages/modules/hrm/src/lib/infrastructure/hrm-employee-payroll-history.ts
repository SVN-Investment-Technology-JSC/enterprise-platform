import type {
  HrmEmployeePayrollItem,
  HrmEmployeePayrollMonth,
} from '@enterprise-platform/contracts-hrm';
import type { Pool, PoolClient } from 'pg';
import { isoDate } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'> | Pool;

/** Loại khoản là khấu trừ (không tính vào thu nhập). */
const DEDUCTION_TYPES = new Set([
  'STATUTORY_DEDUCTION',
  'TAX_DEDUCTION',
  'ADVANCE_DEDUCTION',
  'OTHER_DEDUCTION',
]);

const num = (value: unknown) => (value == null || value === '' ? 0 : Number(value));
const optNum = (value: unknown) => {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Bảng lương theo tháng của MỘT nhân viên, đọc từ kết quả tính lương đã lưu (payroll_runs, payroll_employee_totals,
 * payroll_items). Mỗi kỳ lấy lần tính đã chốt; nếu kỳ chưa chốt và `finalizedOnly` là false thì lấy lần tính mới nhất chưa huỷ.
 * Không đọc thông tin tài khoản nhận lương (beneficiary_snapshot).
 */
export async function loadEmployeePayrollHistory(
  db: Db,
  tenantId: string,
  employeeId: string,
  options: { finalizedOnly: boolean; limit?: number },
): Promise<HrmEmployeePayrollMonth[]> {
  const limit = Math.min(60, Math.max(1, options.limit ?? 24));
  const { rows } = await db.query(
    `SELECT DISTINCT ON (p.id)
            p.id AS period_id, p.period_code, p.from_date, p.to_date, p.payment_date, p.status AS period_status,
            r.id AS run_id, r.run_no, r.status AS run_status,
            t.gross_salary, t.total_allowance, t.total_ot_pay, t.total_statutory_deductions, t.personal_income_tax,
            t.advance_deductions, t.other_deductions, t.net_salary, t.payment_status
       FROM hrm_schema.payroll_employee_totals t
       JOIN hrm_schema.payroll_runs r ON r.id = t.payroll_run_id AND r.tenant_id = t.tenant_id
       JOIN hrm_schema.payroll_periods p ON p.id = r.payroll_period_id AND p.tenant_id = r.tenant_id
      WHERE t.tenant_id = $1 AND t.employee_id = $2
        AND r.status <> 'CANCELLED'
        AND ($3::boolean = false OR r.status = 'FINALIZED')
      ORDER BY p.id, (r.status = 'FINALIZED') DESC, r.run_no DESC`,
    [tenantId, employeeId, options.finalizedOnly],
  );
  const months = (rows as Record<string, unknown>[])
    .sort((a, b) => isoDate(b.from_date).localeCompare(isoDate(a.from_date)))
    .slice(0, limit);
  if (!months.length) return [];
  const items = await db.query(
    `SELECT payroll_run_id, item_type, description, amount, source_type, calculation_snapshot
       FROM hrm_schema.payroll_items
      WHERE tenant_id = $1 AND employee_id = $2 AND payroll_run_id = ANY($3::uuid[])
      ORDER BY created_at, item_code`,
    [tenantId, employeeId, months.map((m) => m.run_id)],
  );
  const byRun = new Map<string, Record<string, unknown>[]>();
  for (const item of items.rows as Record<string, unknown>[]) {
    const key = String(item.payroll_run_id);
    byRun.set(key, [...(byRun.get(key) ?? []), item]);
  }
  return months.map((m) => {
    const runItems = byRun.get(String(m.run_id)) ?? [];
    const inputs = runItems
      .map((i) => (i.calculation_snapshot as { inputs?: Record<string, unknown> } | null)?.inputs)
      .find((value) => value && typeof value === 'object');
    const list: HrmEmployeePayrollItem[] = runItems.map((i) => ({
      itemType: String(i.item_type),
      description: String(i.description ?? ''),
      amount: num(i.amount),
      manual: i.source_type === 'MANUAL_ADJUSTMENT',
    }));
    const bonus = list
      .filter((i) => i.manual && !DEDUCTION_TYPES.has(i.itemType) && i.itemType !== 'NET_PAY')
      .reduce((sum, i) => sum + i.amount, 0);
    return {
      periodId: String(m.period_id),
      periodCode: String(m.period_code),
      fromDate: isoDate(m.from_date),
      toDate: isoDate(m.to_date),
      paymentDate: m.payment_date ? isoDate(m.payment_date) : null,
      periodStatus: String(m.period_status),
      runId: String(m.run_id),
      runNo: Number(m.run_no),
      runStatus: String(m.run_status),
      paidWorkdays: optNum(inputs?.WORKDAY_UNITS),
      standardWorkdays: optNum(inputs?.STANDARD_WORKDAYS),
      grossSalary: num(m.gross_salary),
      totalAllowance: num(m.total_allowance),
      totalOtPay: num(m.total_ot_pay),
      bonusAmount: Math.round(bonus * 100) / 100,
      totalDeductions:
        Math.round(
          (num(m.total_statutory_deductions) +
            num(m.personal_income_tax) +
            num(m.advance_deductions) +
            num(m.other_deductions)) *
            100,
        ) / 100,
      netSalary: num(m.net_salary),
      paymentStatus: String(m.payment_status ?? 'UNPAID'),
      items: list,
    };
  });
}
