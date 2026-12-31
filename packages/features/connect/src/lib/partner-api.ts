import {
  CONNECT_PARTNER_API_ROOT,
  type ConnectConversationView,
  type PartnerConversationsResponse,
  type PartnerGroupInviteBody,
  type PartnerGroupInviteOptions,
  type PartnerGroupInviteResponse,
  type PartnerInvitePreview,
  type PartnerJoinBody,
  type PartnerJoinResponse,
  type PartnerMergeBody,
  type PartnerMergePreview,
  type PartnerMergeResponse,
  type PartnerTenantsResponse,
} from '@enterprise-platform/contracts-connect';
import { authFetch, sendRealtime } from '@enterprise-platform/shared-ui';
import { ConnectApiError } from './connect-api';

/**
 * Tài khoản ERP là khách của doanh nghiệp khác (docs/connect-tai-khoan-erp.md): các route riêng của cầu nối và gọi một route khách của MỘT doanh nghiệp bằng phiên ERP.
 * Mobile gọi đúng các đường này bằng `Authorization: Bearer <JWT nhân viên>`.
 */
async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[]; code?: unknown };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw Object.assign(new ConnectApiError(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status), typeof payload.code === 'string' ? { code: payload.code } : {});
  }
  return payload as T;
}

const call = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> =>
  read<T>(await authFetch(`${CONNECT_PARTNER_API_ROOT}${path}`, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }));

/** Gọi một route KHÁCH (`/api/connect/v1/<đường>`) của doanh nghiệp `tenantCode` qua cầu nối, ví dụ `partnerJson('cty-b', '/chat/conversations/<id>/read', 'POST')`. */
export function partnerJson<T>(tenantCode: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  return call<T>(`/${encodeURIComponent(tenantCode)}${path}`, method, body);
}

/** Khoá nhớ "có tab con Khách hàng không" trong phiên (chat-tab); nhận lời mời xong thì xoá để tab hiện ngay ở lần nạp trang sau. */
export const CHAT_TAB_CACHE_KEY = 'connect.chat-tab.v2';

function forgetChatTabCache(): void {
  try {
    if (typeof window !== 'undefined') window.sessionStorage.removeItem(CHAT_TAB_CACHE_KEY);
  } catch {
    /* trình duyệt chặn lưu trữ */
  }
}

let tenantsCache: { at: number; value: Promise<PartnerTenantsResponse> } | null = null;

export const partnerApi = {
  /** "Tham gia <doanh nghiệp>?": tên doanh nghiệp, lời mời còn hiệu lực không, đã là khách chưa. */
  preview: (tenantCode: string, invitationCode: string) => call<PartnerInvitePreview>(`/preview?${new URLSearchParams({ tenantCode, invitationCode })}`),
  join: async (body: PartnerJoinBody) => {
    const result = await call<PartnerJoinResponse>('/join', 'POST', body);
    tenantsCache = null;
    forgetChatTabCache();
    // Socket chung của trang vào ngay phòng khách của mình ở doanh nghiệp vừa vào (không phải chờ nhịp làm mới).
    sendRealtime('connect.partner.refresh', {});
    return result;
  },
  /** Doanh nghiệp mình đang là khách (nhớ 30 giây trong trang; `force` để đọc lại). */
  tenants: (force = false) => {
    if (!tenantsCache || force || Date.now() - tenantsCache.at > 30_000) {
      const value = call<PartnerTenantsResponse>('/tenants').catch((error: unknown) => {
        tenantsCache = null;
        throw error;
      });
      tenantsCache = { at: Date.now(), value };
    }
    return tenantsCache.value;
  },
  conversations: () => call<PartnerConversationsResponse>('/conversations'),
  /** Gộp tài khoản khách bằng SĐT: xem trước (đúng số + mật khẩu mới trả). */
  mergePreview: (body: PartnerMergeBody) => call<PartnerMergePreview>('/merge-preview', 'POST', body),
  merge: async (body: PartnerMergeBody) => {
    const result = await call<PartnerMergeResponse>('/merge', 'POST', body);
    tenantsCache = null;
    forgetChatTabCache();
    // Doanh nghiệp của tài khoản SĐT vào ngay phòng realtime của socket chung.
    sendRealtime('connect.partner.refresh', {});
    return result;
  },
  conversation: (tenantCode: string, conversationId: string) => partnerJson<ConnectConversationView>(tenantCode, `/chat/conversations/${encodeURIComponent(conversationId)}`),
  /** Đồng nghiệp công ty mình để mời vào một nhóm của doanh nghiệp `tenantCode` (kèm trạng thái với nhóm). */
  groupInviteOptions: (tenantCode: string, conversationId: string) =>
    call<PartnerGroupInviteOptions>(`/group-invite-options?${new URLSearchParams({ tenantCode, conversationId })}`),
  /** Mời đồng nghiệp vào nhóm: máy chủ tạo link nhóm và báo chuông từng người ở ERP của mình. */
  groupInvite: (body: PartnerGroupInviteBody) => call<PartnerGroupInviteResponse>('/group-invite', 'POST', body),
};

/** Chỉ cho kiểm thử. */
export function resetPartnerCacheForTest(): void {
  tenantsCache = null;
}
