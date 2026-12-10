/**
 * Hồ sơ lương nhân viên → "Thưởng và phát sinh theo tháng": số nhập theo tháng (%KPI, số tiền thực tế) của MỘT nhân viên
 * trong một năm, kèm khoản cần nhập theo chính sách từng tháng và trạng thái khoá của tháng.
 *
 * Chỉ đọc; dùng lại đúng các hàm của bảng nhập theo tháng (`hrm-payroll-variable-inputs.ts`) để khoản cần nhập và luật khoá
 * giống hệt bảng nhập của kỳ. Ghi vẫn qua `PUT payroll-variable-inputs`.
 */
import type {
  HrmEmployeeVariableInputCell,
  HrmEmployeeVariableInputMonth,
  HrmEmployeeVariableInputYear,
  HrmPayItemCategory,
  HrmPayrollVariableInputKind,
} from '@enterprise-platform/contracts-hrm';
import { monthRange, resolveEmployeePaySegments } from '../domain/pay-policy.js';
import { loadEmployeePayFacts, type PayDb } from './hrm-pay-policies.js';
import {
  invalidInput,
  listEmployeeVariableInputs,
  monthInputsLockReason,
  payrollMonthStates,
  variableInputNeeds,
  type VariableInputNeed,
} from './hrm-payroll-variable-inputs.js';

const isoDate = (value: unknown): string | null => {
  if (!value) return null;
  if (value instanceof Date)
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  return String(value).slice(0, 10);
};

/** Các tháng của năm mà nhân viên còn làm việc ít nhất một ngày (theo ngày vào làm và ngày nghỉ việc). */
export function employedMonths(year: string, joinDate: string | null, inactiveFrom: string | null): string[] {
  const months: string[] = [];
  for (let m = 1; m <= 12; m++) {
    const month = `${year}-${String(m).padStart(2, '0')}`;
    const { from, to } = monthRange(month);
    if (joinDate && joinDate > to) continue;
    if (inactiveFrom && inactiveFrom <= from) continue;
    months.push(month);
  }
  return months;
}

export async function getEmployeeVariableInputYear(
  db: PayDb,
  tenantId: string,
  employeeId: string,
  yearValue: unknown,
): Promise<HrmEmployeeVariableInputYear> {
  const year = typeof yearValue === 'string' && /^\d{4}$/.test(yearValue) ? yearValue : null;
  if (!year) throw invalidInput('Năm không hợp lệ (định dạng YYYY)');
  const values = await listEmployeeVariableInputs(db, tenantId, employeeId, year);

  const profile = await db.query(
    `SELECT join_date, inactive_from FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id=$2`,
    [tenantId, employeeId],
  );
  const needsByMonth = new Map<string, VariableInputNeed[]>();
  if (profile.rowCount) {
    const months = employedMonths(year, isoDate(profile.rows[0].join_date), isoDate(profile.rows[0].inactive_from));
    if (months.length) {
      // Nạp dữ kiện chính sách một lần cho cả năm, rồi gộp theo từng tháng như bảng nhập của kỳ.
      const { facts, items } = await loadEmployeePayFacts(db, tenantId, employeeId, `${year}-01-01`, `${year}-12-31`);
      const defs = new Map(items.map((item) => [item.id, item]));
      for (const month of months) {
        const { from, to } = monthRange(month);
        const needs = variableInputNeeds(resolveEmployeePaySegments(facts, from, to, defs), items);
        if (needs.length) needsByMonth.set(month, needs);
      }
    }
  }

  const monthKeys = [...new Set([...needsByMonth.keys(), ...values.map((v) => v.month)])].sort();
  const itemIds = new Set<string>();
  for (const list of needsByMonth.values()) for (const need of list) itemIds.add(need.payItemId);
  for (const value of values) itemIds.add(value.payItemId);
  const itemRows = itemIds.size
    ? (
        await db.query(
          `SELECT id, name, category FROM hrm_schema.pay_items WHERE tenant_id=$1 AND id = ANY($2::uuid[]) ORDER BY sort_order, name`,
          [tenantId, [...itemIds]],
        )
      ).rows
    : [];
  const kindOf = (payItemId: string): HrmPayrollVariableInputKind => {
    for (const list of needsByMonth.values()) {
      const need = list.find((n) => n.payItemId === payItemId);
      if (need) return need.kind;
    }
    return 'ACTUAL';
  };
  const items = itemRows.map((row) => ({
    payItemId: row.id as string,
    payItemName: row.name as string,
    category: row.category as HrmPayItemCategory,
    kind: kindOf(row.id as string),
  }));

  const states = await payrollMonthStates(db, tenantId, monthKeys);
  const months: HrmEmployeeVariableInputMonth[] = monthKeys.map((month) => {
    const needs = needsByMonth.get(month) ?? [];
    const cells: HrmEmployeeVariableInputCell[] = items
      .map((item) => {
        const need = needs.find((n) => n.payItemId === item.payItemId);
        const value = values.find((v) => v.month === month && v.payItemId === item.payItemId);
        if (!need && !value) return null;
        return {
          payItemId: item.payItemId,
          applicable: Boolean(need),
          kind: need?.kind ?? item.kind,
          required: need?.required ?? false,
          value: value?.value ?? null,
          note: value?.note ?? null,
          updatedAt: value?.updatedAt ?? null,
        };
      })
      .filter((cell): cell is HrmEmployeeVariableInputCell => cell !== null);
    const lockReason = monthInputsLockReason(states.get(month));
    return { month, locked: Boolean(lockReason), lockReason, cells };
  });
  return { employeeId, year, items, months };
}
