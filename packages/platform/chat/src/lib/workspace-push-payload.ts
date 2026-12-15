/** Đã chuyển sang `@enterprise-platform/contracts-chat` để realtime dùng chung; giữ đường dẫn cũ cho mã đang import. */
export {
  WORKSPACE_CHAT_MESSAGE_CREATED,
  WORKSPACE_CHAT_MESSAGE_DELETED,
  WORKSPACE_MENTION_CREATED,
  WORKSPACE_PROJECT_ADMIN_PERMISSION,
  WORKSPACE_PUSH_EVENTS,
  parseWorkspaceDeletedPayload,
  parseWorkspacePushPayload,
  withProjectAdmins,
  workspaceDeletedPushMessageFor,
  workspacePushMessageFor,
  type WorkspaceDeletedPushPayload,
  type WorkspacePushPayload,
} from '@enterprise-platform/contracts-chat';
