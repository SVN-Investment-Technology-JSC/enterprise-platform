import { authFetch } from '@enterprise-platform/shared-ui';
import { ChatApiError } from './chat-api';
import type { WorkChatMessage, WorkChatThread, WorkInboxPage, WorkInboxUnread } from './work-chat-types';

const ROOT = '/api/workspace/v1';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    if (response.status === 401) throw new ChatApiError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', 401);
    throw new ChatApiError(message || `Máy chủ trả về lỗi (HTTP ${response.status}).`, response.status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** API trao đổi công việc của Workspace dùng cho tab "Công việc" của khung chat nội bộ. */
export const workChatApi = {
  inbox: (before?: string | null) =>
    request<WorkInboxPage>(`${ROOT}/chat-inbox${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  unread: () => request<WorkInboxUnread>(`${ROOT}/chat-inbox/unread`),
  /** Luồng tin của một công việc; mở trang mới nhất là đã đọc (máy chủ ghi mốc đọc). `before` = id tin đầu danh sách. */
  thread: (workItemId: string, before?: string | null) =>
    request<WorkChatThread>(`${ROOT}/chat/work_item/${encodeURIComponent(workItemId)}${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  /** `attachmentDocumentIds`: tài liệu đã tải lên kho dự án (xem `uploadWorkFile`); tin chỉ có tệp thì `body` rỗng. */
  send: (workItemId: string, body: string, mentions: readonly string[], attachmentDocumentIds?: readonly string[]) =>
    request<{ message: WorkChatMessage; droppedMentions: readonly string[] }>(
      `${ROOT}/chat/messages`,
      json('POST', {
        entityType: 'work_item',
        entityId: workItemId,
        body,
        mentions,
        ...(attachmentDocumentIds?.length ? { attachmentDocumentIds } : {}),
      }),
    ),
  edit: (messageId: string, body: string, mentions: readonly string[]) =>
    request<WorkChatMessage>(`${ROOT}/chat/messages/${encodeURIComponent(messageId)}`, json('PATCH', { body, mentions })),
  remove: (messageId: string) => request<WorkChatMessage>(`${ROOT}/chat/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' }),
};
