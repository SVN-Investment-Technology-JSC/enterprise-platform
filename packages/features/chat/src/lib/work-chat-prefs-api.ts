import { authFetch } from '@enterprise-platform/shared-ui';
import { ChatApiError } from './chat-api';
import type { WorkInboxItem, WorkInboxPrefsPatch } from './work-chat-types';

const ROOT = '/api/workspace/v1/chat-inbox';

async function request<T>(path: string, init: RequestInit): Promise<T> {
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

/** Tuỳ chọn riêng của người dùng cho kênh trao đổi công việc: ghim, tắt thông báo, chưa đọc, ẩn, xoá hội thoại (phía mình). */
export const workChatPrefsApi = {
  update: (workItemId: string, patch: WorkInboxPrefsPatch) =>
    request<WorkInboxItem>(`${ROOT}/${encodeURIComponent(workItemId)}/prefs`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  /**
   * "Đánh dấu đã đọc": một lệnh nhẹ, máy chủ ghi mốc đọc tới tin mới nhất còn hiện với người gọi và bỏ dấu chưa đọc thủ công,
   * không cần tải luồng tin.
   */
  markRead: (workItemId: string) =>
    request<void>(`${ROOT}/${encodeURIComponent(workItemId)}/read`, { method: 'POST' }),
  /** "Đánh dấu đã đọc tất cả" kênh trong hộp thư (công việc và trao đổi chung của dự án): một lệnh; trả số kênh vừa chuyển sang đã đọc. */
  readAll: () => request<{ readonly count: number }>(`${ROOT}/read-all`, { method: 'POST' }),
  /** Xoá lịch sử phía mình rồi ẩn kênh; người khác vẫn thấy đủ. */
  deleteConversation: (workItemId: string) =>
    request<void>(`${ROOT}/${encodeURIComponent(workItemId)}/delete`, { method: 'POST' }),
};
