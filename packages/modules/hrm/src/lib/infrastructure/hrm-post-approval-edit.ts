import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import {
  postApprovalUnsupportedReason,
  type HrmPostApprovalActorBasis,
  type HrmPostApprovalCapability,
  type HrmPostApprovalConsequence,
  type HrmPostApprovalEditPayload,
  type HrmPostApprovalEditPreview,
  type HrmPostApprovalEditRecord,
  type HrmPostApprovalEditResult,
  type HrmPostApprovalHistory,
  type HrmRequestKind,
  type HrmRequestRevisionChange,
} from '@enterprise-platform/contracts-hrm';
import {
  EDIT_BASIS_LABEL,
  checkEditReason,
  decideEditAuthority,
  describeLeaveDelta,
  leaveBalanceDeltas,
  lockedMonthsMessage,
  lockedMonthsOf,
  monthLabel,
  monthsOfRange,
  notificationRecipients,
  summarizeChanges,
  type EditAuthority,
  type EditBasis,
  type LeavePart,
  type PeriodSpan,
} from '../domain/post-approval-edit.js';
import {
  APPROVAL_OUT_OF_SCOPE,
  hasApproveAll,
  assertNotProxyCreatorDecision,
  hasApprovePermission,
  loadAllowSelfApproval,
  participatesInProcedureOfRequest,
  type HrmApprovalPolicyService,
} from './hrm-approval-policy.js';
import { approvalAudienceOf } from './hrm-direct-approvers.js';
import type { HrmContextService } from './hrm-context.service.js';
import { assertLifecycleVersion, lifecycleAudit } from './hrm-lifecycle.js';
import { removeOvertimeBlocks, syncOvertimeBlocks } from './hrm-overtime-blocks.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import {
  displayName,
  insertDecisionComment,
  insertEvent,
  latestLink,
  requestParties,
} from './hrm-request-revise.service.js';
import {
  assertCanWrite,
  loadRequestOwner,
  normalizeRequestKind,
  requestKindLabel,
  resolveThreadAccess,
} from './hrm-request-comment.js';
import { requestDateRange } from './hrm-request-month.js';
import { countApprovedInMonth, loadRequestQuotaLimit, quotaTypeCode } from './hrm-request-quota.js';
import {
  currentCorrectionPunches,
  describeRequest,
  formatDateVn,
  hasRevisionFields,
  reviseRequest,
  type RevisionChange,
} from './hrm-request-revision.js';
import { transitionLeaveRow } from './hrm-leave-operations.js';
import { approveAttendanceCorrection } from './hrm-request-transition.js';
import { reapplyShiftChangeSchedule, undoShiftChangeSchedule } from './hrm-shift-change.js';
import { voidTripDayLines } from './hrm-trip-day-lines.js';
import { hrmTransaction } from './hrm-transaction.js';
import { assertOpenRange, isoDate, lockEmployee, recalculateAttendance, resolvePolicy } from './hrm-time.js';
import { requireUuid } from './hrm-validation.js';

/**
 * SỬA ĐƠN TỪ SAU KHI ĐÃ DUYỆT. Đơn giữ nguyên trạng thái đã duyệt (không đưa về chờ duyệt, không duyệt lại, không phát sự kiện
 * đổi trạng thái); trong MỘT giao dịch: hoàn tác hậu quả cũ, ghi nội dung mới bằng đúng quy tắc khi tạo đơn
 * (hrm-request-revision.ts), áp lại hậu quả theo nội dung mới (quỹ phép, giờ làm thêm và ca phân loại, mốc chấm công, lịch ca,
 * công tác), rồi ghi lịch sử điều chỉnh bất biến (request_post_approval_edits), nhật ký, dòng trong Trao đổi và thông báo.
 * Thẩm quyền: domain/post-approval-edit.ts (decideEditAuthority).
 */

type Db = Pick<PoolClient, 'query'>;
type Row = Record<string, any>;

export const HRM_REQUEST_EDITED_AFTER_APPROVAL = 'hrm.request.edited_after_approval';

/** Trường được phép gửi trong `changes` theo loại đơn. */
export const POST_APPROVAL_EDITABLE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  leave: ['leaveTypeId', 'fromAt', 'toAt', 'fromDate', 'toDate', 'duration', 'description', 'attachmentFileId'],
  ot: ['fromAt', 'toAt', 'reasonId', 'description'],
  business_trip: ['fromAt', 'toAt', 'fromDate', 'toDate', 'destination', 'reasonId', 'description'],
  correction: ['punches', 'reasonId', 'description'],
  shift_change: ['requestedShiftId', 'fromDate', 'toDate', 'reasonId', 'description'],
  advance: ['approvedAmount', 'description'],
};

const MAX_MEMBERS = 10;
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

class PreviewDone extends Error {
  constructor(readonly items: HrmPostApprovalEditPreview['items']) {
    super('preview');
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Kỳ khoá
// ---------------------------------------------------------------------------------------------------------------------

/** Các kỳ công / kỳ lương đã chốt chạm vào [from, to]. */
async function lockedSpans(db: Db, tenantId: string, from: string, to: string): Promise<PeriodSpan[]> {
  const spans: PeriodSpan[] = [];
  const timesheet = await db.query(
    `SELECT from_date, to_date FROM hrm_schema.timesheet_periods p
      WHERE tenant_id=$1 AND from_date<=$3::date AND to_date>=$2::date
        AND (status='LOCKED' OR to_jsonb(p)->>'requests_closed_at' IS NOT NULL)`,
    [tenantId, from, to],
  );
  for (const row of timesheet.rows) spans.push({ from: isoDate(row.from_date), to: isoDate(row.to_date) });
  const payroll = await db.query(
    `SELECT p.from_date, p.to_date FROM hrm_schema.payroll_periods p
      WHERE p.tenant_id=$1 AND p.from_date<=$3::date AND p.to_date>=$2::date
        AND (p.status IN ('LOCKED','PAID') OR EXISTS (SELECT 1 FROM hrm_schema.payroll_runs r
              WHERE r.tenant_id=p.tenant_id AND r.payroll_period_id=p.id AND r.status='FINALIZED'))`,
    [tenantId, from, to],
  );
  for (const row of payroll.rows) spans.push({ from: isoDate(row.from_date), to: isoDate(row.to_date) });
  return spans;
}

/** Các tháng bị chốt trong [from, to] (rỗng nếu còn mở). */
export async function lockedMonthsInRange(db: Db, tenantId: string, from: string, to: string): Promise<string[]> {
  return lockedMonthsOf(from, to, await lockedSpans(db, tenantId, from, to));
}

async function assertPeriodsOpen(db: Db, tenantId: string, from: string, to: string): Promise<void> {
  const months = await lockedMonthsInRange(db, tenantId, from, to);
  if (months.length)
    throw new ConflictException({ code: 'HRM_PERIOD_LOCKED', message: lockedMonthsMessage(months), months });
}

const DATE = /^\d{4}-\d{2}-\d{2}/;

/** Các ngày mà nội dung gửi lên nhắm tới (để báo sớm khi tháng mới đã chốt). */
function bodyDates(body: Record<string, unknown>): string[] {
  return ['fromAt', 'toAt', 'fromDate', 'toDate']
    .map((key) => body[key])
    .filter((value): value is string => typeof value === 'string' && DATE.test(value))
    .map((value) => value.slice(0, 10))
    .sort();
}

function rangeOfRow(kind: HrmRequestKind, row: Row): { from: string; to: string } {
  const range = requestDateRange(kind, row);
  if (!range) throw new BadRequestException('Đơn không có ngày để xác định kỳ công.');
  return range;
}

async function assertEditablePeriods(db: Db, tenantId: string, kind: HrmRequestKind, row: Row, body: Record<string, unknown>) {
  const old = rangeOfRow(kind, row);
  await assertPeriodsOpen(db, tenantId, old.from, old.to);
  const dates = bodyDates(body);
  if (dates.length) await assertPeriodsOpen(db, tenantId, dates[0], dates[dates.length - 1]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hạn mức, nghỉ bù
// ---------------------------------------------------------------------------------------------------------------------

/** Đổi sang tháng khác: tháng mới không được vượt hạn mức đơn duyệt (đơn này đã được tính ở tháng mới sau khi sửa). */
async function assertQuotaAfterMove(db: Db, tenantId: string, kind: HrmRequestKind, before: Row, after: Row) {
  const a = requestDateRange(kind, before);
  const b = requestDateRange(kind, after);
  if (!a || !b || a.from.slice(0, 7) === b.from.slice(0, 7)) return;
  const typeCode = quotaTypeCode(kind, after);
  if (!typeCode) return;
  const limit = await loadRequestQuotaLimit(db as never, tenantId, typeCode);
  if (limit === null) return;
  const used = await countApprovedInMonth(db as never, tenantId, String(after.employee_id), kind, typeCode, b.from);
  if (used > limit)
    throw new UnprocessableEntityException({
      code: 'REQUEST_MONTHLY_QUOTA_EXCEEDED',
      message: `Tháng ${monthLabel(b.from.slice(0, 7))} đã đủ ${limit} đơn được duyệt của loại đơn này; không chuyển đơn sang tháng đó được.`,
      limit,
      used,
    });
}

/** Giờ làm thêm của tháng đã chuyển thành quỹ nghỉ bù thì không đổi giờ OT của tháng đó nữa (cần đảo cộng quỹ trước). */
async function assertCompOffNotAccrued(db: Db, tenantId: string, employeeId: string, months: readonly string[]) {
  const ready = await db.query(`SELECT to_regclass('hrm_schema.comp_off_ledger') IS NOT NULL AS ok`);
  if (!ready.rows[0]?.ok) return;
  const found = await db.query(
    `SELECT a.period_month FROM hrm_schema.comp_off_ledger a
      WHERE a.tenant_id=$1 AND a.employee_id=$2 AND a.kind='ACCRUAL' AND a.period_month = ANY($3::text[])
        AND a.days + COALESCE((SELECT sum(r.days) FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id=a.tenant_id AND r.reverses_id=a.id),0) > 0`,
    [tenantId, employeeId, [...months]],
  );
  if (found.rowCount)
    throw new ConflictException({
      code: 'HRM_COMP_OFF_ACCRUED',
      message: `Giờ làm thêm tháng ${monthLabel(String(found.rows[0].period_month))} đã được chuyển thành quỹ nghỉ bù; cần đảo cộng quỹ nghỉ bù của tháng đó trước khi sửa.`,
    });
}

// ---------------------------------------------------------------------------------------------------------------------
// Thẩm quyền
// ---------------------------------------------------------------------------------------------------------------------

async function settingsReady(db: Db): Promise<boolean> {
  const res = await db.query(`SELECT to_regclass('hrm_schema.request_post_approval_settings') IS NOT NULL AS ok`);
  return res.rows[0]?.ok === true;
}

/** Công tắc "cho phép người duyệt sửa sau khi duyệt" của loại đơn; chưa cấu hình là bật. */
export async function approversMayEdit(db: Db, tenantId: string, kind: HrmRequestKind): Promise<boolean> {
  if (!(await settingsReady(db))) return true;
  const row = (
    await db.query(
      `SELECT approvers_may_edit FROM hrm_schema.request_post_approval_settings WHERE tenant_id=$1 AND request_kind=$2`,
      [tenantId, kind],
    )
  ).rows[0];
  return row ? row.approvers_may_edit !== false : true;
}

/** Người đã duyệt đơn (có bản ghi duyệt trong chuỗi): người duyệt trực tiếp, các suất duyệt song song, ý kiến duyệt trong Trao đổi. */
export async function approverUserIdsOfRecord(db: Db, tenantId: string, kind: HrmRequestKind, row: Row): Promise<string[]> {
  const ids = new Set<string>();
  if (row.approved_by && row.approved_by !== SYSTEM_ACTOR) ids.add(String(row.approved_by));
  const decisions = await db.query(`SELECT to_regclass('hrm_schema.direct_approval_decisions') IS NOT NULL AS ok`);
  if (decisions.rows[0]?.ok) {
    const res = await db.query(
      `SELECT DISTINCT user_id::text AS user_id FROM hrm_schema.direct_approval_decisions WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3`,
      [tenantId, kind, row.id],
    );
    for (const r of res.rows) ids.add(r.user_id);
  }
  const comments = await db.query(
    `SELECT DISTINCT author_user_id::text AS user_id FROM hrm_schema.request_comments
      WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND kind='DECISION' AND decision='APPROVE' AND deleted_at IS NULL`,
    [tenantId, kind, row.id],
  );
  for (const r of comments.rows) if (r.user_id) ids.add(r.user_id);
  return [...ids];
}

interface Actor {
  readonly userId: string;
  readonly permissions?: readonly string[];
  readonly displayName?: string;
}
interface EditContext {
  readonly tenantId: string;
  readonly principal: Actor;
}

// ---------------------------------------------------------------------------------------------------------------------
// Lịch sử
// ---------------------------------------------------------------------------------------------------------------------

const asIso = (value: unknown) => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString());

export function mapEditRecord(row: Row): HrmPostApprovalEditRecord {
  const basis = String(row.actor_basis) as EditBasis;
  return {
    id: String(row.id),
    requestKind: row.request_kind as HrmRequestKind,
    requestId: String(row.request_id),
    groupId: row.group_id ? String(row.group_id) : null,
    batchId: String(row.batch_id),
    editNo: Number(row.edit_no),
    employeeId: String(row.employee_id),
    actorId: String(row.actor_id),
    actorName: String(row.actor_name),
    actorBasis: basis as HrmPostApprovalActorBasis,
    actorBasisLabel: EDIT_BASIS_LABEL[basis] ?? basis,
    reason: String(row.reason),
    changes: (row.changes ?? []) as HrmRequestRevisionChange[],
    consequences: (row.consequences ?? []) as HrmPostApprovalConsequence[],
    before: (row.before_snapshot ?? {}) as Record<string, string>,
    after: (row.after_snapshot ?? {}) as Record<string, string>,
    createdAt: asIso(row.created_at),
  };
}

async function historyReady(db: Db): Promise<boolean> {
  const res = await db.query(`SELECT to_regclass('hrm_schema.request_post_approval_edits') IS NOT NULL AS ok`);
  return res.rows[0]?.ok === true;
}

/** Lịch sử điều chỉnh của đơn (và các khoản cùng nhóm), mới nhất trước. */
export async function listPostApprovalEdits(
  db: Db,
  tenantId: string,
  kind: HrmRequestKind,
  requestId: string,
): Promise<HrmPostApprovalEditRecord[]> {
  if (!(await historyReady(db))) return [];
  const head = (
    await db.query(`SELECT to_jsonb(r)->>'group_id' AS group_id FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r WHERE tenant_id=$1 AND id=$2`, [
      tenantId,
      requestId,
    ])
  ).rows[0] as { group_id: string | null } | undefined;
  const res = await db.query(
    `SELECT * FROM hrm_schema.request_post_approval_edits
      WHERE tenant_id=$1 AND request_kind=$2 AND (request_id=$3 OR ($4::uuid IS NOT NULL AND group_id=$4::uuid))
      ORDER BY created_at DESC, edit_no DESC, id`,
    [tenantId, kind, requestId, head?.group_id ?? null],
  );
  return res.rows.map(mapEditRecord);
}

async function editCountOf(db: Db, tenantId: string, kind: HrmRequestKind, requestId: string): Promise<number> {
  if (!(await historyReady(db))) return 0;
  const res = await db.query(
    `SELECT count(*)::int AS n FROM hrm_schema.request_post_approval_edits WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3`,
    [tenantId, kind, requestId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hậu quả theo loại đơn
// ---------------------------------------------------------------------------------------------------------------------

interface EditRun {
  readonly row: Row;
  readonly changes: RevisionChange[];
  readonly consequences: HrmPostApprovalConsequence[];
}

interface Step {
  readonly db: PoolClient;
  readonly tenantId: string;
  readonly actorId: string;
  readonly kind: HrmRequestKind;
  readonly row: Row;
  readonly body: Record<string, unknown>;
  readonly reason: string;
  readonly editNo: number;
  readonly procedureLinked: boolean;
}

const n2 = (value: number) => String(Math.round(value * 100) / 100).replace('.', ',');

const recalcConsequence = (months: readonly string[]): HrmPostApprovalConsequence => ({
  code: 'TIMESHEET_RECALC',
  label: 'Bảng công tính lại',
  detail: `Bảng công tháng ${[...new Set(months)].sort().map(monthLabel).join(', ')} được đánh dấu tính lại theo nội dung mới của đơn.`,
  data: { months: [...new Set(months)].sort() },
});

function monthsOfRows(kind: HrmRequestKind, ...rows: Row[]): string[] {
  const out = new Set<string>();
  for (const row of rows) {
    const range = requestDateRange(kind, row);
    if (range) for (const month of monthsOfRange(range.from, range.to)) out.add(month);
  }
  return [...out].sort();
}

async function leaveParts(db: Db, tenantId: string, row: Row): Promise<{ parts: LeavePart[]; deducts: boolean }> {
  const days = await db.query(
    `SELECT extract(year FROM work_date)::int AS year, sum(quantity)::numeric AS amount
       FROM hrm_schema.leave_request_days WHERE tenant_id=$1 AND request_id=$2 GROUP BY 1 ORDER BY 1`,
    [tenantId, row.id],
  );
  const parts: LeavePart[] = days.rows.length
    ? days.rows.map((d) => ({ year: Number(d.year), leaveTypeId: String(row.leave_type_id), amount: Number(d.amount) }))
    : [{ year: Number(isoDate(row.from_date).slice(0, 4)), leaveTypeId: String(row.leave_type_id), amount: Number(row.duration) }];
  return { parts, deducts: Boolean(row.balance_reserved) };
}

async function editLeave(s: Step): Promise<EditRun> {
  const { db, tenantId, actorId, row } = s;
  const before = await leaveParts(db, tenantId, row);
  const note = `Sửa đơn sau duyệt: ${s.reason}`.slice(0, 500);
  // Trả lại phần quỹ / phép chuyển đơn đang giữ theo số ngày CŨ, ghi nội dung mới rồi trừ lại theo số ngày MỚI.
  await transitionLeaveRow(db, tenantId, actorId, String(row.id), 'PENDING', note, { keepStatus: true });
  const result = await reviseRequest(db, {
    tenantId,
    kind: 'leave',
    row,
    body: s.body,
    procedureLinked: s.procedureLinked,
    allowGroupMember: true,
    postApproval: true,
  });
  await transitionLeaveRow(db, tenantId, actorId, String(row.id), 'APPROVED', note, { keepStatus: true });
  const after = await leaveParts(db, tenantId, result.row);
  const names = new Map<string, string>(
    (
      await db.query(`SELECT id::text AS id, name FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id = ANY($2::uuid[])`, [
        tenantId,
        [...new Set([String(row.leave_type_id), String(result.row.leave_type_id)])],
      ])
    ).rows.map((r) => [r.id as string, r.name as string]),
  );
  const deltas = leaveBalanceDeltas(before.parts, after.parts, { before: before.deducts, after: after.deducts });
  const consequences: HrmPostApprovalConsequence[] = [];
  const oldDays = before.parts.reduce((sum, p) => sum + p.amount, 0);
  const newDays = after.parts.reduce((sum, p) => sum + p.amount, 0);
  if (Math.abs(oldDays - newDays) > 0.0049 || result.row.leave_type_id !== row.leave_type_id)
    consequences.push({
      code: 'LEAVE_DAYS',
      label: 'Số ngày nghỉ',
      detail: `Số ngày nghỉ: ${n2(oldDays)} → ${n2(newDays)}`,
      data: { before: oldDays, after: newDays },
    });
  if (deltas.length)
    consequences.push({
      code: 'LEAVE_BALANCE',
      label: 'Quỹ phép',
      detail: deltas.map((d) => describeLeaveDelta(d, names.get(d.leaveTypeId))).join('; '),
      data: { deltas },
    });
  else if (before.deducts || after.deducts)
    consequences.push({ code: 'LEAVE_BALANCE', label: 'Quỹ phép', detail: 'Quỹ phép không đổi (cùng số ngày).', data: { deltas: [] } });
  consequences.push(recalcConsequence(monthsOfRows('leave', row, result.row)));
  return { row: result.row, changes: result.changes, consequences };
}

async function otMonthMinutes(db: Db, tenantId: string, employeeId: string, month: string): Promise<number> {
  const res = await db.query(
    `SELECT COALESCE(sum(planned_minutes),0)::int AS m FROM hrm_schema.ot_requests
      WHERE tenant_id=$1 AND employee_id=$2 AND status='APPROVED' AND to_char(work_date,'YYYY-MM')=$3`,
    [tenantId, employeeId, month],
  );
  return Number(res.rows[0]?.m ?? 0);
}

async function blockCount(db: Db, tenantId: string, id: string): Promise<{ total: number; manual: number }> {
  const ready = await db.query(`SELECT to_regclass('hrm_schema.overtime_blocks') IS NOT NULL AS ok`);
  if (!ready.rows[0]?.ok) return { total: 0, manual: 0 };
  const res = await db.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE source='MANUAL')::int AS manual
       FROM hrm_schema.overtime_blocks WHERE tenant_id=$1 AND ot_request_id=$2`,
    [tenantId, id],
  );
  return { total: Number(res.rows[0]?.total ?? 0), manual: Number(res.rows[0]?.manual ?? 0) };
}

async function editOt(s: Step): Promise<EditRun> {
  const { db, tenantId, actorId, row } = s;
  const employeeId = String(row.employee_id);
  const oldMonth = isoDate(row.work_date).slice(0, 7);
  const beforeBlocks = await blockCount(db, tenantId, String(row.id));
  const beforeMinutes = await otMonthMinutes(db, tenantId, employeeId, oldMonth);
  await assertCompOffNotAccrued(db, tenantId, employeeId, [oldMonth]);
  const result = await reviseRequest(db, {
    tenantId,
    kind: 'ot',
    row,
    body: s.body,
    procedureLinked: s.procedureLinked,
    allowGroupMember: true,
    postApproval: true,
  });
  const newMonth = isoDate(result.row.work_date).slice(0, 7);
  if (newMonth !== oldMonth) await assertCompOffNotAccrued(db, tenantId, employeeId, [newMonth]);
  // Giờ được duyệt theo giờ mới; số giờ thực tế và giờ tính lương tính lại khi tính công; ca phân loại / ngày nghỉ sau ca đêm sinh lại.
  const updated = (
    await db.query(
      `UPDATE hrm_schema.ot_requests SET approved_minutes=planned_minutes,actual_minutes=0,billable_ot_minutes=0,timesheet_updated_at=NULL
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenantId, row.id],
    )
  ).rows[0] as Row;
  await removeOvertimeBlocks(db, tenantId, String(row.id));
  const written = await syncOvertimeBlocks(db, tenantId, actorId, String(row.id), updated as never);
  const consequences: HrmPostApprovalConsequence[] = [];
  const afterMinutes = await otMonthMinutes(db, tenantId, employeeId, newMonth);
  const oldAfterMinutes = newMonth === oldMonth ? afterMinutes : await otMonthMinutes(db, tenantId, employeeId, oldMonth);
  consequences.push({
    code: 'OT_MINUTES',
    label: 'Giờ làm thêm',
    detail:
      `Đơn: ${n2(Number(row.approved_minutes ?? row.planned_minutes) / 60)} giờ → ${n2(Number(updated.approved_minutes) / 60)} giờ. ` +
      (newMonth === oldMonth
        ? `Tháng ${monthLabel(oldMonth)}: tổng ${n2(beforeMinutes / 60)} giờ → ${n2(afterMinutes / 60)} giờ đã duyệt.`
        : `Tháng ${monthLabel(oldMonth)}: ${n2(beforeMinutes / 60)} giờ → ${n2(oldAfterMinutes / 60)} giờ; tháng ${monthLabel(newMonth)}: +${n2(Number(updated.approved_minutes) / 60)} giờ.`),
    data: { months: { [oldMonth]: [beforeMinutes, oldAfterMinutes], [newMonth]: [undefined, afterMinutes] } },
  });
  consequences.push({
    code: 'OT_BLOCKS',
    label: 'Ca phân loại làm thêm',
    detail: `Ca phân loại sinh lại theo giờ mới: ${beforeBlocks.total} → ${written} ca${beforeBlocks.manual ? `; ${beforeBlocks.manual} ca đã chỉnh tay trước đó bị thay bằng kết quả theo quy tắc` : ''}.`,
    data: { before: beforeBlocks.total, after: written, manualDiscarded: beforeBlocks.manual },
  });
  consequences.push({
    code: 'OT_COMP_OFF',
    label: 'Quỹ nghỉ bù',
    detail: 'Quỹ nghỉ bù của tháng được tính theo giờ làm thêm mới khi chuyển đổi tháng (tháng chưa chuyển đổi nên chưa có lô nghỉ bù cần đổi).',
    data: { months: [...new Set([oldMonth, newMonth])] },
  });
  consequences.push(recalcConsequence(monthsOfRows('ot', row, result.row)));
  return { row: updated, changes: result.changes, consequences };
}

async function tripDayLineCount(db: Db, tenantId: string, id: string): Promise<number> {
  const ready = await db.query(`SELECT to_regclass('hrm_schema.business_trip_day_lines') IS NOT NULL AS ok`);
  if (!ready.rows[0]?.ok) return 0;
  const res = await db.query(
    `SELECT count(*)::int AS n FROM hrm_schema.business_trip_day_lines
      WHERE tenant_id=$1 AND trip_request_id=$2 AND status IN ('ACTUAL_PENDING','ACTUAL_APPROVED')`,
    [tenantId, id],
  );
  return Number(res.rows[0]?.n ?? 0);
}

async function editTrip(s: Step): Promise<EditRun> {
  const { db, tenantId, actorId, row } = s;
  const lines = await tripDayLineCount(db, tenantId, String(row.id));
  const result = await reviseRequest(db, {
    tenantId,
    kind: 'business_trip',
    row,
    body: s.body,
    procedureLinked: s.procedureLinked,
    postApproval: true,
  });
  const consequences: HrmPostApprovalConsequence[] = [];
  const sameTime =
    isoDate(row.from_date) === isoDate(result.row.from_date) &&
    isoDate(row.to_date) === isoDate(result.row.to_date) &&
    String(row.from_at ?? '') === String(result.row.from_at ?? '') &&
    String(row.to_at ?? '') === String(result.row.to_at ?? '');
  if (Number(row.days_count) !== Number(result.row.days_count))
    consequences.push({
      code: 'TRIP_DAYS',
      label: 'Số ngày công tác',
      detail: `Số ngày công tác: ${n2(Number(row.days_count))} → ${n2(Number(result.row.days_count))}; công tác phí tính lại theo ngày mới khi tính công.`,
      data: { before: Number(row.days_count), after: Number(result.row.days_count) },
    });
  if (!sameTime && lines) {
    await voidTripDayLines(db, tenantId, actorId, String(row.id), `Đơn công tác đã được chỉnh sửa sau duyệt: ${s.reason}`);
    consequences.push({
      code: 'TRIP_DAY_LINES',
      label: 'Giờ thực tế theo ngày',
      detail: `${lines} dòng giờ thực tế theo ngày đã khai bị huỷ vì thời gian công tác đổi; cần khai lại theo ngày mới (ca làm thêm sinh từ giờ đó cũng bị xoá).`,
      data: { voided: lines },
    });
  }
  consequences.push(recalcConsequence(monthsOfRows('business_trip', row, result.row)));
  return { row: result.row, changes: result.changes, consequences };
}

/**
 * Hoàn tác mốc chấm công do đơn giải trình tạo: mốc của đơn bị vô hiệu, mốc gốc bị đơn thay được bật lại. Giữ cùng điều kiện an
 * toàn như khi huỷ phê duyệt: dữ liệu công của ngày đó không được đổi bởi nguồn khác sau khi đơn áp dụng.
 */
async function undoCorrectionEvents(db: PoolClient, tenantId: string, row: Row): Promise<string> {
  const id = String(row.id);
  const date = isoDate(row.request_date);
  const events = (
    await db.query(
      'SELECT * FROM hrm_schema.attendance_events WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 FOR UPDATE',
      [tenantId, row.employee_id, date],
    )
  ).rows;
  const own = events.filter((e) => e.evidence?.correctionId === id);
  if (
    !own.some((e) => !e.voided_by_correction_id) ||
    own.some((e) => e.voided_by_correction_id && e.voided_by_correction_id !== id) ||
    events.some((e) => !e.voided_by_correction_id && e.evidence?.correctionId !== id)
  )
    throw new ConflictException(
      'Dữ liệu công của ngày này đã thay đổi sau giải trình; không sửa trực tiếp được, cần gửi đơn điều chỉnh mới để đối chiếu.',
    );
  await db.query(
    'UPDATE hrm_schema.attendance_events SET voided_by_correction_id=NULL WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 AND voided_by_correction_id=$4',
    [tenantId, row.employee_id, date, id],
  );
  await db.query(
    "UPDATE hrm_schema.attendance_events SET voided_by_correction_id=$4 WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 AND evidence->>'correctionId'=$4::uuid::text",
    [tenantId, row.employee_id, date, id],
  );
  const policy = await resolvePolicy(db, tenantId, 'ATTENDANCE', date, row.employee_id);
  return String(policy?.config_json.timezone || 'Asia/Ho_Chi_Minh');
}

const punchText = (punches: readonly { kind: string; at: string }[]) =>
  punches.map((p) => `${p.kind === 'IN' ? 'Giờ vào' : 'Giờ ra'} ${formatDateVn(p.at.slice(0, 10))} ${new Date(p.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh' })}`).join(', ');

async function editCorrection(s: Step): Promise<EditRun> {
  const { db, tenantId, actorId, row } = s;
  const date = isoDate(row.request_date);
  await lockEmployee(db, tenantId, String(row.employee_id));
  const timezone = await undoCorrectionEvents(db, tenantId, row);
  await recalculateAttendance(db, tenantId, String(row.employee_id), date, timezone, 'MANUAL_CORRECTION');
  const oldPunches = currentCorrectionPunches(row);
  const result = await reviseRequest(db, {
    tenantId,
    kind: 'correction',
    row,
    body: s.body,
    procedureLinked: s.procedureLinked,
    postApproval: true,
  });
  await approveAttendanceCorrection(db, tenantId, actorId, String(row.id), { reapply: { eventSalt: String(s.editNo) } });
  const live = (
    await db.query(
      `SELECT count(*)::int AS n FROM hrm_schema.attendance_events
        WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 AND evidence->>'correctionId'=$4 AND voided_by_correction_id IS NULL`,
      [tenantId, row.employee_id, date, row.id],
    )
  ).rows[0]?.n;
  const newPunches = currentCorrectionPunches(result.row);
  return {
    row: (await db.query(`SELECT * FROM hrm_schema.attendance_corrections WHERE tenant_id=$1 AND id=$2`, [tenantId, row.id])).rows[0],
    changes: result.changes,
    consequences: [
      {
        code: 'ATTENDANCE_REBUILT',
        label: 'Dữ liệu chấm công',
        detail: `Công ngày ${formatDateVn(date)} được tính lại: mốc của đơn cũ (${punchText(oldPunches) || 'không có'}) được thay bằng ${punchText(newPunches) || 'không có'} (${Number(live ?? 0)} mốc đang có hiệu lực).`,
        data: { date, before: oldPunches, after: newPunches, activeEvents: Number(live ?? 0) },
      },
      recalcConsequence(monthsOfRows('correction', row)),
    ],
  };
}

async function editShiftChange(s: Step): Promise<EditRun> {
  const { db, tenantId, row } = s;
  await lockEmployee(db, tenantId, String(row.employee_id));
  await assertOpenRange(db, tenantId, isoDate(row.from_date), isoDate(row.to_date));
  const reverted = await undoShiftChangeSchedule(db, tenantId, row);
  const result = await reviseRequest(db, {
    tenantId,
    kind: 'shift_change',
    row,
    body: s.body,
    procedureLinked: s.procedureLinked,
    postApproval: true,
  });
  const applied = await reapplyShiftChangeSchedule(db, tenantId, String(row.id));
  return {
    row: result.row,
    changes: result.changes,
    consequences: [
      {
        code: 'SCHEDULE_REBUILT',
        label: 'Lịch phân ca',
        detail: `Lịch ca được dựng lại: trả ${reverted.length} ngày về ca cũ, áp ca mới cho ${applied.length} ngày.`,
        data: { reverted, applied },
      },
      recalcConsequence(monthsOfRows('shift_change', row, result.row)),
    ],
  };
}

async function editAdvance(s: Step): Promise<EditRun> {
  const { db, tenantId, row } = s;
  if (row.status !== 'APPROVED')
    throw new ConflictException({
      code: 'HRM_ADVANCE_DISBURSED',
      message: 'Tạm ứng đã giải ngân nên không sửa được; cần đối soát thu hồi.',
    });
  const deductions = await db.query(`SELECT 1 FROM hrm_schema.salary_advance_deductions WHERE tenant_id=$1 AND advance_request_id=$2 LIMIT 1`, [
    tenantId,
    row.id,
  ]);
  if (Number(row.disbursed_amount) > 0 || Number(row.total_deducted_amount) > 0 || deductions.rowCount)
    throw new ConflictException({
      code: 'HRM_ADVANCE_DISBURSED',
      message: 'Tạm ứng đã giải ngân hoặc có lịch khấu trừ nên không sửa được; cần đối soát thu hồi.',
    });
  let amount = Number(row.approved_amount);
  if (s.body.approvedAmount !== undefined) {
    amount = Number(s.body.approvedAmount);
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Số tiền duyệt không hợp lệ');
    if (amount > Number(row.requested_amount))
      throw new BadRequestException('Số tiền duyệt không được vượt số tiền nhân viên đề nghị');
  }
  const description =
    s.body.description !== undefined ? String(s.body.description ?? '').trim().slice(0, 2000) : String(row.reason);
  if (s.body.description !== undefined && !description) throw new BadRequestException('Mô tả không được để trống');
  await lockEmployee(db, tenantId, String(row.employee_id));
  const date = isoDate(row.request_date);
  await assertOpenRange(db, tenantId, date, date);
  const updated = (
    await db.query(
      `UPDATE hrm_schema.salary_advance_requests SET approved_amount=$3,reason=$4 WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenantId, row.id, amount, description],
    )
  ).rows[0] as Row;
  const money = (value: unknown) => `${Math.round(Number(value)).toLocaleString('vi-VN')} đ`;
  const changes: RevisionChange[] = [];
  if (Number(row.approved_amount) !== Number(updated.approved_amount))
    changes.push({ field: 'approvedAmount', label: 'Số tiền đã duyệt', before: money(row.approved_amount), after: money(updated.approved_amount) });
  if (row.reason !== updated.reason)
    changes.push({ field: 'description', label: 'Mô tả', before: String(row.reason), after: String(updated.reason) });
  return {
    row: updated,
    changes,
    consequences: changes.some((c) => c.field === 'approvedAmount')
      ? [
          {
            code: 'ADVANCE_AMOUNT',
            label: 'Số tiền tạm ứng',
            detail: `Số tiền được duyệt ${money(row.approved_amount)} → ${money(updated.approved_amount)}; chưa giải ngân nên chưa có khoản chi hay khấu trừ nào cần đổi.`,
            data: { before: Number(row.approved_amount), after: Number(updated.approved_amount) },
          },
        ]
      : [],
  };
}

async function namesOf(db: Db, tenantId: string, kind: HrmRequestKind, row: Row) {
  if (kind === 'leave')
    return {
      leaveType: (
        (await db.query(`SELECT name FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2`, [tenantId, row.leave_type_id])).rows[0] as
          | { name?: string }
          | undefined
      )?.name,
    };
  if (kind === 'shift_change')
    return {
      requestedShift: (
        (await db.query(`SELECT name FROM hrm_schema.shift_definitions WHERE tenant_id=$1 AND id=$2`, [tenantId, row.requested_shift_id])).rows[0] as
          | { name?: string }
          | undefined
      )?.name,
    };
  return {};
}

function describeFor(kind: HrmRequestKind, row: Row, names: Awaited<ReturnType<typeof namesOf>>) {
  if (kind === 'advance')
    return [
      { field: 'approvedAmount', label: 'Số tiền đã duyệt', value: String(Math.round(Number(row.approved_amount))) },
      { field: 'description', label: 'Mô tả', value: String(row.reason ?? '') },
    ];
  return describeRequest(kind, row, names);
}

// ---------------------------------------------------------------------------------------------------------------------
// Dịch vụ
// ---------------------------------------------------------------------------------------------------------------------

export interface ParsedEdit {
  readonly reason: string;
  readonly expectedUpdatedAt: string;
  readonly changes: Record<string, unknown>;
  readonly members: { id: string; expectedUpdatedAt: string; changes: Record<string, unknown> }[];
  readonly idempotencyKey: string | null;
}

function pickAllowedFields(kind: HrmRequestKind, value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException(`${label} không hợp lệ: cần một đối tượng các trường cần sửa.`);
  const allowed = POST_APPROVAL_EDITABLE_FIELDS[kind] ?? [];
  const source = value as Record<string, unknown>;
  const unknown = Object.keys(source).filter((key) => source[key] !== undefined && !allowed.includes(key));
  if (unknown.length)
    throw new BadRequestException(`Trường không sửa được với loại đơn này: ${unknown.join(', ')}. Được phép: ${allowed.join(', ')}.`);
  const out: Record<string, unknown> = {};
  for (const key of allowed) if (source[key] !== undefined) out[key] = source[key];
  if (kind === 'advance') {
    if (!Object.keys(out).length) throw new BadRequestException('Chưa có nội dung nào được sửa.');
  } else if (!hasRevisionFields(out)) throw new BadRequestException('Chưa có nội dung nào được sửa.');
  return out;
}

export function parseEditPayload(kind: HrmRequestKind, body: unknown): ParsedEdit {
  const input = (body ?? {}) as Partial<HrmPostApprovalEditPayload> & Record<string, unknown>;
  const reason = checkEditReason(input.reason);
  if (!reason.ok) throw new BadRequestException(reason.message);
  if (typeof input.expectedUpdatedAt !== 'string' || !input.expectedUpdatedAt)
    throw new BadRequestException('Cần expectedUpdatedAt từ đơn vừa tải.');
  const changes = pickAllowedFields(kind, input.changes, 'Nội dung sửa');
  const rawMembers = input.members ?? [];
  if (!Array.isArray(rawMembers)) throw new BadRequestException('Danh sách khoản cùng nhóm không hợp lệ.');
  if (rawMembers.length > MAX_MEMBERS) throw new BadRequestException(`Chỉ sửa tối đa ${MAX_MEMBERS} khoản cùng nhóm trong một lần.`);
  const seen = new Set<string>();
  const members = rawMembers.map((raw: any, index: number) => {
    const id = requireUuid(raw?.id, `Khoản ${index + 2}`);
    if (seen.has(id)) throw new BadRequestException('Một khoản chỉ được sửa một lần trong cùng lần gửi.');
    seen.add(id);
    if (typeof raw.expectedUpdatedAt !== 'string' || !raw.expectedUpdatedAt)
      throw new BadRequestException(`Khoản ${index + 2} cần expectedUpdatedAt.`);
    return { id, expectedUpdatedAt: raw.expectedUpdatedAt as string, changes: pickAllowedFields(kind, raw.changes, `Nội dung sửa khoản ${index + 2}`) };
  });
  const key = typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim() ? input.idempotencyKey.trim().slice(0, 120) : null;
  return { reason: reason.value, expectedUpdatedAt: input.expectedUpdatedAt, changes, members, idempotencyKey: key };
}

const TIME_PAIR_KINDS: readonly HrmRequestKind[] = ['leave', 'ot', 'business_trip'];

/**
 * Chỉ gửi một mốc (từ hoặc đến) thì mốc còn lại lấy từ đơn hiện có, để người sửa chỉ cần đổi đúng mốc cần đổi (ví dụ kéo dài giờ
 * kết thúc). Đơn cũ không có mốc tuyệt đối thì dựng từ ngày / giờ ghi trên đơn.
 */
export function fillTimePair(kind: HrmRequestKind, row: Row, body: Record<string, unknown>): Record<string, unknown> {
  if (!TIME_PAIR_KINDS.includes(kind)) return body;
  const hasFrom = body.fromAt !== undefined;
  const hasTo = body.toAt !== undefined;
  if (hasFrom === hasTo) return body;
  const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
  let current: { fromAt: string | null; toAt: string | null };
  if (row.from_at && row.to_at) current = { fromAt: iso(row.from_at), toAt: iso(row.to_at) };
  else if (kind === 'ot' && row.work_date) {
    const date = isoDate(row.work_date);
    const start = String(row.start_time).slice(0, 5);
    const end = String(row.end_time).slice(0, 5);
    const next = new Date(`${date}T00:00:00Z`);
    if (end <= start) next.setUTCDate(next.getUTCDate() + 1);
    current = { fromAt: `${date}T${start}`, toAt: `${next.toISOString().slice(0, 10)}T${end}` };
  } else
    current = { fromAt: `${isoDate(row.from_date)}T08:00`, toAt: `${isoDate(row.to_date ?? row.from_date)}T17:00` };
  return { ...body, ...(hasFrom ? { toAt: current.toAt } : { fromAt: current.fromAt }) };
}

export class HrmPostApprovalEditService {
  constructor(
    private readonly ctx: HrmContextService,
    private readonly approvals: HrmApprovalPolicyService,
  ) {}

  /** Tính thẩm quyền của người gọi trên một đơn (không ném lỗi). */
  async authority(
    context: EditContext,
    db: Db,
    kind: HrmRequestKind,
    row: Row,
    link: { instance_id?: string | null } | undefined,
  ): Promise<EditAuthority> {
    const { tenantId, principal } = context;
    const actor = { userId: principal.userId, permissions: principal.permissions };
    const parties = await requestParties(db, tenantId, kind, String(row.id));
    const isOwner = parties.user_id === principal.userId;
    const selfBlocked = isOwner && !(await loadAllowSelfApproval(db, tenantId));
    let proxyCreatorBlocked = false;
    try {
      await assertNotProxyCreatorDecision(actor, String(row.id), kind, 'EDIT', { db: db as never, tenantId });
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      proxyCreatorBlocked = true;
    }
    const hasEditPermission = Boolean(this.ctx.has({ principal: principal as never }, 'hrm.request.edit_approved'));
    const approveAll = hasApproveAll(actor, kind);
    let approverByScope = false;
    if (!approveAll && hasApprovePermission(actor, kind) && !isOwner) {
      try {
        await this.approvals.assertCanDecide({ pool: db as never, tenantId, principal }, String(row.id), kind, 'reverse', db);
        approverByScope = true;
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        const code = (error.getResponse() as { code?: string }).code;
        if (code !== APPROVAL_OUT_OF_SCOPE && code !== 'HRM_PROXY_CREATOR_DECISION_FORBIDDEN') throw error;
      }
    }
    let approverOfRecord = false;
    if (!isOwner) {
      approverOfRecord = (await approverUserIdsOfRecord(db, tenantId, kind, row)).includes(principal.userId);
      if (!approverOfRecord && link?.instance_id)
        approverOfRecord = await participatesInProcedureOfRequest(db as never, tenantId, kind, String(row.id), principal.userId);
    }
    return decideEditAuthority({
      selfBlocked,
      proxyCreatorBlocked,
      hasEditPermission,
      approversMayEdit: await approversMayEdit(db, tenantId, kind),
      approveAll,
      approverByScope,
      approverOfRecord,
    });
  }

  private async loadRow(db: Db, tenantId: string, kind: HrmRequestKind, id: string, lock = false): Promise<Row> {
    const row = (
      await db.query(`SELECT * FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} WHERE tenant_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`, [tenantId, id])
    ).rows[0] as Row | undefined;
    if (!row) throw new NotFoundException({ code: 'HRM_REQUEST_NOT_FOUND', message: 'Không tìm thấy đơn.' });
    return row;
  }

  private kindOf(input: unknown): HrmRequestKind {
    const kind = normalizeRequestKind(input);
    const unsupported = postApprovalUnsupportedReason(kind);
    if (unsupported) throw new BadRequestException({ code: 'HRM_POST_APPROVAL_UNSUPPORTED', message: unsupported });
    return kind;
  }

  /** Người gọi có sửa được đơn này không, trường được sửa, các khoản cùng nhóm (cho nút "Chỉnh sửa" ở web / mobile). */
  async capability(req: Request, kindInput: unknown, idInput: unknown): Promise<HrmPostApprovalCapability> {
    const requestId = requireUuid(idInput, 'Đơn');
    const kind = normalizeRequestKind(kindInput);
    const context = await this.ctx.getContext(req, 'hrm.read');
    const { pool, tenantId } = context;
    const row = await this.loadRow(pool, tenantId, kind, requestId);
    const base = {
      requestKind: kind,
      requestId,
      editableFields: POST_APPROVAL_EDITABLE_FIELDS[kind] ?? [],
      groupMemberIds: [] as string[],
      editCount: await editCountOf(pool, tenantId, kind, requestId),
      updatedAt: row.updated_at ? asIso(row.updated_at) : null,
    };
    const deny = (reasonCode: string, reason: string): HrmPostApprovalCapability => ({
      ...base,
      editableFields: [],
      canEdit: false,
      reason,
      reasonCode,
    });
    const unsupported = postApprovalUnsupportedReason(kind);
    if (unsupported) return deny('UNSUPPORTED_KIND', unsupported);
    if (!(await historyReady(pool))) return deny('NOT_MIGRATED', 'Hệ thống chưa cập nhật cấu trúc dữ liệu cho tính năng này.');
    if (row.status !== 'APPROVED') return deny('NOT_APPROVED', 'Chỉ sửa được đơn đã duyệt.');
    const link = await latestLink(pool, tenantId, kind, requestId);
    if (link && link.sync_status !== 'APPLIED') return deny('PROCEDURE_NOT_SETTLED', 'Quy trình của đơn chưa đồng bộ xong.');
    const authority = await this.authority(context, pool, kind, row, link);
    if (!authority.allowed) return deny(authority.code, authority.message);
    const range = requestDateRange(kind, row);
    if (range) {
      const months = await lockedMonthsInRange(pool, tenantId, range.from, range.to);
      if (months.length) return deny('PERIOD_LOCKED', lockedMonthsMessage(months));
    }
    if (row.group_id) {
      const members = await pool.query(
        `SELECT id::text AS id FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} WHERE tenant_id=$1 AND group_id=$2 AND status='APPROVED' ORDER BY created_at, id`,
        [tenantId, row.group_id],
      );
      base.groupMemberIds = members.rows.map((m) => m.id as string);
    }
    return { ...base, canEdit: true, reason: null, reasonCode: null };
  }

  /** Lịch sử điều chỉnh; ai xem được đơn thì xem được lịch sử (chủ đơn, người duyệt, nhân sự). */
  async history(req: Request, kindInput: unknown, idInput: unknown): Promise<HrmPostApprovalHistory> {
    const requestId = requireUuid(idInput, 'Đơn');
    const kind = normalizeRequestKind(kindInput);
    const context = await this.ctx.getContext(req, 'hrm.self.read');
    const { pool, tenantId, principal } = context;
    const owner = await loadRequestOwner(pool, tenantId, kind, requestId);
    const access = await resolveThreadAccess(
      pool,
      tenantId,
      { userId: principal.userId, permissions: principal.permissions },
      kind,
      requestId,
      owner,
      async () => {
        try {
          await this.approvals.assertCanDecide({ pool, tenantId, principal }, requestId, kind, 'reverse');
          return true;
        } catch {
          return false;
        }
      },
    );
    assertCanWrite(access);
    return { requestKind: kind, requestId, edits: await listPostApprovalEdits(context.pool, context.tenantId, kind, requestId) };
  }

  /** Chạy thử: toàn bộ kiểm tra và tính lại như khi lưu rồi huỷ giao dịch; trả thay đổi và hậu quả dự kiến. */
  async preview(req: Request, kindInput: unknown, idInput: unknown, body: unknown): Promise<HrmPostApprovalEditPreview> {
    const kind = this.kindOf(kindInput);
    const requestId = requireUuid(idInput, 'Đơn');
    try {
      await this.run(req, kind, requestId, parseEditPayload(kind, body), true);
    } catch (error) {
      if (error instanceof PreviewDone) return { requestKind: kind, requestId, items: error.items };
      throw error;
    }
    throw new Error('Chạy thử không hoàn tất');
  }

  async edit(req: Request, kindInput: unknown, idInput: unknown, body: unknown): Promise<HrmPostApprovalEditResult> {
    const kind = this.kindOf(kindInput);
    const requestId = requireUuid(idInput, 'Đơn');
    const parsed = parseEditPayload(kind, body);
    return (await this.run(req, kind, requestId, parsed, false)) as HrmPostApprovalEditResult;
  }

  private async run(
    req: Request,
    kind: HrmRequestKind,
    requestId: string,
    parsed: ParsedEdit,
    dryRun: boolean,
  ): Promise<HrmPostApprovalEditResult | never> {
    const context = await this.ctx.getContext(req, 'hrm.read');
    const { pool, tenantId, principal } = context;
    if (!(await historyReady(pool)))
      throw new ConflictException({ code: 'HRM_POST_APPROVAL_NOT_MIGRATED', message: 'Hệ thống chưa cập nhật cấu trúc dữ liệu cho tính năng sửa đơn sau duyệt.' });
    return hrmTransaction(pool, async (db) => {
      const row = await this.loadRow(db, tenantId, kind, requestId, true);
      // Gọi lại cùng khoá: trả kết quả lần đã ghi.
      if (parsed.idempotencyKey && !dryRun) {
        const prior = (
          await db.query(
            `SELECT batch_id FROM hrm_schema.request_post_approval_edits WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND idempotency_key=$4`,
            [tenantId, kind, requestId, parsed.idempotencyKey],
          )
        ).rows[0];
        if (prior) return this.replayResult(db, tenantId, kind, requestId, String(prior.batch_id));
      }
      if (row.status !== 'APPROVED')
        throw new ConflictException({ code: 'HRM_REQUEST_NOT_APPROVED', message: 'Chỉ sửa được đơn đã duyệt; đơn đang chờ hoặc đã kết thúc dùng thao tác khác.' });
      assertLifecycleVersion(row as { updated_at: unknown }, parsed.expectedUpdatedAt);
      const link = await latestLink(db, tenantId, kind, requestId);
      if (link && link.sync_status !== 'APPLIED')
        throw new ConflictException('Quy trình của đơn chưa đồng bộ xong; cần đối soát trước khi sửa.');
      const authority = await this.authority({ tenantId, principal }, db, kind, row, link);
      if (!authority.allowed)
        throw new ForbiddenException({ code: `HRM_EDIT_${authority.code}`, message: authority.message });
      const basis = authority.basis;
      const actorName = await displayName(db, tenantId, principal.userId, principal.displayName ?? 'Người có thẩm quyền');
      const batchId = randomUUID();
      const targets: { row: Row; changes: Record<string, unknown>; key: string | null }[] = [{ row, changes: parsed.changes, key: parsed.idempotencyKey }];
      for (const member of parsed.members) {
        if (!row.group_id) throw new BadRequestException('Đơn này không thuộc nhóm nhiều khoản.');
        const memberRow = await this.loadRow(db, tenantId, kind, member.id, true);
        if (memberRow.group_id !== row.group_id)
          throw new BadRequestException('Khoản được sửa cùng phải thuộc cùng nhóm với đơn.');
        if (memberRow.status !== 'APPROVED')
          throw new ConflictException({ code: 'HRM_REQUEST_NOT_APPROVED', message: 'Khoản cùng nhóm chưa được duyệt nên không sửa được.' });
        assertLifecycleVersion(memberRow as { updated_at: unknown }, member.expectedUpdatedAt);
        targets.push({ row: memberRow, changes: member.changes, key: null });
      }
      const records: HrmPostApprovalEditRecord[] = [];
      const versions: Record<string, string> = {};
      for (const target of targets) {
        const record = await this.editOne(db, {
          tenantId,
          actorId: principal.userId,
          actorName,
          basis,
          kind,
          row: target.row,
          body: target.changes,
          reason: parsed.reason,
          batchId,
          idempotencyKey: target.key,
          procedureLinked: Boolean(link),
        });
        records.push(record.record);
        versions[record.record.requestId] = record.updatedAt;
      }
      await this.notify(db, { tenantId, kind, actorUserId: principal.userId, actorName, records, primary: row, reason: parsed.reason });
      if (dryRun)
        throw new PreviewDone(
          records.map((r) => ({ requestId: r.requestId, changes: r.changes, consequences: r.consequences })),
        );
      return { requestKind: kind, requestId, edits: records, versions, replayed: false };
    });
  }

  private async replayResult(db: Db, tenantId: string, kind: HrmRequestKind, requestId: string, batchId: string): Promise<HrmPostApprovalEditResult> {
    const rows = (
      await db.query(
        `SELECT * FROM hrm_schema.request_post_approval_edits WHERE tenant_id=$1 AND batch_id=$2 ORDER BY (request_id=$3) DESC, edit_no`,
        [tenantId, batchId, requestId],
      )
    ).rows;
    const versions: Record<string, string> = {};
    for (const r of rows) {
      const row = await this.loadRow(db, tenantId, kind, String(r.request_id));
      versions[String(r.request_id)] = asIso(row.updated_at);
    }
    return { requestKind: kind, requestId, edits: rows.map(mapEditRecord), versions, replayed: true };
  }

  private async editOne(
    db: PoolClient,
    p: {
      tenantId: string;
      actorId: string;
      actorName: string;
      basis: EditBasis;
      kind: HrmRequestKind;
      row: Row;
      body: Record<string, unknown>;
      reason: string;
      batchId: string;
      idempotencyKey: string | null;
      procedureLinked: boolean;
    },
  ): Promise<{ record: HrmPostApprovalEditRecord; updatedAt: string }> {
    const { tenantId, kind, row } = p;
    const body = fillTimePair(kind, row, p.body);
    await assertEditablePeriods(db, tenantId, kind, row, body);
    const editNo =
      Number(
        (
          await db.query(
            `SELECT COALESCE(max(edit_no),0)::int AS n FROM hrm_schema.request_post_approval_edits WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3`,
            [tenantId, kind, row.id],
          )
        ).rows[0]?.n ?? 0,
      ) + 1;
    const names = await namesOf(db, tenantId, kind, row);
    const before = describeFor(kind, row, names);
    const step: Step = {
      db,
      tenantId,
      actorId: p.actorId,
      kind,
      row,
      body,
      reason: p.reason,
      editNo,
      procedureLinked: p.procedureLinked,
    };
    let run: EditRun;
    switch (kind) {
      case 'leave':
        run = await editLeave(step);
        break;
      case 'ot':
        run = await editOt(step);
        break;
      case 'business_trip':
        run = await editTrip(step);
        break;
      case 'correction':
        run = await editCorrection(step);
        break;
      case 'shift_change':
        run = await editShiftChange(step);
        break;
      case 'advance':
        run = await editAdvance(step);
        break;
      default:
        throw new BadRequestException('Loại đơn này chưa sửa sau duyệt được.');
    }
    if (!run.changes.length) throw new BadRequestException('Chưa có thay đổi nào so với đơn hiện tại.');
    await assertQuotaAfterMove(db, tenantId, kind, row, run.row);
    await assertEditablePeriods(db, tenantId, kind, run.row, {});
    // Đơn vẫn là đã duyệt; chỉ đổi phiên bản để người khác đang mở bản cũ phải tải lại.
    const bumped = (
      await db.query(
        `UPDATE hrm_schema.${HRM_REQUEST_TABLES[kind]} SET updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond')
          WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenantId, row.id],
      )
    ).rows[0] as Row;
    const after = describeFor(kind, bumped, await namesOf(db, tenantId, kind, bumped));
    const consequences = [...run.consequences];
    if (p.procedureLinked)
      consequences.push({
        code: 'PROCEDURE_SNAPSHOT',
        label: 'Hồ sơ quy trình',
        detail: 'Đơn chạy qua quy trình: hồ sơ quy trình giữ nguyên bản đã duyệt, không có bước duyệt mới; nội dung điều chỉnh nằm ở lịch sử điều chỉnh của đơn.',
      });
    const snapshot = (items: ReturnType<typeof describeFor>) => Object.fromEntries(items.map((i) => [i.label, i.value]));
    const inserted = (
      await db.query(
        `INSERT INTO hrm_schema.request_post_approval_edits
           (tenant_id,request_kind,request_id,group_id,batch_id,edit_no,employee_id,actor_id,actor_name,actor_basis,reason,changes,consequences,before_snapshot,after_snapshot,idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16) RETURNING *`,
        [
          tenantId,
          kind,
          row.id,
          row.group_id ?? null,
          p.batchId,
          editNo,
          row.employee_id,
          p.actorId,
          p.actorName,
          p.basis,
          p.reason,
          JSON.stringify(run.changes),
          JSON.stringify(consequences),
          JSON.stringify(snapshot(before)),
          JSON.stringify(snapshot(after)),
          p.idempotencyKey,
        ],
      )
    ).rows[0] as Row;
    await lifecycleAudit(db, tenantId, p.actorId, 'REQUEST_EDITED_AFTER_APPROVAL', String(row.id), {
      kind,
      editNo,
      editId: inserted.id,
      reason: p.reason,
      basis: p.basis,
      changes: run.changes,
      consequences: consequences.map((c) => ({ code: c.code, detail: c.detail })),
    });
    await insertDecisionComment(db, {
      tenantId,
      kind,
      requestId: String(row.id),
      actorId: p.actorId,
      actorName: p.actorName,
      decision: 'REVISE',
      body: `Đã chỉnh sửa sau khi duyệt (lần ${editNo}). Lý do: ${p.reason}\n${run.changes.map((c) => `- ${c.label}: ${c.before} → ${c.after}`).join('\n')}`,
    });
    return { record: mapEditRecord(inserted), updatedAt: asIso(bumped.updated_at) };
  }

  /** Báo chủ đơn (và người nộp hộ) và các người duyệt khác của đơn; mỗi lần sửa nhóm chỉ một thông báo. */
  private async notify(
    db: PoolClient,
    p: {
      tenantId: string;
      kind: HrmRequestKind;
      actorUserId: string;
      actorName: string;
      records: HrmPostApprovalEditRecord[];
      primary: Row;
      reason: string;
    },
  ) {
    const head = p.records[0];
    const parties = await requestParties(db, p.tenantId, p.kind, head.requestId);
    const employeeName =
      (
        (await db.query(`SELECT full_name FROM core_schema.employees WHERE tenant_id=$1 AND id=$2`, [p.tenantId, p.primary.employee_id])).rows[0] as
          | { full_name?: string }
          | undefined
      )?.full_name ?? 'nhân viên';
    const label = requestKindLabel(p.kind);
    const summary = summarizeChanges(head.changes);
    const more = p.records.length > 1 ? ` (kèm ${p.records.length - 1} khoản khác trong nhóm)` : '';
    const requesters = notificationRecipients(p.actorUserId, [[parties.user_id, parties.submitted_by]]);
    const audience = await approvalAudienceOf(db, p.tenantId, p.kind, head.requestId, String(p.primary.employee_id));
    const recorded = await approverUserIdsOfRecord(db, p.tenantId, p.kind, p.primary);
    const approvers = notificationRecipients(p.actorUserId, [audience.assigned, recorded]).filter((id) => !requesters.includes(id));
    const emit = async (recipients: string[], summaryText: string, deepLink: string) => {
      if (!recipients.length) return;
      await insertEvent(
        db,
        createIntegrationEvent({
          id: randomUUID(),
          type: HRM_REQUEST_EDITED_AFTER_APPROVAL,
          version: 1,
          tenantId: p.tenantId,
          source: 'hrm',
          correlationId: head.requestId,
          payload: {
            requestId: head.requestId,
            requestKind: p.kind,
            editId: head.id,
            editNo: head.editNo,
            batchId: head.batchId,
            actorUserId: p.actorUserId,
            recipientUserIds: recipients,
            summary: summaryText,
            deepLink,
          },
        }),
      );
    };
    const id = encodeURIComponent(head.requestId);
    await emit(
      requesters,
      `${p.actorName} đã chỉnh sửa đơn ${label} của bạn sau khi duyệt${summary ? `: ${summary}` : ''}${more}.`,
      `/modules/hrm/requests?request=${id}`,
    );
    await emit(
      approvers,
      `${p.actorName} đã chỉnh sửa đơn ${label} của ${employeeName} sau khi đã duyệt${summary ? `: ${summary}` : ''}${more}. Đơn giữ trạng thái đã duyệt.`,
      `/modules/hrm/approvals?request=${id}`,
    );
  }
}

