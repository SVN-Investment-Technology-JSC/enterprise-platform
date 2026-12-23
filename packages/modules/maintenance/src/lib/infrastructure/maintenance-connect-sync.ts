import { randomUUID } from 'node:crypto';
import {
  MAINTENANCE_INCIDENT_CHANGED,
  type MaintenanceIncidentChange,
  type MaintenanceIncidentChangedPayload,
} from '@enterprise-platform/contracts-integration';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

type Db = Pick<PoolClient | Pool, 'query'>;
type Row = QueryResultRow & Record<string, unknown>;

/**
 * DB của tenant đã có cột gắn chat (migration bảo trì 0013) chưa. Đã có thì nhớ mãi; chưa có thì hỏi lại sau một phút (migration chạy lúc deploy,
 * app mới có thể lên trước). Đọc danh mục nên không làm hỏng transaction đang chạy.
 */
const ready = new Map<string, { ok: boolean; at: number }>();

export async function connectColumnsReady(db: Db, tenantId: string): Promise<boolean> {
  const known = ready.get(tenantId);
  if (known && (known.ok || Date.now() - known.at < 60_000)) return known.ok;
  const result = await db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'maintenance_schema' AND table_name = 'occurrences' AND column_name = 'connect_conversation_id') AS ok`,
  );
  const ok = Boolean(result.rows[0]?.ok);
  ready.set(tenantId, { ok, at: Date.now() });
  return ok;
}

/** Chỉ để kiểm thử: quên trạng thái đã nhớ. */
export function resetConnectColumnsCache(): void {
  ready.clear();
}

const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : value ? new Date(String(value)).toISOString() : null);
const str = (value: unknown): string | null => (value === null || value === undefined || value === '' ? null : String(value));

/** Dựng payload từ một dòng phiếu (đọc trong cùng transaction với thay đổi). */
export function incidentChangedPayload(
  row: Row,
  change: MaintenanceIncidentChange,
  extra: { readonly actorName?: string | null; readonly summary?: string | null; readonly now?: Date } = {},
): MaintenanceIncidentChangedPayload {
  const decision = row['acceptance_decision'] === 'accepted' || row['acceptance_decision'] === 'rejected' ? (row['acceptance_decision'] as 'accepted' | 'rejected') : null;
  return {
    change,
    occurrenceId: String(row['id']),
    code: String(row['code'] ?? ''),
    title: String(row['title'] ?? 'Sự cố'),
    assetCode: String(row['asset_code'] ?? ''),
    priority: String(row['priority'] ?? 'Normal'),
    status: String(row['status'] ?? ''),
    assigneeId: str(row['assignee_id']),
    assigneeName: str(row['assignee_name']),
    slaResponseDueAt: iso(row['sla_response_due_at']),
    slaResolveDueAt: iso(row['sla_resolve_due_at']),
    checkedInAt: iso(row['checked_in_at']),
    checkInNote: str(row['check_in_note']),
    completedAt: iso(row['completed_at']),
    completionNote: str(row['completion_note']),
    acceptance: decision
      ? { decision, note: str(row['acceptance_note']), byName: str(row['acceptance_by_name']), at: iso(row['acceptance_at']) ?? new Date().toISOString() }
      : null,
    connectConversationId: String(row['connect_conversation_id']),
    connectMessageId: str(row['connect_message_id']),
    crmCustomerId: str(row['crm_customer_id']),
    actorName: extra.actorName ?? null,
    summary: extra.summary ?? null,
    changedAt: (extra.now ?? new Date()).toISOString(),
  };
}

/**
 * Phiếu GẮN CHAT khách (có `connect_conversation_id`) vừa đổi: ghi `maintenance.incident.changed` vào outbox CÙNG transaction để SVN Connect cập nhật
 * thẻ phiếu và báo vào chat. Phiếu không gắn chat, hoặc DB chưa chạy 0013: không làm gì. Trả `true` khi đã ghi.
 */
export async function writeIncidentConnectSync(
  db: Db,
  tenantId: string,
  occurrenceId: string,
  change: MaintenanceIncidentChange,
  extra: { readonly actorName?: string | null; readonly summary?: string | null } = {},
): Promise<boolean> {
  if (!(await connectColumnsReady(db, tenantId))) return false;
  const row = (
    await db.query<Row>(
      `SELECT o.id, o.code, COALESCE(o.title, s.title) AS title, COALESCE(o.asset_code, s.asset_code) AS asset_code, o.priority, o.status,
              o.assignee_id, o.assignee_name, o.sla_response_due_at, o.sla_resolve_due_at, o.checked_in_at, o.check_in_note,
              o.completed_at, o.completion_note, o.acceptance_decision, o.acceptance_note, o.acceptance_by_name, o.acceptance_at,
              o.connect_conversation_id, o.connect_message_id, o.crm_customer_id
         FROM maintenance_schema.occurrences o
         LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
        WHERE o.id = $1 AND o.connect_conversation_id IS NOT NULL`,
      [occurrenceId],
    )
  ).rows[0];
  if (!row) return false;
  const payload = incidentChangedPayload(row, change, extra);
  const event = {
    id: randomUUID(),
    type: MAINTENANCE_INCIDENT_CHANGED,
    version: 1,
    occurredAt: payload.changedAt,
    tenantId,
    source: 'maintenance',
    correlationId: occurrenceId,
    payload,
  };
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'maintenance-occurrence', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, occurrenceId, event.type, JSON.stringify(event), event.occurredAt],
  );
  return true;
}

/** Thông báo thường của Bảo trì → loại thay đổi của thẻ chat (loại khác không đồng bộ). */
export function connectChangeOfNotification(type: string): MaintenanceIncidentChange | null {
  switch (type) {
    case 'maintenance.occurrence.assigned':
      return 'assigned';
    case 'maintenance.occurrence.completed':
      return 'completed';
    case 'maintenance.occurrence.reopened':
      return 'reopened';
    case 'maintenance.dispatch.failed':
      return 'status';
    default:
      return null;
  }
}
