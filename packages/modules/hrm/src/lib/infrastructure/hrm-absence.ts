import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { HrmAbsenceGroupRange, HrmAbsenceRequest } from '@enterprise-platform/contracts-hrm';
import { assertNoRequestOverlap, employeeShiftWindowOf } from './hrm-request-overlap.js';
import { attachRequestToOverlappingTrips } from './hrm-request-project-links.js';
import { onBehalfView } from './hrm-request-proxy.js';
import { assertQuotaOnApprove, assertQuotaOnCreate } from './hrm-request-quota.js';
import { descriptionColumn, requestReasonView } from './hrm-request-reason-input.js';
import type { ResolvedRequestReason } from './hrm-request-reason.js';
import { assertRequestTiming } from './hrm-request-time-rules.js';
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

export interface AbsenceCreateInput {
  readonly employeeId: string;
  readonly fromAt: unknown;
  readonly toAt: unknown;
  readonly reason: Pick<ResolvedRequestReason, 'id' | 'name' | 'paid'>;
  /** Mô tả đã chuẩn hóa; null khi không nhập. */
  readonly description: string | null;
}

/**
 * Tạo MỘT đơn vắng mặt (một đoạn): kiểm tra đoạn vắng theo ca của ngày, không trùng đơn nghỉ, công tác, vắng mặt khác rồi ghi.
 * Caller giữ giao dịch và khóa nhân viên; quota, thời hạn nộp và quy trình duyệt do nơi gọi lo.
 */
export async function createAbsence(
  db: PoolClient,
  tenant: string,
  actorUserId: string,
  input: AbsenceCreateInput,
): Promise<Record<string, unknown>> {
  const window = await resolveAbsenceWindow(db, tenant, input.employeeId, input.fromAt, input.toAt);
  const fromAt = new Date(window.fromMs).toISOString();
  const toAt = new Date(window.toMs).toISOString();
  await assertNoRequestOverlap(
    db,
    tenant,
    input.employeeId,
    { kind: 'absence', fromDate: window.workDate, toDate: window.workDate, fromAt, toAt },
    { shiftOf: employeeShiftWindowOf(db, tenant, input.employeeId), timeZone: window.timezone },
  );
  const inserted = await db.query(
    `INSERT INTO hrm_schema.absence_requests
       (tenant_id, employee_id, work_date, from_at, to_at, duration_minutes, reason_id, reason_name, reason,
        paid, counts_as_work, status, submitted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PENDING',$12) RETURNING *`,
    [
      tenant,
      input.employeeId,
      window.workDate,
      fromAt,
      toAt,
      window.durationMinutes,
      input.reason.id,
      input.reason.name,
      descriptionColumn(input.description),
      input.reason.paid,
      input.reason.paid,
      actorUserId,
    ],
  );
  return inserted.rows[0];
}

export const MAX_ABSENCE_GROUP_RANGES = 10;

export interface AbsenceGroupRange {
  readonly fromAt?: string;
  readonly toAt?: string;
}

/** Đọc danh sách khoảng vắng bổ sung từ nội dung gửi lên; sai hình dạng thì từ chối cả đơn. */
export function parseAbsenceGroupRanges(value: unknown): AbsenceGroupRange[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BadRequestException('Danh sách khoảng vắng bổ sung không hợp lệ');
  if (value.length + 1 > MAX_ABSENCE_GROUP_RANGES)
    throw new BadRequestException(`Một đơn vắng mặt chỉ có tối đa ${MAX_ABSENCE_GROUP_RANGES} khoảng`);
  const text = (v: unknown) => (typeof v === 'string' && v.length <= 40 ? v : undefined);
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new BadRequestException(`Khoảng vắng ${index + 2} không hợp lệ`);
    const r = item as Record<string, unknown>;
    return { fromAt: text(r.fromAt), toAt: text(r.toAt) };
  });
}

/** Thêm tên khoảng vào lỗi 4xx để người dùng biết khoảng nào sai ("Khoảng vắng 2: ..."). */
function labelled(error: unknown, label: string): unknown {
  if (!(error instanceof HttpException)) return error;
  const response = error.getResponse();
  const raw = typeof response === 'string' ? response : (response as { message?: unknown }).message ?? error.message;
  const message = `${label}: ${Array.isArray(raw) ? raw.join('; ') : String(raw)}`;
  return new HttpException(typeof response === 'string' ? message : { ...(response as object), message }, error.getStatus());
}

/**
 * Tạo đơn vắng mặt một khoảng hoặc nhiều khoảng trong CÙNG một giao dịch của người gọi: một khoảng không hợp lệ thì giao dịch
 * bị hủy và không khoảng nào được tạo. Khoảng chính nối quy trình duyệt do `submitHrmRequest` lo (và kiểm tra quota, thời hạn
 * nộp của khoảng chính ở đó); các khoảng bổ sung có `group_id` của khoảng chính, không có quy trình riêng.
 * Mỗi khoảng được kiểm tra trùng giờ sau khi các khoảng trước đã ghi, nên hai khoảng của cùng đơn không được chồng nhau.
 */
export async function createAbsenceGroup(
  db: PoolClient,
  tenant: string,
  actor: string,
  input: AbsenceCreateInput,
  extra: readonly AbsenceGroupRange[],
  opts: { requestTypeLabel: string; afterCreate?: (row: Record<string, unknown>) => Promise<Record<string, unknown>> },
) {
  const grouped = extra.length > 0;
  const guard = async <T>(index: number, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw grouped ? labelled(error, `Khoảng vắng ${index + 1}`) : error;
    }
  };
  let leader: Record<string, unknown> = await guard(0, () => createAbsence(db, tenant, actor, input));
  if (grouped) {
    await db.query(`UPDATE hrm_schema.absence_requests SET group_id=id WHERE tenant_id=$1 AND id=$2`, [tenant, leader.id]);
    leader = { ...leader, group_id: leader.id };
  }
  if (opts.afterCreate) leader = await opts.afterCreate(leader);
  for (const [i, range] of extra.entries()) {
    await guard(i + 1, async () => {
      let row: Record<string, unknown> = await createAbsence(db, tenant, actor, {
        ...input,
        fromAt: range.fromAt,
        toAt: range.toAt,
      });
      await db.query(`UPDATE hrm_schema.absence_requests SET group_id=$3 WHERE tenant_id=$1 AND id=$2`, [tenant, row.id, leader.id]);
      row = { ...row, group_id: leader.id };
      if (opts.afterCreate) row = await opts.afterCreate(row);
      await assertQuotaOnCreate(db, tenant, 'absence', row);
      await assertRequestTiming(db, tenant, 'absence', row);
      await attachRequestToOverlappingTrips(db, {
        tenantId: tenant,
        kind: 'absence',
        requestId: row.id as string,
        employeeId: String(row.employee_id),
        initiatedBy: actor,
        requestTypeLabel: opts.requestTypeLabel,
        status: String(row.status),
      });
    });
  }
  return leader;
}

/** Các khoảng khác trong nhóm của đơn (khoá theo thứ tự id); đơn không thuộc nhóm thì trả rỗng. */
async function absenceGroupMembers(db: PoolClient, tenant: string, id: string) {
  const head = await db.query(`SELECT group_id FROM hrm_schema.absence_requests WHERE tenant_id=$1 AND id=$2`, [tenant, id]);
  const groupId = head.rows[0]?.group_id as string | null | undefined;
  if (!groupId) return [];
  const members = await db.query(
    `SELECT id,status FROM hrm_schema.absence_requests WHERE tenant_id=$1 AND group_id=$2 ORDER BY id FOR UPDATE`,
    [tenant, groupId],
  );
  return members.rows.filter((m) => m.id !== id) as { id: string; status: string }[];
}

/**
 * Duyệt một đơn vắng mặt; đơn thuộc nhóm nhiều khoảng thì mọi khoảng đang chờ duyệt của nhóm được duyệt cùng lúc trong một
 * giao dịch (khoảng được thao tác xử lý trước, lỗi của nó dừng cả nhóm).
 */
export async function approveAbsenceGroup(db: PoolClient, tenant: string, actor: string, id: string) {
  const others = await absenceGroupMembers(db, tenant, id);
  const result = await approveAbsence(db, tenant, actor, id);
  for (const member of others) {
    if (member.status === 'PENDING') await approveAbsence(db, tenant, actor, member.id);
  }
  return result;
}

/** Từ chối (hoặc hủy) các khoảng còn chờ duyệt cùng nhóm với đơn đã được xử lý; từ chối thì kèm lý do của khoảng chính. */
export async function cascadeAbsenceGroupStatus(
  db: PoolClient,
  tenant: string,
  actor: string,
  id: string,
  target: 'REJECTED' | 'CANCELLED',
  rejectionReason?: string | null,
) {
  const others = await absenceGroupMembers(db, tenant, id);
  const pending = others.filter((m) => m.status === 'PENDING').map((m) => m.id);
  if (!pending.length) return;
  await db.query(
    `UPDATE hrm_schema.absence_requests
        SET status=$3::text,
            approved_by=CASE WHEN $3::text='REJECTED' THEN $4::uuid ELSE approved_by END,
            rejection_reason=CASE WHEN $3::text='REJECTED' THEN $5::text ELSE rejection_reason END,
            updated_at=now()
      WHERE tenant_id=$1 AND id = ANY($2::uuid[])`,
    [tenant, pending, target, actor, rejectionReason ?? null],
  );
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

/**
 * Cột `group_ranges` (SELECT kèm `ABSENCE_GROUP_RANGES_SQL`): các khoảng của đơn nhiều khoảng, theo thứ tự thời gian.
 * Giá trị thời gian đi qua `json_build_object` nên là chuỗi ISO; ngày công là `YYYY-MM-DD`.
 */
function absenceGroupRangesView(items: Record<string, unknown>[]): HrmAbsenceGroupRange[] {
  return items.map((g) => ({
    id: String(g.id),
    workDate: String(g.workDate).slice(0, 10),
    fromAt: new Date(g.fromAt as string).toISOString(),
    toAt: new Date(g.toAt as string).toISOString(),
    durationMinutes: Number(g.durationMinutes),
    status: g.status as HrmAbsenceGroupRange['status'],
  }));
}

/** Biểu thức SELECT thêm cột `group_ranges` cho khoảng chính của đơn nhiều khoảng (`table` là bí danh của bảng đang chọn). */
export const absenceGroupRangesSql = (table: string) => `CASE WHEN ${table}.group_id = ${table}.id THEN (
    SELECT json_agg(json_build_object('id', g.id, 'workDate', to_char(g.work_date, 'YYYY-MM-DD'), 'fromAt', g.from_at, 'toAt', g.to_at,
                                      'durationMinutes', g.duration_minutes, 'status', g.status)
                    ORDER BY g.from_at, g.id)
      FROM hrm_schema.absence_requests g WHERE g.tenant_id = ${table}.tenant_id AND g.group_id = ${table}.id) END AS group_ranges`;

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
    groupId: (row.group_id as string | null | undefined) ?? null,
    ...(Array.isArray(row.group_ranges) ? { groupRanges: absenceGroupRangesView(row.group_ranges as Record<string, unknown>[]) } : {}),
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

export const ABSENCE_NOT_FOUND = { code: 'HRM_ABSENCE_NOT_FOUND', message: 'Không tìm thấy đơn vắng mặt' } as const;
