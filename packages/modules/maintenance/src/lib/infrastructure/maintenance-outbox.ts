import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { connectChangeOfNotification, writeIncidentConnectSync } from './maintenance-connect-sync.js';
import type { MaintenanceNotificationEvent } from './maintenance-notification-events.js';

/**
 * Ghi sự kiện thông báo vào outbox; gọi trong CÙNG transaction với thay đổi dữ liệu để không có thao tác nào thiếu thông báo.
 * Phiếu gắn chat khách (SVN Connect, migration 0013) thì ghi thêm `maintenance.incident.changed` (giao người, hoàn thành, mở lại, lỗi tạo phiếu)
 * để thẻ phiếu trong chat được cập nhật; `connectSync: false` khi bên gọi tự lo (lúc vừa tạo sự cố: Connect dựng thẻ đầu tiên).
 */
export async function writeMaintenanceOutbox(
  client: Pick<PoolClient | Pool, 'query'>,
  tenantId: string,
  input: MaintenanceNotificationEvent,
  options: { readonly connectSync?: boolean } = {},
): Promise<void> {
  const event = {
    id: randomUUID(),
    type: input.type,
    version: 1,
    occurredAt: new Date().toISOString(),
    tenantId,
    source: 'maintenance',
    correlationId: input.aggregateId,
    payload: input.payload,
  };
  await client.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [event.id, input.aggregateType, input.aggregateId, event.type,
      event.version, JSON.stringify(event), event.occurredAt],
  );
  const change = options.connectSync === false ? null : connectChangeOfNotification(input.type);
  if (change) {
    const summary = typeof input.payload['summary'] === 'string' ? (input.payload['summary'] as string) : null;
    await writeIncidentConnectSync(client, tenantId, input.aggregateId, change, { summary });
  }
}
