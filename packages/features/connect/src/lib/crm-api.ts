import {
  CUSTOMER_CSRF_COOKIE,
  CUSTOMER_CSRF_HEADER,
  type ConnectCrmContactOption,
  type ConnectCrmCustomerOption,
  type ConnectCrmDashboard,
  type ConnectCrmLinkView,
  type ConnectCrmSettings,
  type ConnectErpProfile,
  type ConnectErpRefSuggestion,
  type ConnectMessageView,
  type ConnectOrderDetail,
  type ConnectOrderListResponse,
  type ConnectPortalPermission,
  type ConnectPromotionAudience,
  type ConnectPromotionPrefs,
  type ConnectPromotionSendResult,
  type ConnectPromotionView,
  type ConnectWorkspaceProjectOption,
  type SendConnectErpCardBody,
  type SendConnectPromotionBody,
  type SetConnectCrmLinkBody,
} from '@enterprise-platform/contracts-connect';
import type { CrmPortalPromotion, SaveCrmOrderNoticeRequest } from '@enterprise-platform/contracts-integration';
import { authFetch } from '@enterprise-platform/shared-ui';
import { ConnectApiError, CUSTOMER_API_ROOT, STAFF_API_ROOT } from './connect-api';

/**
 * API của phần Connect ↔ CRM (W4) cho web; mobile gọi đúng các đường dẫn này (xem `contracts-connect/connect-crm.ts`).
 * Khách: cookie cổng khách + `x-connect-csrf`; nhân viên: `authFetch` của ERP.
 */

function csrfCookie(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CUSTOMER_CSRF_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(CUSTOMER_CSRF_COOKIE.length + 1)) : '';
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw new (ConnectApiError ?? Error)(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status);
  }
  return payload as T;
}

// Hàm async: lỗi lúc dựng request (môi trường thiếu fetch...) cũng thành promise bị từ chối, giao diện bắt được như lỗi mạng.
const customerJson = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> =>
  read<T>(
    await fetch(`${CUSTOMER_API_ROOT}${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), [CUSTOMER_CSRF_HEADER]: csrfCookie() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

const staffJson = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> =>
  read<T>(await authFetch(`${STAFF_API_ROOT}${path}`, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }));

/** Thẻ ERP trong chat: cùng đường dẫn hai phía (khách `/api/connect/v1/chat/...`, nhân viên `/api/platform/v1/connect/chat/...`). */
export function erpCardApi(kind: 'customer' | 'staff') {
  const call = kind === 'customer' ? customerJson : staffJson;
  return {
    refs: (conversationId: string, q: string) => call<ConnectErpRefSuggestion[]>(`/chat/erp-refs?conversationId=${encodeURIComponent(conversationId)}&q=${encodeURIComponent(q)}`),
    send: (conversationId: string, body: SendConnectErpCardBody) => call<{ message: ConnectMessageView }>(`/chat/conversations/${conversationId}/erp-cards`, 'POST', body),
    action: (conversationId: string, messageId: string, actionId: string, note?: string) =>
      call<{ message: ConnectMessageView }>(`/chat/conversations/${conversationId}/messages/${messageId}/card-action`, 'POST', { actionId, ...(note ? { note } : {}) }),
  };
}

export const customerCrmApi = {
  orders: () => customerJson<ConnectOrderListResponse>('/orders'),
  order: (orderId: string) => customerJson<ConnectOrderDetail>(`/orders/${orderId}`),
  documentUrl: (orderId: string, documentId: string) => customerJson<{ url: string; fileName: string }>(`/orders/${orderId}/documents/${documentId}/url`),
  orderChat: (orderId: string) => customerJson<{ conversationId: string }>(`/orders/${orderId}/chat`, 'POST'),
  ackTerm: (orderId: string, termId: string, actionId: 'confirm' | 'request_change', note?: string) =>
    customerJson<{ message: ConnectMessageView }>(`/orders/${orderId}/payment-terms/${termId}/ack`, 'POST', { actionId, ...(note ? { note } : {}) }),
  promotionPrefs: () => customerJson<ConnectPromotionPrefs>('/me/promotions'),
  setPromotionPrefs: (enabled: boolean) => customerJson<ConnectPromotionPrefs>('/me/promotions', 'PUT', { enabled }),
};

export interface ConnectCrmCapabilities {
  readonly crmAvailable: boolean;
  readonly canLink: boolean;
  readonly canSendPromotions: boolean;
  readonly canConfigure: boolean;
}

export const staffCrmApi = {
  capabilities: () => staffJson<ConnectCrmCapabilities>('/crm/capabilities'),
  link: (customerId: string) => staffJson<ConnectCrmLinkView>(`/customers/${customerId}/crm-link`),
  setLink: (customerId: string, body: SetConnectCrmLinkBody) => staffJson<ConnectCrmLinkView>(`/customers/${customerId}/crm-link`, 'PUT', body),
  clearLink: (customerId: string) => staffJson<void>(`/customers/${customerId}/crm-link`, 'DELETE'),
  setPermissions: (customerId: string, permissions: readonly ConnectPortalPermission[]) => staffJson<ConnectCrmLinkView>(`/customers/${customerId}/portal-permissions`, 'PUT', { permissions }),
  customers: (q: string) => staffJson<ConnectCrmCustomerOption[]>(`/crm/customers?q=${encodeURIComponent(q)}`),
  contacts: (crmCustomerId: string) => staffJson<ConnectCrmContactOption[]>(`/crm/customers/${crmCustomerId}/contacts`),
  groups: () => staffJson<{ id: string; name: string; customerCount: number }[]>('/crm/customer-groups'),
  promotionCatalog: () => staffJson<CrmPortalPromotion[]>('/crm/promotions'),
  profile: (crmCustomerId: string) => staffJson<ConnectErpProfile>(`/crm/customers/${crmCustomerId}/profile`),
  dashboard: (crmCustomerId: string) => staffJson<ConnectCrmDashboard>(`/crm/customers/${crmCustomerId}/dashboard`),
  projects: (crmCustomerId: string) => staffJson<ConnectWorkspaceProjectOption[]>(`/crm/customers/${crmCustomerId}/projects`),
  saveNotice: (orderId: string, body: SaveCrmOrderNoticeRequest) => staffJson<void>(`/crm/orders/${orderId}/notice`, 'PUT', body),
  orderChat: (orderId: string, crmCustomerId: string) => staffJson<{ conversationId: string }>(`/crm/orders/${orderId}/chat`, 'POST', { crmCustomerId }),
  settings: () => staffJson<ConnectCrmSettings>('/crm/settings'),
  saveSettings: (body: Partial<ConnectCrmSettings>) => staffJson<ConnectCrmSettings>('/crm/settings', 'PUT', body),
  promotions: () => staffJson<ConnectPromotionView[]>('/promotions'),
  previewPromotion: (audience: ConnectPromotionAudience) => staffJson<{ recipients: number; skipped: number }>('/promotions/preview', 'POST', { audience }),
  sendPromotion: (body: SendConnectPromotionBody) => staffJson<ConnectPromotionSendResult>('/promotions', 'POST', body),
};
