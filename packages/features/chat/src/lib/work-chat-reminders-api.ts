import type { ChatReminder, ChatReminderList, CreateChatReminderRequest, UpdateChatReminderRequest } from '@enterprise-platform/contracts-chat';
import { authFetch } from '@enterprise-platform/shared-ui';
import { ChatApiError } from './chat-api';
import type { ReminderAdapter } from './chat-reminders-api';

const ROOT = '/api/workspace/v1/chat-reminders';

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

/**
 * Bộ điều hợp nhắc hẹn cho trao đổi của một công việc (`work_item`) hoặc trao đổi chung của một dự án (`project`) ở Workspace.
 * Hình dạng dữ liệu giống nhắc hẹn chat nội bộ nên dùng chung giao diện (nút đồng hồ, danh sách, hộp tạo/sửa). Nhắc gửi cho
 * "mọi người" nghĩa là mọi thành viên dự án chứa công việc/dự án đó.
 */
export function workReminderAdapter(entityId: string, entityType: 'work_item' | 'project' = 'work_item'): ReminderAdapter {
  const base = `${ROOT}/${entityType}/${encodeURIComponent(entityId)}`;
  const one = (id: string) => `${ROOT}/${encodeURIComponent(id)}`;
  return {
    id: `work:${entityType}:${entityId}`,
    allowAll: true,
    allLabel: 'Mọi người trong dự án',
    list: async () => (await request<ChatReminderList>(base)).reminders,
    create: (input: CreateChatReminderRequest) => request<ChatReminder>(base, json('POST', input)),
    update: (id: string, patch: UpdateChatReminderRequest) => request<ChatReminder>(one(id), json('PATCH', patch)),
    remove: (id: string) => request<void>(one(id), { method: 'DELETE' }),
  };
}
