import { createHash } from 'node:crypto';
import type { HrmBoardEmployee, HrmDayRequest, HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import { createIntegrationEvent, type IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { Pool } from 'pg';
import { HRM_APPROVAL_PERMISSIONS } from './hrm-approval-notification.js';
import {
  directBindingOf,
  loadBindingRows,
  loadDirectCandidates,
  PROXY_CREATOR_BLOCKED_KINDS,
  type Queryable,
} from './hrm-approval-policy.js';
import {
  fallbackHolderUserIds,
  loadOrgFacts,
  managerUserIdsOf,
  positionHolderUserIds,
  superiorUserIdsOf,
  vietnamToday,
} from './hrm-chief-fallback.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import { requestKindLabel } from './hrm-request-comment.js';
import { fallbackMayAct, loadRequestTimeRule } from './hrm-request-time-rules.js';
import { dayKindOf } from './hrm-time.js';
import { addDays, loadBoard } from './hrm-timesheet-board.js';
import { ABNORMAL_LABELS, employedEmployeeIds, findMonthPeriods, monthInfoOf, parseMonth } from './hrm-timesheet-month.js';

const REMINDED_KINDS: readonly HrmRequestKind[] = ['leave', 'ot', 'business_trip', 'correction', 'absence', 'custom'];
/** Có đơn gửi từ chừng này ngày trước thì mới nhắc. */
const WAIT_DAYS = 2;
const RUN_INTERVAL_MS = 30 * 60_000;
const lastRun = new Map<string, number>();
/** Tháng (YYYY-MM) đã xong phần nhắc sửa công của từng công ty trong tiến trình này: không nạp lại bảng công mỗi lần quét. */
const fixesChecked = new Map<string, string>();
/** Số nhân viên nạp bảng công mỗi lượt, như màn Bảng công. */
const BOARD_CHUNK = 100;
/** Số ngày ghi ra trong tin nhắc sửa công; còn lại chỉ đếm. */
const LISTED_DAYS = 5;

/**
 * Việc nhắc buổi sáng của HRM: từ 08:00 đến trước 12:00 giờ Việt Nam, trừ Chủ nhật và ngày nghỉ, lễ. Mỗi người chỉ nhận một tin
 * một ngày (`dailyEventId`), nên quét lại mỗi 30 phút chỉ để bù lần bị lỗi. Nhắc sửa công tháng trước chỉ chạy ngày làm việc
 * đầu tiên của tháng.
 */
export async function runHrmReminders(pool: Pool, tenantId: string, now = new Date()): Promise<void> {
  const today = vietnamToday(now);
  const hour = (now.getUTCHours() + 7) % 24;
  if (hour < 8 || hour >= 12 || now.getTime() - (lastRun.get(tenantId) ?? 0) < RUN_INTERVAL_MS) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  lastRun.set(tenantId, now.getTime());
  if (new Date(`${today}T00:00:00Z`).getUTCDay() === 0) return;
  if (['OFF', 'HOLIDAY'].includes((await dayKindOf(pool, tenantId, today)) ?? '')) return;
  // Nhắc người duyệt lỗi không được chặn nhắc sửa công (chỉ có một buổi sáng): lỗi vẫn ném lên sau khi nhắc sửa công chạy xong.
  try {
    await remindApprovers(pool, tenantId, now);
  } finally {
    await remindFixesOnFirstWorkday(pool, tenantId, now);
  }
}

/** Nhắc sửa công tháng trước nếu hôm nay là ngày làm việc đầu tiên của tháng; mỗi tháng chỉ xét một lần. */
async function remindFixesOnFirstWorkday(pool: Pool, tenantId: string, now: Date): Promise<void> {
  const today = vietnamToday(now);
  // Hôm nay không phải ngày làm việc đầu tiên thì các ngày sau của tháng cũng không phải: đánh dấu luôn. Lỗi thì lần quét sau làm lại.
  const month = today.slice(0, 7);
  if (fixesChecked.get(tenantId) === month) return;
  const off = await pool.query(
    `SELECT to_char(work_date,'YYYY-MM-DD') AS date FROM hrm_schema.work_calendar
      WHERE tenant_id=$1 AND work_date>=$2::date AND work_date<$3::date AND day_kind IN ('OFF','HOLIDAY')`,
    [tenantId, `${month}-01`, today],
  );
  if (isFirstWorkday(today, new Set(off.rows.map((row: { date: string }) => row.date)))) await remindTimesheetFixes(pool, tenantId, now);
  fixesChecked.set(tenantId, month);
}

/** `today` là ngày làm việc đầu tiên của tháng: mọi ngày trước đó trong tháng là Chủ nhật hoặc ngày nghỉ, lễ (`offDates`). */
export function isFirstWorkday(today: string, offDates: ReadonlySet<string>): boolean {
  for (let day = `${today.slice(0, 7)}-01`; day < today; day = addDays(day, 1))
    if (new Date(`${day}T00:00:00Z`).getUTCDay() !== 0 && !offDates.has(day)) return false;
  return true;
}

/** Tháng trước của `today` khi chưa chốt đơn từ (còn sửa công, duyệt đơn được); đã chốt đơn từ hoặc chốt công thì null. */
async function openPreviousMonth(db: Queryable, tenantId: string, today: string) {
  const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() - 1);
  const range = parseMonth(first.toISOString().slice(0, 7));
  const month = monthInfoOf(range, await findMonthPeriods(db, tenantId, range));
  return month.state === 'OPEN' ? month : null;
}

/** Số tháng để đưa vào câu: "2026-11" → 11. */
const monthNumber = (month: string) => Number(month.slice(5));

export interface WaitingRequest {
  readonly id: string;
  readonly kind: HrmRequestKind;
  /** Ngày đơn bắt đầu chờ, giờ Việt Nam: ngày gửi, hoặc ngày hủy phê duyệt gần nhất. */
  readonly sentOn: string;
  /** Ngày của đơn (ngày bắt đầu, giờ Việt Nam): đơn thuộc tháng nào. null: đơn không có thời gian, không thuộc tháng nào. */
  readonly requestDate: string | null;
  /** Người này là cấp trên gián tiếp: chỉ duyệt được khi giữ quyền duyệt. */
  readonly needsPermission?: boolean;
}

/**
 * Đơn duyệt trực tiếp đang chờ, theo từng người được giao duyệt: chiều ngược của `directApproverScopes`. Không tính đơn của
 * người đã nghỉ việc, suất duyệt đã có người duyệt, và đơn cũ nhập từ 1Office: đơn loại này có tên bước duyệt mà không có
 * liên kết quy trình, còn đơn ERP duyệt trực tiếp luôn để trống tên bước. Người tạo hộ không được tự duyệt thì không nhắc;
 * họ là quản lý trực tiếp, không còn ai khác thì nhắc cấp trên.
 */
export async function waitingByApprover(db: Queryable, tenantId: string, now: Date): Promise<Map<string, WaitingRequest[]>> {
  const queues = new Map<string, WaitingRequest[]>();
  const facts = await loadOrgFacts(db, tenantId);
  const left = new Set(facts.employees.filter((e) => e.inactive).map((e) => e.employeeId));
  for (const kind of REMINDED_KINDS) {
    const candidates = await loadDirectCandidates(db, tenantId, kind);
    if (!candidates.length) continue;
    const bindings = await loadBindingRows(db, tenantId, kind);
    const timeRule = await loadRequestTimeRule(db, tenantId, kind);
    const kept = await db.query(
      `SELECT r.id::text AS id,
              ARRAY(SELECT d.slot FROM hrm_schema.direct_approval_decisions d
                     WHERE d.tenant_id = r.tenant_id AND d.request_kind = $3 AND d.request_id = r.id
                       AND d.request_version = COALESCE(to_jsonb(r)->>'updated_at', to_jsonb(r)->>'created_at', '')) AS decided,
              CASE WHEN to_jsonb(r)->>'created_on_behalf' = 'true' THEN to_jsonb(r)->>'submitted_by' END AS creator,
              (SELECT max(v.created_at) FROM hrm_schema.request_reversals v
                WHERE v.tenant_id = r.tenant_id AND v.request_kind = $3 AND v.request_id = r.id) AS reopened_at,
              -- Đơn không có ngày (loại đơn tuỳ chỉnh không có thời gian): không thuộc tháng nào, không chặn chốt công.
              COALESCE(to_jsonb(r)->>'from_date', to_jsonb(r)->>'work_date', to_jsonb(r)->>'request_date', to_jsonb(r)->>'from_at') IS NULL AS undated
         FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r
        WHERE r.tenant_id = $1 AND r.id = ANY($2::uuid[])
          AND COALESCE(to_jsonb(r)->>'group_id', r.id::text) = r.id::text
          AND (to_jsonb(r)->>'current_step_name' IS NULL OR EXISTS (
            SELECT 1 FROM hrm_schema.procedure_links pl
             WHERE pl.tenant_id = r.tenant_id AND pl.request_kind = $3 AND pl.request_id = r.id))`,
      [tenantId, candidates.map((row) => row.id), kind],
    );
    const details = new Map(
      kept.rows.map((row: { id: string; decided: string[]; creator: string | null; reopened_at: Date | null; undated: boolean }) => [
        row.id,
        row,
      ]),
    );
    for (const row of candidates) {
      const detail = details.get(row.id);
      const binding = directBindingOf(bindings, row.sub_type_code);
      if (!detail || !binding || !row.created_at || left.has(row.employee_id)) continue;
      const approvers = new Set([
        ...(detail.decided.includes('PRIMARY')
          ? []
          : binding.source === 'POSITION'
            ? positionHolderUserIds(facts, binding.approverPositionId, row.employee_id)
            : managerUserIdsOf(facts, row.employee_id, row.request_date ?? undefined)),
        ...(!detail.decided.includes('FALLBACK') && (binding.approvalMode === 'ALL' || fallbackMayAct(timeRule, row.created_at, now))
          ? fallbackHolderUserIds(facts, binding.fallbackPositionId, row.employee_id)
          : []),
      ]);
      const creator = PROXY_CREATOR_BLOCKED_KINDS.includes(kind) ? detail.creator : null;
      const others = (userIds: Iterable<string>) => [...userIds].filter((userId) => userId !== creator);
      let recipients = others(approvers);
      // Cấp trên chỉ duyệt thay được suất của quản lý trực tiếp.
      const needsPermission =
        approvers.size > 0 && !recipients.length && binding.source !== 'POSITION' && !detail.decided.includes('PRIMARY');
      if (needsPermission)
        recipients = others(superiorUserIdsOf(facts, row.employee_id, row.request_date ?? undefined));
      for (const userId of recipients) {
        const queue = queues.get(userId) ?? [];
        const sentOn = vietnamToday(detail.reopened_at ?? new Date(row.created_at));
        const requestDate = detail.undated ? null : (row.request_date ?? null);
        queue.push({ id: row.id, kind, sentOn, requestDate, ...(needsPermission ? { needsPermission } : {}) });
        queues.set(userId, queue);
      }
    }
  }
  return queues;
}

/**
 * Câu nhắc người duyệt, null khi chưa cần nhắc. Nhắc khi đơn cũ nhất chờ từ `WAIT_DAYS` ngày; tháng `closing` (YYYY-MM) chưa chốt
 * đơn từ thì đơn thuộc tháng đó được nhắc ngay và đếm riêng.
 */
export function approvalReminderSummary(requests: readonly WaitingRequest[], today: string, closing: string | null): string | null {
  const waited = Math.max(...requests.map((r) => (Date.parse(today) - Date.parse(r.sentOn)) / 86_400_000));
  const closingCount = closing ? requests.filter((r) => r.requestDate?.startsWith(`${closing}-`)).length : 0;
  if (waited < WAIT_DAYS && !closingCount) return null;
  const counts = REMINDED_KINDS.map((kind) => ({ kind, count: requests.filter((r) => r.kind === kind).length }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((c) => `${c.count} ${requestKindLabel(c.kind)}`);
  return [
    `Bạn còn ${requests.length} đơn chờ duyệt: ${counts.join(', ')}.`,
    ...(waited > 0 ? [`Đơn cũ nhất gửi từ ${waited} ngày trước.`] : []),
    ...(closing && closingCount ? [`${closingCount} đơn của tháng ${monthNumber(closing)} cần duyệt trước khi chốt công.`] : []),
  ].join(' ');
}

/**
 * Nhắc mỗi người duyệt một tin trong ngày; chỉ có số đếm, không có tên người gửi hay nội dung đơn. Chạy lại không gửi trùng.
 * Từ ngày 1 đến khi tháng trước chốt đơn từ, đơn của tháng trước được nhắc ngay, không chờ đủ `WAIT_DAYS`.
 */
export async function remindApprovers(pool: Pool, tenantId: string, now: Date): Promise<void> {
  const today = vietnamToday(now);
  const queues = await waitingByApprover(pool, tenantId, now);
  if (!queues.size) return;
  const closing = (await openPreviousMonth(pool, tenantId, today))?.month ?? null;
  for (const [userId, waiting] of queues) {
    const assigned = waiting.filter((r) => !r.needsPermission);
    const requests = assigned.length ? assigned : waiting;
    const approve = HRM_APPROVAL_PERMISSIONS[requests[0].kind];
    const summary = approvalReminderSummary(requests, today, closing);
    if (!summary) continue;
    const event = createIntegrationEvent({
      id: dailyEventId(tenantId, 'hrm.approval.reminder', userId, today),
      type: 'hrm.approval.reminder',
      tenantId,
      source: 'hrm',
      correlationId: userId,
      payload: {
        ...(assigned.length
          ? { recipientUserIds: [userId] }
          : { scopeUserIds: [userId], scopePermissions: [approve, `${approve}.all`, 'hrm.manage'] }),
        date: today,
        summary,
        actorUserId: null,
      },
    });
    await enqueue(pool, event);
  }
}

export interface DayToFix {
  readonly date: string;
  /** Lỗi của ngày, như cảnh báo lúc chốt công: "thiếu chấm ra", "thiếu chấm vào", "không có dữ liệu chấm". */
  readonly type: string;
}

/** Đơn chờ duyệt mà duyệt xong thì công của ngày đổi: giải trình, nghỉ, công tác, đổi ca, làm việc từ xa. */
const FIXING_REQUESTS: readonly HrmDayRequest['kind'][] = ['CORRECTION', 'LEAVE', 'TRIP', 'SHIFT_CHANGE'];
const fixesDay = (request: HrmDayRequest) =>
  request.status === 'PENDING' && (FIXING_REQUESTS.includes(request.kind) || request.remote === true);

/**
 * Ngày nhân viên cần tự sửa: thiếu chấm vào hoặc ra (kể cả ngày vẫn có một phần công), hoặc vắng không có dữ liệu chấm. Bỏ ngày
 * Nhân sự đã điều chỉnh công, ngày làm việc từ xa đã duyệt (bảng công ghi ON) và ngày đã có đơn chờ duyệt sửa được công. Ngày vắng
 * chỉ tính khi trong tháng người này có chấm công, để không nhắc người không chấm công trên ERP.
 */
export function daysToFix(employee: HrmBoardEmployee): DayToFix[] {
  const days = Object.values(employee.days).sort((a, b) => a.date.localeCompare(b.date));
  const checkedIn = days.some((day) => day.checkIn);
  return days.flatMap((day) => {
    if (day.adjusted || day.remote || day.requests?.some(fixesDay)) return [];
    const codes = day.status === 'ABNORMAL' ? day.anomalies : day.status === 'ABSENT' && checkedIn ? ['NO_ATTENDANCE'] : [];
    const type = ABNORMAL_LABELS.find(([code]) => codes.includes(code))?.[1];
    return type ? [{ date: day.date, type }] : [];
  });
}

/** Câu nhắc sửa công của tháng `month` (YYYY-MM). Không ghi hạn: ERP chưa lưu ngày chốt đơn từ. */
export function fixDueSummary(month: string, days: readonly DayToFix[]): string {
  const types = new Set(days.map((day) => day.type));
  const shown = days.slice(0, LISTED_DAYS).map((day) => `${day.date.slice(8)}/${day.date.slice(5, 7)}`);
  const rest = days.length - shown.length;
  const list = rest
    ? `${shown.join(', ')} và ${rest} ngày khác`
    : shown.length > 1
      ? `${shown.slice(0, -1).join(', ')} và ${shown[shown.length - 1]}`
      : shown[0];
  return `Tháng ${monthNumber(month)} còn ${days.length} ngày công của bạn ${types.size === 1 ? [...types][0] : 'cần sửa'}: ${list}.`;
}

/**
 * Nhắc nhân viên sửa công tháng trước khi tháng đó chưa chốt đơn từ: mỗi người một tin mỗi tháng, chạy lại không gửi trùng.
 * Nạp bảng công như màn Bảng công, từng lô `BOARD_CHUNK` người. Người đã nghỉ việc hoặc không có tài khoản thì không nhắc.
 */
export async function remindTimesheetFixes(pool: Pool, tenantId: string, now: Date): Promise<void> {
  const today = vietnamToday(now);
  const month = await openPreviousMonth(pool, tenantId, today);
  if (!month) return;
  const ids = await employedEmployeeIds(pool, tenantId, month);
  const due = new Map<string, DayToFix[]>();
  for (let i = 0; i < ids.length; i += BOARD_CHUNK) {
    const board = await loadBoard(pool, tenantId, {
      from: month.from,
      to: month.to,
      employeeIds: ids.slice(i, i + BOARD_CHUNK),
      today,
      periodId: month.periodId,
    });
    for (const employee of board.employees) {
      const days = daysToFix(employee);
      if (days.length) due.set(employee.employeeId, days);
    }
  }
  if (!due.size) return;
  const users = await pool.query(
    `SELECT e.id::text AS employee_id, e.user_id::text AS user_id
       FROM core_schema.employees e
       JOIN hrm_schema.employee_profiles p ON p.tenant_id = e.tenant_id AND p.employee_id = e.id
      WHERE e.tenant_id = $1 AND e.id = ANY($2::uuid[]) AND e.user_id IS NOT NULL
        AND (p.inactive_from IS NULL OR p.inactive_from > $3::date)`,
    [tenantId, [...due.keys()], today],
  );
  for (const { employee_id, user_id } of users.rows as { employee_id: string; user_id: string }[]) {
    const days = due.get(employee_id);
    if (!days) continue;
    await enqueue(
      pool,
      createIntegrationEvent({
        id: dailyEventId(tenantId, 'hrm.timesheet.fix-due', user_id, month.month),
        type: 'hrm.timesheet.fix-due',
        tenantId,
        source: 'hrm',
        correlationId: user_id,
        payload: {
          recipientUserIds: [user_id],
          month: month.month,
          title: `Công tháng ${monthNumber(month.month)} cần sửa`,
          summary: fixDueSummary(month.month, days),
          actorUserId: null,
        },
      }),
    );
  }
}

async function enqueue(pool: Pool, event: IntegrationEventEnvelope): Promise<void> {
  await pool.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'hrm-reminder', $2, $3, $4, $5::jsonb, $6) ON CONFLICT (id) DO NOTHING`,
    [event.id, event.correlationId, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
}

/** Mã cố định theo người, loại nhắc và ngày (hoặc tháng): nhiều worker hay chạy lại vẫn chỉ có một sự kiện. */
function dailyEventId(...parts: string[]): string {
  return createHash('md5').update(parts.join(':')).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}
