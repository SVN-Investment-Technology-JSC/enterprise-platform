import { authFetch } from '@enterprise-platform/shared-ui';
import { ChatApiError } from './chat-api';
import type { ChatReaction } from '@enterprise-platform/contracts-chat';
import type {
  WorkChatMessage,
  WorkChatPin,
  WorkChatSearchPage,
  WorkChatThread,
  WorkInboxGroupPage,
  WorkInboxPage,
  WorkInboxPageQuery,
  WorkInboxProject,
  WorkInboxUnread,
} from './work-chat-types';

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
  /** Hộp thư theo SỐ TRANG (tab "Dự án & Công việc"): `limit` do giao diện đo theo chiều cao khung; kèm tìm kiếm, lọc nhanh, lọc dự án. */
  inboxPage: (query: WorkInboxPageQuery) => {
    const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.filter && query.filter !== 'all') params.set('filter', query.filter);
    if (query.projectId) params.set('projectId', query.projectId);
    return request<WorkInboxPage>(`${ROOT}/chat-inbox?${params.toString()}`);
  },
  /** Hộp thư GOM THEO DỰ ÁN (tab "Dự án & Công việc"): mỗi dự án một nhóm, kênh chung và kênh công việc con nằm trong; phân trang theo dự án. */
  inboxGroups: (query: WorkInboxPageQuery) => {
    const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.filter && query.filter !== 'all') params.set('filter', query.filter);
    if (query.projectId) params.set('projectId', query.projectId);
    return request<WorkInboxGroupPage>(`${ROOT}/chat-inbox/groups?${params.toString()}`);
  },
  /** Dự án có trao đổi trong hộp thư của mình (ô lọc theo dự án). */
  inboxProjects: async () => (await request<{ projects: readonly WorkInboxProject[] }>(`${ROOT}/chat-inbox/projects`))?.projects ?? [],
  unread: () => request<WorkInboxUnread>(`${ROOT}/chat-inbox/unread`),
  /** Luồng tin của một công việc; mở trang mới nhất là đã đọc (máy chủ ghi mốc đọc). `before` = id tin đầu danh sách. */
  thread: (workItemId: string, before?: string | null, until?: string | null, entityType: 'work_item' | 'project' = 'work_item') => {
    const params = new URLSearchParams();
    if (before) params.set('before', before);
    else if (until) params.set('until', until);
    const query = params.toString();
    return request<WorkChatThread>(`${ROOT}/chat/${entityType}/${encodeURIComponent(workItemId)}${query ? `?${query}` : ''}`);
  },
  /**
   * `attachmentDocumentIds`: tài liệu đã tải lên kho dự án (xem `uploadWorkFile`); tin chỉ có tệp thì `body` rỗng.
   * `replyToId`: trả lời (trích dẫn) đúng tin đó.
   */
  send: (workItemId: string, body: string, mentions: readonly string[], attachmentDocumentIds?: readonly string[], replyToId?: string | null, entityType: 'work_item' | 'project' = 'work_item') =>
    request<{ message: WorkChatMessage; droppedMentions: readonly string[] }>(
      `${ROOT}/chat/messages`,
      json('POST', {
        entityType,
        entityId: workItemId,
        body,
        mentions,
        ...(attachmentDocumentIds?.length ? { attachmentDocumentIds } : {}),
        ...(replyToId ? { replyToId } : {}),
      }),
    ),
  edit: (messageId: string, body: string, mentions: readonly string[]) =>
    request<WorkChatMessage>(`${ROOT}/chat/messages/${encodeURIComponent(messageId)}`, json('PATCH', { body, mentions })),
  remove: (messageId: string) => request<WorkChatMessage>(`${ROOT}/chat/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' }),
  /** Thả (hoặc bỏ, `null`) cảm xúc của mình cho một tin; trả tin đã cập nhật. */
  react: (messageId: string, reaction: ChatReaction | null) =>
    request<WorkChatMessage>(`${ROOT}/chat/messages/${encodeURIComponent(messageId)}/reaction`, json('PUT', { reaction })),
  /** Tìm tin trong luồng của công việc (mới → cũ); trang kế bằng `before` = id tin cuối danh sách. */
  search: (workItemId: string, query: string, before?: string | null, entityType: 'work_item' | 'project' = 'work_item') => {
    const params = new URLSearchParams({ q: query });
    if (before) params.set('before', before);
    return request<WorkChatSearchPage>(`${ROOT}/chat/${entityType}/${encodeURIComponent(workItemId)}/search?${params.toString()}`);
  },
  /** Ghim / bỏ ghim một tin ở đầu luồng (mọi người trong luồng đều thấy); trả danh sách tin ghim. */
  pin: (messageId: string) => request<{ pins: readonly WorkChatPin[] }>(`${ROOT}/chat/messages/${encodeURIComponent(messageId)}/pin`, { method: 'PUT' }),
  unpin: (messageId: string) => request<{ pins: readonly WorkChatPin[] }>(`${ROOT}/chat/messages/${encodeURIComponent(messageId)}/pin`, { method: 'DELETE' }),
};
