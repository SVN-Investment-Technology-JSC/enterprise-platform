import type { ConnectSignal, StaffConversation } from '@enterprise-platform/contracts-connect';

/**
 * Áp một tín hiệu `connect.staff.changed` vào danh sách hội thoại khách đã tải (danh sách chat "Của tôi" hoặc danh sách theo bộ lọc) mà KHÔNG gọi API khi đủ dữ liệu:
 *  - tin mới có dòng xem trước, dòng đang có trong danh sách: đổi tin cuối, giờ, số chưa đọc, số @nhắc. Cùng luật đếm với máy chủ
 *    (`conversationViews`): hội thoại 1-1 chỉ tính tin của khách; nhóm khách tính tin của mọi người khác (cả đồng nghiệp), như nhóm chat nội bộ;
 *  - mình đã đọc (ở tab/máy khác): về 0 chưa đọc;
 *  - người khác đọc: danh sách không đổi.
 * Còn lại (tin hệ thống, thẻ cuộc gọi, dòng chưa có, đổi thành viên/phụ trách, bản không mã) thì `reload`.
 */
export interface StaffSignalResult {
  readonly items: readonly StaffConversation[];
  readonly changed: boolean;
  readonly reload: boolean;
}

export function applyStaffSignal(items: readonly StaffConversation[], signal: Partial<ConnectSignal> | undefined, meId: string, viewing: (id: string) => boolean): StaffSignalResult {
  const id = typeof signal?.conversationId === 'string' ? signal.conversationId.toLowerCase() : '';
  if (!signal || !id) return { items, changed: false, reload: true };
  const index = items.findIndex((c) => c.id.toLowerCase() === id);
  const me = meId.toLowerCase();
  if (signal.change === 'read') {
    // Người khác đọc không đổi gì ở danh sách của mình (số chưa đọc là của từng người).
    if (signal.actorType !== 'staff' || signal.actorId?.toLowerCase() !== me || index < 0) return { items, changed: false, reload: false };
    const row = items[index];
    if (!row.unreadCount && !row.unreadMentionCount && !row.markedUnread) return { items, changed: false, reload: false };
    return { items: replace(items, index, { ...row, unreadCount: 0, unreadMentionCount: 0, markedUnread: false }), changed: true, reload: false };
  }
  if (signal.change !== 'message' || !signal.preview || index < 0) return { items, changed: false, reload: true };
  const row = items[index];
  const preview = signal.preview;
  const mine = preview.senderType === 'staff' && preview.senderId?.toLowerCase() === me;
  // Nhóm: tin của đồng nghiệp cũng là tin chưa đọc (máy chủ đếm `c.kind = 'group'`); lệch luật thì số tại chỗ nhảy khi tải lại.
  const counts = !mine && (preview.senderType === 'customer' || row.kind === 'group') && !viewing(row.id);
  const next: StaffConversation = {
    ...row,
    lastMessageAt: preview.at,
    lastMessage: {
      id: signal.messageId ?? `signal:${preview.at}`,
      senderId: preview.senderId ?? '',
      kind: 'text',
      excerpt: preview.excerpt,
      attachmentCount: preview.hasAttachments ? 1 : 0,
      hasImage: false,
      isDeleted: false,
      systemEvent: null,
      createdAt: preview.at,
      mentionsMe: preview.mentionsMe,
    },
    unreadCount: mine ? 0 : row.unreadCount + (counts ? 1 : 0),
    unreadMentionCount: mine ? 0 : (row.unreadMentionCount ?? 0) + (counts && preview.mentionsMe ? 1 : 0),
    // Mình vừa gửi (ở tab khác): máy chủ đã đánh dấu đã đọc.
    ...(mine ? { markedUnread: false } : {}),
  };
  return { items: replace(items, index, next), changed: true, reload: false };
}

function replace(items: readonly StaffConversation[], index: number, row: StaffConversation): StaffConversation[] {
  const next = [...items];
  next[index] = row;
  return next;
}

/** Tín hiệu có thể đổi số đếm "Của tôi" / "Chờ nhận" không (tin mới và đã đọc ở dòng đã có thì không). */
export function signalAffectsCounts(signal: Partial<ConnectSignal> | undefined): boolean {
  if (!signal?.conversationId) return true;
  return signal.change !== 'message' && signal.change !== 'read';
}
