import { randomUUID } from 'node:crypto';
import type { ConnectCallLogItem, ConnectCallLogOutcome } from '@enterprise-platform/contracts-connect';
import { CONNECT_SOURCE } from '@enterprise-platform/contracts-connect';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { ConnectCallEndedPayload } from '@enterprise-platform/contracts-realtime';

/**
 * LỊCH SỬ GỌI vào hồ sơ khách (mẫu màn 13: "Lịch sử gọi được lưu vào hồ sơ khách hàng ERP"): worker ghi MỘT dòng `connect_schema.call_logs` cho mỗi cuộc gọi Connect
 * đã kết thúc, cùng giao dịch với thẻ cuộc gọi (idempotent theo `call_id`), và (khi công ty bật) yêu cầu CRM ghi một hoạt động "Gọi điện" lên dòng thời gian của
 * khách hàng CRM gắn với tài khoản khách (`customer_accounts.crm_customer_id`). Không có Nest ở đây: worker nạp được mà không kéo theo api.
 */

export interface CallLogDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

/**
 * Sự kiện yêu cầu CRM ghi hoạt động (gọi/họp) lên dòng thời gian khách hàng CRM. CRM tiêu thụ ở `packages/modules/crm/.../crm-connect-activities.ts` (bản sao hằng số
 * ở đó phải trùng). Idempotent: CRM dùng inbox theo id sự kiện; `sourceId` để đối chiếu.
 */
export const CONNECT_CRM_ACTIVITY_EVENT = 'connect.crm.activity_requested';

export interface ConnectCrmActivityPayload {
  /** `call` → hoạt động CALL ("Gọi điện"); `meeting` → MEETING ("Gặp mặt"). */
  readonly kind: 'call' | 'meeting';
  /** callId (cuộc gọi) hoặc `<meetingId>:<callId>` (phiên họp). */
  readonly sourceId: string;
  /** Khách hàng CRM (crm_schema.customers.id) gắn với các tài khoản khách của cuộc. */
  readonly crmCustomerIds: readonly string[];
  /** Nhân viên phụ trách hoạt động (đã gọi/đã nghe, hoặc người phụ trách hội thoại). */
  readonly assigneeUserId: string;
  readonly subject: string;
  readonly description: string;
  /** Lúc kết thúc (ISO). */
  readonly occurredAt: string;
  readonly conversationId: string;
}

/** Kết quả của cuộc gọi theo góc nhìn lịch sử. */
export function callLogOutcome(call: Pick<ConnectCallEndedPayload, 'answeredAt' | 'endReason' | 'callerType'>): ConnectCallLogOutcome {
  if (call.endReason === 'join_timeout') return 'failed';
  if (call.answeredAt) return 'answered';
  if (call.endReason === 'busy') return 'busy';
  if (call.endReason === 'declined') return 'declined';
  if (call.endReason === 'cancelled') return call.callerType === 'customer' ? 'cancelled' : 'missed';
  return 'missed';
}

function two(n: number): string {
  return String(n).padStart(2, '0');
}

/** "05:12" / "1:02:03". */
export function callLogDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

/** Tiêu đề hoạt động CRM của một cuộc gọi: "Gọi video SVN Connect · 05:12" / "Cuộc gọi thoại nhỡ từ khách (SVN Connect)". */
export function callActivitySubject(call: Pick<ConnectCallEndedPayload, 'media' | 'callerType' | 'group'>, outcome: ConnectCallLogOutcome, durationSeconds: number): string {
  const kind = `${call.group ? 'Gọi nhóm' : 'Gọi'} ${call.media === 'video' ? 'video' : 'thoại'}`;
  if (outcome === 'answered') return `${kind} SVN Connect (${call.callerType === 'customer' ? 'khách gọi đến' : 'gọi đi'}) · ${callLogDuration(durationSeconds)}`;
  if (outcome === 'failed') return `${kind} SVN Connect · không kết nối được`;
  return call.callerType === 'customer' ? `${kind} SVN Connect · khách gọi nhỡ` : `${kind} SVN Connect · khách không nghe máy`;
}

/** Tên một người trong cuộc theo payload (khách: tên khách; nhân viên: tên nhân viên đã gọi/đã nghe). */
function nameOf(call: ConnectCallEndedPayload, type: 'staff' | 'customer', id: string): string {
  const named = call.names?.[id] ?? call.names?.[id.toLowerCase()];
  if (named) return named;
  if (type === 'customer') return id === call.customerId ? call.customerName : 'Khách';
  return id === call.staffId ? (call.staffName ?? 'Nhân viên') : 'Nhân viên';
}

/**
 * Ghi dòng lịch sử (cùng giao dịch với thẻ cuộc gọi). Bảng chưa có (chưa chạy migration 0078) thì bỏ qua. Trả `true` khi vừa ghi (lần đầu của callId).
 * Khi công ty bật `crm_activity_enabled` và có khách gắn CRM: ghi outbox {@link CONNECT_CRM_ACTIVITY_EVENT} trong CÙNG giao dịch.
 */
export async function recordConnectCallLog(
  db: CallLogDb,
  tenantId: string,
  call: ConnectCallEndedPayload,
  input: { readonly messageId: string | null; readonly durationSeconds: number; readonly assignedUserId: string | null },
): Promise<boolean> {
  const ready = (await db.query<{ ready: boolean }>(`SELECT to_regclass('connect_schema.call_logs') IS NOT NULL AS ready`)).rows[0]?.ready === true;
  if (!ready) return false;
  const outcome = callLogOutcome(call);
  const customerIds = [...new Set([call.customerId, ...(call.customerIds ?? []), ...call.participants.filter((p) => p.type === 'customer').map((p) => p.id)].map((id) => id.toLowerCase()))];
  // Nhân viên đã gọi hoặc đã nghe: người gọi là nhân viên, và nhân viên có trong thẻ mà không phải chỉ "nhỡ".
  const staffIds = [
    ...new Set(
      call.participants
        .filter((p) => p.type === 'staff' && (p.id === call.initiatorId || p.status === 'left' || p.status === 'joined'))
        .map((p) => p.id.toLowerCase())
        .concat(call.staffId ? [call.staffId.toLowerCase()] : []),
    ),
  ];
  const participants = call.participants.map((p) => ({ type: p.type, id: p.id, name: nameOf(call, p.type, p.id), status: p.status }));
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.call_logs (call_id, conversation_id, direction, media, is_group, outcome, initiator_type, initiator_id, customer_ids, staff_ids, participants,
                                           started_at, answered_at, ended_at, duration_seconds, end_reason, message_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10::uuid[], $11::jsonb, $12, $13, $14, $15, $16, $17)
     ON CONFLICT (call_id) DO NOTHING RETURNING id`,
    [
      call.callId, call.conversationId, call.callerType === 'customer' ? 'inbound' : 'outbound', call.media, call.group === true, outcome, call.callerType, call.initiatorId,
      customerIds, staffIds, JSON.stringify(participants), call.startedAt, call.answeredAt ?? null, call.endedAt, Math.max(0, Math.round(input.durationSeconds)),
      call.endReason, input.messageId,
    ],
  );
  if (!inserted.rows[0]) return false;
  await requestCrmCallActivity(db, tenantId, call, { outcome, durationSeconds: input.durationSeconds, customerIds, staffIds, assignedUserId: input.assignedUserId, participants });
  return true;
}

async function requestCrmCallActivity(
  db: CallLogDb,
  tenantId: string,
  call: ConnectCallEndedPayload,
  input: { outcome: ConnectCallLogOutcome; durationSeconds: number; customerIds: string[]; staffIds: string[]; assignedUserId: string | null; participants: { type: string; name: string; status: string }[] },
): Promise<void> {
  const enabled = (await db.query<{ on: boolean }>(`SELECT crm_activity_enabled AS on FROM connect_schema.call_settings WHERE id = 1`).catch(() => ({ rows: [] as { on: boolean }[] }))).rows[0]?.on ?? true;
  if (!enabled) return;
  const crm = (
    await db.query<{ crm_customer_id: string }>(
      `SELECT DISTINCT crm_customer_id::text AS crm_customer_id FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[]) AND crm_customer_id IS NOT NULL`,
      [input.customerIds],
    ).catch(() => ({ rows: [] as { crm_customer_id: string }[] }))
  ).rows.map((r) => r.crm_customer_id);
  if (crm.length === 0) return;
  const assignee = input.staffIds[0] ?? call.missedStaffIds[0] ?? input.assignedUserId;
  if (!assignee) return;
  const people = input.participants.map((p) => `${p.name}${p.type === 'customer' ? ' (khách)' : ''}`).join(', ');
  const payload: ConnectCrmActivityPayload = {
    kind: 'call',
    sourceId: call.callId,
    crmCustomerIds: crm.slice(0, 20),
    assigneeUserId: assignee,
    subject: callActivitySubject(call, input.outcome, input.durationSeconds).slice(0, 300),
    description: [`Bắt đầu: ${call.startedAt}`, `Kết thúc: ${call.endedAt}`, people ? `Người trong cuộc: ${people}` : '', `Mã cuộc gọi: ${call.callId}`].filter(Boolean).join('\n').slice(0, 4000),
    occurredAt: call.endedAt,
    conversationId: call.conversationId,
  };
  await writeCrmActivity(db, tenantId, payload);
}

/** Ghi outbox yêu cầu CRM ghi hoạt động (cùng giao dịch của người gọi). */
export async function writeCrmActivity(db: CallLogDb, tenantId: string, payload: ConnectCrmActivityPayload): Promise<void> {
  const event = createIntegrationEvent({ id: randomUUID(), type: CONNECT_CRM_ACTIVITY_EVENT, tenantId, source: CONNECT_SOURCE, correlationId: payload.conversationId, payload });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'connect-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, payload.conversationId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

/** Dòng `call_logs` → DTO cho nhân viên. */
export interface CallLogRow {
  readonly id: string;
  readonly call_id: string;
  readonly conversation_id: string;
  readonly conversation_title: string | null;
  readonly direction: 'inbound' | 'outbound';
  readonly media: 'audio' | 'video';
  readonly is_group: boolean;
  readonly outcome: ConnectCallLogOutcome;
  readonly initiator_type: 'staff' | 'customer';
  readonly initiator_id: string;
  readonly participants: { type: 'staff' | 'customer'; id: string; name: string; status: string }[];
  readonly staff_ids: string[];
  readonly started_at: Date;
  readonly answered_at: Date | null;
  readonly ended_at: Date;
  readonly duration_seconds: number;
}

export function callLogItem(row: CallLogRow): ConnectCallLogItem {
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const people = Array.isArray(row.participants) ? row.participants : [];
  const staffIds = new Set((row.staff_ids ?? []).map((id) => id.toLowerCase()));
  const initiator = people.find((p) => p.id === row.initiator_id);
  return {
    id: row.id,
    callId: row.call_id,
    conversationId: row.conversation_id,
    conversationTitle: row.conversation_title,
    direction: row.direction,
    media: row.media,
    group: row.is_group,
    outcome: row.outcome,
    startedAt: iso(row.started_at)!,
    answeredAt: iso(row.answered_at),
    endedAt: iso(row.ended_at)!,
    durationSeconds: row.duration_seconds,
    initiator: { type: row.initiator_type, id: row.initiator_id, name: initiator?.name ?? (row.initiator_type === 'customer' ? 'Khách' : 'Nhân viên') },
    staff: people.filter((p) => p.type === 'staff' && staffIds.has(p.id.toLowerCase())).map((p) => ({ id: p.id, name: p.name })),
    customers: people.filter((p) => p.type === 'customer').map((p) => ({ id: p.id, name: p.name })),
  };
}
