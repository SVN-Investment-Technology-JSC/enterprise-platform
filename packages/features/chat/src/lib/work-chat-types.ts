import type { ChatReaction } from '@enterprise-platform/contracts-chat';

/**
 * Kiểu dữ liệu trao đổi công việc mà khung chat nội bộ dùng. Khai lại đúng hình dạng hợp đồng của Workspace
 * (`ChatInboxItem`, `ChatInboxPage`, `ChatInboxUnread`, `ChatMessage`, `ChatThread` trong `contracts-workspace`):
 * feature chat là phần lõi nên không phụ thuộc gói Workspace; hai bên khớp nhau qua API.
 */
export interface WorkInboxItem {
  readonly channelId: string;
  /** `project`: trao đổi CHUNG của dự án (không gắn việc nào); thiếu = `work_item`. */
  readonly kind?: 'work_item' | 'project';
  /** Kênh công việc: id công việc. Kênh dự án: id DỰ ÁN. */
  readonly workItemId: string;
  readonly workItemCode: string;
  readonly workItemTitle: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly lastMessage: {
    readonly id: string;
    readonly senderId: string;
    readonly body: string;
    readonly isDeleted: boolean;
    readonly hasAttachment: boolean;
    readonly createdAt: string;
    /** Tin có nhắc người xem (`@tên`, `@all`): kênh đang tắt thông báo vẫn báo. */
    readonly mentionsMe?: boolean;
  } | null;
  readonly lastMessageAt: string;
  readonly unread: number;
  readonly unreadMentions: number;
  /** Tắt thông báo kênh này (vô thời hạn hoặc còn trong `mutedUntil`). */
  readonly muted: boolean;
  readonly mutedUntil: string | null;
  /** Ghim lên đầu hộp thư: thời điểm ghim; null là không ghim. */
  readonly pinnedAt: string | null;
  /** Người dùng tự đánh dấu chưa đọc. */
  readonly markedUnread: boolean;
  /** Tên gợi nhớ do chính mình đặt cho cuộc trao đổi này (chỉ mình thấy); null/vắng là chưa đặt. */
  readonly alias?: string | null;
}

/** Tuỳ chọn riêng của người dùng cho một kênh công việc (`PATCH chat-inbox/:workItemId/prefs`). */
export interface WorkInboxPrefsPatch {
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly mutedUntil?: string | null;
  readonly markedUnread?: boolean;
  readonly hidden?: boolean;
  /** Tên gợi nhớ (≤ 100 ký tự); null hoặc rỗng là xoá. */
  readonly alias?: string | null;
}

export interface WorkInboxPage {
  readonly items: readonly WorkInboxItem[];
  readonly hasMore: boolean;
  readonly nextBefore: string | null;
  /** Chỉ có khi xin theo số trang: tổng số kênh khớp bộ lọc, trang thực trả về (máy chủ lùi về trang cuối nếu xin quá), số trang. */
  readonly total?: number;
  readonly page?: number;
  readonly pageCount?: number;
  readonly pageSize?: number;
}

/** Một nhóm của hộp thư gom theo dự án (khớp `ChatInboxGroup` của `GET chat-inbox/groups`): một dòng cho mỗi dự án, kênh con nằm trong. */
export interface WorkInboxGroup {
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly lastMessageAt: string;
  readonly lastMessage: WorkInboxItem['lastMessage'];
  /** Kênh chứa tin mới nhất, để dòng dự án ghi "CV005: ...". */
  readonly lastChannel: {
    readonly kind: 'work_item' | 'project';
    readonly workItemId: string;
    readonly workItemCode: string;
    readonly workItemTitle: string;
  };
  /** Tổng chưa đọc (kênh tắt thông báo chỉ tính tin nhắc đích danh). */
  readonly unread: number;
  readonly unreadMentions: number;
  readonly markedUnread: boolean;
  readonly muted: boolean;
  readonly pinnedAt: string | null;
  readonly channelCount: number;
  /** "Trao đổi chung" của dự án; null nếu chưa có hoặc không khớp bộ lọc. */
  readonly general: WorkInboxItem | null;
  /** Kênh của các công việc con. */
  readonly items: readonly WorkInboxItem[];
}

export interface WorkInboxGroupPage {
  readonly groups: readonly WorkInboxGroup[];
  readonly hasMore: boolean;
  readonly total: number;
  readonly channelTotal: number;
  readonly page: number;
  readonly pageCount: number;
  readonly pageSize: number;
}

/** Lọc nhanh của tab: tất cả, chỉ kênh còn chưa đọc, chỉ kênh có người nhắc tên mình (khớp `ChatInboxFilter`). */
export type WorkInboxFilter = 'all' | 'unread' | 'mentions';

/** Dự án có trao đổi trong hộp thư, cho ô lọc theo dự án (khớp `ChatInboxProject`). */
export interface WorkInboxProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface WorkInboxPageQuery {
  readonly page: number;
  readonly limit: number;
  readonly q?: string;
  readonly filter?: WorkInboxFilter;
  readonly projectId?: string;
}

export interface WorkInboxUnread {
  readonly total: number;
  readonly mentions: number;
  readonly channels: number;
}

export interface WorkChatMessage {
  readonly id: string;
  readonly channelId: string;
  readonly parentId?: string;
  readonly body: string;
  readonly mentions: readonly string[];
  readonly attachmentDocumentId?: string;
  readonly attachmentDocumentIds?: readonly string[];
  readonly isEdited: boolean;
  readonly isDeleted: boolean;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Tin được trích dẫn khi "Trả lời" (khai lại `ChatMessageQuote`); vắng ở dữ liệu chưa có migration 0045. */
  readonly replyTo?: WorkChatQuote | null;
  /** Cảm xúc đã thả, gom theo loại (khai lại `ChatReactionSummary`). */
  readonly reactions?: readonly WorkChatReactionSummary[];
}

export interface WorkChatQuote {
  readonly id: string;
  readonly createdBy: string;
  readonly excerpt: string;
  readonly isDeleted: boolean;
  readonly hasAttachment: boolean;
}

export interface WorkChatReactionSummary {
  readonly reaction: ChatReaction;
  readonly userIds: readonly string[];
}

/** Mỗi người đã đọc tới tin nào (`messageId` vắng nếu mốc đọc cũ hơn mọi tin còn lại). */
export interface WorkChatReader {
  readonly userId: string;
  readonly messageId?: string;
}

export interface WorkChatPin {
  readonly message: WorkChatMessage;
  readonly pinnedBy: string;
  readonly pinnedAt: string;
}

export interface WorkChatThread {
  readonly messages: readonly WorkChatMessage[];
  readonly hasMore?: boolean;
  /** Chỉ có ở trang mới nhất. */
  readonly readers?: readonly WorkChatReader[];
  readonly pins?: readonly WorkChatPin[];
  /** Chỉ có khi xin theo `until`: danh sách bắt đầu đúng từ tin đó. */
  readonly focusFound?: boolean;
}

export interface WorkChatSearchPage {
  readonly messages: readonly WorkChatMessage[];
  readonly hasMore: boolean;
}

/** Tin hiện trong khung nhắn nhanh được sửa trong chừng này phút (khớp `CHAT_EDIT_WINDOW_MINUTES` của Workspace). */
export const WORK_CHAT_EDIT_WINDOW_MINUTES = 15;

/** Tín hiệu realtime "luồng chat Workspace có thay đổi" (khớp `WorkspaceChatSignal`). */
export interface WorkChatSignal {
  readonly channelId: string;
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  readonly projectId: string;
  readonly messageId: string;
  /** `prefs`: tuỳ chọn riêng của chính mình (ghim, tắt thông báo, ẩn...) đổi ở tab/thiết bị khác; không có tin kèm theo. */
  readonly change: 'created' | 'edited' | 'deleted' | 'read' | 'prefs';
  readonly actorUserId: string;
}

/** Loại đối tượng của kênh (`work_item` hoặc `project`) để gọi API luồng tin. */
export function workEntityType(item: Pick<WorkInboxItem, 'kind'> | undefined): 'work_item' | 'project' {
  return item?.kind === 'project' ? 'project' : 'work_item';
}

/**
 * Tiêu đề của cuộc chat đó (KHÔNG kèm tên dự án; tên dự án là dòng phụ/ngữ cảnh): `CV045 · Tên việc`, hoặc `Trao đổi chung` cho kênh chung của dự án.
 * Chỗ cần phân biệt dự án (hộp xác nhận xoá, tin chuyển tiếp) dùng `workItemQualifiedLabel`.
 */
export function workItemLabel(item: Pick<WorkInboxItem, 'kind' | 'workItemCode' | 'workItemTitle'>): string {
  return item.kind === 'project' ? 'Trao đổi chung' : `${item.workItemCode} · ${item.workItemTitle}`;
}

/** Như `workItemLabel` nhưng kênh chung kèm tên dự án ("Trao đổi chung · Tên dự án") để phân biệt ngoài ngữ cảnh. */
export function workItemQualifiedLabel(item: Pick<WorkInboxItem, 'kind' | 'workItemCode' | 'workItemTitle' | 'projectName'>): string {
  return item.kind === 'project' ? `Trao đổi chung · ${item.projectName}` : workItemLabel(item);
}

/** Địa chỉ trang DỰ ÁN thật trong Workspace (mở dự án ở tab Công việc), không phải trang "Công việc của tôi". */
export function projectUrl(projectId: string): string {
  const id = encodeURIComponent(projectId);
  return `/modules/workspace?project=${id}#projects/project/${id}`;
}

/** Địa chỉ chi tiết công việc (`#projects/work-item/{id}`); với kênh chung của dự án (`kind: 'project'`) là trang dự án. */
export function workItemUrl(item: Pick<WorkInboxItem, 'projectId' | 'workItemId'> & { readonly kind?: 'work_item' | 'project' }): string {
  if (item.kind === 'project') return projectUrl(item.projectId);
  return `/modules/workspace?project=${encodeURIComponent(item.projectId)}#projects/work-item/${encodeURIComponent(item.workItemId)}`;
}
