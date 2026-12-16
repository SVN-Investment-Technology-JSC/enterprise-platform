import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { CorrectionPunch } from '../domain/correction-punches.js';
import { assertCorrectionPunches } from './hrm-correction-input.js';
import { lifecycleAudit } from './hrm-lifecycle.js';
import { assertOpenDate, lockEmployee, recalculateAttendance, resolvePolicy } from './hrm-time.js';

/** Nhãn hiển thị điều chỉnh của HR trong lịch sử lượt chấm (không phải lý do đơn giải trình). */
export const HR_ATTENDANCE_ADJUST_REASON_NAME = 'Điều chỉnh của HR';

export interface HrAttendanceAdjustInput {
  readonly employeeId: string;
  readonly workDate: string;
  /** Lý do bắt buộc (3-1000 ký tự): lưu vào lịch sử để người sau đọc được vì sao chỉnh. */
  readonly reason: string;
  /** Lượt chấm thừa cần huỷ (ví dụ chấm hai lần). Chỉ huỷ được lượt còn hiệu lực của đúng nhân viên và ngày này. */
  readonly voidEventIds?: readonly string[];
  /** Giờ chấm thêm cho ngày này (ví dụ bổ sung giờ ra bị quên). */
  readonly addPunches?: readonly CorrectionPunch[];
}

export interface HrAttendanceAdjustResult {
  readonly adjustmentId: string;
  readonly voided: number;
  readonly added: number;
}

/**
 * HR (người có quyền `hrm.attendance.adjust`) điều chỉnh dữ liệu chấm công của MỘT ngày công mà không đụng cơ sở dữ liệu:
 * huỷ các lượt chấm thừa và/hoặc thêm giờ chấm còn thiếu. Dữ liệu gốc không bị xoá: lượt huỷ chỉ được đánh dấu và trỏ tới một bản
 * ghi điều chỉnh (kèm lý do, người làm, thời điểm) ở bảng riêng `attendance_adjustments`; giờ thêm có nguồn `MANUAL_CORRECTION` trỏ
 * về cùng bản ghi. Điều chỉnh KHÔNG phải đơn giải trình công: không nằm trong `attendance_corrections` nên không tính vào hạn mức đơn
 * giải trình, không hiện ở danh sách / báo cáo đơn từ, không phát sự kiện đơn từ hay thông báo duyệt. Sau đó chấm công của ngày được
 * tính lại. Ngày thuộc tháng đã chốt đơn từ hoặc đã khoá thì bị chặn như mọi thay đổi dữ liệu công khác (phải mở lại tháng).
 */
export async function adjustAttendanceByHr(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  input: HrAttendanceAdjustInput,
): Promise<HrAttendanceAdjustResult> {
  const reason = input.reason?.trim() ?? '';
  if (reason.length < 3) throw new BadRequestException('Nhập lý do điều chỉnh (ít nhất 3 ký tự)');
  if (reason.length > 1000) throw new BadRequestException('Lý do điều chỉnh tối đa 1000 ký tự');
  const voidIds = [...new Set(input.voidEventIds ?? [])];
  const punches = input.addPunches ?? [];
  if (voidIds.length === 0 && punches.length === 0)
    throw new BadRequestException('Chọn lượt chấm cần huỷ hoặc nhập giờ chấm cần thêm');
  if (voidIds.length > 50 || punches.length > 10) throw new BadRequestException('Quá nhiều thay đổi trong một lần điều chỉnh');

  await lockEmployee(db, tenantId, input.employeeId);
  const attendance = punches.length
    ? await assertCorrectionPunches(db, tenantId, input.employeeId, input.workDate, punches)
    : (await assertOpenDate(db, tenantId, input.workDate), undefined);

  if (voidIds.length) {
    const found = await db.query(
      `SELECT id FROM hrm_schema.attendance_events
        WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date AND id = ANY($4::uuid[]) AND voided_by_correction_id IS NULL FOR UPDATE`,
      [tenantId, input.employeeId, input.workDate, voidIds],
    );
    if (found.rows.length !== voidIds.length)
      throw new ConflictException('Có lượt chấm không thuộc ngày này của nhân viên, hoặc đã bị huỷ trước đó; tải lại danh sách');
  }

  const summary = attendance ?? (
    await db.query(
      `SELECT id,check_in_at,check_out_at FROM hrm_schema.attendances WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date`,
      [tenantId, input.employeeId, input.workDate],
    )
  ).rows[0];
  const created = await db.query(
    `INSERT INTO hrm_schema.attendance_adjustments
       (tenant_id,employee_id,work_date,attendance_id,old_check_in_at,old_check_out_at,added_punches,voided_event_ids,reason,adjusted_by)
     VALUES ($1,$2,$3::date,$4,$5,$6,$7::jsonb,$8::uuid[],$9,$10) RETURNING id`,
    [
      tenantId,
      input.employeeId,
      input.workDate,
      summary?.id ?? null,
      summary?.check_in_at ?? null,
      summary?.check_out_at ?? null,
      JSON.stringify(punches),
      voidIds,
      reason,
      actorId,
    ],
  );
  const adjustmentId = created.rows[0].id as string;

  if (voidIds.length)
    await db.query(
      `UPDATE hrm_schema.attendance_events SET voided_by_correction_id=$5 WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date AND id = ANY($4::uuid[])`,
      [tenantId, input.employeeId, input.workDate, voidIds, adjustmentId],
    );
  for (let index = 0; index < punches.length; index++) {
    const punch = punches[index]!;
    await db.query(
      `INSERT INTO hrm_schema.attendance_events (tenant_id,employee_id,work_date,event_kind,occurred_at,source,external_event_id,evidence,created_by)
       VALUES ($1,$2,$3::date,$4,$5,'MANUAL_CORRECTION',$6,$7,$8)`,
      [
        tenantId,
        input.employeeId,
        input.workDate,
        punch.kind,
        punch.at,
        `${adjustmentId}:hr${index}:${punch.kind}`,
        JSON.stringify({ correctionId: adjustmentId, adjustedByHr: true }),
        actorId,
      ],
    );
  }

  const policy = await resolvePolicy(db, tenantId, 'ATTENDANCE', input.workDate, input.employeeId);
  const timezone = String(policy?.config_json.timezone || 'Asia/Ho_Chi_Minh');
  await recalculateAttendance(db, tenantId, input.employeeId, input.workDate, timezone, 'MANUAL_CORRECTION');
  await lifecycleAudit(db, tenantId, actorId, 'ATTENDANCE_HR_ADJUSTED', adjustmentId, {
    employeeId: input.employeeId,
    workDate: input.workDate,
    reason,
    voidedEventIds: voidIds,
    addedPunches: punches,
  });
  if (!created.rows[0]) throw new NotFoundException('Không ghi được điều chỉnh');
  return { adjustmentId, voided: voidIds.length, added: punches.length };
}
