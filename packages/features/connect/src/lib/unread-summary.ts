import type { ConnectMessagePage, ConnectMessageView } from '@enterprise-platform/contracts-connect';
import type { ConnectBackend } from './connect-api';

/** Cuộc có ít nhất chừng này tin chưa đọc mới nhờ Trợ lý tóm tắt (như chat nội bộ). */
export const CONNECT_UNREAD_SUMMARY_MIN = 15;
/** Đọc tối đa chừng này tin chưa đọc (giới hạn một lời gọi tóm tắt). */
export const CONNECT_UNREAD_SUMMARY_MAX = 200;

/** Tin của người khác có tính vào số chưa đọc (như máy chủ: tin chữ, chưa thu hồi). */
const countsAsUnread = (message: ConnectMessageView, me: string) => message.kind === 'text' && !message.isDeleted && message.senderId.toLowerCase() !== me.toLowerCase();

/**
 * Tin được đưa cho Trợ lý: tin chữ còn nội dung; KHÔNG gửi tin tự xoá của khách (có hạn `expiresAt` hoặc đã tự xoá) vì khách đã chọn không lưu lâu.
 * Trợ lý chỉ nhận đúng phần chữ nhân viên đang được xem qua API Connect (máy chủ đã kiểm phạm vi), không tự đọc dữ liệu.
 */
const summarizable = (message: ConnectMessageView) => message.kind === 'text' && !message.isDeleted && !message.autoDeleted && !message.expiresAt && message.body.trim().length > 0;

function firstUnreadIndex(messages: readonly ConnectMessageView[], count: number, me: string): number {
  let seen = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (!countsAsUnread(messages[index], me)) continue;
    seen += 1;
    if (seen === count) return index;
  }
  return -1;
}

/** Tin chưa đọc của một hội thoại khách, cũ trước; trang đầu chưa đủ thì tải lùi (tối đa `CONNECT_UNREAD_SUMMARY_MAX` tin). */
export async function loadConnectUnread(backend: Pick<ConnectBackend, 'page'>, conversationId: string, first: Pick<ConnectMessagePage, 'messages' | 'hasMore'>, count: number, me: string): Promise<ConnectMessageView[]> {
  let all = [...first.messages];
  let more = first.hasMore;
  let start = firstUnreadIndex(all, count, me);
  while (start < 0 && more && all.length > 0 && all.length < CONNECT_UNREAD_SUMMARY_MAX) {
    const older = await backend.page(conversationId, all[0].id);
    const known = new Set(all.map((m) => m.id));
    const fresh = older.messages.filter((m) => !known.has(m.id));
    more = older.hasMore && fresh.length > 0;
    all = [...fresh, ...all];
    start = firstUnreadIndex(all, count, me);
  }
  return all.slice(Math.max(start, 0)).filter(summarizable).slice(-CONNECT_UNREAD_SUMMARY_MAX);
}
