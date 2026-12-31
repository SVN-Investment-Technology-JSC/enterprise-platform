import type {
  ConnectMarkUnreadResponse,
  ConnectFileSearchPage,
  ConnectMessageSearchPage,
  ConnectMessageSettings,
  ConnectQuickReply,
  ConnectQuickReplyList,
  ConnectSavedMessagePage,
  ConnectSaveMessageResponse,
  CustomerMessageSettingsView,
  SaveQuickReplyBody,
  StaffMessageSettingsView,
} from '@enterprise-platform/contracts-connect';
import { connectJson } from './connect-api';

const q = (params: Record<string, string | number | undefined | null>) => {
  const entries = Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '') as Array<[string, string | number]>;
  return entries.length ? `?${new URLSearchParams(entries.map(([key, value]) => [key, String(value)]))}` : '';
};

/**
 * Thao tác tin nhắn (mẫu màn 12) của MỘT phía. Cùng đường dẫn hai phía: khách `/api/connect/v1/chat/...`, nhân viên `/api/platform/v1/connect/chat/...`
 * (hợp đồng `connect-message-actions.ts` của contracts-connect). Mobile gọi đúng các route này.
 */
export function messageActionsApi(kind: 'customer' | 'staff') {
  const call = <T,>(path: string, method = 'GET', body?: unknown) => connectJson<T>(kind, `/chat${path}`, method, body);
  return {
    kind,
    save: (messageId: string, saved: boolean) => call<ConnectSaveMessageResponse>(`/messages/${encodeURIComponent(messageId)}/save`, saved ? 'PUT' : 'DELETE'),
    saved: (params: { conversationId?: string; before?: string | null; limit?: number } = {}) => call<ConnectSavedMessagePage>(`/saved-messages${q(params)}`),
    hide: (messageId: string) => call<void>(`/messages/${encodeURIComponent(messageId)}/hide`, 'POST'),
    markUnread: (messageId: string) => call<ConnectMarkUnreadResponse>(`/messages/${encodeURIComponent(messageId)}/unread`, 'POST'),
    search: (query: string, before?: string | null, limit?: number) => call<ConnectMessageSearchPage>(`/search${q({ q: query, before, limit })}`),
    searchFiles: (query: string, limit?: number) => call<ConnectFileSearchPage>(`/search/files${q({ q: query, limit })}`),
    settings: () => call<CustomerMessageSettingsView | StaffMessageSettingsView>('/message-settings'),
  };
}
export type MessageActionsApi = ReturnType<typeof messageActionsApi>;

/** Chỉ nhân viên: mẫu trả lời nhanh và cấu hình tin nhắn của công ty. */
export const staffMessageApi = {
  settings: () => connectJson<StaffMessageSettingsView>('staff', '/chat/message-settings'),
  saveSettings: (patch: Partial<ConnectMessageSettings>) => connectJson<StaffMessageSettingsView>('staff', '/chat/message-settings', 'PUT', patch),
  quickReplies: (query?: string) => connectJson<ConnectQuickReplyList>('staff', `/chat/quick-replies${q({ q: query })}`),
  createQuickReply: (body: SaveQuickReplyBody) => connectJson<ConnectQuickReply>('staff', '/chat/quick-replies', 'POST', body),
  updateQuickReply: (id: string, body: Partial<SaveQuickReplyBody>) => connectJson<ConnectQuickReply>('staff', `/chat/quick-replies/${encodeURIComponent(id)}`, 'PATCH', body),
  deleteQuickReply: (id: string) => connectJson<void>('staff', `/chat/quick-replies/${encodeURIComponent(id)}`, 'DELETE'),
};
