/**
 * THAO TÁC TIN NHẮN của ERP Connect (mẫu màn 12 "Nhấn giữ tin nhắn", màn 3 ô tìm, màn 4/7 ô soạn): lưu tin, đánh dấu chưa đọc từ một tin, xoá với tôi,
 * thu hồi có hạn, mẫu trả lời nhanh "/" của nhân viên, tìm tin trên mọi hội thoại. Hai phía dùng CÙNG đường dẫn (khách `/api/connect/v1/chat/...`,
 * nhân viên `/api/platform/v1/connect/chat/...`); bảng ở migration core 0074 (`saved_messages`, `message_hides`, `quick_replies`, cột cấu hình ở `settings`).
 *
 * Route (cả hai phía, trừ khi ghi "nhân viên"):
 *  - `PUT messages/:id/save` → `ConnectSaveMessageResponse` · `DELETE messages/:id/save` → `ConnectSaveMessageResponse` (saved: false)
 *  - `GET saved-messages?conversationId=&before=&limit=` → `ConnectSavedMessagePage` (mới lưu trước; `before` = `nextBefore` của trang trước)
 *  - `POST messages/:id/hide` → 204 (Xoá với tôi: chỉ ẩn với chính người gọi)
 *  - `POST messages/:id/unread` → `ConnectMarkUnreadResponse` (Đánh dấu chưa đọc TỪ tin này, chỉ với chính người gọi)
 *  - `GET search?q=&before=&limit=` → `ConnectMessageSearchPage` (tìm tin trên mọi hội thoại của người gọi)
 *  - `GET search/files?q=&limit=` → `ConnectFileSearchPage` (tìm tệp theo tên trên mọi hội thoại của người gọi, không phân biệt dấu, so theo từ)
 *  - `GET message-settings` → khách: `CustomerMessageSettingsView`; nhân viên: `StaffMessageSettingsView`
 *  - nhân viên: `PUT message-settings` (quản trị) `Partial<ConnectMessageSettings>` → `StaffMessageSettingsView`
 *  - nhân viên: `GET quick-replies?q=` → `ConnectQuickReplyList` · `POST quick-replies` `SaveQuickReplyBody` → `ConnectQuickReply` ·
 *    `PATCH quick-replies/:id` `Partial<SaveQuickReplyBody>` → `ConnectQuickReply` · `DELETE quick-replies/:id` → 204
 * Thu hồi (`DELETE messages/:id`, có sẵn) nay chỉ được trong `recallWindowMinutes` phút sau khi gửi (409 quá hạn), trừ nhân viên có quyền `connect.message.recall_late`.
 * Mọi thao tác ghi phát `connect.conversation.changed` (`change: 'conversation'`, chỉ tới chính người làm) để các thiết bị khác của người đó tải lại.
 */
import type { ChatMemberView } from '@enterprise-platform/contracts-chat';
import type { ConversationKind, ConnectMessageView, CustomerAttachment } from './connect-contracts.js';

/** Quyền nhân viên mới của phần này (khai ở TENANT_PERMISSION_ACTIONS, nhóm "Khách hàng · ERP Connect", cấu hình trên web). */
export const CONNECT_MESSAGE_PERMISSIONS = {
  /** Quản lý mẫu trả lời nhanh DÙNG CHUNG của công ty (mẫu riêng thì ai chat với khách cũng tự tạo được). */
  quickReplyManage: 'connect.quick_reply.manage',
  /** Thu hồi tin của chính mình đã quá thời hạn thu hồi của công ty. */
  recallLate: 'connect.message.recall_late',
} as const;

/** Chữ hiện thay cho tin đã thu hồi (mẫu màn 12), cả hai phía và mobile. */
export const CONNECT_RECALLED_TEXT = 'Tin nhắn đã bị thu hồi';

/* ------------------------------------ Cấu hình theo công ty ------------------------------------ */

/** Cấu hình tin nhắn của công ty (Cài đặt Khách hàng); mặc định ở `DEFAULT_CONNECT_MESSAGE_SETTINGS`. */
export interface ConnectMessageSettings {
  /** Thu hồi được trong bao nhiêu phút sau khi gửi; 0 = không giới hạn. */
  readonly recallWindowMinutes: number;
  /** Số mẫu trả lời nhanh RIÊNG tối đa của mỗi nhân viên. */
  readonly quickReplyPersonalMax: number;
  /** Số mẫu trả lời nhanh DÙNG CHUNG tối đa của công ty. */
  readonly quickReplySharedMax: number;
  /** Số tin đã lưu tối đa của mỗi người (khách hoặc nhân viên). */
  readonly savedMessagesMax: number;
}

export const DEFAULT_CONNECT_MESSAGE_SETTINGS: ConnectMessageSettings = {
  recallWindowMinutes: 15,
  quickReplyPersonalMax: 100,
  quickReplySharedMax: 300,
  savedMessagesMax: 1000,
};

/** Khoảng cho phép của từng giá trị (máy chủ chặn ngoài khoảng bằng 400; giao diện dùng làm min/max của ô nhập). */
export const CONNECT_MESSAGE_SETTINGS_BOUNDS: Readonly<Record<keyof ConnectMessageSettings, { readonly min: number; readonly max: number }>> = {
  recallWindowMinutes: { min: 0, max: 10_080 },
  quickReplyPersonalMax: { min: 0, max: 1_000 },
  quickReplySharedMax: { min: 0, max: 5_000 },
  savedMessagesMax: { min: 10, max: 20_000 },
};

/** Phía khách CHỈ nhận thời hạn thu hồi (không có hạn mức hay quyền của nhân viên). */
export interface CustomerMessageSettingsView {
  readonly recallWindowMinutes: number;
}

export interface StaffMessageSettingsView extends ConnectMessageSettings {
  /** Đổi được cấu hình (quản trị công ty). */
  readonly canConfigure: boolean;
  /** Có quyền thu hồi quá hạn. */
  readonly canRecallLate: boolean;
  /** Có quyền quản lý mẫu trả lời nhanh dùng chung. */
  readonly canManageSharedQuickReplies: boolean;
}

/** Còn trong thời hạn thu hồi không (`windowMinutes` 0 = không giới hạn). Giao diện dùng để ẩn/tắt mục "Thu hồi với mọi người"; máy chủ kiểm lại. */
export function withinRecallWindow(createdAt: string | Date, windowMinutes: number, now: Date = new Date()): boolean {
  if (!(windowMinutes > 0)) return true;
  const at = typeof createdAt === 'string' ? Date.parse(createdAt) : createdAt.getTime();
  return Number.isFinite(at) && now.getTime() - at <= windowMinutes * 60_000;
}

/** "Thu hồi trong 15 phút sau khi gửi" / "Thu hồi không giới hạn thời gian". */
export function recallWindowText(windowMinutes: number): string {
  if (!(windowMinutes > 0)) return 'Thu hồi không giới hạn thời gian';
  if (windowMinutes % 1440 === 0) return `Thu hồi trong ${windowMinutes / 1440} ngày sau khi gửi`;
  if (windowMinutes % 60 === 0) return `Thu hồi trong ${windowMinutes / 60} giờ sau khi gửi`;
  return `Thu hồi trong ${windowMinutes} phút sau khi gửi`;
}

/* --------------------------------------- Lưu tin nhắn --------------------------------------- */

/** Hội thoại của một tin (đã lưu / kết quả tìm), tên như CHÍNH người xem thấy (tên gợi nhớ nếu có). */
export interface ConnectMessageConversationRef {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly title: string;
}

export interface ConnectSavedMessage {
  readonly message: ConnectMessageView;
  readonly conversation: ConnectMessageConversationRef;
  readonly savedAt: string;
}

export interface ConnectSavedMessagePage {
  readonly items: readonly ConnectSavedMessage[];
  readonly hasMore: boolean;
  /** Truyền vào `before` để lấy trang kế; null = hết. */
  readonly nextBefore: string | null;
}

export interface ConnectSaveMessageResponse {
  readonly messageId: string;
  readonly saved: boolean;
  readonly savedAt: string | null;
}

/* --------------------------------- Đánh dấu chưa đọc từ một tin --------------------------------- */

export interface ConnectMarkUnreadResponse {
  readonly conversationId: string;
  /** Số tin chưa đọc của người gọi sau khi đánh dấu (tin của chính mình không tính; hội thoại vẫn có dấu "chưa đọc"). */
  readonly unreadCount: number;
}

/* ------------------------------------ Tìm trên mọi hội thoại ------------------------------------ */

export const CONNECT_SEARCH_MIN_LENGTH = 2;

export interface ConnectMessageSearchHit {
  readonly message: ConnectMessageView;
  readonly conversation: ConnectMessageConversationRef;
}

export interface ConnectMessageSearchPage {
  readonly hits: readonly ConnectMessageSearchHit[];
  readonly hasMore: boolean;
  readonly nextBefore: string | null;
}

/** Tìm tệp: số tệp mới nhất (trên mọi hội thoại của người gọi) được xét tên, như chat nội bộ (`CHAT_FILE_SEARCH_SCAN`). */
export const CONNECT_FILE_SEARCH_SCAN = 3000;
export const CONNECT_FILE_SEARCH_PAGE = 30;
export const CONNECT_FILE_SEARCH_PAGE_MAX = 50;

/** Một tệp khớp tên (ô tìm danh sách chat, tab "File"): bấm thì mở đúng hội thoại và cuộn tới tin chứa tệp. */
export interface ConnectFileSearchHit {
  readonly conversation: ConnectMessageConversationRef;
  readonly messageId: string;
  readonly senderId: string;
  readonly senderType: 'staff' | 'customer' | 'system';
  readonly senderName: string;
  readonly createdAt: string;
  readonly attachment: CustomerAttachment;
}

export interface ConnectFileSearchPage {
  readonly hits: readonly ConnectFileSearchHit[];
  readonly hasMore: boolean;
}

/* ---------------------------------- Mẫu trả lời nhanh (nhân viên) ---------------------------------- */

export type QuickReplyScope = 'shared' | 'personal';

export const QUICK_REPLY_TITLE_MAX = 80;
export const QUICK_REPLY_BODY_MAX = 2000;
export const QUICK_REPLY_SHORTCUT_MAX = 30;

export interface ConnectQuickReply {
  readonly id: string;
  readonly scope: QuickReplyScope;
  readonly title: string;
  /** Nội dung có thể chứa biến `{ten_khach}`, `{ten_nhan_vien}`, `{ten_cong_ty}`, `{ngay}` (xem `expandQuickReply`). */
  readonly body: string;
  /** Từ gõ tắt sau "/" (chữ thường không dấu, số, `-`, `_`); null = chỉ tìm theo tên. */
  readonly shortcut: string | null;
  readonly updatedAt: string;
  /** Người gọi sửa/xoá được (mẫu riêng của mình; mẫu chung khi có quyền quản lý). */
  readonly canEdit: boolean;
}

export interface ConnectQuickReplyList {
  readonly items: readonly ConnectQuickReply[];
  readonly canManageShared: boolean;
}

export interface SaveQuickReplyBody {
  readonly title: string;
  readonly body: string;
  readonly shortcut?: string | null;
  /** Tạo mẫu dùng chung (cần quyền `connect.quick_reply.manage`); mặc định là mẫu riêng. Không đổi được sau khi tạo. */
  readonly shared?: boolean;
}

/** Biến chèn được trong mẫu (bảng chọn ở màn quản lý mẫu hiện các dòng này). */
export const QUICK_REPLY_VARIABLES = [
  { key: 'ten_khach', label: 'Tên khách' },
  { key: 'ten_nhan_vien', label: 'Tên nhân viên (bạn)' },
  { key: 'ten_cong_ty', label: 'Tên công ty' },
  { key: 'ngay', label: 'Ngày hôm nay' },
] as const;
export type QuickReplyVariable = (typeof QUICK_REPLY_VARIABLES)[number]['key'];

/**
 * Thay biến trong mẫu. Biến chưa biết giá trị: `{ten_khach}` thành "anh/chị", biến khác thành chuỗi rỗng; tên biến không có trong danh sách giữ nguyên chữ.
 * Không dùng HTML: kết quả là chữ thường, ô soạn hiện bằng text.
 */
export function expandQuickReply(body: string, values: Partial<Record<QuickReplyVariable, string | null | undefined>>, now: Date = new Date()): string {
  const fallback: Record<QuickReplyVariable, string> = {
    ten_khach: 'anh/chị',
    ten_nhan_vien: '',
    ten_cong_ty: '',
    ngay: `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`,
  };
  return body.replace(/\{([a-z_]+)\}/g, (whole, key: string) => {
    if (!(key in fallback)) return whole;
    const value = values[key as QuickReplyVariable];
    return value && value.trim() ? value.trim() : fallback[key as QuickReplyVariable];
  });
}

/** Bỏ dấu tiếng Việt, chữ thường (so khớp từ gõ tắt / tên mẫu không phân biệt dấu). */
export function foldQuickReplyText(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

/** Chuẩn hoá từ gõ tắt: không dấu, chữ thường, chỉ `a-z0-9-_`; rỗng = null. */
export function normalizeQuickReplyShortcut(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = foldQuickReplyText(value).trim().replace(/^\/+/, '').trim().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '').replace(/^-+|-+$/g, '').slice(0, QUICK_REPLY_SHORTCUT_MAX);
  return cleaned || null;
}

/**
 * Lọc mẫu theo chữ gõ sau "/": khớp đầu từ gõ tắt trước, rồi khớp trong tên/từ gõ tắt, rồi khớp trong nội dung; không phân biệt dấu và khoảng trắng.
 * Chuỗi rỗng = mọi mẫu (mẫu riêng trước mẫu chung, theo tên).
 */
export function filterQuickReplies<T extends Pick<ConnectQuickReply, 'title' | 'body' | 'shortcut' | 'scope'>>(items: readonly T[], query: string, limit = 8): T[] {
  const squash = (value: string) => foldQuickReplyText(value).replace(/\s+/g, '');
  const needle = squash(query);
  const ranked = items
    .map((item, index) => {
      const shortcut = item.shortcut ?? '';
      const title = squash(item.title);
      let rank = -1;
      if (!needle) rank = item.scope === 'personal' ? 0 : 1;
      else if (shortcut.startsWith(needle)) rank = 0;
      else if (title.startsWith(needle)) rank = 1;
      else if (shortcut.includes(needle) || title.includes(needle)) rank = 2;
      else if (squash(item.body).includes(needle)) rank = 3;
      return { item, rank, index };
    })
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.item.title.localeCompare(b.item.title, 'vi') || a.index - b.index);
  return ranked.slice(0, limit).map((entry) => entry.item);
}

/* ---------------------------------- Trạng thái đã gửi / đã xem ---------------------------------- */

export type ConnectReceiptState = 'sent' | 'delivered' | 'seen';

export interface ConnectMessageReceipt {
  readonly state: ConnectReceiptState;
  /** Người đã xem (khi `state = 'seen'`). */
  readonly readers: readonly string[];
}

export interface ConnectReceiptOptions {
  /**
   * Người này có cho người khác thấy "Đã xem" không (cài đặt riêng tư của người đọc). Vắng = có. Người tắt thì chỉ còn tính "đã nhận".
   * ĐIỂM MÓC cho phần quyền riêng tư (W1): mọi nơi vẽ "10:42 ✔✔ Đã xem" đi qua hàm này.
   */
  readonly showsReadReceipts?: (member: ChatMemberView) => boolean;
}

/**
 * Trạng thái tin CỦA MÌNH từ vị trí đọc của người khác trong hội thoại (`members` của trang tin): có người đọc tới sau lúc gửi = "Đã xem" (✔✔ Đã xem),
 * có thiết bị đã nhận = ✔✔, còn lại = ✔. Cùng quy tắc với `deliveryStatus` của chat nội bộ.
 */
export function connectReceiptOf(message: { readonly createdAt: string }, members: readonly ChatMemberView[], meId: string, options: ConnectReceiptOptions = {}): ConnectMessageReceipt {
  const me = meId.toLowerCase();
  const others = members.filter((member) => member.userId.toLowerCase() !== me);
  const shows = options.showsReadReceipts ?? (() => true);
  const readers = others.filter((member) => shows(member) && member.lastReadAt && member.lastReadAt >= message.createdAt).map((member) => member.userId);
  if (readers.length > 0) return { state: 'seen', readers };
  const delivered = others.some((member) => (member.lastDeliveredAt && member.lastDeliveredAt >= message.createdAt) || (member.lastReadAt && member.lastReadAt >= message.createdAt));
  return { state: delivered ? 'delivered' : 'sent', readers: [] };
}
