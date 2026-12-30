import { chatPushPrivateTitle, chatWorkNoticeTag, type ChatPushMessage, type ChatPushRecalledMessage } from './contracts-chat.js';

/**
 * Thông báo đẩy (Web Push) cho chat của Workspace: chat từng công việc và trao đổi chung của dự án. Phần này chỉ đọc payload
 * của sự kiện Workspace (không import module Workspace); người nhận do Workspace tính sẵn phía máy chủ.
 */
export const WORKSPACE_CHAT_MESSAGE_CREATED = 'workspace.chat.message.created';
export const WORKSPACE_MENTION_CREATED = 'workspace.mention.created';
export const WORKSPACE_CHAT_MESSAGE_DELETED = 'workspace.chat-message.deleted';
export const WORKSPACE_PUSH_EVENTS = [WORKSPACE_CHAT_MESSAGE_CREATED, WORKSPACE_MENTION_CREATED, WORKSPACE_CHAT_MESSAGE_DELETED] as const;

const EXCERPT_LENGTH = 100;
const ICON = '/brand-icon-192.png';

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0).map((id) => id.toLowerCase()))]
    : [];
}

export interface WorkspacePushPayload {
  readonly messageId: string;
  /** Id kênh chat (chat_channels.id): dùng làm `conversationId` của thông báo và topic Web Push. */
  readonly threadId: string;
  /** Id công việc (hoặc dự án với trao đổi chung): `#chat/work/<id>` mở đúng luồng trong tab "Dự án & Công việc". */
  readonly entityId: string;
  readonly entityType: 'work_item' | 'project' | '';
  readonly entityLabel: string;
  readonly actorUserId: string;
  readonly excerpt: string;
  readonly hasAttachment: boolean;
  /** Người nhận thông báo (đã loại người gửi và người tắt kênh; người được nhắc tên luôn có mặt). */
  readonly recipientUserIds: string[];
  /**
   * Mọi người đang TẮT thông báo kênh này (tắt vô thời hạn hoặc còn hạn), kể cả người không phải thành viên dự án. Dùng để không báo người quản trị
   * (xem {@link withProjectAdmins}) đã tắt kênh. Sự kiện cũ không có thì rỗng.
   */
  readonly mutedUserIds: string[];
  /** Sự kiện nhắc tên: người nhận thấy "nhắc đến bạn". */
  readonly mention: boolean;
  /** Worker đặt khi doanh nghiệp bật "Ẩn nội dung trong thông báo đẩy". */
  readonly hidePreview?: boolean;
}

/** Đọc payload `workspace.chat.message.created` hoặc `workspace.mention.created`; thiếu thông tin tối thiểu thì null. */
export function parseWorkspacePushPayload(type: string, value: unknown): WorkspacePushPayload | null {
  if (type !== WORKSPACE_CHAT_MESSAGE_CREATED && type !== WORKSPACE_MENTION_CREATED) return null;
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const mention = type === WORKSPACE_MENTION_CREATED;
  const entityId = text(record.entityId);
  if (!text(record.messageId) || !text(record.threadId) || !text(record.actorUserId) || !entityId) return null;
  const entityType = record.entityType === 'project' ? 'project' : record.entityType === 'work_item' ? 'work_item' : '';
  const excerpt = text(record.excerpt).trim();
  return {
    messageId: text(record.messageId),
    threadId: text(record.threadId),
    entityId,
    entityType,
    entityLabel: text(record.entityLabel).trim(),
    actorUserId: text(record.actorUserId),
    excerpt,
    hasAttachment: !excerpt,
    recipientUserIds: ids(mention ? record.mentionedUserIds : record.recipientUserIds),
    mutedUserIds: ids(record.mutedUserIds),
    mention,
    ...(record.hidePreview === true ? { hidePreview: true } : {}),
  };
}

/** Quyền của người "thấy mọi dự án": quản trị tenant (vai `tenant-admin`) hoặc người giữ quyền này. Cùng tập với số chưa đọc ở hộp thư chat công việc. */
export const WORKSPACE_PROJECT_ADMIN_PERMISSION = 'workspace.project.admin';

/**
 * Người thấy MỌI dự án (quản trị tenant, `workspace.project.admin`) cũng phải nhận thông báo tin mới của chat công việc và trao đổi chung của dự án nào,
 * khớp với số chưa đọc họ thấy ở biểu tượng chat dù không là thành viên. Thêm vào người nhận của tin THƯỜNG (`workspace.chat.message.created`):
 * trừ người gửi, người đã tắt kênh, và không trùng người đã có. Nhắc tên (`workspace.mention.created`) giữ nguyên, chỉ người được nhắc.
 * Phần cộng thêm do bên GỬI (worker, realtime) làm vì chỉ họ đọc được vai trò/quyền (module Workspace không đọc core).
 */
export function withProjectAdmins(payload: WorkspacePushPayload, adminUserIds: readonly string[]): WorkspacePushPayload {
  if (payload.mention || adminUserIds.length === 0) return payload;
  const actor = payload.actorUserId.toLowerCase();
  const muted = new Set(payload.mutedUserIds);
  const have = new Set(payload.recipientUserIds);
  const extra = [...new Set(adminUserIds.map((id) => id.toLowerCase()))].filter((id) => id !== actor && !muted.has(id) && !have.has(id));
  return extra.length === 0 ? payload : { ...payload, recipientUserIds: [...payload.recipientUserIds, ...extra] };
}

/** Nội dung thông báo cho một người nhận: "Người gửi · nơi gửi" và đoạn trích 100 ký tự. */
export function workspacePushMessageFor(payload: WorkspacePushPayload, actorName: string): ChatPushMessage {
  const where =
    payload.entityType === 'project'
      ? payload.entityLabel
        ? `Trao đổi chung · ${payload.entityLabel}`
        : 'Trao đổi chung của dự án'
      : payload.entityLabel || 'Trao đổi công việc';
  const body = payload.excerpt
    ? payload.excerpt.length > EXCERPT_LENGTH
      ? `${payload.excerpt.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…`
      : payload.excerpt
    : 'Đã gửi tệp đính kèm';
  return {
    type: 'chat.message',
    // Một thông báo cho mỗi luồng (gom được, đã đọc/xoá gỡ đúng thông báo đó), như chat nội bộ.
    tag: chatWorkNoticeTag(payload.threadId),
    title: payload.hidePreview ? chatPushPrivateTitle(actorName) : `${actorName || 'Đồng nghiệp'} · ${where}${payload.mention ? ' nhắc đến bạn' : ''}`,
    body: payload.hidePreview ? '' : body,
    conversationId: payload.threadId,
    workId: payload.entityId,
    url: `/dashboard#chat/work/${payload.entityId}`,
    icon: ICON,
  };
}

export interface WorkspaceDeletedPushPayload {
  readonly messageId: string;
  readonly threadId: string;
  readonly entityId: string;
  readonly actorUserId: string;
  readonly recipientUserIds: string[];
  /** Tin bị xoá là tin mới nhất (chưa xoá) của luồng lúc xoá; `false` = thông báo trên máy đang là của tin mới hơn, không được thay. Vắng (sự kiện cũ) = coi như có. */
  readonly latest?: boolean;
}

export function parseWorkspaceDeletedPayload(value: unknown): WorkspaceDeletedPushPayload | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!text(record.messageId) || !text(record.threadId) || !text(record.actorUserId)) return null;
  return {
    messageId: text(record.messageId),
    threadId: text(record.threadId),
    entityId: text(record.entityId),
    actorUserId: text(record.actorUserId),
    recipientUserIds: ids(record.recipientUserIds),
    ...(typeof record.latest === 'boolean' ? { latest: record.latest } : {}),
  };
}

/** Thông báo thay thế khi tin bị xoá: cùng thẻ (theo luồng) với thông báo của tin gốc, không mang tên người gửi hay nội dung. */
export function workspaceDeletedPushMessageFor(payload: WorkspaceDeletedPushPayload): ChatPushRecalledMessage {
  return {
    type: 'chat.recalled',
    tag: chatWorkNoticeTag(payload.threadId),
    title: 'Tin nhắn đã được xoá',
    body: '',
    conversationId: payload.threadId,
    url: payload.entityId ? `/dashboard#chat/work/${payload.entityId}` : '/dashboard',
    icon: ICON,
  };
}
