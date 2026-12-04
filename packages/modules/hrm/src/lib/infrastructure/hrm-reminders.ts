import { createHash } from 'node:crypto';
import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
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

const REMINDED_KINDS: readonly HrmRequestKind[] = ['leave', 'ot', 'business_trip', 'correction', 'custom'];
/** Có đơn gửi từ chừng này ngày trước thì mới nhắc. */
const WAIT_DAYS = 2;
const RUN_INTERVAL_MS = 30 * 60_000;
const lastRun = new Map<string, number>();

/**
 * Việc nhắc buổi sáng của HRM: từ 08:00 đến trước 12:00 giờ Việt Nam, trừ Chủ nhật và ngày nghỉ, lễ. Mỗi người chỉ nhận một tin
 * một ngày (`dailyEventId`), nên quét lại mỗi 30 phút chỉ để bù lần bị lỗi.
 */
export async function runHrmReminders(pool: Pool, tenantId: string, now = new Date()): Promise<void> {
  const today = vietnamToday(now);
  const hour = (now.getUTCHours() + 7) % 24;
  if (hour < 8 || hour >= 12 || now.getTime() - (lastRun.get(tenantId) ?? 0) < RUN_INTERVAL_MS) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  lastRun.set(tenantId, now.getTime());
  if (new Date(`${today}T00:00:00Z`).getUTCDay() === 0) return;
  if (['OFF', 'HOLIDAY'].includes((await dayKindOf(pool, tenantId, today)) ?? '')) return;
  await remindApprovers(pool, tenantId, now);
}

export interface WaitingRequest {
  readonly id: string;
  readonly kind: HrmRequestKind;
  /** Ngày đơn bắt đầu chờ, giờ Việt Nam: ngày gửi, hoặc ngày hủy phê duyệt gần nhất. */
  readonly sentOn: string;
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
                WHERE v.tenant_id = r.tenant_id AND v.request_kind = $3 AND v.request_id = r.id) AS reopened_at
         FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r
        WHERE r.tenant_id = $1 AND r.id = ANY($2::uuid[])
          AND COALESCE(to_jsonb(r)->>'group_id', r.id::text) = r.id::text
          AND (to_jsonb(r)->>'current_step_name' IS NULL OR EXISTS (
            SELECT 1 FROM hrm_schema.procedure_links pl
             WHERE pl.tenant_id = r.tenant_id AND pl.request_kind = $3 AND pl.request_id = r.id))`,
      [tenantId, candidates.map((row) => row.id), kind],
    );
    const details = new Map(
      kept.rows.map((row: { id: string; decided: string[]; creator: string | null; reopened_at: Date | null }) => [row.id, row]),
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
        queue.push({ id: row.id, kind, sentOn, ...(needsPermission ? { needsPermission } : {}) });
        queues.set(userId, queue);
      }
    }
  }
  return queues;
}

/** Nhắc mỗi người duyệt một tin trong ngày; chỉ có số đếm, không có tên người gửi hay nội dung đơn. Chạy lại không gửi trùng. */
export async function remindApprovers(pool: Pool, tenantId: string, now: Date): Promise<void> {
  const today = vietnamToday(now);
  for (const [userId, waiting] of await waitingByApprover(pool, tenantId, now)) {
    const assigned = waiting.filter((r) => !r.needsPermission);
    const requests = assigned.length ? assigned : waiting;
    const approve = HRM_APPROVAL_PERMISSIONS[requests[0].kind];
    const waited = Math.max(...requests.map((r) => (Date.parse(today) - Date.parse(r.sentOn)) / 86_400_000));
    if (waited < WAIT_DAYS) continue;
    const counts = REMINDED_KINDS.map((kind) => ({ kind, count: requests.filter((r) => r.kind === kind).length }))
      .filter((c) => c.count > 0)
      .sort((a, b) => b.count - a.count)
      .map((c) => `${c.count} ${requestKindLabel(c.kind)}`);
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
        summary: `Bạn còn ${requests.length} đơn chờ duyệt: ${counts.join(', ')}. Đơn cũ nhất gửi từ ${waited} ngày trước.`,
        actorUserId: null,
      },
    });
    await pool.query(
      `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
       VALUES ($1, 'hrm-reminder', $2, $3, $4, $5::jsonb, $6) ON CONFLICT (id) DO NOTHING`,
      [event.id, event.correlationId, event.type, event.version, JSON.stringify(event), event.occurredAt],
    );
  }
}

/** Mã cố định theo người, loại nhắc và ngày: nhiều worker hay chạy lại trong ngày vẫn chỉ có một sự kiện. */
function dailyEventId(...parts: string[]): string {
  return createHash('md5').update(parts.join(':')).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}
