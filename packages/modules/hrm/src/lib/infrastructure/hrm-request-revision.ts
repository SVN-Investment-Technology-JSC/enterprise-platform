import { BadRequestException, ConflictException, UnprocessableEntityException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import {
  isPunchList,
  legacySinglePunches,
  parseCorrectionPunches,
  type CorrectionPunch,
} from '../domain/correction-punches.js';
import { assertCorrectionPunches } from './hrm-correction-input.js';
import { assessLeave } from './hrm-leave-operations.js';
import { prepareOvertime, type OtCreateInput } from './hrm-overtime.js';
import { assertNoRequestOverlap, employeeShiftWindowOf } from './hrm-request-overlap.js';
import { requestDateRange } from './hrm-request-month.js';
import { assertQuotaOnCreate } from './hrm-request-quota.js';
import { descriptionColumn, pickDescription, resolveReasonInput } from './hrm-request-reason-input.js';
import type { RequestReasonKind } from './hrm-request-reason.js';
import { loadRequestTimeRule, timingViolation } from './hrm-request-time-rules.js';
import { assertOpenRange, isoDate, lockEmployee } from './hrm-time.js';
import { announceTripRescheduled } from './hrm-trip-reschedule.js';
import { resolveTripWindow } from './hrm-trip-window.js';
import { requireDate, requireText, requireUuid } from './hrm-validation.js';

/**
 * SỬA NỘI DUNG MỘT ĐƠN ĐANG CHỜ, GIỮ NGUYÊN ĐƠN (cùng mã, cùng lịch sử, cùng liên kết quy trình). Dùng cho hai việc:
 *  - người duyệt tự sửa đơn khi thông tin sai ("Chỉnh sửa" ở màn Chi tiết đơn);
 *  - người nộp sửa rồi gửi lại đơn bị trả lại.
 * Mọi giá trị mới được kiểm tra lại bằng đúng các hàm kiểm tra khi tạo đơn của từng loại (thời gian theo ca, trùng đơn,
 * quỹ phép, giới hạn OT, tháng đã chốt / kỳ công đã khoá (cả khoảng ngày, đơn được vắt nhiều tháng), hạn mức tháng, quy tắc thời gian),
 * chỉ bỏ qua chính đơn này khi so trùng và khi cộng phần quỹ đang giữ chỗ. Trường không gửi lên giữ giá trị cũ.
 * Không đổi `revision` của đơn: liên kết quy trình và kết quả duyệt vẫn khớp đơn này.
 */

/** Loại đơn người duyệt sửa được và người nộp sửa được khi gửi lại. */
export const REVISABLE_KINDS: readonly HrmRequestKind[] = ['correction', 'ot', 'business_trip', 'leave', 'shift_change'];

/** Loại đơn chưa cho sửa nội dung và lý do (gửi lại vẫn được, kèm ghi chú bổ sung, không đổi nội dung). */
export const NOT_REVISABLE_REASON: Readonly<Partial<Record<HrmRequestKind, string>>> = {
  advance:
    'Đơn tạm ứng lương là khoản tiền do nhân viên đề nghị: người duyệt chỉ duyệt số tiền thấp hơn khi phê duyệt, không sửa nội dung đơn.',
  profile_correction:
    'Đơn đính chính hồ sơ là thông tin cá nhân do chính nhân viên khai báo và được đối chiếu với hồ sơ lúc gửi; người duyệt không sửa thay.',
  custom: 'Đơn tuỳ chỉnh có biểu mẫu riêng theo từng loại đơn nên chưa sửa trực tiếp được; hãy từ chối đơn để người nộp bổ sung.',
  absence: 'Đơn vắng mặt chưa sửa trực tiếp được; hãy từ chối hoặc huỷ đơn để người nộp tạo lại với khoảng giờ đúng.',
};

export function isRevisableKind(kind: HrmRequestKind): boolean {
  return REVISABLE_KINDS.includes(kind);
}

/** Trường nội dung có thể gửi lên khi sửa (theo từng loại đơn); trường khác bị bỏ qua. */
const REVISION_FIELDS = [
  'fromAt',
  'toAt',
  'fromDate',
  'toDate',
  'punches',
  'reasonId',
  'description',
  'destination',
  'leaveTypeId',
  'attachmentFileId',
  'requestedShiftId',
  'duration',
] as const;

/** Nội dung gửi lên có đổi trường nào của đơn không (gửi lại chỉ kèm ghi chú thì không). */
export function hasRevisionFields(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  return REVISION_FIELDS.some((key) => (body as Record<string, unknown>)[key] !== undefined);
}

export interface RevisionChange {
  readonly field: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

export interface RevisionResult {
  readonly row: Record<string, unknown>;
  readonly changes: RevisionChange[];
}

export interface RevisionInput {
  readonly tenantId: string;
  readonly kind: HrmRequestKind;
  /** Dòng đơn đã khoá FOR UPDATE trong giao dịch của bên gọi. */
  readonly row: Record<string, unknown>;
  readonly body: Record<string, unknown>;
  /** Đơn đang chạy qua Procedure Engine: không cho đổi lý do / loại nghỉ (đổi lý do có thể đổi cả quy trình duyệt). */
  readonly procedureLinked: boolean;
  /**
   * Sửa đơn đã duyệt: cho sửa MỘT khoản của đơn nhiều khoản (nghỉ / làm thêm giờ có `group_id`). Mỗi khoản là một dòng đơn riêng
   * có số ngày / giờ riêng nên sửa độc lập được; đơn đang chờ duyệt vẫn không cho (duyệt cả nhóm cùng lúc).
   */
  readonly allowGroupMember?: boolean;
  /**
   * Sửa đơn ĐÃ DUYỆT (hrm-post-approval-edit.ts): kiểm tra lại các quy tắc của giá trị mới như khi tạo đơn, nhưng bỏ hạn mức đơn
   * duyệt trong tháng (đơn này đã được tính trong số đã duyệt; dịch vụ sửa tự kiểm khi đổi sang tháng khác), quy tắc hạn gửi đơn
   * (người có thẩm quyền sửa sau sự việc) và cho đổi thời gian công tác đã khai giờ theo ngày (dịch vụ huỷ các dòng giờ đó).
   */
  readonly postApproval?: boolean;
}

const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** dd/MM/yyyy HH:mm theo giờ Việt Nam; rỗng thành "(trống)". */
export function formatDateTimeVn(value: unknown): string {
  if (value === null || value === undefined || value === '') return '(trống)';
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(ms)) return String(value);
  const parts = Object.fromEntries(DATE_TIME.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
}

/** dd/MM/yyyy của cột ngày. */
export function formatDateVn(value: unknown): string {
  if (value === null || value === undefined || value === '') return '(trống)';
  const iso = isoDate(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

const text = (value: unknown): string => {
  if (value === null || value === undefined) return '(trống)';
  const s = String(value).trim();
  return s ? s : '(trống)';
};

const hhmm = (value: unknown): string => (value ? String(value).slice(0, 5) : '(trống)');

/** Khoảng thời gian của đơn để ghi nhật ký: theo mốc giờ nếu có, không thì theo ngày (và giờ với đơn OT cũ). */
function periodOf(kind: HrmRequestKind, row: Record<string, unknown>): string {
  if (row.from_at && row.to_at) return `${formatDateTimeVn(row.from_at)} - ${formatDateTimeVn(row.to_at)}`;
  if (kind === 'ot') return `${formatDateVn(row.work_date)} ${hhmm(row.start_time)} - ${hhmm(row.end_time)}`;
  return `${formatDateVn(row.from_date)} - ${formatDateVn(row.to_date)}`;
}

type Described = ReadonlyArray<{ field: string; label: string; value: string }>;

/** Các trường hiển thị của đơn (nhãn tiếng Việt, giá trị đã định dạng) để so trước / sau. */
export function describeRequest(
  kind: HrmRequestKind,
  row: Record<string, unknown>,
  names: { leaveType?: string; requestedShift?: string } = {},
): Described {
  switch (kind) {
    case 'correction':
      return [
        { field: 'newCheckInAt', label: 'Giờ vào đề nghị', value: formatDateTimeVn(row.new_check_in_at) },
        { field: 'newCheckOutAt', label: 'Giờ ra đề nghị', value: formatDateTimeVn(row.new_check_out_at) },
        { field: 'reasonName', label: 'Lý do', value: text(row.reason_name) },
        { field: 'description', label: 'Mô tả', value: text(row.reason) },
      ];
    case 'ot':
      return [
        { field: 'period', label: 'Thời gian', value: periodOf(kind, row) },
        { field: 'plannedMinutes', label: 'Số phút', value: text(row.planned_minutes) },
        { field: 'reasonName', label: 'Lý do', value: text(row.reason_name) },
        { field: 'description', label: 'Mô tả', value: text(row.reason) },
      ];
    case 'business_trip':
      return [
        { field: 'period', label: 'Thời gian', value: periodOf(kind, row) },
        { field: 'daysCount', label: 'Số ngày công tác', value: text(row.days_count === undefined ? null : Number(row.days_count)) },
        { field: 'destination', label: 'Nơi công tác', value: text(row.destination) },
        { field: 'reasonName', label: 'Lý do', value: text(row.reason_name) },
        { field: 'description', label: 'Mô tả', value: text(row.reason) },
      ];
    case 'leave':
      return [
        { field: 'leaveType', label: 'Loại nghỉ', value: text(names.leaveType ?? row.leave_type_id) },
        { field: 'period', label: 'Thời gian', value: periodOf(kind, row) },
        { field: 'duration', label: 'Số lượng', value: text(row.duration === undefined ? null : Number(row.duration)) },
        { field: 'description', label: 'Mô tả', value: text(row.reason) },
      ];
    case 'shift_change':
      return [
        { field: 'requestedShift', label: 'Ca đề xuất', value: text(names.requestedShift ?? row.requested_shift_id) },
        { field: 'period', label: 'Thời gian', value: periodOf(kind, row) },
        { field: 'reasonName', label: 'Lý do', value: text(row.reason_name) },
        { field: 'description', label: 'Mô tả', value: text(row.reason) },
      ];
    default:
      return [];
  }
}

/** Các trường đổi giá trị giữa hai bản mô tả (cùng thứ tự trường). */
export function diffDescribed(before: Described, after: Described): RevisionChange[] {
  const changes: RevisionChange[] = [];
  for (const item of after) {
    const old = before.find((entry) => entry.field === item.field);
    if (old && old.value !== item.value)
      changes.push({ field: item.field, label: item.label, before: old.value, after: item.value });
  }
  return changes;
}

/** Nội dung nhật ký dễ đọc: mỗi dòng "Nhãn: cũ → mới". */
export function changeLines(changes: readonly RevisionChange[]): string {
  return changes.map((c) => `- ${c.label}: ${c.before} → ${c.after}`).join('\n');
}

/**
 * Mốc giờ giải trình khi sửa: như khi tạo đơn là MỘT mốc (giờ vào hoặc giờ ra); riêng đơn cũ khai báo cả giờ vào lẫn giờ ra
 * thì giữ được hai mốc (mỗi loại một mốc).
 */
export function parseRevisionPunches(value: unknown, allowBoth: boolean, now: number = Date.now()): CorrectionPunch[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new BadRequestException('Cần nhập giờ vào hoặc giờ ra đề nghị');
  if (value.length > (allowBoth ? 2 : 1))
    throw new BadRequestException(
      allowBoth ? 'Đơn chỉ có tối đa một giờ vào và một giờ ra' : 'Mỗi đơn giải trình chỉ khai báo một giờ vào hoặc một giờ ra',
    );
  const punches = value.flatMap((item) => parseCorrectionPunches([item], now));
  if (new Set(punches.map((p) => p.kind)).size !== punches.length)
    throw new BadRequestException('Mỗi loại mốc (giờ vào, giờ ra) chỉ khai báo một lần');
  return punches;
}

/** Mốc giờ hiện có của đơn giải trình: theo mốc, đơn cũ một mốc, hoặc đơn cũ đủ giờ vào và giờ ra. */
export function currentCorrectionPunches(row: Record<string, unknown>): CorrectionPunch[] {
  if (isPunchList(row.corrected_sessions)) return row.corrected_sessions;
  const single = legacySinglePunches(row);
  if (single.length) return single;
  const toIso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
  const inAt = toIso(row.new_check_in_at);
  const outAt = toIso(row.new_check_out_at);
  return [
    ...(inAt ? [{ kind: 'IN' as const, at: inAt }] : []),
    ...(outAt ? [{ kind: 'OUT' as const, at: outAt }] : []),
  ];
}

const has = (body: Record<string, unknown>, key: string) => body[key] !== undefined;
const isoOf = (value: unknown): string => new Date(value as string).toISOString();

/** Cách duyệt (DIRECT / PROCEDURE) cấu hình cho một mã lý do của loại đơn; chưa cấu hình là duyệt trực tiếp. */
export async function approvalModeFor(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
  kind: HrmRequestKind,
  subTypeCode: string | null | undefined,
): Promise<string> {
  const rows = (
    await db.query(
      `SELECT sub_type_code, mode FROM hrm_schema.request_procedure_bindings
        WHERE tenant_id=$1 AND request_kind=$2 AND is_active AND (sub_type_code IS NULL OR sub_type_code=$3)`,
      [tenantId, kind, subTypeCode ?? null],
    )
  ).rows as { sub_type_code: string | null; mode: string }[];
  const specific = rows.filter((row) => subTypeCode && row.sub_type_code === subTypeCode);
  const selected = specific.length ? specific : rows.filter((row) => row.sub_type_code == null);
  return selected[0]?.mode ?? 'DIRECT';
}

/**
 * Đổi lý do (hoặc loại nghỉ) có thể đổi cả cách duyệt vì cấu hình duyệt chọn theo mã lý do. Chỉ cho đổi khi đơn đang duyệt
 * trực tiếp và lý do mới cũng duyệt trực tiếp; còn lại phải từ chối đơn để người nộp gửi đơn mới.
 */
async function assertSameApprovalRoute(
  db: Pick<PoolClient, 'query'>,
  input: RevisionInput,
  newSubTypeCode: string | null | undefined,
  label: string,
): Promise<void> {
  if (input.procedureLinked)
    throw new ConflictException({
      code: 'HRM_REVISION_ROUTE_CHANGE',
      message: `Đơn đang duyệt theo quy trình nên không đổi được ${label}; hãy từ chối đơn để người nộp gửi đơn mới.`,
    });
  if ((await approvalModeFor(db, input.tenantId, input.kind, newSubTypeCode)) !== 'DIRECT')
    throw new ConflictException({
      code: 'HRM_REVISION_ROUTE_CHANGE',
      message: `${label[0].toUpperCase()}${label.slice(1)} mới được cấu hình duyệt theo quy trình khác; hãy từ chối đơn để người nộp gửi đơn mới.`,
    });
}

/** Lý do (danh mục) và mô tả sau khi sửa. Không đổi gì thì giữ nguyên bản chụp lý do của đơn. */
async function revisedReason(
  db: PoolClient,
  input: RevisionInput,
  catalogKind: RequestReasonKind,
): Promise<{ reasonId: unknown; reasonName: unknown; paid?: boolean; rateMultiplier?: number | null; description: string | null }> {
  const { row, body } = input;
  const currentDescription = pickDescription({ description: row.reason });
  const description = has(body, 'description') ? pickDescription({ description: body.description }) : currentDescription;
  const reasonChanged = has(body, 'reasonId') && (body.reasonId || null) !== (row.reason_id ?? null);
  if (!reasonChanged && description === currentDescription)
    return { reasonId: row.reason_id ?? null, reasonName: row.reason_name ?? null, description };
  const reasonId = reasonChanged ? body.reasonId : row.reason_id;
  // Đơn cũ chưa có lý do danh mục, chỉ sửa mô tả: không bắt chọn lý do.
  if (!reasonId) return { reasonId: null, reasonName: row.reason_name ?? null, description };
  const resolved = await resolveReasonInput(db, input.tenantId, catalogKind, { reasonId, description });
  if (reasonChanged) await assertSameApprovalRoute(db, input, resolved.reason.code, 'lý do');
  return {
    reasonId: resolved.reason.id,
    reasonName: resolved.reason.name,
    paid: resolved.reason.paid,
    rateMultiplier: resolved.reason.rateMultiplier,
    description,
  };
}

async function reviseCorrection(db: PoolClient, input: RevisionInput): Promise<Record<string, unknown>> {
  const { row, body, tenantId } = input;
  const employeeId = String(row.employee_id);
  const date = isoDate(row.request_date);
  if (has(body, 'requestDate') && body.requestDate !== date)
    throw new BadRequestException('Không đổi được ngày của đơn giải trình công; hãy từ chối đơn để người nộp tạo đơn cho ngày khác.');
  const current = currentCorrectionPunches(row);
  const punches = has(body, 'punches') ? parseRevisionPunches(body.punches, current.length > 1) : current;
  // Đơn cũ thiếu cả giờ vào lẫn giờ ra: người sửa phải bổ sung một mốc.
  if (!punches.length) throw new BadRequestException('Cần nhập giờ vào hoặc giờ ra đề nghị');
  await lockEmployee(db, tenantId, employeeId);
  await assertCorrectionPunches(db, tenantId, employeeId, date, punches);
  const reason = await revisedReason(db, input, 'ATTENDANCE_CORRECTION');
  return (
    await db.query(
      `UPDATE hrm_schema.attendance_corrections
          SET new_check_in_at=$3,new_check_out_at=$4,corrected_sessions=$5::jsonb,reason=$6,reason_id=$7,reason_name=$8,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [
        tenantId,
        row.id,
        punches.find((p) => p.kind === 'IN')?.at ?? null,
        punches.find((p) => p.kind === 'OUT')?.at ?? null,
        JSON.stringify(punches),
        descriptionColumn(reason.description),
        reason.reasonId,
        reason.reasonName,
      ],
    )
  ).rows[0];
}

/** Mốc từ / đến mới (cả hai phải gửi cùng nhau), hoặc null khi không đổi thời gian. */
function newWindow(body: Record<string, unknown>): { fromAt: string; toAt: string } | null {
  if (!has(body, 'fromAt') && !has(body, 'toAt')) return null;
  if (typeof body.fromAt !== 'string' || typeof body.toAt !== 'string' || !body.fromAt || !body.toAt)
    throw new BadRequestException('Cần nhập đủ từ ngày giờ và đến ngày giờ.');
  return { fromAt: body.fromAt, toAt: body.toAt };
}

async function reviseOvertime(db: PoolClient, input: RevisionInput): Promise<Record<string, unknown>> {
  const { row, body, tenantId } = input;
  if (row.group_id && !input.allowGroupMember)
    throw new ConflictException({
      code: 'HRM_REVISION_UNSUPPORTED',
      message: 'Đơn làm thêm nhiều khoảng chưa sửa trực tiếp được; hãy từ chối đơn để người nộp bổ sung.',
    });
  const employeeId = String(row.employee_id);
  const window = newWindow(body);
  const nextDayRest = (row.next_day_rest as OtCreateInput['nextDayRest']) ?? 'NONE';
  const otInput: OtCreateInput = window
    ? { employeeId, ...window, nextDayRest }
    : row.from_at
      ? { employeeId, fromAt: isoOf(row.from_at), toAt: isoOf(row.to_at), nextDayRest }
      : {
          employeeId,
          workDate: isoDate(row.work_date),
          startTime: String(row.start_time).slice(0, 5),
          endTime: String(row.end_time).slice(0, 5),
          plannedMinutes: Number(row.planned_minutes),
          nextDayRest,
        };
  const prepared = await prepareOvertime(db, tenantId, otInput, String(row.id));
  const reason = await revisedReason(db, input, 'OVERTIME');
  // Hệ số: lý do có hệ số riêng thì theo lý do; không thì theo chính sách OT của thời gian mới.
  const reasonRate =
    reason.rateMultiplier !== undefined
      ? reason.rateMultiplier
      : row.rate_source === 'REASON'
        ? Number(row.ot_rate_multiplier)
        : null;
  const rate = reasonRate ?? prepared.rule.rate;
  const params = [
    tenantId,
    row.id,
    prepared.schedule.workDate,
    prepared.schedule.startTime,
    prepared.schedule.endTime,
    prepared.rule.duration,
    prepared.rule.kind,
    rate,
    descriptionColumn(reason.description),
    reason.reasonId,
    reason.reasonName,
    reason.paid ?? (row.paid !== false),
    prepared.rule.policyId,
    reasonRate != null ? 'REASON' : 'POLICY',
  ];
  const set = `work_date=$3,start_time=$4,end_time=$5,planned_minutes=$6,ot_type=$7,ot_rate_multiplier=$8,reason=$9,reason_id=$10,
    reason_name=$11,paid=$12,policy_version_id=$13,rate_source=$14,updated_at=now()`;
  return (
    prepared.fromAt
      ? await db.query(
          `UPDATE hrm_schema.ot_requests SET ${set},from_at=$15,to_at=$16 WHERE tenant_id=$1 AND id=$2 RETURNING *`,
          [...params, prepared.fromAt, prepared.toAt],
        )
      : await db.query(`UPDATE hrm_schema.ot_requests SET ${set} WHERE tenant_id=$1 AND id=$2 RETURNING *`, params)
  ).rows[0];
}

async function reviseBusinessTrip(db: PoolClient, input: RevisionInput): Promise<Record<string, unknown>> {
  const { row, body, tenantId } = input;
  const employeeId = String(row.employee_id);
  const window = newWindow(body);
  const destination = has(body, 'destination') ? requireText(body.destination, 'Nơi công tác', 255).trim() : String(row.destination ?? '');
  const timeChanged = Boolean(window) || (has(body, 'fromDate') && body.fromDate !== isoDate(row.from_date)) || (has(body, 'toDate') && body.toDate !== isoDate(row.to_date));
  if ((timeChanged || destination !== row.destination) && (row.transport_mode || row.transport_detail))
    throw new ConflictException({
      code: 'HRM_REVISION_UNSUPPORTED',
      message: 'Đơn công tác có đặt phương tiện: đổi thời gian hoặc nơi công tác cần đặt lại xe; hãy từ chối đơn để người nộp gửi đơn mới.',
    });
  if (timeChanged && !input.postApproval) {
    const lines = await db.query(
      `SELECT to_regclass('hrm_schema.business_trip_day_lines') IS NOT NULL AS ok`,
    );
    if (lines.rows[0]?.ok) {
      const found = await db.query(
        `SELECT 1 FROM hrm_schema.business_trip_day_lines WHERE tenant_id=$1 AND trip_request_id=$2 LIMIT 1`,
        [tenantId, row.id],
      );
      if (found.rowCount)
        throw new ConflictException({
          code: 'HRM_REVISION_UNSUPPORTED',
          message: 'Đơn công tác đã khai giờ theo từng ngày nên không đổi thời gian trực tiếp được; hãy từ chối đơn để người nộp gửi đơn mới.',
        });
    }
  }
  const trip = await resolveTripWindow(
    db,
    tenantId,
    employeeId,
    window
      ? window
      : row.from_at
        ? { fromAt: isoOf(row.from_at), toAt: isoOf(row.to_at) }
        : {
            fromDate: has(body, 'fromDate') ? String(body.fromDate) : isoDate(row.from_date),
            toDate: has(body, 'toDate') ? String(body.toDate) : isoDate(row.to_date),
            daysCount: Number(row.days_count),
          },
  );
  await lockEmployee(db, tenantId, employeeId);
  const reason = await revisedReason(db, input, 'BUSINESS_TRIP');
  // Kỳ của thời gian cũ cũng phải còn mở: không sửa đơn của tháng đã khoá.
  await assertOpenRange(db, tenantId, isoDate(row.from_date), isoDate(row.to_date));
  await assertOpenRange(db, tenantId, trip.tripFrom, trip.tripTo);
  await assertNoRequestOverlap(
    db,
    tenantId,
    employeeId,
    {
      kind: 'business_trip',
      fromDate: trip.tripFrom,
      toDate: trip.tripTo,
      fromAt: trip.tripAt?.fromAt ?? null,
      toAt: trip.tripAt?.toAt ?? null,
    },
    { shiftOf: employeeShiftWindowOf(db, tenantId, employeeId), excludeRequestId: String(row.id) },
  );
  const params = [
    tenantId,
    row.id,
    destination,
    trip.tripFrom,
    trip.tripTo,
    trip.tripDays,
    descriptionColumn(reason.description),
    reason.reasonId,
    reason.reasonName,
  ];
  const set = `destination=$3,from_date=$4,to_date=$5,days_count=$6,reason=$7,reason_id=$8,reason_name=$9,updated_at=now()`;
  const updated = (
    trip.tripAt
      ? await db.query(
          `UPDATE hrm_schema.business_trip_requests SET ${set},from_at=$10,to_at=$11 WHERE tenant_id=$1 AND id=$2 RETURNING *`,
          [...params, trip.tripAt.fromAt, trip.tripAt.toAt],
        )
      : await db.query(`UPDATE hrm_schema.business_trip_requests SET ${set} WHERE tenant_id=$1 AND id=$2 RETURNING *`, params)
  ).rows[0];
  // Đơn gắn dự án đổi thời gian hoặc nơi công tác: sửa luôn thời gian ở lịch/đơn của dự án (sự kiện sang Workspace, cùng giao dịch) và kéo thêm
  // các đơn của nhân viên rơi vào khoảng mới. Phải đổi cả hai bên; không để HRM một nơi, dự án một nơi.
  if (updated?.project_id && (timeChanged || destination !== row.destination)) await announceTripRescheduled(db, tenantId, updated);
  return updated;
}

async function leaveTypeOf(db: Pick<PoolClient, 'query'>, tenantId: string, id: unknown) {
  return (
    await db.query(
      `SELECT name, code, to_jsonb(t)->>'comp_off' AS comp_off FROM hrm_schema.leave_types t WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id],
    )
  ).rows[0] as { name: string; code: string | null; comp_off: string | null } | undefined;
}

async function reviseLeave(db: PoolClient, input: RevisionInput): Promise<Record<string, unknown>> {
  const { row, body, tenantId } = input;
  const unsupported = (message: string) => new ConflictException({ code: 'HRM_REVISION_UNSUPPORTED', message });
  if (row.group_id && !input.allowGroupMember)
    throw unsupported('Đơn nghỉ nhiều khoản chưa sửa trực tiếp được; hãy từ chối đơn để người nộp bổ sung.');
  if (row.pending_held) throw unsupported('Đơn nghỉ cũ đang giữ chỗ quỹ theo cách cũ nên chưa sửa trực tiếp được; hãy từ chối đơn để người nộp gửi đơn mới.');
  const employeeId = String(row.employee_id);
  const leaveTypeId = has(body, 'leaveTypeId') ? requireUuid(body.leaveTypeId, 'Loại nghỉ') : String(row.leave_type_id);
  const current = await leaveTypeOf(db, tenantId, row.leave_type_id);
  const next = leaveTypeId === row.leave_type_id ? current : await leaveTypeOf(db, tenantId, leaveTypeId);
  // Nghỉ bù giữ chỗ theo lô trong sổ nghỉ bù khi gửi đơn: đổi thời gian hay loại nghỉ phải làm lại phần giữ chỗ đó.
  if (current?.comp_off === 'true' || next?.comp_off === 'true')
    throw unsupported('Đơn nghỉ bù giữ chỗ quỹ nghỉ bù theo lô nên chưa sửa trực tiếp được; hãy từ chối đơn để người nộp gửi đơn mới.');
  if (leaveTypeId !== row.leave_type_id) await assertSameApprovalRoute(db, input, next?.code, 'loại nghỉ');
  const window = newWindow(body);
  const description = has(body, 'description') ? pickDescription({ description: body.description }) : pickDescription({ description: row.reason });
  const attachmentFileId = has(body, 'attachmentFileId') ? (body.attachmentFileId || undefined) : (row.attachment_file_id ?? undefined);
  const time = window
    ? window
    : row.from_at
      ? { fromAt: isoOf(row.from_at), toAt: isoOf(row.to_at) }
      : {
          fromDate: has(body, 'fromDate') ? requireDate(body.fromDate, 'fromDate') : isoDate(row.from_date),
          toDate: has(body, 'toDate') ? requireDate(body.toDate, 'toDate') : isoDate(row.to_date),
          duration: has(body, 'duration') ? Number(body.duration) : Number(row.duration),
        };
  // Kỳ của thời gian cũ cũng phải còn mở: không sửa đơn của tháng đã khoá.
  await lockEmployee(db, tenantId, employeeId);
  await assertOpenRange(db, tenantId, isoDate(row.from_date), isoDate(row.to_date));
  const assessed = await assessLeave(
    db,
    tenantId,
    {
      employeeId,
      leaveTypeId,
      description: description ?? undefined,
      attachmentFileId: attachmentFileId as string | undefined,
      ...time,
    } as Parameters<typeof assessLeave>[2],
    String(row.id),
  );
  const params = [
    tenantId,
    row.id,
    leaveTypeId,
    assessed.time.fromDate,
    assessed.time.toDate,
    assessed.time.duration,
    descriptionColumn(description),
    attachmentFileId ?? null,
    assessed.deductsBalance,
  ];
  const set = `leave_type_id=$3,from_date=$4,to_date=$5,duration=$6,reason=$7,attachment_file_id=$8,balance_reserved=$9,updated_at=now()`;
  const updated = (
    assessed.time.fromAt
      ? await db.query(
          `UPDATE hrm_schema.leave_requests SET ${set},from_at=$10,to_at=$11 WHERE tenant_id=$1 AND id=$2 RETURNING *`,
          [...params, assessed.time.fromAt, assessed.time.toAt],
        )
      : await db.query(`UPDATE hrm_schema.leave_requests SET ${set} WHERE tenant_id=$1 AND id=$2 RETURNING *`, params)
  ).rows[0];
  // Số ngày từng ngày nghỉ (dùng khi duyệt để trừ quỹ và khi tính công) làm lại theo thời gian mới.
  await db.query(`DELETE FROM hrm_schema.leave_request_days WHERE tenant_id=$1 AND request_id=$2`, [tenantId, row.id]);
  for (const day of assessed.days)
    await db.query(
      `INSERT INTO hrm_schema.leave_request_days (request_id,tenant_id,work_date,quantity,paid_minutes) VALUES ($1,$2,$3,$4,$5)`,
      [row.id, tenantId, day.date, day.quantity, day.paidMinutes],
    );
  return updated;
}

async function reviseShiftChange(db: PoolClient, input: RevisionInput): Promise<Record<string, unknown>> {
  const { row, body, tenantId } = input;
  if (row.swap_with_employee_id || row.change_type === 'SWAP')
    throw new ConflictException({
      code: 'HRM_REVISION_UNSUPPORTED',
      message: 'Đơn hoán đổi ca với đồng nghiệp cần đồng nghiệp xác nhận lại nên không sửa trực tiếp được; hãy từ chối đơn để người nộp gửi đơn mới.',
    });
  const employeeId = String(row.employee_id);
  const fromDate = has(body, 'fromDate') ? requireDate(body.fromDate, 'fromDate') : isoDate(row.from_date);
  const toDate = has(body, 'toDate') ? requireDate(body.toDate, 'toDate') : isoDate(row.to_date);
  if (toDate < fromDate || Date.parse(toDate) - Date.parse(fromDate) > 62 * 86400000)
    throw new BadRequestException('Khoảng đổi ca không hợp lệ');
  const requestedShiftId = has(body, 'requestedShiftId')
    ? requireUuid(body.requestedShiftId, 'Ca đề xuất')
    : String(row.requested_shift_id);
  if (requestedShiftId === row.current_shift_id) throw new BadRequestException('Nhân viên hoặc ca đổi trùng nhau');
  await lockEmployee(db, tenantId, employeeId);
  await assertOpenRange(db, tenantId, isoDate(row.from_date), isoDate(row.to_date));
  await assertOpenRange(db, tenantId, fromDate, toDate);
  const shifts = await db.query(
    `SELECT id FROM hrm_schema.shift_definitions WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND status='ACTIVE' FOR SHARE`,
    [tenantId, [row.current_shift_id, requestedShiftId]],
  );
  if (shifts.rowCount !== 2) throw new BadRequestException('Ca không hoạt động trong tenant');
  const reason = await revisedReason(db, input, 'SHIFT_CHANGE');
  return (
    await db.query(
      `UPDATE hrm_schema.shift_change_requests
          SET requested_shift_id=$3,from_date=$4,to_date=$5,reason=$6,reason_id=$7,reason_name=$8,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenantId, row.id, requestedShiftId, fromDate, toDate, descriptionColumn(reason.description), reason.reasonId, reason.reasonName],
    )
  ).rows[0];
}

/** Tên loại nghỉ / ca để ghi nhật ký dễ đọc. */
async function namesOf(db: Pick<PoolClient, 'query'>, tenantId: string, kind: HrmRequestKind, row: Record<string, unknown>) {
  if (kind === 'leave') return { leaveType: (await leaveTypeOf(db, tenantId, row.leave_type_id))?.name };
  if (kind === 'shift_change') {
    const shift = (
      await db.query(`SELECT name FROM hrm_schema.shift_definitions WHERE tenant_id=$1 AND id=$2`, [tenantId, row.requested_shift_id])
    ).rows[0] as { name?: string } | undefined;
    return { requestedShift: shift?.name };
  }
  return {};
}

/** Quy tắc chung của mọi đơn sau khi sửa (như `submitHrmRequest` khi tạo đơn). Thời điểm gửi đơn là lúc đơn được tạo. */
async function assertSubmissionRules(
  db: PoolClient,
  tenantId: string,
  kind: HrmRequestKind,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  postApproval = false,
): Promise<void> {
  if (postApproval) return;
  await assertQuotaOnCreate(db, tenantId, kind, after);
  const range = requestDateRange(kind, after);
  const previous = requestDateRange(kind, before);
  // Thời gian không đổi thì đơn đã qua quy tắc thời gian lúc gửi; đổi thời gian thì tính như gửi ở thời điểm tạo đơn.
  if (range && (!previous || previous.from !== range.from || previous.to !== range.to)) {
    const rule = await loadRequestTimeRule(db, tenantId, kind);
    const violation = timingViolation(rule, range, new Date(String(before.created_at ?? new Date().toISOString())));
    if (violation) throw new UnprocessableEntityException(violation);
  }
}

/**
 * Sửa đơn `input.row` (đã khoá) theo `input.body`, kiểm tra lại toàn bộ quy tắc khi tạo đơn và trả về dòng sau khi sửa kèm
 * danh sách thay đổi (nhãn, giá trị cũ, giá trị mới). Gọi trong giao dịch của bên gọi; lỗi kiểm tra làm huỷ cả giao dịch.
 */
export async function reviseRequest(db: PoolClient, input: RevisionInput): Promise<RevisionResult> {
  if (!isRevisableKind(input.kind))
    throw new BadRequestException(NOT_REVISABLE_REASON[input.kind] ?? 'Loại đơn này chưa sửa trực tiếp được.');
  const before = describeRequest(input.kind, input.row, await namesOf(db, input.tenantId, input.kind, input.row));
  let row: Record<string, unknown>;
  switch (input.kind) {
    case 'correction':
      row = await reviseCorrection(db, input);
      break;
    case 'ot':
      row = await reviseOvertime(db, input);
      break;
    case 'business_trip':
      row = await reviseBusinessTrip(db, input);
      break;
    case 'leave':
      row = await reviseLeave(db, input);
      break;
    case 'shift_change':
      row = await reviseShiftChange(db, input);
      break;
    default:
      throw new BadRequestException('Loại đơn này chưa sửa trực tiếp được.');
  }
  await assertSubmissionRules(db, input.tenantId, input.kind, input.row, row, input.postApproval);
  const after = describeRequest(input.kind, row, await namesOf(db, input.tenantId, input.kind, row));
  return { row, changes: diffDescribed(before, after) };
}
