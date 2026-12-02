import type {
  WorkspaceChatReminderAudience,
  WorkspaceChatReminderRepeat,
} from '@enterprise-platform/contracts-workspace';

export const WORKSPACE_CHAT_REMINDER_STORE = 'WORKSPACE_CHAT_REMINDER_STORE';

export type ReminderEntityType = 'work_item' | 'project';

/** Một dòng `workspace_schema.chat_reminders` (migration 0047). */
export interface StoredChatReminder {
  readonly id: string;
  readonly entityType: ReminderEntityType;
  readonly entityId: string;
  readonly projectId: string;
  readonly messageId: string | null;
  readonly title: string;
  readonly anchorAt: Date;
  readonly remindAt: Date;
  readonly repeat: WorkspaceChatReminderRepeat;
  readonly audience: WorkspaceChatReminderAudience;
  readonly createdBy: string;
  readonly createdByName: string;
  readonly firedAt: Date | null;
  readonly doneAt: Date | null;
}

export interface NewChatReminder {
  readonly id: string;
  readonly entityType: ReminderEntityType;
  readonly entityId: string;
  readonly projectId: string;
  readonly messageId: string | null;
  readonly title: string;
  readonly anchorAt: Date;
  readonly remindAt: Date;
  readonly repeat: WorkspaceChatReminderRepeat;
  readonly audience: WorkspaceChatReminderAudience;
  readonly createdBy: string;
  readonly createdByName: string;
}

export interface ChatReminderPatch {
  readonly title?: string;
  readonly audience?: WorkspaceChatReminderAudience;
  readonly timing?: { readonly anchorAt: Date; readonly remindAt: Date; readonly repeat: WorkspaceChatReminderRepeat };
  readonly done?: boolean;
}

/**
 * Kho nhắc hẹn trong trao đổi công việc/dự án. Tách khỏi `WorkspaceStore` để tính năng mới không đụng kho cũ. Bảng chưa có
 * (migration 0047 chưa chạy ở tenant này) thì mọi hàm ném `WorkspaceSchemaNotReadyError`.
 */
export interface WorkspaceChatReminderStore {
  /** Nhắc của một công việc/dự án mà `viewerId` được thấy: nhắc "chỉ mình tôi" của người khác bị loại. */
  list(
    tenantId: string,
    entityType: ReminderEntityType,
    entityId: string,
    viewerId: string,
  ): Promise<readonly StoredChatReminder[]>;
  find(tenantId: string, id: string): Promise<StoredChatReminder | undefined>;
  /** Thêm một nhắc nếu số nhắc chưa xong của nơi đó còn dưới `maxOpen`; `false` là đã đầy. */
  insert(tenantId: string, input: NewChatReminder, maxOpen: number): Promise<boolean>;
  update(tenantId: string, id: string, patch: ChatReminderPatch): Promise<void>;
  remove(tenantId: string, id: string): Promise<void>;
}
