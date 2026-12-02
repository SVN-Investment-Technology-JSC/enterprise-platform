import type { ChatAttachmentView, ChatMessageView } from '@enterprise-platform/contracts-chat';
import type { DeliveryStatus } from './chat-model';
import type { WorkChatMessage, WorkChatReader } from './work-chat-types';

/** Mọi tài liệu đính kèm của một tin, kể cả tin cũ chỉ có `attachmentDocumentId`. */
export function attachmentIdsOf(message: Pick<WorkChatMessage, 'attachmentDocumentId' | 'attachmentDocumentIds'>): readonly string[] {
  if (message.attachmentDocumentIds?.length) return message.attachmentDocumentIds;
  return message.attachmentDocumentId ? [message.attachmentDocumentId] : [];
}

/**
 * Thêm tin mới vào danh sách đang có: tin trùng id lấy bản mới, bỏ tin đã xoá (trao đổi công việc xoá là biến mất luôn),
 * sắp theo thời gian rồi theo id.
 */
export function mergeWork(current: readonly WorkChatMessage[], incoming: readonly WorkChatMessage[]): WorkChatMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) {
    const existing = byId.get(message.id);
    // Tải lại trang mới nhất trả về cả trang: tin không đổi giữ nguyên đối tượng cũ để bong bóng (đã `memo`) không vẽ lại.
    if (existing && existing !== message && JSON.stringify(existing) === JSON.stringify(message)) continue;
    byId.set(message.id, message);
  }
  return [...byId.values()].filter((message) => !message.isDeleted).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * Tin trao đổi công việc dưới dạng tin của chat nội bộ, để dùng chung bong bóng, ô soạn, thanh tìm, tin ghim... Tệp là TÀI
 * LIỆU của Workspace nên chỉ có id (tên, ảnh lấy riêng khi hiện): `attachments` chỉ là chỗ giữ id cho nơi cần đếm tệp.
 */
export function toThreadMessage(message: WorkChatMessage): ChatMessageView {
  const cached = THREAD_MESSAGE_CACHE.get(message);
  if (cached) return cached;
  const view = buildThreadMessage(message);
  THREAD_MESSAGE_CACHE.set(message, view);
  return view;
}

/** Cùng một tin (cùng đối tượng) luôn ra cùng một `ChatMessageView`: bong bóng `memo` so được theo tham chiếu. */
const THREAD_MESSAGE_CACHE = new WeakMap<WorkChatMessage, ChatMessageView>();

function buildThreadMessage(message: WorkChatMessage): ChatMessageView {
  const attachments: ChatAttachmentView[] = attachmentIdsOf(message).map((id) => ({ id, fileName: '', contentType: '', sizeBytes: 0, isImage: false }));
  return {
    id: message.id,
    conversationId: message.channelId,
    senderId: message.createdBy,
    kind: 'text',
    body: message.body,
    mentions: message.mentions,
    replyTo: message.replyTo
      ? {
          id: message.replyTo.id,
          senderId: message.replyTo.createdBy,
          excerpt: message.replyTo.excerpt,
          isDeleted: message.replyTo.isDeleted,
          hasAttachments: message.replyTo.hasAttachment,
        }
      : null,
    attachments,
    reactions: (message.reactions ?? []).map((group) => ({ reaction: group.reaction, userIds: group.userIds })),
    systemEvent: null,
    clientId: null,
    isEdited: message.isEdited,
    isDeleted: message.isDeleted,
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  };
}

/** Ghi nhận người đọc `userId` đã đọc tới tin `messageId` (tín hiệu `read`): thêm người mới hoặc dời mốc của người đã có. */
export function withReader(readers: readonly WorkChatReader[], userId: string, messageId: string): readonly WorkChatReader[] {
  const key = userId.toLowerCase();
  const next = readers.filter((reader) => reader.userId.toLowerCase() !== key);
  return [...next, { userId, messageId }];
}

/**
 * Trạng thái dưới tin cuối cùng của mình: "Đã xem" kèm ai đã xem nếu có người đọc tới tin này hoặc muộn hơn, không thì "Đã gửi".
 * So bằng vị trí trong danh sách đã tải (mốc đọc là id tin, không phải thời điểm, nên không sai vì làm tròn mili giây).
 */
export function workDeliveryStatus(
  messages: readonly Pick<WorkChatMessage, 'id'>[],
  readers: readonly WorkChatReader[],
  messageId: string,
  me: string,
): DeliveryStatus {
  const position = new Map(messages.map((message, index) => [message.id, index]));
  const mine = position.get(messageId);
  if (mine === undefined) return { kind: 'sent' };
  const seen = readers
    .filter((reader) => reader.userId.toLowerCase() !== me.toLowerCase() && reader.messageId !== undefined && (position.get(reader.messageId) ?? -1) >= mine)
    .map((reader) => reader.userId);
  return seen.length > 0 ? { kind: 'seen', readers: seen } : { kind: 'sent' };
}
