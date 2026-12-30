import { randomUUID } from 'node:crypto';
import {
  CONNECT_ACCESS_GRANTED_EVENT,
  CONNECT_CONVERSATION_ASSIGNED_EVENT,
  CONNECT_CONVERSATION_CHANGED_EVENT,
  CONNECT_CUSTOMER_REGISTERED_EVENT,
  CONNECT_NOTICE_EVENT,
  CONNECT_MESSAGE_SENT_EVENT,
  CONNECT_SOURCE,
  type ConnectAccessGrantedPayload,
  type ConnectAssignedPayload,
  type ConnectChange,
  type ConnectMessageSentPayload,
  type ConnectNoticePayload,
} from '@enterprise-platform/contracts-connect';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { sealOutboxEnvelopeFor } from '@enterprise-platform/platform-chat/message-crypto';
import type { Db } from './connect-store.js';

/** Payload của `connect.conversation.changed` (đọc, thành viên, trạng thái, phân công...): chỉ mang id, KHÔNG có nội dung tin. */
export interface ConnectChangedPayload {
  readonly conversationId: string;
  readonly change: ConnectChange;
  readonly actorType: 'staff' | 'customer' | 'system';
  readonly actorId: string | null;
  readonly customerRecipientIds: readonly string[];
}

async function insert(db: Db, tenantId: string, type: string, aggregateId: string, payload: unknown): Promise<void> {
  // Đoạn trích/nội dung trong bao thư được mã hoá khi lưu (relay giải mã lại trước khi phát), xem `OUTBOX_SEALED_PAYLOAD_KEYS`.
  const event = await sealOutboxEnvelopeFor(db, createIntegrationEvent({ id: randomUUID(), type, tenantId, source: CONNECT_SOURCE, correlationId: aggregateId, payload }));
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'connect-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, aggregateId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

/** Ghi vào outbox CÙNG giao dịch với thay đổi dữ liệu (xem skill erp-events). */
export const writeMessageSent = (db: Db, tenantId: string, payload: ConnectMessageSentPayload) => insert(db, tenantId, CONNECT_MESSAGE_SENT_EVENT, payload.conversationId, payload);
export const writeAssigned = (db: Db, tenantId: string, payload: ConnectAssignedPayload) => insert(db, tenantId, CONNECT_CONVERSATION_ASSIGNED_EVENT, payload.conversationId, payload);
export const writeChanged = (db: Db, tenantId: string, payload: ConnectChangedPayload) => insert(db, tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, payload.conversationId, payload);
export const writeCustomerRegistered = (db: Db, tenantId: string, payload: { customerId: string; displayName: string; conversationId: string; assigneeUserId: string | null; deepLink: string; recipientPermissions: readonly string[] }) =>
  insert(db, tenantId, CONNECT_CUSTOMER_REGISTERED_EVENT, payload.conversationId, payload);
export const writeAccessGranted = (db: Db, tenantId: string, payload: ConnectAccessGrantedPayload) => insert(db, tenantId, CONNECT_ACCESS_GRANTED_EVENT, payload.conversationId, payload);
export const writeNotice = (db: Db, tenantId: string, payload: ConnectNoticePayload) => insert(db, tenantId, CONNECT_NOTICE_EVENT, payload.conversationId, payload);
