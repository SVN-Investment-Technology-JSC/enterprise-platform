import { MESSAGE_FIELDS, type MessageEncryptionTarget } from '@enterprise-platform/contracts-integration/message-crypto';

/**
 * Các bảng/cột của chat công việc/dự án (Workspace) mà job mã hoá (`CHAT_ENCRYPTION_JOB`, chạy ở worker) đi qua: thân tin (kèm HMAC tìm
 * kiếm `search_tokens`, migration workspace 0055) và nội dung nhắc hẹn. Tệp đính kèm là tài liệu dự án (`documents`), không phải dữ liệu chat.
 */
export const WORKSPACE_MESSAGE_ENCRYPTION_TARGETS: readonly MessageEncryptionTarget[] = [
  { table: 'workspace_schema.chat_messages', columns: [{ column: 'body', field: MESSAGE_FIELDS.workspaceChatBody }], tokens: 'search_tokens' },
  { table: 'workspace_schema.chat_reminders', columns: [{ column: 'title', field: MESSAGE_FIELDS.workspaceReminderTitle }] },
];
