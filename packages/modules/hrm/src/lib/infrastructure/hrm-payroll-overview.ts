/**
 * Danh sách kỳ lương theo tháng cho màn "Bảng lương" (`GET payroll-overview`): mỗi kỳ kèm các lần tính, người tính /
 * gửi duyệt / duyệt / chốt và tổng số người, tổng thực lĩnh. Một lần đọc thay cho gọi từng kỳ, từng lần tính.
 *
 * Phạm vi xem như `payrollViewScope`: `employeeIds = null` là toàn công ty; có danh sách thì chỉ kỳ và lần tính đã chốt,
 * tổng chỉ tính trên các nhân viên đó. Cột của hrm 0104 (run_kind, submitted_*) đọc qua to_jsonb để không lỗi khi chưa chạy.
 */
import type {
  HrmPayrollActor,
  HrmPayrollOverview,
  HrmPayrollPeriodOverview,
  HrmPayrollRunSummary,
} from '@enterprise-platform/contracts-hrm';
import type { PoolClient } from 'pg';
import { timestamp } from './hrm-lifecycle.js';
import { isoDate } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'>;
type Row = Record<string, any>;

const ACTOR_COLUMNS = ['calculated_by', 'submitted_by', 'approved_by', 'rejected_by', 'finalized_by'] as const;

const num = (value: unknown) => Math.round(Number(value ?? 0) * 100) / 100;
const time = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

export async function listPayrollOverview(
  db: Db,
  tenantId: string,
  employeeIds: readonly string[] | null,
): Promise<HrmPayrollOverview> {
  const unit = employeeIds !== null;
  const periods = (
    await db.query(
      `SELECT p.* FROM hrm_schema.payroll_periods p WHERE p.tenant_id=$1${
        unit
          ? ` AND EXISTS(SELECT 1 FROM hrm_schema.payroll_runs r WHERE r.tenant_id=p.tenant_id AND r.payroll_period_id=p.id AND r.status='FINALIZED')`
          : ''
      } ORDER BY p.to_date DESC, p.from_date DESC`,
      [tenantId],
    )
  ).rows as Row[];
  if (!periods.length) return { scope: unit ? 'unit' : 'company', periods: [] };
  const periodIds = periods.map((p) => p.id as string);
  const runs = (
    await db.query(
      `SELECT r.id, r.payroll_period_id, r.run_no, r.status, r.calculation_version, r.updated_at, r.calculated_at,
              r.approved_at, r.approved_by, r.rejected_by, r.rejection_reason, r.review_notes, r.finalized_at, r.finalized_by,
              to_jsonb(r)->>'calculated_by' AS calculated_by,
              COALESCE(to_jsonb(r)->>'run_kind','REGULAR') AS run_kind,
              to_jsonb(r)->>'adjusts_run_id' AS adjusts_run_id,
              to_jsonb(r)->>'submitted_by' AS submitted_by,
              to_jsonb(r)->>'submitted_at' AS submitted_at
         FROM hrm_schema.payroll_runs r
        WHERE r.tenant_id=$1 AND r.payroll_period_id = ANY($2::uuid[])${unit ? ` AND r.status='FINALIZED'` : ''}
        ORDER BY r.run_no DESC`,
      [tenantId, periodIds],
    )
  ).rows as Row[];
  const runIds = runs.map((r) => r.id as string);
  const totals = runIds.length
    ? ((
        await db.query(
          `SELECT t.payroll_run_id, count(*)::int AS employees, COALESCE(sum(t.gross_salary),0) AS gross,
                  COALESCE(sum(t.net_salary),0) AS net,
                  sum((to_jsonb(t)->'adjustment_delta'->>'netSalary')::numeric) AS net_delta,
                  count(*) FILTER (WHERE t.payment_status='PAID')::int AS paid
             FROM hrm_schema.payroll_employee_totals t
            WHERE t.tenant_id=$1 AND t.payroll_run_id = ANY($2::uuid[])${unit ? ' AND t.employee_id = ANY($3::uuid[])' : ''}
            GROUP BY t.payroll_run_id`,
          unit ? [tenantId, runIds, employeeIds] : [tenantId, runIds],
        )
      ).rows as Row[])
    : [];
  const payslips = runIds.length
    ? ((
        await db.query(
          `SELECT s.payroll_run_id, count(*)::int AS n FROM hrm_schema.payslips s
            WHERE s.tenant_id=$1 AND s.payroll_run_id = ANY($2::uuid[])${unit ? ' AND s.employee_id = ANY($3::uuid[])' : ''}
            GROUP BY s.payroll_run_id`,
          unit ? [tenantId, runIds, employeeIds] : [tenantId, runIds],
        )
      ).rows as Row[])
    : [];
  const userIds = [...new Set(runs.flatMap((r) => ACTOR_COLUMNS.map((c) => r[c] as string | null)).filter(Boolean))] as string[];
  const names = new Map<string, string>();
  if (userIds.length) {
    const people = await db.query(
      `SELECT DISTINCT ON (user_id) user_id, full_name FROM hrm_schema.employee_directory
        WHERE tenant_id=$1 AND user_id = ANY($2::uuid[]) ORDER BY user_id, deleted_at NULLS FIRST`,
      [tenantId, userIds],
    );
    for (const row of people.rows) if (row.full_name) names.set(row.user_id, row.full_name);
  }
  const actor = (id: unknown): HrmPayrollActor | null =>
    typeof id === 'string' && id ? { userId: id, name: names.get(id) ?? null } : null;
  const totalsOf = new Map(totals.map((t) => [t.payroll_run_id as string, t]));
  const payslipsOf = new Map(payslips.map((s) => [s.payroll_run_id as string, Number(s.n)]));

  const summary = (r: Row): HrmPayrollRunSummary => {
    const t = totalsOf.get(r.id);
    const adjustment = r.run_kind === 'ADJUSTMENT';
    return {
      id: r.id,
      runNo: Number(r.run_no),
      runKind: adjustment ? 'ADJUSTMENT' : 'REGULAR',
      adjustsRunId: r.adjusts_run_id ?? null,
      status: r.status,
      calculationVersion: String(r.calculation_version ?? ''),
      updatedAt: timestamp(r.updated_at),
      calculatedAt: time(r.calculated_at),
      calculatedBy: actor(r.calculated_by),
      submittedAt: time(r.submitted_at),
      submittedBy: actor(r.submitted_by),
      approvedAt: time(r.approved_at),
      approvedBy: actor(r.approved_by),
      rejectedBy: actor(r.rejected_by),
      rejectionReason: r.rejection_reason ?? null,
      reviewNotes: r.review_notes ?? null,
      finalizedAt: time(r.finalized_at),
      finalizedBy: actor(r.finalized_by),
      employeeCount: Number(t?.employees ?? 0),
      totalGross: num(t?.gross),
      totalNet: num(t?.net),
      totalNetDelta: adjustment && r.status === 'FINALIZED' && t?.net_delta !== null && t?.net_delta !== undefined ? num(t.net_delta) : null,
      paidCount: Number(t?.paid ?? 0),
      payslipCount: payslipsOf.get(r.id) ?? 0,
    };
  };

  const result: HrmPayrollPeriodOverview[] = periods.map((p) => {
    const toDate = isoDate(p.to_date);
    return {
      id: p.id,
      periodCode: p.period_code,
      month: toDate.slice(0, 7),
      fromDate: isoDate(p.from_date),
      toDate,
      paymentDate: p.payment_date ? isoDate(p.payment_date) : '',
      status: p.status,
      timesheetPeriodId: p.timesheet_period_id ?? null,
      updatedAt: timestamp(p.updated_at),
      runs: runs.filter((r) => r.payroll_period_id === p.id).map(summary),
    };
  });
  return { scope: unit ? 'unit' : 'company', periods: result };
}
