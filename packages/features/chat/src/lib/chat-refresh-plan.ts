import type { CoreChatChange } from '@enterprise-platform/contracts-chat';

/**
 * Tín hiệu `core.chat.changed` cần làm mới danh sách hội thoại theo cách nào.
 *  - `none`: không đổi gì trong danh sách (đã đọc/đã nhận của người khác, thả cảm xúc).
 *  - `conversation`: chỉ làm mới đúng cuộc có tín hiệu (một truy vấn nhẹ, ~2 ms thay vì cả danh sách ~10-50 ms).
 *  - `full`: tải lại cả danh sách (tuỳ chọn riêng đổi, cuộc chưa có trong danh sách...).
 *
 * Vì sao có hàm này: mỗi tin nhắn tới làm MỌI người đang trực tuyến của cuộc gọi API; nếu mỗi lần đều tải lại cả danh sách
 * thì một tin ở cuộc chung toàn công ty bằng hàng trăm lần tải danh sách. Tín hiệu "đã đọc", "đã nhận" và cảm xúc còn nhiều hơn
 * tin nhắn (mỗi người đọc là một tín hiệu cho cả nhóm) mà không làm đổi dòng nào trong danh sách.
 */
export type ListRefreshPlan = 'none' | 'conversation' | 'full';

export function planListRefresh(change: CoreChatChange | string, conversationKnown: boolean, byMe = false): ListRefreshPlan {
  switch (change) {
    case 'read':
      // CHÍNH MÌNH đọc ở thiết bị khác (web, app, trợ lý): số chưa đọc của cuộc đó đổi, phải làm mới đúng cuộc đó để mọi nơi đồng bộ.
      // Người khác đọc thì danh sách của mình không đổi dòng nào.
      return byMe && conversationKnown ? 'conversation' : 'none';
    case 'delivered':
    case 'reaction.changed':
      return 'none';
    case 'location.updated':
      // Vị trí trực tiếp đổi liên tục: chỉ khung tin đang mở tải lại tin đó, danh sách hội thoại không đổi dòng nào.
      return 'none';
    case 'message.created':
      // Cuộc chưa có trong danh sách (cuộc mới, hoặc đang ẩn rồi có tin mới) vẫn lấy riêng được: máy chủ trả đúng cuộc đó.
      return 'conversation';
    case 'message.edited':
    case 'message.deleted':
    case 'conversation.updated':
    case 'members.changed':
      // Cuộc chưa thấy trong danh sách có thể đang ẩn: chỉ tải lại cả danh sách (có luật ẩn) mới biết có nên hiện lại không.
      return conversationKnown ? 'conversation' : 'full';
    default:
      return 'full';
  }
}

/** Quá số cuộc này cần làm mới cùng lúc thì tải cả danh sách một lần còn rẻ hơn nhiều lần tải riêng. */
export const MAX_SINGLE_REFRESHES = 6;

/** Gộp các cuộc cần làm mới trong một nhịp: `full` nếu có yêu cầu tải cả danh sách hoặc quá nhiều cuộc. */
export function coalesceRefresh(input: { readonly full: boolean; readonly conversationIds: ReadonlySet<string> }):
  | { readonly kind: 'full' }
  | { readonly kind: 'conversations'; readonly ids: readonly string[] }
  | { readonly kind: 'none' } {
  if (input.full || input.conversationIds.size > MAX_SINGLE_REFRESHES) return { kind: 'full' };
  if (input.conversationIds.size === 0) return { kind: 'none' };
  return { kind: 'conversations', ids: [...input.conversationIds] };
}

/** Sau khi mất rồi có lại kết nối, hàng trăm máy cùng tải lại một lúc: rải đều trong khoảng này. */
export const RECONNECT_JITTER_MS = 2_000;

export function reconnectDelay(random: () => number = Math.random): number {
  return Math.floor(random() * RECONNECT_JITTER_MS);
}

/** Tải lại khi tab hiện trở lại chỉ cần nếu lần tải gần nhất đã cũ (tín hiệu vẫn tới khi tab ẩn nên danh sách vẫn mới). */
export const VISIBLE_REFRESH_MIN_AGE_MS = 30_000;

export function shouldRefreshOnVisible(lastRefreshAt: number, now: number): boolean {
  return now - lastRefreshAt >= VISIBLE_REFRESH_MIN_AGE_MS;
}

/** Chờ tối đa bấy nhiêu mili giây kể từ tín hiệu đầu tiên của một đợt trước khi làm mới, dù tín hiệu vẫn tới liên tục. */
export const REFRESH_MAX_WAIT_MS = 2_000;

/**
 * Thời gian chờ trước khi làm mới: `delayMs` (debounce cuối) nhưng không quá `REFRESH_MAX_WAIT_MS` kể từ `firstPendingAt`.
 * Debounce cuối đơn thuần bị "đói" khi tin tới dày hơn `delayMs` (cuộc chung ~10 tin/giây trở lên): số chưa đọc không bao giờ
 * cập nhật cho tới khi cuộc chung im lặng. `firstPendingAt` là 0 khi chưa có đợt nào đang chờ.
 */
export function refreshDelay(delayMs: number, firstPendingAt: number, now: number): number {
  if (firstPendingAt <= 0) return delayMs;
  return Math.max(0, Math.min(delayMs, REFRESH_MAX_WAIT_MS - (now - firstPendingAt)));
}
