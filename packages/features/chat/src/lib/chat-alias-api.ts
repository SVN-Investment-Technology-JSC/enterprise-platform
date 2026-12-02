import type { ChatContactAliasList, SetChatContactAliasResponse } from '@enterprise-platform/contracts-chat';
import { authFetch } from '@enterprise-platform/shared-ui';
import { ChatApiError } from './chat-api';

const ROOT = '/api/platform/v1/chat/aliases';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    if (response.status === 401) throw new ChatApiError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', 401);
    throw new ChatApiError(message || `Máy chủ trả về lỗi (HTTP ${response.status}).`, response.status);
  }
  return (await response.json()) as T;
}

/** Tên gợi nhớ riêng của chính người dùng cho đồng nghiệp (chat 1-1). */
export const chatAliasApi = {
  list: () => request<ChatContactAliasList>(ROOT),
  set: (userId: string, alias: string | null) =>
    request<SetChatContactAliasResponse>(`${ROOT}/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ alias }),
    }),
};
