import {
  CHAT_CONVERSATION_READ_MAX_CONVERSATIONS,
  CHAT_RECALLED_NOTICE_TITLE,
  chatConversationNoticeTag,
  isAllowedPushEndpoint,
  type ChatPushMessage,
  type ChatPushRecalledMessage,
  type CoreChatConversationReadPayload,
  type CoreChatMessageRecalledPayload,
} from '@enterprise-platform/contracts-chat';
import * as webPush from 'web-push';
import type { ChatDb } from './chat.store.js';
import { parseMessagePayload, pushMessageFor } from './chat-message-notice.js';
import { resolveVapid, type VapidConfig } from './push-config.js';
import {
  parseWorkspaceDeletedPayload,
  parseWorkspacePushPayload,
  withProjectAdmins,
  workspaceDeletedPushMessageFor,
  workspacePushMessageFor,
} from './workspace-push-payload.js';
import { projectAdminUserIds } from './workspace-admins.js';
import { markFailed, markSent, hasNewerMessage, messageRecalled, removeSubscriptions, subscriptionsOf, type PushSubscriptionRecord } from './push.store.js';

export { generateVapidKeys, resolveVapid, vapidFromEnv, type VapidConfig } from './push-config.js';
export { parseMessagePayload, pushMessageFor } from './chat-message-notice.js';

/** Một lần gửi tới dịch vụ push; ném lỗi kèm `statusCode` khi dịch vụ từ chối. */
export interface PushSender {
  send(
    subscription: { readonly endpoint: string; readonly keys: { readonly p256dh: string; readonly auth: string } },
    payload: string,
    options: { readonly ttlSeconds: number; readonly topic: string; readonly vapid: VapidConfig },
  ): Promise<void>;
}

export function webPushSender(timeoutMs = 10_000): PushSender {
  return {
    async send(subscription, payload, options) {
      await webPush.sendNotification(subscription, payload, {
        vapidDetails: options.vapid,
        TTL: options.ttlSeconds,
        topic: options.topic,
        urgency: 'high',
        timeout: timeoutMs,
        contentEncoding: 'aes128gcm',
      });
    },
  };
}

/** Giữ tin chờ trên dịch vụ push tối đa một ngày (máy tắt lâu hơn thì thôi, mở ERP sẽ thấy số tin chưa đọc). */
const TTL_SECONDS = 24 * 60 * 60;
const CONCURRENCY = 16;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0).map((id) => id.toLowerCase()))]
    : [];
}

/** Payload của `core.chat.conversation-read`: người đọc và các cuộc đã đọc (tối đa `CHAT_CONVERSATION_READ_MAX_CONVERSATIONS`). */
export function parseConversationReadPayload(value: unknown): CoreChatConversationReadPayload | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!text(record.userId)) return null;
  const conversationIds = ids(record.conversationIds).slice(0, CHAT_CONVERSATION_READ_MAX_CONVERSATIONS);
  if (conversationIds.length === 0) return null;
  return {
    userId: text(record.userId).toLowerCase(),
    conversationIds,
    ...(text(record.readThroughMessageId) ? { readThroughMessageId: text(record.readThroughMessageId) } : {}),
  };
}

export function parseRecalledPayload(value: unknown): CoreChatMessageRecalledPayload | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!text(record.conversationId) || !text(record.messageId) || !text(record.actorUserId)) return null;
  return {
    conversationId: text(record.conversationId),
    messageId: text(record.messageId),
    actorUserId: text(record.actorUserId),
    recipientUserIds: ids(record.recipientUserIds),
  };
}

/**
 * Thông báo thay thế khi tin bị thu hồi: cùng thẻ với thông báo của tin gốc ({@link pushMessageFor}) để máy thay thông
 * báo cũ (nếu còn) bằng chữ trung tính; không mang tên người gửi hay nội dung tin.
 */
export function recalledPushMessageFor(payload: Pick<CoreChatMessageRecalledPayload, 'conversationId' | 'messageId'>): ChatPushRecalledMessage {
  return {
    type: 'chat.recalled',
    tag: chatConversationNoticeTag(payload.conversationId),
    title: CHAT_RECALLED_NOTICE_TITLE,
    body: '',
    conversationId: payload.conversationId,
    url: `/dashboard#chat/${payload.conversationId}`,
    icon: '/brand-icon-192.png',
  };
}

/** Topic Web Push theo cuộc trò chuyện: tin chờ giao (máy đang tắt) bị tin sau cùng topic thay thế. */
function pushTopic(conversationId: string): string {
  return conversationId.replace(/-/g, '').slice(0, 32);
}

/** Tên hiển thị của người gửi (bảng người dùng của core); không tra được thì "Đồng nghiệp". */
export async function userDisplayName(db: ChatDb, userId: string): Promise<string> {
  try {
    const result = await db.query<{ full_name: string | null }>(`SELECT full_name FROM core_schema.users WHERE id = $1::uuid`, [userId]);
    return result.rows[0]?.full_name?.trim() || 'Đồng nghiệp';
  } catch {
    return 'Đồng nghiệp';
  }
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' ? status : undefined;
}

export interface DispatchOutcome {
  readonly sent: number;
  readonly removed: number;
  readonly failed: number;
}

/**
 * Gửi thông báo đẩy cho người nhận một tin chat (worker gọi khi nhận `core.chat.message`). Cố gắng tốt nhất: lỗi từng
 * trình duyệt không làm hỏng các trình duyệt khác và không ném ra (để không gửi lại cho người đã nhận). Đăng ký hết hạn
 * (404/410) hoặc địa chỉ không còn hợp lệ thì xoá.
 */
export class ChatPushDispatcher {
  /** `vapidOf`: khoá VAPID của công ty có DB `db` (mặc định: biến môi trường, không có thì khoá lưu trong DB). */
  constructor(
    private readonly sender: PushSender | null,
    private readonly vapidOf: (db: ChatDb) => Promise<VapidConfig> = (db) => resolveVapid(db),
  ) {}

  async handle(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const payload = parseMessagePayload(raw);
    const none = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender || !payload || payload.recipientUserIds.length === 0) return none;
    const recipients = payload.recipientUserIds.filter((id) => id !== payload.actorUserId.toLowerCase());
    const subscriptions = await subscriptionsOf(db, recipients);
    if (subscriptions.length === 0) return none;
    // Tin đã thu hồi trong lúc chờ gửi thì không đẩy nội dung của nó nữa.
    if (await messageRecalled(db, payload.messageId)) return none;
    return this.deliver(db, subscriptions, pushTopic(payload.conversationId), (subscription) => pushMessageFor(payload, subscription.userId));
  }

  /**
   * Tin bị thu hồi (`core.chat.message.recalled`): gửi thông báo thay thế cùng thẻ cho những người lúc gửi đã được chọn
   * nhận đẩy tin gốc (`recipientUserIds`), để service worker thay thông báo cũ trên máy bằng "Tin nhắn đã được thu hồi"
   * rồi đóng. Cùng topic với tin gốc nên tin gốc còn chờ giao (máy tắt) bị thay luôn, máy chỉ nhận bản thay thế. Cố
   * gắng tốt nhất: thông báo người nhận đã đọc hoặc chụp lại thì không rút lại được.
   */
  async handleRecall(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const payload = parseRecalledPayload(raw);
    const none = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender || !payload || payload.recipientUserIds.length === 0) return none;
    const recipients = payload.recipientUserIds.filter((id) => id !== payload.actorUserId.toLowerCase());
    const subscriptions = await subscriptionsOf(db, recipients);
    if (subscriptions.length === 0) return none;
    // Thẻ theo cuộc: thông báo trên máy là của tin mới nhất. Đã có tin mới hơn thì thu hồi tin này không được đè thông báo của tin mới.
    if (await hasNewerMessage(db, payload.conversationId, payload.messageId)) return none;
    const message = recalledPushMessageFor(payload);
    return this.deliver(db, subscriptions, pushTopic(payload.conversationId), () => message);
  }

  /**
   * Tin mới hoặc nhắc tên ở chat công việc / trao đổi chung dự án (`workspace.chat.message.created`,
   * `workspace.mention.created`): đẩy tới những người Workspace đã chọn làm người nhận (đã loại người gửi và người tắt kênh;
   * người được nhắc tên luôn có mặt). Dùng lại đăng ký thuê bao và đường gửi của chat nội bộ. Cố gắng tốt nhất như `handle`.
   */
  async handleWorkspace(db: ChatDb, type: string, raw: unknown): Promise<DispatchOutcome> {
    const parsed = parseWorkspacePushPayload(type, raw);
    const none = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender || !parsed) return none;
    // Người thấy mọi dự án (quản trị) cũng nhận tin thường của mọi kênh, khớp với số chưa đọc họ thấy; nhắc tên giữ nguyên.
    const payload = parsed.mention ? parsed : withProjectAdmins(parsed, await projectAdminUserIds(db));
    const recipients = payload.recipientUserIds.filter((id) => id !== payload.actorUserId.toLowerCase());
    if (recipients.length === 0) return none;
    const subscriptions = await subscriptionsOf(db, recipients);
    if (subscriptions.length === 0) return none;
    const actorName = await userDisplayName(db, payload.actorUserId);
    return this.deliver(db, subscriptions, pushTopic(payload.threadId), () => workspacePushMessageFor(payload, actorName));
  }

  /** Tin Workspace bị xoá: thay thông báo đẩy còn trên máy (cùng thẻ) bằng chữ trung tính, như thu hồi ở chat nội bộ. */
  async handleWorkspaceDeleted(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const payload = parseWorkspaceDeletedPayload(raw);
    const none = { sent: 0, removed: 0, failed: 0 };
    // Thẻ theo luồng: thông báo trên máy là của tin mới nhất; xoá một tin cũ hơn thì không được thay thông báo đó.
    if (!this.sender || !payload || payload.latest === false) return none;
    // Cả người thấy mọi dự án (họ cũng được báo tin gốc, xem `withProjectAdmins`) để thông báo còn trên máy của họ cũng được thay.
    const audience = [...new Set([...payload.recipientUserIds, ...(await projectAdminUserIds(db))])];
    const recipients = audience.filter((id) => id !== payload.actorUserId.toLowerCase());
    if (recipients.length === 0) return none;
    const subscriptions = await subscriptionsOf(db, recipients);
    if (subscriptions.length === 0) return none;
    const message = workspaceDeletedPushMessageFor(payload);
    return this.deliver(db, subscriptions, pushTopic(payload.threadId), () => message);
  }

  /**
   * Gửi MỘT gói Web Push đã dựng sẵn tới mọi trình duyệt đã đăng ký của các người dùng `userIds` (dùng chung đăng ký và đường gửi của chat nội bộ). Dành cho nơi
   * khác của hạ tầng chat có danh sách người nhận riêng (tin khách nhắn ở ERP Connect). `topic` gom tin chờ giao cùng chủ đề. Cố gắng tốt nhất, không ném lỗi.
   */
  async sendToUsers(db: ChatDb, userIds: readonly string[], topicKey: string, message: ChatPushMessage): Promise<DispatchOutcome> {
    const none = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender || userIds.length === 0) return none;
    try {
      const subscriptions = await subscriptionsOf(db, userIds);
      if (subscriptions.length === 0) return none;
      return await this.deliver(db, subscriptions, pushTopic(topicKey), () => message);
    } catch {
      return { sent: 0, removed: 0, failed: userIds.length };
    }
  }

  private async deliver(
    db: ChatDb,
    subscriptions: readonly PushSubscriptionRecord[],
    topic: string,
    messageFor: (subscription: PushSubscriptionRecord) => ChatPushMessage | ChatPushRecalledMessage,
  ): Promise<DispatchOutcome> {
    const vapid = await this.vapidOf(db);
    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];

    const sendOne = async (subscription: PushSubscriptionRecord) => {
      if (!isAllowedPushEndpoint(subscription.endpoint)) {
        removed.push(subscription.id);
        return;
      }
      try {
        await (this.sender as PushSender).send(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          JSON.stringify(messageFor(subscription)),
          { ttlSeconds: TTL_SECONDS, topic, vapid },
        );
        sent.push(subscription.id);
      } catch (error) {
        const status = statusOf(error);
        if (status === 404 || status === 410) removed.push(subscription.id);
        else failed.push(subscription.id);
      }
    };

    for (let index = 0; index < subscriptions.length; index += CONCURRENCY) {
      await Promise.all(subscriptions.slice(index, index + CONCURRENCY).map(sendOne));
    }
    await markSent(db, sent);
    await removeSubscriptions(db, removed);
    await markFailed(db, failed);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }
}
