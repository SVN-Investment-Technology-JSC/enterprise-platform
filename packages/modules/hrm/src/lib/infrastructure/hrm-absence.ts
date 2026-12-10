import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { HrmAbsenceRequest } from '@enterprise-platform/contracts-hrm';
import { onBehalfView } from './hrm-request-proxy.js';
import { assertQuotaOnApprove } from './hrm-request-quota.js';
import { requestReasonView } from './hrm-request-reason-input.js';
import { loadRequestShiftDays, localDateOf, localTimeOf, resolveRequestRange } from './hrm-request-time.js';
import { assertOpenDate, isoDate, lockEmployee } from './hrm-time.js';

/**
 * ĐƠN VẮNG MẶT: vắng một khoảng giờ TRONG ca của một ngày, một đơn một đoạn [from_at, to_at). Quy tắc tính công của đoạn vắng
 * ở domain/absence-day.ts (dùng chung với bảng công và chốt công); file này lo kiểm tra khi tạo đơn và chuyển trạng thái.
 */

const MINUTE = 60000;
const overlapMs = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

export interface AbsenceWindow {
  readonly timezone: string;
  readonly workDate: string;
  /** Mốc tuyệt đối đã làm tròn tới phút (ms UTC). */
  readonly fromMs: number;
  readonly toMs: number;
  /** Độ dài đoạn vắng theo đồng hồ (phút). */
  readonly durationMinutes: number;
  /** Phần phút nằm trong ca và ngoài giờ nghỉ trưa (phút làm việc bị đơn phủ). */
  readonly shiftMinutes: number;
}

const hm = (ms: number, timeZone: string) => localTimeOf(ms, timeZone);

/**
 * Kiểm tra khoảng vắng của một nhân viên và tính ngày, độ dài. Ném 400 (tiếng Việt) khi: sai định dạng giờ, không nằm trong một
 * ngày, ngày không có ca (nghỉ, lễ, chưa phân ca), khoảng ra ngoài giờ ca, hoặc nằm trọn trong giờ nghỉ trưa.
 * Giờ nhận dạng `YYYY-MM-DDTHH:mm` (giờ địa phương của tenant) hoặc ISO có múi giờ; giây được bỏ.
 */
export async function resolveAbsenceWindow(
  db: Pick<PoolClient, 'query'>,
  tenant: string,
  employeeId: string,
  fromAt: unknown,
  toAt: unknown,
): Promise<AbsenceWindow> {
  const range = await resolveRequestRange(db, tenant, employeeId, fromAt, toAt);
  const { timezone } = range;
  // Bỏ phần giây: bảng công tính theo phút.
  const fromMs = Math.floor(range.fromMs / MINUTE) * MINUTE;
  const toMs = Math.floor(range.toMs / MINUTE) * MINUTE;
  if (toMs <= fromMs) throw new BadRequestException('Giờ về phải sau giờ đi.');
  const days = await loadRequestShiftDays(db as PoolClient, tenant, employeeId, fromMs, toMs, timezone);
  const startDate = localDateOf(fromMs, timezone);
  const display = startDate.split('-').reverse().join('/');
  // Ngày công = ngày bắt đầu ca; ca qua nửa đêm có đoạn vắng sau 00:00 vẫn thuộc ngày bắt đầu ca. Đoạn phải nằm trọn trong MỘT ca.
  const workDays = days.filter((d) => d.kind === 'WORK' && d.startMs !== null && d.endMs !== null);
  const inside = workDays.find((d) => fromMs >= (d.startMs as number) && toMs <= (d.endMs as number));
  if (!inside) {
    const touching = workDays.find((d) => overlapMs(fromMs, toMs, d.startMs as number, d.endMs as number) > 0);
    if (!touching)
      throw new BadRequestException(`Ngày ${display} không có ca làm việc (ngày nghỉ, lễ hoặc chưa phân ca) nên không tạo được đơn vắng mặt.`);
    const range = `${hm(touching.startMs as number, timezone)} - ${hm(touching.endMs as number, timezone)}`;
    throw new BadRequestException(
      `Khoảng vắng có phần nằm ngoài ca làm việc (${range}); phần ngoài ca không được tính, hãy chọn khoảng giờ trong ca.`,
    );
  }
  const day = inside;
  const workDate = day.date;
  const breakMs =
    day.breakStartMs !== null && day.breakEndMs !== null ? overlapMs(fromMs, toMs, day.breakStartMs, day.breakEndMs) : 0;
  const shiftMinutes = Math.round((toMs - fromMs - breakMs) / MINUTE);
  if (shiftMinutes <= 0) throw new BadRequestException('Khoảng vắng nằm trọn trong giờ nghỉ giữa ca nên không cần đơn.');
  return { timezone, workDate, fromMs, toMs, durationMinutes: Math.round((toMs - fromMs) / MINUTE), shiftMinutes };
}

/** Duyệt đơn vắng mặt: chỉ đổi trạng thái; bảng công và tính lương đọc đơn đã duyệt khi tính. Caller giữ giao dịch. */
export async function approveAbsence(db: PoolClient, tenantId: string, actorId: string, id: string) {
  const found = await db.query(`SELECT * FROM hrm_schema.absence_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id]);
  const absence = found.rows[0];
  if (!absence) throw new NotFoundException('Không tìm thấy đơn vắng mặt');
  if (absence.status === 'APPROVED') return absence;
  if (absence.status !== 'PENDING') throw new BadRequestException('Đơn không còn chờ duyệt');
  await lockEmployee(db, tenantId, absence.employee_id);
  await assertQuotaOnApprove(db, tenantId, 'absence', absence);
  await assertOpenDate(db, tenantId, isoDate(absence.work_date));
  const updated = await db.query(
    `UPDATE hrm_schema.absence_requests SET status='APPROVED',approved_by=$3,approved_at=now(),applied_at=now(),updated_at=now()
      WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenantId, id, actorId],
  );
  return updated.rows[0];
}

/** Dòng bảng `absence_requests` sang dạng trả về của API. */
export function mapAbsence(row: Record<string, unknown>): HrmAbsenceRequest {
  const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
  return {
    id: row.id as string,
    tenantId: row.tenant_id as string,
    employeeId: row.employee_id as string,
    workDate: isoDate(row.work_date),
    fromAt: iso(row.from_at) as string,
    toAt: iso(row.to_at) as string,
    durationMinutes: Number(row.duration_minutes),
    paid: row.paid === true || row.counts_as_work === true,
    // Tương thích: luôn bằng `paid`.
    countsAsWork: row.paid === true || row.counts_as_work === true,
    ...requestReasonView(row),
    status: row.status as HrmAbsenceRequest['status'],
    workflowInstanceId: (row.workflow_instance_id ?? null) as string | null,
    procedureInstanceId: (row.procedure_instance_id ?? null) as string | null,
    currentStepName: (row.current_step_name ?? null) as string | null,
    currentAssigneeName: (row.current_assignee_name ?? null) as string | null,
    workflowStatus: (row.workflow_status ?? null) as string | null,
    ...onBehalfView(row),
    approvedBy: (row.approved_by ?? null) as string | null,
    approvedAt: iso(row.approved_at),
    rejectionReason: (row.rejection_reason ?? null) as string | null,
    appliedAt: iso(row.applied_at),
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

export const ABSENCE_NOT_FOUND = { code: 'HRM_ABSENCE_NOT_FOUND', message: 'Không tìm thấy đơn vắng mặt' } as const;
