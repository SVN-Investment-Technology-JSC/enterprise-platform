import type { ChatSearchProvider } from './global-search';
import { isChatCompanyWide, type ChatConversationView } from '@enterprise-platform/contracts-chat';
import type { ComponentType, ReactNode } from 'react';
import { comparePinned, type MenuItemSpec } from './conversation-prefs';

/**
 * NGUỒN HỘI THOẠI NGOÀI chen vào danh sách "Tin nhắn" của khung chat nội bộ, do MỘT nơi khác đăng ký (ERP Connect: hội thoại với khách CỦA MÌNH, nhãn "Khách").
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
  /*
   * Các trường dưới đây đều tuỳ chọn: nguồn cũ không điền thì dòng và menu y như trước. Nguồn có `actions` điền thêm để dòng và menu giống hội thoại nội bộ.
   */
  /** 'direct' (1-1, mặc định) hoặc 'group' (nhóm): quyết định các mục menu (Đổi tên gợi nhớ / Đổi tên nhóm, Rời nhóm...). */
  readonly kind?: 'direct' | 'group';
  /** Tên gợi nhớ mình đặt (chỉ mình thấy). Có thì `title` đã là tên gợi nhớ và `realTitle` là tên thật. */
  readonly alias?: string | null;
  /** Tên thật khi `title` đang là tên gợi nhớ: tooltip "tên gợi nhớ (tên thật)", ô tìm khớp cả hai. */
  readonly realTitle?: string | null;
  /** Tắt thông báo tạm thời đến lúc này (ISO); hết hạn là tự bật lại (như `ChatConversationView.mutedUntil`). */
  readonly mutedUntil?: string | null;
  /** Đã "Đánh dấu chưa đọc" (chấm xanh khi không có tin chưa đọc). */
  readonly markedUnread?: boolean;
  /** Số tin chưa đọc có nhắc tên mình (huy hiệu @; vẫn tính khi đã tắt thông báo). */
  readonly mentionCount?: number;
  /** Vai trò của mình trong nhóm: chỉ trưởng nhóm có "Giải tán nhóm". */
  readonly myRole?: 'owner' | 'deputy' | 'member' | null;
  /** Nhóm đã giải tán: còn xem lịch sử, không đổi tên/rời/giải tán nữa. */
  readonly dissolved?: boolean;
  /** 1-1: được thêm người này vào nhóm (menu "Thêm vào nhóm", cần `actions.AddToGroup`). */
  readonly canAddToGroup?: boolean;
  /** Phiên bản ảnh nhóm (nhóm có ảnh thật); đổi thì nguồn vẽ lại ảnh ở dòng (`ChatListSource.renderAvatar`). */
  readonly avatarVersion?: number | null;
  /** 1-1: khoá màu ảnh chữ ở dòng (vd. mã khách) để dòng cùng màu với đầu khung chat và bong bóng của người đó; vắng thì theo mã dòng. */
  readonly avatarSeed?: string | null;
}

/** Tuỳ chọn riêng của người xem với một mục ngoài: như `UpdateChatConversationRequest` của chat nội bộ, cộng tên gợi nhớ (null là xoá). */
export interface ChatListPrefsPatch {
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly mutedUntil?: string | null;
  readonly markedUnread?: boolean;
  readonly hidden?: boolean;
  readonly alias?: string | null;
}

/**
 * Thao tác của nguồn ngoài trên một mục, để menu ⋯/chuột phải của dòng có ĐÚNG các mục, nhãn, thứ tự và hộp xác nhận như hội thoại nội bộ (ghim, tắt thông báo
 * có hạn, đánh dấu chưa đọc, tên gợi nhớ, ẩn, xoá lịch sử, xoá hội thoại, rời/giải tán nhóm) và nút "Đánh dấu đã đọc tất cả" của tab Khách hàng. Hàm nào vắng
 * thì mục đó không hiện. Lỗi: ném `Error` có câu tiếng Việt, khung chat báo lên.
 */
export interface ChatListActions {
  readonly setPrefs: (id: string, patch: ChatListPrefsPatch) => Promise<void>;
  /** "Đánh dấu đã đọc" (đọc hết tin, bỏ dấu chưa đọc). */
  readonly markRead: (id: string) => Promise<void>;
  /** "Đánh dấu đã đọc tất cả" các mục của nguồn; trả số hội thoại đã đánh dấu. */
  readonly readAll?: () => Promise<number>;
  /** Xoá lịch sử phía mình (người khác vẫn thấy đủ), vẫn ở lại hội thoại. */
  readonly clearHistory?: (id: string) => Promise<void>;
  /** Xoá hội thoại phía mình (xoá lịch sử và ẩn khỏi danh sách). */
  readonly remove?: (id: string) => Promise<void>;
  readonly renameGroup?: (id: string, title: string) => Promise<void>;
  readonly leave?: (id: string) => Promise<void>;
  /** Giải tán nhóm (chỉ trưởng nhóm). */
  readonly dissolve?: (id: string) => Promise<void>;
  /** Mục riêng của nguồn cho một dòng (nhân viên với khách: chuyển phụ trách, chia sẻ, thông tin khách…): đứng sau "Ẩn trò chuyện", trước vạch đỏ. */
  readonly menuExtras?: (item: ChatListItem) => readonly MenuItemSpec[];
  /** Hộp "Thêm vào nhóm" của nguồn cho mục 1-1 có `canAddToGroup`. */
  readonly AddToGroup?: ComponentType<{
    readonly item: ChatListItem;
    readonly me: ChatListViewer;
    readonly onOpen: (id: string) => void;
    readonly onChanged: () => void;
    readonly onClose: () => void;
  }>;
}

/** Người đang dùng khung chat (mã + tên hiển thị) cho nguồn ngoài. */
export interface ChatListViewer {
  readonly userId: string;
  readonly name: string;
}

/**
 * Nguồn tự xin báo MỘT tin cho mục không làm tăng số của `onItems` (vd. ERP Connect: tin khách ở "Chờ nhận" người giữ Hộp thư chung được báo, cuộc gọi nhỡ của
 * khách): máy chủ đã chọn đúng người được báo. Khung chat báo như tin chat nội bộ (toast/thông báo Windows, âm báo, nháy tiêu đề), trừ khi đang nhìn đúng mục đó.
 */
export interface ChatListAlert {
  readonly item: ChatListItem;
  /** Khoá chống báo trùng giữa các tab (vd. mã tin). */
  readonly id: string;
  /** Vắng: "<tên mục> · <nhãn>". */
  readonly title?: string;
  /** Vắng: dòng phụ của mục. */
  readonly body?: string;
}

export interface ChatListSource {
  readonly key: string;
  /**
   * Mã `id` có phải một mục của nguồn không (máy chủ kiểm quyền), dùng khi khung chat được bảo mở một mã không có ở danh sách nội bộ lẫn danh sách của nguồn
   * (trợ lý máy tính mở `?conversation=<id>` của hội thoại khách ở "Chờ nhận"...). Vắng: chỉ mở được mục đang có trong danh sách.
   */
  readonly claims?: (id: string) => Promise<boolean>;
  /** Ảnh ở dòng của nguồn (vd. ảnh nhóm khách thật); trả `null` thì dùng ảnh mặc định (biểu tượng nhóm / chữ viết tắt). */
  readonly renderAvatar?: (item: ChatListItem, size: number) => ReactNode;
  /**
   * Thành phần vô hình do ChatProvider dựng SUỐT khi nguồn đã đăng ký (kể cả lúc khung chat đóng): tải các mục, tự làm mới (realtime + dự phòng) và báo qua
   * `onItems`. Số chưa đọc của các mục (trừ mục đã tắt thông báo) cộng vào chấm đỏ của biểu tượng chat; số chưa đọc của một mục tăng thì trang báo tin mới như chat
   * nội bộ. `version` tăng = tải lại ngay (sau khi mời khách, đọc tin...).
   */
  readonly Loader: ComponentType<{
    readonly onItems: (items: readonly ChatListItem[]) => void;
    readonly version: number;
    readonly me: ChatListViewer;
    /**
     * Danh sách đang XEM theo bộ lọc của nguồn (`Filter`), khác `onItems` (mục của mình: chấm đỏ, báo tin mới). `null` = xem đúng các mục của `onItems`.
     * Ví dụ ERP Connect: bộ lọc "Chờ nhận" / "Tất cả" / "Đã xong" hiện hội thoại không phải của mình nhưng không cộng vào chấm đỏ.
     */
    readonly onView?: (items: readonly ChatListItem[] | null) => void;
    /** Báo một tin không làm tăng số của `onItems` ({@link ChatListAlert}). */
    readonly onNotice?: (notice: ChatListAlert) => void;
  }>;
  /** Bộ lọc gọn đầu tab Khách hàng (vd. Của tôi | Chờ nhận | Tất cả | Đã xong); nguồn tự giữ lựa chọn và báo danh sách qua `Loader.onView`. */
  readonly Filter?: ComponentType<{ readonly me: ChatListViewer; readonly onChanged: () => void }>;
  /** Nút ở thanh công cụ của danh sách (ví dụ "Mời khách"). `onOpen` mở một mục; `onChanged` xin tải lại danh sách. */
  readonly Toolbar?: ComponentType<{
    readonly onOpen: (id: string) => void;
    readonly onChanged: () => void;
    readonly me: ChatListViewer;
    /** Mục chung của khung chat (Đánh dấu đã đọc tất cả khi cột hẹp, Cài đặt chat) để nguồn gộp vào menu ⋯ của nó (một nút ⋯ duy nhất). */
    readonly menuItems?: readonly MenuItemSpec[];
  }>;
  /**
   * Khung hội thoại bên phải khi mở một mục. `onOpen` (tuỳ chọn) chuyển khung sang một hội thoại khác của cùng nguồn (ví dụ nhóm vừa tạo từ cột thông tin khách),
   * kể cả khi hội thoại đó không có trong danh sách.
   */
  readonly Thread: ComponentType<{ readonly id: string; readonly me: ChatListViewer; readonly onBack: () => void; readonly onChanged: () => void; readonly onOpen?: (id: string) => void }>;
  /** Thao tác trên từng mục (menu như hội thoại nội bộ). Vắng: menu của dòng chỉ có "Mở trò chuyện" như trước. */
  readonly actions?: ChatListActions;
  /**
   * Ô tìm của tab Khách hàng y như tab Nội bộ (Tất cả · Liên hệ · Tin nhắn · File): tin và tệp trên các mục của nguồn, tìm trên máy chủ, không phân biệt dấu.
   * `focus` xin khung của nguồn cuộn tới tin (gọi trước khi mở mục; khung đang mở đúng mục đó cũng nhận). Vắng: tab Khách hàng chỉ lọc theo tên như cũ.
   */
  readonly search?: ChatListSearch;
}

export interface ChatListSearch extends ChatSearchProvider {
  readonly focus: (id: string, messageId: string) => void;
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
 * rồi tin mới nhất; cuộc nội bộ chưa có tin xếp sau theo lúc tạo. Mục ngoài (hội thoại khách) chưa có tin — vd khách chưa mở link mời —
 * lấy lúc tạo (lúc mời) làm mốc và xếp chung theo mới nhất, không dồn xuống cuối. `byTime` = false (đang tìm): giữ thứ tự xếp hạng của hội thoại nội bộ, mục ngoài khớp tên nối sau.
 */
export function mergeChatRows(conversations: readonly ChatConversationView[], external: readonly ChatListItem[], byTime = true): ChatListRow[] {
  const rows: ChatListRow[] = [...conversations.map((conversation) => ({ type: 'chat' as const, conversation })), ...external.map((item) => ({ type: 'external' as const, item }))];
  if (!byTime || external.length === 0) return rows;
  const key = (row: ChatListRow) =>
    row.type === 'chat'
      ? { company: isChatCompanyWide(row.conversation), pinnedAt: row.conversation.pinnedAt ?? null, at: row.conversation.lastMessageAt, createdAt: row.conversation.createdAt }
      : { company: false, pinnedAt: row.item.pinnedAt ?? null, at: row.item.lastMessageAt ?? row.item.createdAt, createdAt: row.item.createdAt };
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
