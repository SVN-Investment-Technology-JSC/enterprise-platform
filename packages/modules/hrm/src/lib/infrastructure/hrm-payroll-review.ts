import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { payrollAdjustmentDelta, type PayrollAdjustmentDelta } from '../domain/payroll-run-workflow.js';
import { assertLifecycleVersion, lifecycleAudit } from './hrm-lifecycle.js';
import { timesheetFingerprint } from './hrm-payroll-calculation.js';
import { assertPayrollSod } from './hrm-payroll-sod.js';
import { requireText } from './hrm-validation.js';

/**
 * Quy trình bảng lương (GĐ5): gửi duyệt, duyệt/từ chối và lần điều chỉnh sau chốt.
 * Mọi hàm chạy trong giao dịch của người gọi; khoá kỳ rồi đến lần tính (cùng thứ tự với tính/chốt lương).
 */

type Db = Pick<PoolClient, 'query'>;
type Row = Record<string, any>;

const conflict = (code: string, message: string) => new ConflictException({ statusCode: 409, code, message });
const notFound = () =>
  new NotFoundException({ statusCode: 404, code: 'HRM_RUN_NOT_FOUND', message: 'Không tìm thấy lần tính lương' });

/** Khoá kỳ lương và lần tính (FOR UPDATE OF p,r) và trả lần tính kèm trạng thái kỳ, kỳ công. */
export async function lockPayrollRun(db: Db, tenantId: string, runId: string): Promise<Row> {
  const result = await db.query(
    `SELECT r.*,p.status AS period_status,p.timesheet_period_id,p.period_code,p.from_date,p.to_date
       FROM hrm_schema.payroll_runs r
       JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id
      WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF p,r`,
    [tenantId, runId],
  );
  if (!result.rows[0]) throw notFound();
  return result.rows[0];
}

/** Bảng công vẫn khoá và không đổi kể từ lúc tính lương; ngược lại phải tính lại. */
export async function assertPayrollRunFresh(db: Db, tenantId: string, run: Row, action: string): Promise<void> {
  const ts = await db.query(
    `SELECT status FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND id=$2 FOR SHARE`,
    [tenantId, run.timesheet_period_id],
  );
  const stale =
    ts.rows[0]?.status !== 'LOCKED' ||
    (run.timesheet_fingerprint &&
      run.timesheet_fingerprint !== (await timesheetFingerprint(db, tenantId, run.timesheet_period_id)));
  if (stale)
    throw conflict('HRM_PAYROLL_STALE', `Bảng công đã thay đổi sau khi tính lương; cần tính lại lương trước khi ${action}.`);
}

const optionalNote = (value: unknown) =>
  value === undefined || value === null || value === '' ? null : requireText(value, 'Ghi chú', 2000);
const checkVersion = (run: Row, expected: unknown) => {
  if (expected !== undefined && expected !== null && expected !== '') assertLifecycleVersion(run as { updated_at: unknown }, expected);
};
const BUMP = `updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond')`;

/** CALCULATED -> IN_REVIEW. */
export async function submitPayrollRun(
  db: Db,
  tenantId: string,
  runId: string,
  actorId: string,
  body: { note?: unknown; expectedUpdatedAt?: unknown } = {},
): Promise<Row> {
  const note = optionalNote(body.note);
  const run = await lockPayrollRun(db, tenantId, runId);
  if (run.status === 'IN_REVIEW') return run;
  checkVersion(run, body.expectedUpdatedAt);
  if (run.status !== 'CALCULATED')
    throw conflict('HRM_PAYROLL_INVALID_STATE', 'Chỉ gửi duyệt bảng lương đã tính xong (trạng thái Đã tính).');
  await assertPayrollRunFresh(db, tenantId, run, 'gửi duyệt');
  const changed = await db.query(
    `UPDATE hrm_schema.payroll_runs SET status='IN_REVIEW',submitted_by=$3,submitted_at=now(),review_notes=$4,${BUMP} WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenantId, runId, actorId, note],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_RUN_SUBMITTED', runId, { before: pick(run), note });
  return changed.rows[0];
}

/** IN_REVIEW -> APPROVED. Người duyệt khác người tính khi bật `separate_calc_approve`. */
export async function approvePayrollRun(
  db: Db,
  tenantId: string,
  runId: string,
  actorId: string,
  body: { note?: unknown; expectedUpdatedAt?: unknown } = {},
): Promise<Row> {
  const note = optionalNote(body.note);
  const run = await lockPayrollRun(db, tenantId, runId);
  if (run.status === 'APPROVED') return run;
  checkVersion(run, body.expectedUpdatedAt);
  if (run.status !== 'IN_REVIEW')
    throw conflict('HRM_PAYROLL_INVALID_STATE', 'Chỉ duyệt bảng lương đang chờ duyệt.');
  await assertPayrollSod(db, tenantId, runId, 'approve', actorId);
  await assertPayrollRunFresh(db, tenantId, run, 'duyệt');
  const changed = await db.query(
    `UPDATE hrm_schema.payroll_runs SET status='APPROVED',approved_by=$3,approved_at=now(),reviewer_id=$3,reviewed_at=now(),review_notes=COALESCE($4,review_notes),${BUMP} WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenantId, runId, actorId, note],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_RUN_APPROVED', runId, { before: pick(run), note });
  return changed.rows[0];
}

/**
 * IN_REVIEW -> REJECTED, bắt buộc lý do. Cho phép cả từ APPROVED (thu hồi duyệt trước khi chốt) để sửa được bảng
 * lương đã duyệt nhầm mà không phải đổi đầu vào.
 */
export async function rejectPayrollRun(
  db: Db,
  tenantId: string,
  runId: string,
  actorId: string,
  body: { reason?: unknown; expectedUpdatedAt?: unknown } = {},
): Promise<Row> {
  const reason = requireText(body.reason, 'Lý do từ chối', 2000);
  const run = await lockPayrollRun(db, tenantId, runId);
  if (run.status === 'REJECTED' && run.rejection_reason === reason) return run;
  checkVersion(run, body.expectedUpdatedAt);
  if (!['IN_REVIEW', 'APPROVED'].includes(run.status))
    throw conflict('HRM_PAYROLL_INVALID_STATE', 'Chỉ từ chối bảng lương đang chờ duyệt hoặc đã duyệt nhưng chưa chốt.');
  const changed = await db.query(
    `UPDATE hrm_schema.payroll_runs SET status='REJECTED',rejected_by=$3,rejection_reason=$4,reviewer_id=$3,reviewed_at=now(),approved_by=NULL,approved_at=NULL,${BUMP} WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenantId, runId, actorId, reason],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_RUN_REJECTED', runId, { before: pick(run), reason });
  return changed.rows[0];
}

/** Bản đã chốt gần nhất của kỳ (lần thường hoặc lần điều chỉnh đã chốt sau cùng). */
export async function latestFinalizedRun(db: Db, tenantId: string, periodId: string): Promise<Row | undefined> {
  const result = await db.query(
    `SELECT * FROM hrm_schema.payroll_runs WHERE tenant_id=$1 AND payroll_period_id=$2 AND status='FINALIZED'
      ORDER BY finalized_at DESC NULLS LAST, run_no DESC LIMIT 1`,
    [tenantId, periodId],
  );
  return result.rows[0];
}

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

/**
 * Mở lần điều chỉnh (5.8) cho bản đã chốt mới nhất của kỳ: run ADJUSTMENT mới cùng kỳ, run_no kế tiếp, sao chép các
 * khoản điều chỉnh tay của bản gốc. Bản gốc không đổi. Mỗi kỳ chỉ một lần điều chỉnh mở tại một thời điểm.
 */
export async function openPayrollAdjustmentRun(
  db: Db,
  tenantId: string,
  runId: string,
  actorId: string,
  reasonInput: unknown,
): Promise<Row> {
  const reason = requireText(reasonInput, 'Lý do điều chỉnh', 2000);
  const base = await lockPayrollRun(db, tenantId, runId);
  // Khoá mọi lần tính của kỳ (sau khi đã khoá kỳ) để hai người không cùng mở điều chỉnh.
  const runs = await db.query(
    `SELECT id,status,run_kind FROM hrm_schema.payroll_runs WHERE tenant_id=$1 AND payroll_period_id=$2 ORDER BY id FOR UPDATE`,
    [tenantId, base.payroll_period_id],
  );
  if (base.status !== 'FINALIZED')
    throw conflict('HRM_PAYROLL_INVALID_STATE', 'Chỉ mở điều chỉnh cho bảng lương đã chốt.');
  const latest = await latestFinalizedRun(db, tenantId, base.payroll_period_id);
  if (latest?.id !== base.id)
    throw conflict(
      'HRM_PAYROLL_NOT_LATEST',
      'Kỳ này đã có bản chốt mới hơn; mở điều chỉnh từ bản chốt mới nhất.',
    );
  if (runs.rows.some((r) => r.run_kind === 'ADJUSTMENT' && !['FINALIZED', 'CANCELLED'].includes(r.status)))
    throw conflict(
      'HRM_PAYROLL_ADJUSTMENT_OPEN',
      'Kỳ này đang có lần điều chỉnh chưa chốt; hoàn tất hoặc hủy lần đó trước.',
    );
  const created = await db.query(
    `INSERT INTO hrm_schema.payroll_runs (tenant_id,payroll_period_id,run_no,calculation_version,status,run_kind,adjusts_run_id)
     SELECT $1,$2,COALESCE(max(run_no),0)+1,$3,'DRAFT','ADJUSTMENT',$4 FROM hrm_schema.payroll_runs WHERE tenant_id=$1 AND payroll_period_id=$2
     RETURNING *`,
    [tenantId, base.payroll_period_id, base.calculation_version ?? 'HRM_FORMULA_V1', base.id],
  );
  const run = created.rows[0];
  const copied = await db.query(
    `INSERT INTO hrm_schema.payroll_items (tenant_id,payroll_run_id,employee_id,item_code,item_type,description,quantity,rate,amount,source_type,source_id,calculation_snapshot)
     SELECT tenant_id,$3,employee_id,item_code,item_type,description,quantity,rate,amount,source_type,source_id,
            COALESCE(calculation_snapshot,'{}'::jsonb) || jsonb_build_object('copiedFromItemId',id)
       FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND source_type='MANUAL_ADJUSTMENT'
      ORDER BY created_at`,
    [tenantId, base.id, run.id],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_RUN_ADJUSTMENT_OPENED', run.id, {
    adjustsRunId: base.id,
    periodId: base.payroll_period_id,
    periodCode: base.period_code,
    copiedManualAdjustments: copied.rowCount ?? 0,
    reason,
  });
  return run;
}

/**
 * Chốt lần điều chỉnh: tính chênh lệch mỗi nhân viên so với bản chốt gần nhất và ghi vào adjustment_delta.
 * Nhân viên có ở bản trước mà không có ở lần điều chỉnh thì báo lỗi (không tự sinh số âm toàn bộ).
 */
export async function writeAdjustmentDeltas(
  db: Db,
  tenantId: string,
  runId: string,
  baseRunId: string,
): Promise<Map<string, PayrollAdjustmentDelta>> {
  const totals = async (id: string) =>
    (
      await db.query(
        `SELECT t.*,e.full_name,e.employee_code FROM hrm_schema.payroll_employee_totals t
           LEFT JOIN hrm_schema.employee_directory e ON e.tenant_id=t.tenant_id AND e.employee_id=t.employee_id
          WHERE t.tenant_id=$1 AND t.payroll_run_id=$2 ORDER BY t.employee_id`,
        [tenantId, id],
      )
    ).rows as Row[];
  const items = async (id: string) =>
    (
      await db.query(
        `SELECT employee_id,item_code,item_type,description,amount FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 ORDER BY created_at`,
        [tenantId, id],
      )
    ).rows as Row[];
  const before = await totals(baseRunId);
  const after = await totals(runId);
  const beforeItems = await items(baseRunId);
  const afterItems = await items(runId);
  const afterIds = new Set(after.map((t) => t.employee_id));
  const missing = before.filter((t) => !afterIds.has(t.employee_id));
  if (missing.length)
    throw conflict(
      'HRM_PAYROLL_ADJUSTMENT_MISSING_EMPLOYEE',
      `Lần điều chỉnh thiếu nhân viên đã có ở bản chốt trước: ${missing
        .slice(0, 10)
        .map((t) => t.full_name ?? t.employee_id)
        .join(', ')}. Kiểm tra bảng công rồi tính lại.`,
    );
  const result = new Map<string, PayrollAdjustmentDelta>();
  for (const row of after) {
    const delta = payrollAdjustmentDelta(
      baseRunId,
      before.find((t) => t.employee_id === row.employee_id),
      row,
      beforeItems.filter((i) => i.employee_id === row.employee_id) as never,
      afterItems.filter((i) => i.employee_id === row.employee_id) as never,
    );
    result.set(row.employee_id, delta);
    await db.query(
      `UPDATE hrm_schema.payroll_employee_totals SET adjustment_delta=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2`,
      [tenantId, row.id, JSON.stringify(delta)],
    );
  }
  return result;
}

/** Người chỉ có `hrm.payroll.read.unit` không xem được lần tính chưa chốt. */
export function assertRunVisible(run: Row | undefined, fullAccess: boolean): asserts run is Row {
  if (!run || (!fullAccess && run.status !== 'FINALIZED')) throw notFound();
}

export function forbiddenPayrollView(): ForbiddenException {
  return new ForbiddenException({ statusCode: 403, code: 'PERMISSION_DENIED', message: 'Bạn không có quyền xem bảng lương' });
}

function pick(run: Row) {
  return {
    status: run.status,
    run_no: run.run_no,
    run_kind: run.run_kind ?? 'REGULAR',
    payroll_period_id: run.payroll_period_id,
    period_code: run.period_code,
    calculated_by: run.calculated_by ?? null,
    updated_at: run.updated_at,
  };
}
