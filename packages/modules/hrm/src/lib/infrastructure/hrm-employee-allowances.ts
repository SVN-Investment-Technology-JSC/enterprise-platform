import type { PoolClient } from 'pg';
import {
  PERSONAL_POLICY_MARK,
  allocateEmployeeAllowances,
  type EmployeeAllowanceWindow,
} from '../domain/salary-table.js';
import { isoDate } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'>;

export interface EmployeeAllowanceExtra {
  readonly payItemId: string;
  readonly code: string;
  readonly name: string;
  readonly amount: number;
}

/**
 * Phụ cấp riêng của một nhân viên trong kỳ khi công ty CHƯA dùng chính sách lương (công thức cũ): đọc các chính sách cá nhân do bảng
 * "Mức lương nhân viên" tạo (phân công cấp Nhân viên, có hiệu lực theo ngày). Chỉ đọc dữ liệu của chính nhân viên này; người khác
 * và tham số công thức không bị ảnh hưởng. Khoản không còn thuộc loại phụ cấp / thu nhập thêm bị bỏ qua.
 */
export async function loadEmployeeAllowanceExtras(
  db: Db,
  tenantId: string,
  employeeId: string,
  from: string,
  to: string,
  days: readonly { readonly date: string; readonly scheduledMinutes: number }[],
): Promise<EmployeeAllowanceExtra[]> {
  const { rows } = await db.query(
    `SELECT a.effective_from AS a_from, a.effective_to AS a_to, v.effective_from AS v_from, v.effective_to AS v_to, v.lines
       FROM hrm_schema.pay_policy_assignments a
       JOIN hrm_schema.pay_policies p ON p.id = a.policy_id AND p.tenant_id = a.tenant_id
       JOIN hrm_schema.pay_policy_versions v ON v.policy_id = p.id AND v.tenant_id = p.tenant_id
      WHERE a.tenant_id = $1 AND a.scope_type = 'EMPLOYEE' AND a.scope_ref = $2 AND a.status = 'ACTIVE'
        AND p.status = 'ACTIVE' AND p.description = $3
        AND a.effective_from <= $5::date AND (a.effective_to IS NULL OR a.effective_to >= $4::date)
        AND v.effective_from <= $5::date AND (v.effective_to IS NULL OR v.effective_to >= $4::date)`,
    [tenantId, employeeId, PERSONAL_POLICY_MARK, from, to],
  );
  if (!rows.length) return [];
  const later = (a: string, b: string) => (a > b ? a : b);
  const earlier = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a < b ? a : b);
  const windows: EmployeeAllowanceWindow[] = rows.map((row) => ({
    from: later(isoDate(row.a_from), isoDate(row.v_from)),
    to: earlier(row.a_to ? isoDate(row.a_to) : null, row.v_to ? isoDate(row.v_to) : null),
    lines: Array.isArray(row.lines) ? row.lines : [],
  }));
  const amounts = allocateEmployeeAllowances(windows, days);
  if (!amounts.size) return [];
  const items = await db.query(
    `SELECT id, code, name, category FROM hrm_schema.pay_items WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND category IN ('ALLOWANCE','EARNING')`,
    [tenantId, [...amounts.keys()]],
  );
  return (items.rows as { id: string; code: string; name: string }[])
    .map((item) => ({ payItemId: item.id, code: item.code, name: item.name, amount: amounts.get(item.id) ?? 0 }))
    .filter((extra) => extra.amount > 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}
