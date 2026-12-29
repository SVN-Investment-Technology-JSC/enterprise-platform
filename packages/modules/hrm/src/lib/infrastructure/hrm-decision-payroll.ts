/**
 * Tiền khen thưởng / kỷ luật vào bảng lương. Nguồn duy nhất là quyết định nhân sự ĐÃ ÁP DỤNG, chọn "vào kỳ lương", có ngày
 * hiệu lực trong kỳ: bảng lương đọc tổng theo người thành biến hệ thống
 *   BONUS_AMOUNT   = Σ tiền các quyết định khen thưởng (REWARD) của người đó trong kỳ,
 *   PENALTY_AMOUNT = Σ tiền các quyết định kỷ luật (DISCIPLINE) của người đó trong kỳ.
 * Nhiều quyết định cùng kỳ tự cộng dồn; hủy quyết định (CANCELLED) là tự gỡ khỏi kỳ. Áp dụng / hủy đã chặn kỳ lương đã chốt
 * và đưa lần tính đang mở về nháp (hrm-decision-effects.ts), nên số đã chốt không đổi.
 */
import type { PoolClient } from 'pg';
import { type DecisionPayrollAmount, sumDecisionPayrollAmounts } from '../domain/personnel-decision.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

type Db = Pick<PoolClient, 'query'>;

export const NO_DECISION_AMOUNT: DecisionPayrollAmount = { bonus: 0, penalty: 0, sources: [] };

/** Tổng tiền thưởng / phạt theo nhân viên cho kỳ [from, to]. Tenant chưa chạy hrm 0111 thì rỗng. */
export async function loadDecisionPayrollAmounts(
  db: Db,
  tenantId: string,
  from: string,
  to: string,
  employeeIds: readonly string[],
): Promise<Map<string, DecisionPayrollAmount>> {
  if (!employeeIds.length) return new Map();
  if (!(await schemaReady(db, `SELECT to_regclass('hrm_schema.personnel_decision_members') IS NOT NULL AS ready`))) return new Map();
  const { rows } = await db.query(
    `SELECT m.employee_id, d.id AS decision_id, d.decision_no, d.decision_type, m.amount
       FROM hrm_schema.personnel_decisions d
       JOIN hrm_schema.personnel_decision_members m ON m.decision_id = d.id AND m.tenant_id = d.tenant_id
      WHERE d.tenant_id = $1 AND d.status = 'APPLIED' AND d.payroll_mode = 'PAYROLL'
        AND d.decision_type IN ('REWARD','DISCIPLINE')
        AND d.effective_date BETWEEN $2::date AND $3::date
        AND m.employee_id = ANY($4::uuid[])
      ORDER BY d.effective_date, d.decision_no`,
    [tenantId, from, to, [...employeeIds]],
  );
  return sumDecisionPayrollAmounts(
    rows.map((row) => ({
      employeeId: row.employee_id as string,
      decisionId: row.decision_id as string,
      decisionNo: row.decision_no as string,
      type: row.decision_type as string,
      amount: row.amount === null ? null : Number(row.amount),
    })),
  );
}
