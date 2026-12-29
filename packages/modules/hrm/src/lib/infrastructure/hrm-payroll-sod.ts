import { ForbiddenException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { schemaReady } from '@enterprise-platform/adapter-database';

/**
 * Phân tách nhiệm vụ lương (SoD). Cấu hình trong hrm_schema.payroll_sod_settings:
 * - separate_calc_finalize: người chốt phải khác người tính.
 * - separate_finalize_publish: người phát hành phiếu lương/ghi nhận chi trả phải khác người chốt.
 * - separate_calc_approve (0104): người duyệt bảng lương phải khác người tính.
 * - require_review (0104): bắt buộc duyệt trước khi chốt. Không phải SoD nhưng cùng bảng cấu hình.
 * Không có dòng cấu hình = tenant mới = BẬT. Tenant cũ được migration 0026 gán FALSE.
 * Nếu migration 0026 chưa chạy (chưa có bảng) thì bỏ qua hoàn toàn để không làm hỏng luồng lương hiện tại.
 */
export type PayrollSodStep = 'approve' | 'finalize' | 'publish' | 'pay';
export interface PayrollSodSettings {
  separateCalcFinalize: boolean;
  separateFinalizePublish: boolean;
  /** Thiếu (dữ liệu cũ/test) = bật. */
  separateCalcApprove?: boolean;
  /** Thiếu = không bắt buộc duyệt (hành vi cũ); tenant mới chưa có dòng cấu hình = bắt buộc. */
  requireReview?: boolean;
}
export interface PayrollSodRun {
  calculated_by?: string | null;
  finalized_by?: string | null;
}

export const SOD_CODE = 'SEGREGATION_OF_DUTIES';

export async function payrollSodReady(db: Pick<PoolClient, 'query'>) {
  return schemaReady(
    db,
    `SELECT to_regclass('hrm_schema.payroll_sod_settings') IS NOT NULL
       AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='hrm_schema' AND table_name='payroll_runs' AND column_name='calculated_by') AS ready`,
  );
}

export async function loadPayrollSod(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
): Promise<PayrollSodSettings> {
  const r = await db.query(
    // Cột của 0104 đọc qua to_jsonb để bản chưa chạy 0104 vẫn đọc được (mặc định bật).
    `SELECT separate_calc_finalize,separate_finalize_publish,to_jsonb(s)->'require_review' AS require_review,to_jsonb(s)->'separate_calc_approve' AS separate_calc_approve FROM hrm_schema.payroll_sod_settings s WHERE tenant_id=$1`,
    [tenantId],
  );
  const row = r.rows[0];
  return row
    ? {
        separateCalcFinalize: row.separate_calc_finalize === true,
        separateFinalizePublish: row.separate_finalize_publish === true,
        // Cột chưa có (chưa chạy 0104) thì giữ hành vi cũ: không bắt buộc duyệt.
        requireReview: row.require_review === true,
        separateCalcApprove: row.separate_calc_approve !== false,
      }
    : {
        separateCalcFinalize: true,
        separateFinalizePublish: true,
        requireReview: true,
        separateCalcApprove: true,
      };
}

/** Thuần: trả thông báo vi phạm hoặc null. Thiếu dữ liệu người thực hiện (dữ liệu cũ) thì không chặn. */
export function payrollSodViolation(
  settings: PayrollSodSettings,
  step: PayrollSodStep,
  actorId: string,
  run: PayrollSodRun,
): string | null {
  if (
    step === 'approve' &&
    settings.separateCalcApprove !== false &&
    run.calculated_by &&
    run.calculated_by === actorId
  )
    return 'Người tính lương không được tự duyệt bảng lương của mình. Cần người khác duyệt.';
  if (
    step === 'finalize' &&
    settings.separateCalcFinalize &&
    run.calculated_by &&
    run.calculated_by === actorId
  )
    return 'Người tính lương không được tự chốt cùng lần lương. Cần người khác chốt.';
  if (
    (step === 'publish' || step === 'pay') &&
    settings.separateFinalizePublish &&
    run.finalized_by &&
    run.finalized_by === actorId
  )
    return step === 'publish'
      ? 'Người chốt lương không được tự phát hành phiếu lương. Cần người khác phát hành.'
      : 'Người chốt lương không được tự ghi nhận chi trả. Cần người khác thực hiện.';
  return null;
}

export async function assertPayrollSod(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
  runId: string,
  step: PayrollSodStep,
  actorId: string,
) {
  if (!(await payrollSodReady(db))) return;
  const settings = await loadPayrollSod(db, tenantId);
  const run = await db.query(
    `SELECT calculated_by,finalized_by FROM hrm_schema.payroll_runs WHERE tenant_id=$1 AND id=$2`,
    [tenantId, runId],
  );
  const message = payrollSodViolation(settings, step, actorId, run.rows[0] ?? {});
  if (message) throw new ForbiddenException({ code: SOD_CODE, message });
}

export async function recordPayrollActor(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
  runId: string,
  column: 'calculated_by' | 'published_by',
  actorId: string,
) {
  if (!(await payrollSodReady(db))) return;
  await db.query(
    `UPDATE hrm_schema.payroll_runs SET ${column}=$3 WHERE tenant_id=$1 AND id=$2`,
    [tenantId, runId, actorId],
  );
}

/** Có bắt buộc duyệt trước khi chốt không. Chưa có bảng cấu hình (chưa chạy 0026) thì giữ hành vi cũ: không. */
export async function payrollRequiresReview(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
): Promise<boolean> {
  if (!(await payrollSodReady(db))) return false;
  return (await loadPayrollSod(db, tenantId)).requireReview === true;
}
