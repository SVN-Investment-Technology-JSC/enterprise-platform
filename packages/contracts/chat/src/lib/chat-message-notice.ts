import {
  CHAT_COMPANY_TITLE,
  chatConversationNoticeTag,
  chatPushPrivateTitle,
  type ChatPushMessage,
  type CoreChatMessagePayload,
} from './contracts-chat.js';
import { CHAT_STICKER_FALLBACK_BODY } from './contracts-chat-stickers.js';

/**
 * Dựng thông báo cho tin chat nội bộ từ payload của sự kiện `core.chat.message`. Phần thuần (không import thư viện gửi đẩy)
 * để cả Web Push (worker, `platform-chat`) và trợ lý máy tính (`realtime-api`) dùng chung một cách đọc payload và một nội dung thông báo.
 */

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function ids(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0).map((id) => id.toLowerCase()))] : [];
}

export function parseMessagePayload(value: unknown): CoreChatMessagePayload | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const kind = record.conversationKind;
  if (!text(record.conversationId) || !text(record.messageId) || !text(record.actorUserId)) return null;
  if (kind !== 'company' && kind !== 'direct' && kind !== 'group') return null;
  return {
    conversationId: text(record.conversationId),
    conversationKind: kind,
    conversationTitle: text(record.conversationTitle) || null,
    messageId: text(record.messageId),
    actorUserId: text(record.actorUserId),
    actorName: text(record.actorName) || 'Đồng nghiệp',
    excerpt: text(record.excerpt),
    attachmentCount: Number(record.attachmentCount) || 0,
    hasImage: record.hasImage === true,
    mentionedUserIds: ids(record.mentionedUserIds),
    recipientUserIds: ids(record.recipientUserIds),
    ...(Array.isArray(record.silentUserIds) ? { silentUserIds: ids(record.silentUserIds) } : {}),
    ...(record.hidePreview === true ? { hidePreview: true } : {}),
  };
}

/** Nội dung thông báo cho một người nhận (người được nhắc tên thấy "nhắc đến bạn"). */
export function pushMessageFor(payload: CoreChatMessagePayload, recipientId: string): ChatPushMessage {
  const where =
    payload.conversationKind === 'direct'
      ? ''
      : ` · ${payload.conversationKind === 'company' ? (payload.conversationTitle?.trim() || CHAT_COMPANY_TITLE) : (payload.conversationTitle ?? 'Nhóm')}`;
  const mentioned = payload.mentionedUserIds.includes(recipientId.toLowerCase());
  // Doanh nghiệp bật ẩn nội dung: chỉ "Tin nhắn mới từ <tên>", không nơi gửi, không đoạn trích.
  if (payload.hidePreview) {
    return {
      type: 'chat.message',
      tag: chatConversationNoticeTag(payload.conversationId),
      title: chatPushPrivateTitle(payload.actorName),
      body: '',
      conversationId: payload.conversationId,
      url: `/dashboard#chat/${payload.conversationId}`,
      icon: '/brand-icon-192.png',
    };
  }
  // Tin nhãn dán: body dự phòng cho app cũ là "[Nhãn dán]"; thông báo nói tự nhiên hơn.
  const excerpt = payload.excerpt === CHAT_STICKER_FALLBACK_BODY ? 'Đã gửi một nhãn dán' : payload.excerpt;
  const content =
    excerpt ||
    (payload.hasImage
      ? payload.attachmentCount > 1
        ? `Đã gửi ${payload.attachmentCount} ảnh`
        : 'Đã gửi một ảnh'
      : `Đã gửi ${payload.attachmentCount} tệp đính kèm`);
  return {
    type: 'chat.message',
    tag: chatConversationNoticeTag(payload.conversationId),
    title: `${payload.actorName}${where}${mentioned ? ' nhắc đến bạn' : ''}`,
    body: content,
    conversationId: payload.conversationId,
    url: `/dashboard#chat/${payload.conversationId}`,
    icon: '/brand-icon-192.png',
  };
}
