import { randomUUID } from 'node:crypto';
import {
  CORE_CALENDAR_CANCELLED_EVENT,
  CORE_CALENDAR_FLEET_DISPATCHED_EVENT,
  CORE_CALENDAR_FLEET_REQUEST_EVENT,
  CORE_CALENDAR_FLEET_TRIP_EVENT,
  CORE_CALENDAR_INVITED_EVENT,
  CORE_CALENDAR_REMINDER_EVENT,
  CORE_CALENDAR_RESPONDED_EVENT,
  CORE_CALENDAR_UPDATED_EVENT,
  type CoreCalendarEventPayload,
  type CoreCalendarFleetDispatchPayload,
  type CoreCalendarFleetRequestPayload,
  type CoreCalendarFleetTripPayload,
} from '@enterprise-platform/contracts-calendar';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { CalendarDb } from './calendar.store.js';

const SOURCE = 'platform-calendar';

export type CalendarOutboxEventType =
  | typeof CORE_CALENDAR_INVITED_EVENT
  | typeof CORE_CALENDAR_UPDATED_EVENT
  | typeof CORE_CALENDAR_CANCELLED_EVENT
  | typeof CORE_CALENDAR_RESPONDED_EVENT
  | typeof CORE_CALENDAR_REMINDER_EVENT;

/**
 * Ghi một sự kiện Lịch biểu vào outbox, gọi trong CÙNG giao dịch với thay đổi dữ liệu (skill erp-events).
 * Người nhận bị loại trùng và loại chính người thao tác; không còn ai nhận thì không ghi gì (trả false).
 * Nhắc trước giờ họp (`reminder`) do hệ thống phát nên người thao tác (người tạo) vẫn nhận được: truyền
 * `includeActor`.
 */
export async function writeCalendarEvent(
  db: CalendarDb,
  tenantId: string,
  type: CalendarOutboxEventType,
  payload: CoreCalendarEventPayload,
  options: { readonly includeActor?: boolean } = {},
  newId: () => string = randomUUID,
): Promise<boolean> {
  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const raw of payload.recipientUserIds) {
    const id = raw.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    if (!options.includeActor && id === payload.actorUserId.toLowerCase()) continue;
    recipients.push(raw);
  }
  if (recipients.length === 0) return false;
  const event = createIntegrationEvent({
    id: newId(),
    type,
    tenantId,
    source: SOURCE,
    correlationId: payload.eventId,
    payload: { ...payload, recipientUserIds: recipients },
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'core-calendar-event', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, payload.eventId, event.type, JSON.stringify(event), event.occurredAt],
  );
  return true;
}

/**
 * Ghi sự kiện "có lịch điều xe mới" vào outbox, trong CÙNG giao dịch với việc xếp lịch. Không có người nhận cụ thể ở đây:
 * bộ thông báo giải người giữ quyền điều xe từ `recipientPermissions`, và bỏ chính người vừa xếp lịch.
 */
export async function writeFleetDispatchEvent(
  db: CalendarDb,
  tenantId: string,
  payload: CoreCalendarFleetDispatchPayload,
  newId: () => string = randomUUID,
): Promise<void> {
  const event = createIntegrationEvent({
    id: newId(),
    type: CORE_CALENDAR_FLEET_DISPATCHED_EVENT,
    tenantId,
    source: SOURCE,
    correlationId: payload.eventId,
    payload,
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'core-calendar-fleet-dispatch', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, payload.eventId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

/**
 * Ghi sự kiện báo một chuyến điều xe tới tài xế hoặc người đặt xe, trong CÙNG giao dịch với thay đổi lịch. Người nhận bị
 * loại trùng và loại chính người thao tác; không còn ai nhận thì không ghi gì (trả false).
 */
export async function writeFleetTripEvent(
  db: CalendarDb,
  tenantId: string,
  payload: CoreCalendarFleetTripPayload,
  newId: () => string = randomUUID,
): Promise<boolean> {
  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const raw of payload.recipientUserIds) {
    const id = raw.toLowerCase();
    if (seen.has(id) || id === payload.actorUserId.toLowerCase()) continue;
    seen.add(id);
    recipients.push(raw);
  }
  if (recipients.length === 0) return false;
  const event = createIntegrationEvent({
    id: newId(),
    type: CORE_CALENDAR_FLEET_TRIP_EVENT,
    tenantId,
    source: SOURCE,
    correlationId: payload.eventId,
    payload: { ...payload, recipientUserIds: recipients },
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'core-calendar-fleet-dispatch', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, payload.eventId, event.type, JSON.stringify(event), event.occurredAt],
  );
  return true;
}

/**
 * Ghi sự kiện báo về một đăng ký xe vào outbox, trong CÙNG giao dịch với thay đổi. Người nhận gồm người cụ thể (`recipientUserIds`,
 * bị loại trùng) và người giữ quyền (`recipientPermissions`, giải ở bộ thông báo); người thao tác bị loại ở bộ thông báo. Không có ai
 * nhận thì không ghi gì (trả false).
 */
export async function writeFleetRequestEvent(
  db: CalendarDb,
  tenantId: string,
  payload: CoreCalendarFleetRequestPayload,
  newId: () => string = randomUUID,
): Promise<boolean> {
  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const raw of payload.recipientUserIds) {
    const id = raw.toLowerCase();
    if (seen.has(id) || id === payload.actorUserId.toLowerCase()) continue;
    seen.add(id);
    recipients.push(raw);
  }
  if (recipients.length === 0 && payload.recipientPermissions.length === 0) return false;
  const event = createIntegrationEvent({
    id: newId(),
    type: CORE_CALENDAR_FLEET_REQUEST_EVENT,
    tenantId,
    source: SOURCE,
    correlationId: payload.requestId,
    payload: { ...payload, recipientUserIds: recipients },
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'core-calendar-fleet-request', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, payload.requestId, event.type, JSON.stringify(event), event.occurredAt],
  );
  return true;
}
