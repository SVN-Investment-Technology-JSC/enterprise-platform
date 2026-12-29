import type { HrmDecisionCurrentAllowance } from '@enterprise-platform/contracts-hrm';
import type { PoolClient } from 'pg';
import { candidatesOnDate, resolvePayLines } from '../domain/pay-policy.js';
import { buildSalaryAllowances } from '../domain/salary-table.js';
import { loadPayFactsForEmployees } from './hrm-pay-policies.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

type Queryable = Pick<PoolClient, 'query'>;

/**
 * Phụ cấp đang áp cho nhân viên tại một ngày (gộp chính sách chung và phụ cấp riêng như bảng "Mức lương nhân viên") cùng
 * danh mục khoản phụ cấp chọn được. Tenant chưa có danh mục khoản lương thì rỗng.
 */
export async function loadCurrentAllowances(
  db: Queryable,
  tenantId: string,
  employeeId: string,
  date: string,
  baseSalary: number | null,
): Promise<{ allowances: HrmDecisionCurrentAllowance[]; items: { id: string; name: string }[] }> {
  if (!(await schemaReady(db, `SELECT to_regclass('hrm_schema.pay_policy_assignments') IS NOT NULL AS ready`))) return { allowances: [], items: [] };
  const { facts, items, personalPolicyIds } = await loadPayFactsForEmployees(db, tenantId, [employeeId], date);
  const own = facts.get(employeeId);
  const defs = new Map(items.map((item) => [item.id, item]));
  const lines = own ? resolvePayLines(candidatesOnDate(own, date).levels, date, defs).lines : [];
  const { allowances } = buildSalaryAllowances(
    lines,
    new Map(items.map((item) => [item.id, item.category])),
    baseSalary,
    personalPolicyIds,
  );
  return {
    allowances: allowances.map((a) => ({
      payItemId: a.payItemId,
      name: defs.get(a.payItemId)?.name ?? '',
      amount: a.monthlyAmount,
    })),
    items: items
      .filter((item) => item.status === 'ACTIVE' && (item.category === 'ALLOWANCE' || allowances.some((a) => a.payItemId === item.id)))
      .map((item) => ({ id: item.id, name: item.name })),
  };
}
