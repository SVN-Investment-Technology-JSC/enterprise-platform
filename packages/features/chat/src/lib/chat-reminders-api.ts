import {
  CHAT_API_ROOT,
  type ChatReminder,
  type ChatReminderList,
  type CreateChatReminderRequest,
  type UpdateChatReminderRequest,
} from '@enterprise-platform/contracts-chat';
import { authFetch } from '@enterprise-platform/shared-ui';

/**
 * Cách một khung chat đọc và ghi nhắc hẹn của nó. Chat nội bộ và trao đổi công việc có API khác nhau nhưng dùng chung
 * giao diện (nút, danh sách, hộp tạo/sửa), nên giao diện chỉ biết bộ điều hợp này.
 */
export interface ReminderAdapter {
  /** Định danh hội thoại/kênh: đổi thì danh sách nhắc hẹn được tải lại. */
  readonly id: string;
  list(): Promise<readonly ChatReminder[]>;
  create(input: CreateChatReminderRequest): Promise<ChatReminder>;
  update(id: string, patch: UpdateChatReminderRequest): Promise<ChatReminder>;
  remove(id: string): Promise<void>;
  /** Có cho chọn "mọi người trong hội thoại" không (cuộc chung toàn công ty thì không). */
  readonly allowAll: boolean;
  /** Chữ của lựa chọn gửi cho mọi người ("Mọi người trong nhóm"...). */
  readonly allLabel: string;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    if (response.status === 401) throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    throw new Error(message || `Máy chủ trả về lỗi (HTTP ${response.status}).`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

const ROOT = `${CHAT_API_ROOT}/reminders`;

/** Bộ điều hợp cho chat nội bộ của core. */
export function coreReminderAdapter(conversationId: string, kind: 'direct' | 'group' | 'company'): ReminderAdapter {
  const base = `${ROOT}/conversations/${encodeURIComponent(conversationId)}`;
  const one = (id: string) => `${ROOT}/${encodeURIComponent(id)}`;
  return {
    id: `core:${conversationId}`,
    allowAll: kind !== 'company',
    allLabel: kind === 'group' ? 'Mọi người trong nhóm' : 'Cả hai người',
    list: async () => (await request<ChatReminderList>(base)).reminders,
    create: (input) => request<ChatReminder>(base, json('POST', input)),
    update: (id, patch) => request<ChatReminder>(one(id), json('PATCH', patch)),
    remove: (id) => request<void>(one(id), { method: 'DELETE' }),
  };
}
