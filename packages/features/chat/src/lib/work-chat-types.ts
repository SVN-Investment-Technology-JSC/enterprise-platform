/**
 * Kiểu dữ liệu trao đổi công việc mà khung chat nội bộ dùng. Khai lại đúng hình dạng hợp đồng của Workspace
 * (`ChatInboxItem`, `ChatInboxPage`, `ChatInboxUnread`, `ChatMessage`, `ChatThread` trong `contracts-workspace`):
 * feature chat là phần lõi nên không phụ thuộc gói Workspace; hai bên khớp nhau qua API.
 */
export interface WorkInboxItem {
  readonly channelId: string;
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
}

/** Tuỳ chọn riêng của người dùng cho một kênh công việc (`PATCH chat-inbox/:workItemId/prefs`). */
export interface WorkInboxPrefsPatch {
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly mutedUntil?: string | null;
  readonly markedUnread?: boolean;
  readonly hidden?: boolean;
}

export interface WorkInboxPage {
  readonly items: readonly WorkInboxItem[];
  readonly hasMore: boolean;
  readonly nextBefore: string | null;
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
}

export interface WorkChatThread {
  readonly messages: readonly WorkChatMessage[];
  readonly hasMore?: boolean;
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
  readonly change: 'created' | 'edited' | 'deleted' | 'read';
  readonly actorUserId: string;
}

/** Địa chỉ trang công việc trong Workspace (mở đúng công việc của dự án). */
export function workItemUrl(item: Pick<WorkInboxItem, 'projectId' | 'workItemId'>): string {
  return `/modules/workspace?project=${encodeURIComponent(item.projectId)}#projects/work-item/${encodeURIComponent(item.workItemId)}`;
}
