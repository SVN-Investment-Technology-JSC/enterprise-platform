import type { ChatMessagePreview } from '@enterprise-platform/contracts-chat';
import { CONNECT_GROUP_DISSOLVED_SYSTEM_EVENT, type ConnectConversationView, type ConnectMessageView } from '@enterprise-platform/contracts-connect';

/**
 * Tên hiện của một hội thoại khách cho NHÂN VIÊN (danh sách, đầu khung chat, cột thông tin): tên gợi nhớ mình đặt (chỉ 1-1, chỉ mình thấy) nếu có,
 * không thì tên hội thoại, không có nữa thì `fallback`.
 */
export function connectDisplayName(conversation: Pick<ConnectConversationView, 'kind' | 'title' | 'alias'>, fallback = 'Khách'): string {
  const alias = conversation.kind === 'direct' ? conversation.alias?.trim() : '';
  return alias || conversation.title || fallback;
}

/** Tên thật (tên hội thoại) khi đang hiện tên gợi nhớ, để tooltip "tên gợi nhớ (tên thật)"; null khi không có tên gợi nhớ. */
export function connectRealName(conversation: Pick<ConnectConversationView, 'kind' | 'title' | 'alias'>, fallback = 'Khách'): string | null {
  const alias = conversation.kind === 'direct' ? conversation.alias?.trim() : '';
  return alias ? conversation.title || fallback : null;
}

/** Tin hệ thống "giải tán nhóm" của Connect (`systemEvent.type = 'group.dissolved'`, không thuộc `ChatSystemEvent` của chat nội bộ). */
export function isDissolveEvent(event: { readonly type?: unknown } | null | undefined): boolean {
  return (event?.type as string | undefined) === CONNECT_GROUP_DISSOLVED_SYSTEM_EVENT;
}

/**
 * Chữ của một tin hệ thống trong khung chat Connect (khách và nhân viên). Loại lạ (máy chủ mới hơn giao diện) thì hiện `body` máy chủ đã viết sẵn, không để dòng trống.
 * `nameOf` dùng cho người được nhắc trong sự kiện; người làm là `senderName` (máy chủ ghi) rồi mới tới `nameOf(senderId)`.
 */
export function connectSystemText(message: Pick<ConnectMessageView, 'systemEvent' | 'senderId' | 'senderName' | 'body'>, nameOf: (id: string) => string): string {
  const event = message.systemEvent;
  const actor = message.senderName || (message.senderId ? nameOf(message.senderId) : '');
  if (isDissolveEvent(event)) return actor ? `${actor} đã giải tán nhóm` : message.body || 'Nhóm đã giải tán';
  if (!event) return message.body ?? '';
  switch (event.type) {
    case 'group.created':
      return `Nhóm “${event.title}” đã được tạo`;
    case 'members.added':
      return `${event.userIds.map(nameOf).join(', ')} đã vào nhóm`;
    case 'member.removed':
      return `${nameOf(event.userId)} đã được mời ra khỏi nhóm`;
    case 'member.left':
      return `${actor || 'Một thành viên'} đã rời nhóm`;
    case 'title.changed':
      return `Tên nhóm đổi thành “${event.title}”`;
    default:
      return message.body ?? '';
  }
}

/** Dòng phụ ở danh sách khi tin cuối là tin hệ thống: câu máy chủ viết sẵn (không kèm "Bạn: "); giải tán mà thiếu câu thì "Nhóm đã giải tán". */
export function connectSystemPreview(last: Pick<ChatMessagePreview, 'excerpt' | 'systemEvent'>, fallback = ''): string {
  return last.excerpt || (isDissolveEvent(last.systemEvent) ? 'Nhóm đã giải tán' : fallback);
}
