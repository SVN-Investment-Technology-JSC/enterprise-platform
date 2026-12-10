import type { PoolClient } from 'pg';

/**
 * Trạng thái điều chỉnh sau chốt của kỳ/tháng lương. Chỉ truy vấn, không import bộ máy tính lương, để
 * hrm-payroll-variable-inputs.ts và hrm-payroll-review.ts cùng dùng mà không tạo vòng import.
 */
type Db = Pick<PoolClient, 'query'>;

/**
 * Có lần điều chỉnh chưa chốt (chưa FINALIZED/CANCELLED) của kỳ lương `periodOrMonth` không.
 * `periodOrMonth`: id kỳ lương (uuid) hoặc tháng 'YYYY-MM' (mọi kỳ lương giao với tháng đó).
 * GĐ4 dùng để mở khoá số nhập của tháng đã chốt trong lúc đang điều chỉnh.
 */
export async function hasOpenAdjustmentRun(db: Db, tenantId: string, periodOrMonth: string): Promise<boolean> {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(periodOrMonth);
  const result = await db.query(
    `SELECT EXISTS(
       SELECT 1 FROM hrm_schema.payroll_runs r
         JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id
        WHERE r.tenant_id=$1 AND r.run_kind='ADJUSTMENT' AND r.status NOT IN ('FINALIZED','CANCELLED')
          AND ${month ? `p.from_date<=(to_date($2,'YYYY-MM')+interval '1 month'-interval '1 day')::date AND p.to_date>=to_date($2,'YYYY-MM')` : 'p.id=$2::uuid'}
     ) AS open`,
    [tenantId, periodOrMonth],
  );
  return result.rows[0]?.open === true;
}

/**
 * Tháng/kỳ đã khoá số liệu lương: đã có lần chốt và KHÔNG có lần điều chỉnh đang mở.
 * `periodOrMonth` như `hasOpenAdjustmentRun`.
 */
export async function isPayrollLockedForInputs(db: Db, tenantId: string, periodOrMonth: string): Promise<boolean> {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(periodOrMonth);
  const result = await db.query(
    `SELECT EXISTS(
       SELECT 1 FROM hrm_schema.payroll_runs r
         JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id
        WHERE r.tenant_id=$1 AND r.status='FINALIZED'
          AND ${month ? `p.from_date<=(to_date($2,'YYYY-MM')+interval '1 month'-interval '1 day')::date AND p.to_date>=to_date($2,'YYYY-MM')` : 'p.id=$2::uuid'}
     ) AS finalized`,
    [tenantId, periodOrMonth],
  );
  if (result.rows[0]?.finalized !== true) return false;
  return !(await hasOpenAdjustmentRun(db, tenantId, periodOrMonth));
}
