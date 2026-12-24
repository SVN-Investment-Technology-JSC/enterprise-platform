import { isChatCompanyWide, type ChatConversationView } from '@enterprise-platform/contracts-chat';
import type { ComponentType } from 'react';
import { comparePinned } from './conversation-prefs';

/**
 * NGUỒN HỘI THOẠI NGOÀI chen vào danh sách "Tin nhắn" của khung chat nội bộ, do MỘT nơi khác đăng ký (SVN Connect: hội thoại với khách CỦA MÌNH, nhãn "Khách").
 * Khung chat không biết gì về nơi đăng ký (không phụ thuộc ngược): chưa ai đăng ký thì danh sách, thanh công cụ và khung đang mở y như trước.
 * Nguồn tự lo dữ liệu (tải, realtime, quyền); khung chat chỉ xếp chung theo thời gian, vẽ dòng có nhãn và nhường khung bên phải cho `Thread` khi mở một mục.
 */
export interface ChatListItem {
  readonly id: string;
  readonly title: string;
  /** Dòng phụ (tin cuối, "Chưa mở link"...). */
  readonly preview: string;
  readonly lastMessageAt: string | null;
  readonly createdAt: string;
  readonly pinnedAt?: string | null;
  readonly unreadCount: number;
  readonly muted?: boolean;
  /** Nhãn ngắn cạnh tên, ví dụ "Khách". */
  readonly tag: string;
  /** Giải thích nhãn (tooltip). */
  readonly tagTitle?: string;
}

/** Người đang dùng khung chat (mã + tên hiển thị) cho nguồn ngoài. */
export interface ChatListViewer {
  readonly userId: string;
  readonly name: string;
}

export interface ChatListSource {
  readonly key: string;
  /**
   * Thành phần vô hình do ChatProvider dựng SUỐT khi nguồn đã đăng ký (kể cả lúc khung chat đóng): tải các mục, tự làm mới (realtime + dự phòng) và báo qua
   * `onItems`. Số chưa đọc của các mục (trừ mục đã tắt thông báo) cộng vào chấm đỏ của biểu tượng chat; số chưa đọc của một mục tăng thì trang báo tin mới như chat
   * nội bộ. `version` tăng = tải lại ngay (sau khi mời khách, đọc tin...).
   */
  readonly Loader: ComponentType<{ readonly onItems: (items: readonly ChatListItem[]) => void; readonly version: number; readonly me: ChatListViewer }>;
  /** Nút ở thanh công cụ của danh sách (ví dụ "Mời khách"). `onOpen` mở một mục; `onChanged` xin tải lại danh sách. */
  readonly Toolbar?: ComponentType<{ readonly onOpen: (id: string) => void; readonly onChanged: () => void; readonly me: ChatListViewer }>;
  /**
   * Khung hội thoại bên phải khi mở một mục. `onOpen` (tuỳ chọn) chuyển khung sang một hội thoại khác của cùng nguồn (ví dụ nhóm vừa tạo từ cột thông tin khách),
   * kể cả khi hội thoại đó không có trong danh sách.
   */
  readonly Thread: ComponentType<{ readonly id: string; readonly me: ChatListViewer; readonly onBack: () => void; readonly onChanged: () => void; readonly onOpen?: (id: string) => void }>;
}

let current: ChatListSource | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of [...listeners]) listener();
}

/** Đăng ký (hoặc thay) nguồn hội thoại ngoài; trả hàm gỡ. */
export function registerChatListSource(source: ChatListSource): () => void {
  current = source;
  publish();
  return () => {
    if (current === source) {
      current = null;
      publish();
    }
  };
}

export function subscribeChatListSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getChatListSourceSnapshot(): ChatListSource | null {
  return current;
}

/** Chỉ cho kiểm thử. */
export function resetChatListSourceForTest(): void {
  current = null;
  publish();
}

export type ChatListRow = { readonly type: 'chat'; readonly conversation: ChatConversationView } | { readonly type: 'external'; readonly item: ChatListItem };

/**
 * Xếp chung hội thoại nội bộ và mục ngoài theo đúng luật của danh sách chat (`compareConversations`): cuộc chung toàn công ty đầu tiên, rồi cuộc đã ghim,
 * rồi tin mới nhất; cuộc chưa có tin xếp sau theo lúc tạo. `byTime` = false (đang tìm): giữ thứ tự xếp hạng của hội thoại nội bộ, mục ngoài khớp tên nối sau.
 */
export function mergeChatRows(conversations: readonly ChatConversationView[], external: readonly ChatListItem[], byTime = true): ChatListRow[] {
  const rows: ChatListRow[] = [...conversations.map((conversation) => ({ type: 'chat' as const, conversation })), ...external.map((item) => ({ type: 'external' as const, item }))];
  if (!byTime || external.length === 0) return rows;
  const key = (row: ChatListRow) =>
    row.type === 'chat'
      ? { company: isChatCompanyWide(row.conversation), pinnedAt: row.conversation.pinnedAt ?? null, at: row.conversation.lastMessageAt, createdAt: row.conversation.createdAt }
      : { company: false, pinnedAt: row.item.pinnedAt ?? null, at: row.item.lastMessageAt, createdAt: row.item.createdAt };
  return rows
    .map((row, index) => ({ row, index, k: key(row) }))
    .sort((x, y) => {
      if (x.k.company !== y.k.company) return x.k.company ? -1 : 1;
      const pinned = comparePinned(x.k, y.k);
      if (pinned !== 0) return pinned;
      if (x.k.at && y.k.at) return y.k.at.localeCompare(x.k.at) || x.index - y.index;
      if (x.k.at) return -1;
      if (y.k.at) return 1;
      return y.k.createdAt.localeCompare(x.k.createdAt) || x.index - y.index;
    })
    .map((entry) => entry.row);
}
