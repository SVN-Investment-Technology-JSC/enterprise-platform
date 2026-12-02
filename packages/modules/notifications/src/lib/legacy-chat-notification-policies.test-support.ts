import type { NotificationPolicy } from './notification-policy.js';

/**
 * CHỈ DÙNG TRONG TEST. Ba chính sách thông báo chuông của tin nhắn chat đã bị bỏ khỏi danh mục (`DEFAULT_NOTIFICATION_POLICIES`):
 * chat đã có số chưa đọc dưới biểu tượng chat. Thông báo do worker bản cũ đã tạo trước đây vẫn nằm trong DB, và luật gỡ/xoá
 * thông báo khi tin bị xoá hay thu hồi (`DEFAULT_NOTIFICATION_WITHDRAWALS`) vẫn dọn chúng. Các test tích hợp cần dựng lại
 * đúng loại thông báo cũ đó, nên giữ nguyên bản chính sách cũ ở đây thay vì ở danh mục chạy thật.
 */
type Payload = Readonly<Record<string, unknown>>;

const text = (payload: Payload, key: string, fallback: string): string => {
  const value = payload[key];
  return typeof value === 'string' && value.trim() ? value : fallback;
};
const id = (payload: Payload, key: string): string => text(payload, key, 'unknown');
const policy = (input: Omit<NotificationPolicy, 'version'>): NotificationPolicy => ({ ...input, version: 1 });

/** Liên kết thông báo với tin chat (không chép nội dung tin vào `data`); thiếu id thì bỏ trống. */
function chatMessageRefs(payload: Payload): Readonly<Record<string, unknown>> {
  const messageId = typeof payload.messageId === 'string' && payload.messageId.trim() ? payload.messageId : undefined;
  const conversationId =
    typeof payload.conversationId === 'string' && payload.conversationId.trim() ? payload.conversationId : undefined;
  return {
    ...(conversationId ? { conversationId } : {}),
    ...(messageId ? { messageId, messageIds: [messageId] } : {}),
  };
}

/**
 * Liên kết thông báo với tin của trao đổi Workspace/Quy trình để luật gỡ tìm ra thông báo khi tin bị xoá. Tin nhắn Workspace
 * có `messageId`; sự kiện nhắc tên cũ chỉ có `mentionId` (chính là id tin, cũng là id trao đổi của Quy trình) nên lấy làm dự phòng.
 */
function threadMessageRefs(payload: Payload): Readonly<Record<string, unknown>> {
  const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const messageId = pick(payload.messageId) ?? pick(payload.mentionId);
  return messageId ? { messageId, messageIds: [messageId] } : {};
}

export const LEGACY_CHAT_NOTIFICATION_POLICIES: readonly NotificationPolicy[] = [
  policy({
    eventType: 'workspace.mention.created',
    module: 'workspace',
    category: 'mention',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['mentionedUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      // Thẻ @all (nhắc những người liên quan tới việc): "Mọi người được nhắc đến".
      title: payload.mentionAll === true ? 'Tất cả mọi người được nhắc đến' : 'Bạn được nhắc đến',
      body: text(payload, 'excerpt', 'Bạn được nhắc đến trong một trao đổi.'),
      deepLink: text(payload, 'deepLink', '/workspace'),
      sourceType: text(payload, 'sourceType', 'workspace_mention'),
      sourceId: id(payload, 'mentionId'),
      data: threadMessageRefs(payload),
    }),
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `workspace:mention:${id(payload, 'threadId')}`,
    },
  }),
  policy({
    // Tin mới trong trao đổi của một công việc (báo người phụ trách và người cùng thực hiện) hoặc trong trao đổi
    // chung của dự án (báo mọi thành viên dự án). Người nhận do Workspace tính sẵn trong `recipientUserIds`, đã loại
    // người gửi và người được nhắc tên (họ có thông báo nhắc tên riêng). Nhiều tin liên tiếp trong cùng luồng
    // gộp thành một thông báo trong 15 phút để chuông không bị ngập.
    eventType: 'workspace.chat.message.created',
    module: 'workspace',
    category: 'comment',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => {
      const label = text(payload, 'entityLabel', '');
      return {
        title:
          payload.entityType === 'project'
            ? `Trao đổi chung${label ? ` của dự án ${label}` : ' của dự án'}`
            : `Trao đổi mới${label ? ` ở ${label}` : ' trong một công việc'}`,
        body: text(payload, 'excerpt', 'Có tin nhắn mới trong một trao đổi.'),
        deepLink: text(payload, 'deepLink', '/workspace'),
        sourceType: text(payload, 'sourceType', 'workspace_chat_message'),
        sourceId: id(payload, 'messageId'),
        data: threadMessageRefs(payload),
      };
    },
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `workspace:chat-message:${id(payload, 'threadId')}`,
    },
  }),
  policy({
    // Được nhắc tên trong chat nội bộ của core (không thuộc phân hệ nào). Nhiều lần nhắc trong cùng một cuộc trò
    // chuyện trong 15 phút gộp thành một thông báo: nội dung là đoạn trích của tin mới nhất (`data.messageId`), còn
    // `data.messageIds` gom mọi tin đã gộp để thu hồi tin nào cũng tìm ra thông báo (xem
    // DEFAULT_NOTIFICATION_WITHDRAWALS).
    eventType: 'core.chat.mention',
    module: 'chat',
    category: 'mention',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['mentionedUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => {
      const conversation = typeof payload.conversationTitle === 'string' && payload.conversationTitle.trim()
        ? ` trong "${payload.conversationTitle.trim()}"`
        : '';
      return {
        // Thẻ @all (nhắc cả nhóm): "nhắc tất cả mọi người" thay vì "nhắc đến bạn".
        title: `${text(payload, 'actorName', 'Một đồng nghiệp')} ${payload.mentionAll === true ? 'nhắc tất cả mọi người' : 'nhắc đến bạn'}${conversation}`,
        body: text(payload, 'excerpt', 'Bạn được nhắc đến trong chat nội bộ.'),
        deepLink: text(payload, 'deepLink', '/dashboard'),
        sourceType: 'core_chat_message',
        sourceId: id(payload, 'mentionId'),
        data: chatMessageRefs(payload),
      };
    },
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `chat:mention:${id(payload, 'conversationId')}`,
    },
  }),
];
