import { randomUUID } from 'node:crypto';
import {
  CHAT_CONVERSATION_READ_MAX_CONVERSATIONS,
  CORE_CHAT_CHANGED_EVENT,
  CORE_CHAT_CONVERSATION_READ_EVENT,
  CORE_CHAT_MENTION_EVENT,
  CORE_CHAT_MESSAGE_EVENT,
  CORE_CHAT_MESSAGE_RECALLED_EVENT,
  CORE_PRESENCE_PRIVACY_CHANGED_EVENT,
  type CorePresencePrivacyChangedPayload,
  type CoreChatConversationReadPayload,
  type CoreChatMessagePayload,
  type CoreChatMessageRecalledPayload,
  chatNotificationLink,
  type CoreChatChange,
  type CoreChatChangedPayload,
} from '@enterprise-platform/contracts-chat';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { ChatDb } from './chat.store.js';
import { sealOutboxEnvelopeFor } from '../message-crypto.js';

const SOURCE = 'platform-chat';

/** Payload của `core.chat.mention`; notification-worker tạo thông báo "được nhắc tên" từ đây. */
export interface CoreChatMentionPayload {
  readonly mentionId: string;
  readonly conversationId: string;
  readonly messageId: string;
  readonly mentionedUserIds: readonly string[];
  readonly actorUserId: string;
  readonly actorName: string;
  readonly conversationTitle: string | null;
  readonly excerpt: string;
  readonly deepLink: string;
  /** Tin có thẻ `@all` (nhắc cả nhóm): thông báo ghi "nhắc tất cả mọi người" thay vì "nhắc đến bạn". */
  readonly mentionAll?: boolean;
}

async function insertOutbox(
  db: ChatDb,
  tenantId: string,
  type: string,
  aggregateId: string,
  payload: unknown,
  newId: () => string,
): Promise<void> {
  // Đoạn trích tin trong bao thư được mã hoá khi lưu (relay giải mã lại trước khi phát), xem `OUTBOX_SEALED_PAYLOAD_KEYS`.
  const event = await sealOutboxEnvelopeFor(
    db,
    createIntegrationEvent({
      id: newId(),
      type,
      tenantId,
      source: SOURCE,
      correlationId: newId(),
      payload,
    }),
  );
  await db.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'core-chat-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, aggregateId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

/** Một người vừa bật/tắt "Ẩn trạng thái hoạt động": realtime-api làm mới danh sách ẩn của công ty và báo đồng nghiệp (ẩn = như vừa rời mạng). */
export async function writePresencePrivacyChanged(db: ChatDb, tenantId: string, userId: string, hidden: boolean, newId: () => string = randomUUID): Promise<void> {
  const payload: CorePresencePrivacyChangedPayload = { userId: userId.toLowerCase(), hidden };
  await insertOutbox(db, tenantId, CORE_PRESENCE_PRIVACY_CHANGED_EVENT, userId, payload, newId);
}

/**
 * Mã cuộc dùng làm mốc cho tín hiệu `prefs.changed` không thuộc cuộc nào (cài đặt chat, tên gợi nhớ): chỉ đi tới các thiết bị khác của
 * chính người đổi, client chỉ tải lại danh sách/cài đặt. Trước đây dùng cuộc chung toàn công ty (tự tạo), nay cuộc đó không còn tự tạo.
 */
export const CHAT_SELF_SIGNAL_CONVERSATION_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Tín hiệu "cuộc trò chuyện có thay đổi", ghi vào outbox cùng giao dịch với thay đổi. Chỉ mang định danh: người nhận
 * gọi lại API để lấy dữ liệu. Không có ai nhận (nhóm chỉ còn người làm) thì không ghi gì.
 */
export async function writeChatSignal(
  db: ChatDb,
  input: {
    readonly tenantId: string;
    readonly conversationId: string;
    readonly messageId: string | null;
    readonly change: CoreChatChange;
    readonly actorUserId: string;
    readonly audience: 'members' | 'company';
    readonly recipientUserIds: readonly string[];
  },
  newId: () => string = randomUUID,
): Promise<void> {
  // `prefs.changed` là tuỳ chọn riêng của chính người làm: tín hiệu đi tới các thiết bị khác của họ nên không bỏ người làm.
  const keepActor = input.change === 'prefs.changed';
  const recipients = [...new Set(input.recipientUserIds.map((id) => id.toLowerCase()))].filter(
    (id) => keepActor || id !== input.actorUserId.toLowerCase(),
  );
  if (input.audience === 'members' && recipients.length === 0) return;
  const payload: CoreChatChangedPayload = {
    conversationId: input.conversationId,
    messageId: input.messageId,
    change: input.change,
    actorUserId: input.actorUserId,
    audience: input.audience,
    recipientUserIds: input.audience === 'company' ? [] : recipients,
  };
  await insertOutbox(db, input.tenantId, CORE_CHAT_CHANGED_EVENT, input.conversationId, payload, newId);
}

/** Một tín hiệu trong lô ghi nhiều tín hiệu cùng lúc. */
export interface ChatSignalInput {
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly change: CoreChatChange;
  readonly audience: 'members' | 'company';
  readonly recipientUserIds: readonly string[];
}

/**
 * Ghi NHIỀU tín hiệu cùng một người làm trong MỘT câu lệnh (cùng nội dung như {@link writeChatSignal} gọi lần lượt).
 * Dùng khi một lần tải danh sách báo "đã nhận" cho hàng chục cuộc: trước đây mỗi cuộc tốn một lần ghi riêng.
 */
export async function writeChatSignals(
  db: ChatDb,
  tenantId: string,
  actorUserId: string,
  signals: readonly ChatSignalInput[],
  newId: () => string = randomUUID,
): Promise<void> {
  const rows: { id: string; conversationId: string; type: string; payload: string; occurredAt: string }[] = [];
  for (const input of signals) {
    const keepActor = input.change === 'prefs.changed';
    const recipients = [...new Set(input.recipientUserIds.map((id) => id.toLowerCase()))].filter(
      (id) => keepActor || id !== actorUserId.toLowerCase(),
    );
    if (input.audience === 'members' && recipients.length === 0) continue;
    const payload: CoreChatChangedPayload = {
      conversationId: input.conversationId,
      messageId: input.messageId,
      change: input.change,
      actorUserId,
      audience: input.audience,
      recipientUserIds: input.audience === 'company' ? [] : recipients,
    };
    const event = createIntegrationEvent({
      id: newId(),
      type: CORE_CHAT_CHANGED_EVENT,
      tenantId,
      source: SOURCE,
      correlationId: newId(),
      payload,
    });
    rows.push({ id: event.id, conversationId: input.conversationId, type: event.type, payload: JSON.stringify(event), occurredAt: event.occurredAt });
  }
  if (rows.length === 0) return;
  await db.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     SELECT t.id, 'core-chat-conversation', t.aggregate_id, t.event_type, 1, t.payload::jsonb, t.occurred_at
       FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::timestamptz[])
            AS t(id, aggregate_id, event_type, payload, occurred_at)`,
    [rows.map((r) => r.id), rows.map((r) => r.conversationId), rows.map((r) => r.type), rows.map((r) => r.payload), rows.map((r) => r.occurredAt)],
  );
}

/**
 * Có tin nhắn mới: worker gửi thông báo đẩy (Web Push) cho người nhận, để báo cả khi họ đã đóng hết tab ERP.
 * Không có ai nhận (kể cả người chỉ nhận gói đổi số `silentUserIds`) thì không ghi gì.
 */
export async function writeMessageEvent(
  db: ChatDb,
  tenantId: string,
  payload: CoreChatMessagePayload,
  newId: () => string = randomUUID,
): Promise<void> {
  if (payload.recipientUserIds.length === 0 && (payload.silentUserIds?.length ?? 0) === 0) return;
  await insertOutbox(db, tenantId, CORE_CHAT_MESSAGE_EVENT, payload.conversationId, payload, newId);
}

export async function writeMentionEvent(
  db: ChatDb,
  input: Omit<CoreChatMentionPayload, 'mentionId' | 'deepLink'> & { readonly tenantId: string },
  newId: () => string = randomUUID,
): Promise<void> {
  const mentioned = [...new Set(input.mentionedUserIds.map((id) => id.toLowerCase()))].filter(
    (id) => id !== input.actorUserId.toLowerCase(),
  );
  if (mentioned.length === 0) return;
  const payload: CoreChatMentionPayload = {
    mentionId: newId(),
    conversationId: input.conversationId,
    messageId: input.messageId,
    mentionedUserIds: mentioned,
    actorUserId: input.actorUserId,
    actorName: input.actorName,
    conversationTitle: input.conversationTitle,
    excerpt: input.excerpt,
    deepLink: chatNotificationLink(input.conversationId),
    ...(input.mentionAll ? { mentionAll: true } : {}),
  };
  await insertOutbox(db, input.tenantId, CORE_CHAT_MENTION_EVENT, input.conversationId, payload, newId);
}

/**
 * Tin bị thu hồi: ghi cùng giao dịch với việc thu hồi để notification-worker gỡ nội dung khỏi thông báo "nhắc đến bạn"
 * (chuông thông báo không còn hiện đoạn trích của tin đã thu hồi). Luôn ghi, kể cả tin không nhắc ai: worker không
 * tìm thấy thông báo nào thì thôi. Thông báo đẩy (Web Push/FCM) đã tới thiết bị thì không rút lại được.
 */
export async function writeMessageRecalledEvent(
  db: ChatDb,
  tenantId: string,
  payload: CoreChatMessageRecalledPayload,
  newId: () => string = randomUUID,
): Promise<void> {
  await insertOutbox(db, tenantId, CORE_CHAT_MESSAGE_RECALLED_EVENT, payload.conversationId, payload, newId);
}

/**
 * Người dùng đã đọc (các) cuộc trò chuyện: ghi cùng giao dịch với việc đọc để notification-worker gửi gói im lặng `chat.read` tới CÁC THIẾT BỊ
 * DI ĐỘNG của chính người đó, gỡ thông báo đẩy của cuộc (đã đọc/trả lời ở máy tính mà điện thoại còn thông báo). Cắt ở
 * `CHAT_CONVERSATION_READ_MAX_CONVERSATIONS` cuộc; không có cuộc nào thì không ghi.
 */
export async function writeConversationReadEvent(
  db: ChatDb,
  tenantId: string,
  input: { readonly userId: string; readonly conversationIds: readonly string[]; readonly readThroughMessageId?: string },
  newId: () => string = randomUUID,
): Promise<void> {
  const conversationIds = [...new Set(input.conversationIds)].slice(0, CHAT_CONVERSATION_READ_MAX_CONVERSATIONS);
  if (conversationIds.length === 0) return;
  const payload: CoreChatConversationReadPayload = {
    userId: input.userId,
    conversationIds,
    ...(input.readThroughMessageId ? { readThroughMessageId: input.readThroughMessageId } : {}),
  };
  await insertOutbox(db, tenantId, CORE_CHAT_CONVERSATION_READ_EVENT, conversationIds[0] as string, payload, newId);
}
