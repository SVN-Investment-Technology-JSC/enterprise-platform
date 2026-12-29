import {
  CUSTOMER_CSRF_COOKIE,
  CUSTOMER_CSRF_HEADER,
  DEFAULT_CONNECT_CUSTOMER_CALL_PREFS,
  normalizeConnectCustomerCallPrefs,
  type ConnectCallCandidates,
  type ConnectCallLogPage,
  type ConnectCallSettings,
  type ConnectCustomerCallPrefs,
  type ConnectMeetingConfig,
  type ConnectMeetingList,
  type ConnectMeetingView,
  type CreateConnectMeetingBody,
  type UpdateConnectMeetingSessionBody,
  connectPartnerCallRestPath,
  connectPartnerMeetingJoinPath,
} from '@enterprise-platform/contracts-connect';
import { connectCallRestPath, connectMeetingJoinPath, type CallAck, type CallStartResponse, type CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import { authFetch } from '@enterprise-platform/shared-ui';
import { currentCustomerApiBridge, customerFetch } from '../connect-api';

/**
 * Cổng API của HỌP ONLINE và LỊCH SỬ GỌI (mẫu màn 13, 14; hợp đồng `contracts-connect/connect-goi-hop.ts`). Khách: `/api/connect/v1/...` (cookie `ep_connect` + `x-connect-csrf`
 * khi ghi) và `/api/connect/v1/calls/...` (realtime-api: cookie + Origin). Nhân viên: `/api/platform/v1/connect/...` (cookie ERP + CSRF của `authFetch`).
 * Tách thành giao diện để màn hình thử nghiệm được bằng bản giả.
 */

export class MeetingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'MeetingApiError';
  }
}

const CUSTOMER_ROOT = '/api/connect/v1';
const STAFF_ROOT = '/api/platform/v1/connect';

function csrf(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CUSTOMER_CSRF_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(CUSTOMER_CSRF_COOKIE.length + 1)) : '';
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw new MeetingApiError(message ?? (response.status === 401 ? 'Phiên của bạn đã hết hạn, vui lòng tải lại trang.' : 'Có lỗi xảy ra. Vui lòng thử lại.'), response.status);
  }
  return payload as T;
}

/**
 * Đường API khách. Trong ERP, khi đang mở hội thoại mình là khách của doanh nghiệp khác (cầu nối tài khoản ERP, `currentCustomerApiBridge`), `customerFetch` tự đổi
 * sang `partner/<mã-dn>/...` bằng phiên ERP.
 */
const customerJson = <T,>(path: string, method = 'GET', body?: unknown) =>
  (currentCustomerApiBridge()
    ? customerFetch(`${CUSTOMER_ROOT}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    : fetch(`${CUSTOMER_ROOT}${path}`, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), [CUSTOMER_CSRF_HEADER]: csrf() },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
  ).then((r) => read<T>(r));

/** Đường REST cuộc gọi / phòng họp của khách (realtime-api): trong cầu nối tài khoản ERP thì `connect-partner/<mã-dn>/calls/...` bằng phiên ERP. */
function callPath(callId: string, action: 'heartbeat' | 'end' | 'token'): string {
  const bridge = currentCustomerApiBridge();
  return bridge ? connectPartnerCallRestPath(bridge, callId, action) : connectCallRestPath(callId, action);
}

function joinPath(meetingId: string): string {
  const bridge = currentCustomerApiBridge();
  return bridge ? connectPartnerMeetingJoinPath(bridge, meetingId) : connectMeetingJoinPath(meetingId);
}

const staffJson = <T,>(path: string, method = 'GET', body?: unknown) =>
  authFetch(`${STAFF_ROOT}${path}`, { method, cache: 'no-store', headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));

/** Cuộc họp của KHÁCH. */
export interface CustomerMeetingsApi {
  config(): Promise<ConnectMeetingConfig>;
  list(conversationId?: string): Promise<ConnectMeetingList>;
  create(body: CreateConnectMeetingBody): Promise<ConnectMeetingView>;
  get(id: string): Promise<ConnectMeetingView>;
  cancel(id: string): Promise<ConnectMeetingView>;
  prefs(): Promise<ConnectCustomerCallPrefs>;
  savePrefs(patch: Partial<ConnectCustomerCallPrefs>): Promise<ConnectCustomerCallPrefs>;
  /** Vào phòng họp (realtime-api): `not_started` = phòng chưa có nhân viên. */
  join(meetingId: string): Promise<CallStartResponse>;
  heartbeat(callId: string): Promise<CallAck>;
  leave(callId: string): Promise<void>;
  token(callId: string): Promise<CallTokenResponse>;
  /** Đóng trang khi đang họp: báo rời bằng `sendBeacon`. */
  leaveOnUnload(callId: string): void;
  /** Hội thoại của khách (chọn hội thoại khi tạo cuộc họp từ trang "Họp online"). */
  conversations(): Promise<readonly { readonly id: string; readonly title: string | null; readonly kind: string }[]>;
}

const UNAVAILABLE = { ok: false as const, error: 'unavailable' as const, message: 'Mạng chập chờn, vui lòng thử lại.' };

async function realtimePost<T>(path: string): Promise<T> {
  // Cầu nối: phiên ERP (cookie + `x-csrf-token`); cổng khách: cookie `ep_connect` + Origin.
  const init: RequestInit = { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: '{}' };
  const response = currentCustomerApiBridge() ? await authFetch(path, init) : await fetch(path, { ...init, credentials: 'same-origin' });
  if (response.status === 401) throw new MeetingApiError('Phiên của bạn đã hết hạn, vui lòng tải lại trang.', 401);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    throw new MeetingApiError(typeof body?.message === 'string' ? body.message : 'Chưa vào được phòng họp.', response.status);
  }
  return (await response.json()) as T;
}

export const customerMeetingsApi: CustomerMeetingsApi = {
  config: async () => {
    try {
      return await customerJson<ConnectMeetingConfig>('/meetings/config');
    } catch {
      return { enabled: false, customerCanCreate: false, maxScheduleDays: 30, defaultMinutes: 60 };
    }
  },
  list: (conversationId) => customerJson<ConnectMeetingList>(`/meetings${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''}`),
  create: (body) => customerJson<ConnectMeetingView>('/meetings', 'POST', body),
  get: (id) => customerJson<ConnectMeetingView>(`/meetings/${encodeURIComponent(id)}`),
  cancel: (id) => customerJson<ConnectMeetingView>(`/meetings/${encodeURIComponent(id)}/cancel`, 'POST'),
  prefs: async () => {
    try {
      return normalizeConnectCustomerCallPrefs(await customerJson<Record<string, unknown>>('/me/call-prefs'));
    } catch {
      return DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
    }
  },
  savePrefs: async (patch) => normalizeConnectCustomerCallPrefs(await customerJson<Record<string, unknown>>('/me/call-prefs', 'PUT', patch)),
  join: async (meetingId) => {
    try {
      return await realtimePost<CallStartResponse>(joinPath(meetingId));
    } catch (error) {
      return { ...UNAVAILABLE, message: error instanceof Error && error.message ? error.message : UNAVAILABLE.message };
    }
  },
  heartbeat: async (callId) => {
    try {
      return await realtimePost<CallAck>(callPath(callId, 'heartbeat'));
    } catch (error) {
      return { ...UNAVAILABLE, message: error instanceof Error && error.message ? error.message : UNAVAILABLE.message };
    }
  },
  leave: async (callId) => {
    await realtimePost<unknown>(callPath(callId, 'end')).catch(() => undefined);
  },
  token: (callId) => realtimePost<CallTokenResponse>(callPath(callId, 'token')),
  leaveOnUnload(callId) {
    try {
      const path = callPath(callId, 'end');
      const sent = typeof navigator !== 'undefined' && navigator.sendBeacon?.(path, new Blob(['{}'], { type: 'application/json' }));
      if (!sent) void fetch(path, { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body: '{}' });
    } catch {
      // Máy chủ cho rời sau thời gian chờ nhịp tim.
    }
  },
  conversations: async () => {
    const page = await customerJson<{ items?: readonly { id: string; title: string | null; kind: string }[] }>('/chat/conversations');
    return page.items ?? [];
  },
};

/** Cuộc họp, lịch sử gọi và cài đặt gọi phía NHÂN VIÊN. */
export interface StaffMeetingsApi {
  list(conversationId: string): Promise<ConnectMeetingList>;
  create(conversationId: string, body: CreateConnectMeetingBody): Promise<ConnectMeetingView>;
  get(id: string): Promise<ConnectMeetingView>;
  cancel(id: string): Promise<ConnectMeetingView>;
  saveSession(id: string, body: UpdateConnectMeetingSessionBody): Promise<ConnectMeetingView>;
  callsOfCustomer(customerId: string, before?: string, limit?: number): Promise<ConnectCallLogPage>;
  callsOfConversation(conversationId: string, before?: string, limit?: number): Promise<ConnectCallLogPage>;
  candidates(conversationId: string, q?: string): Promise<ConnectCallCandidates>;
  settings(): Promise<ConnectCallSettings>;
  saveSettings(patch: Partial<ConnectCallSettings>): Promise<ConnectCallSettings>;
}

const page = (before?: string, limit?: number) => {
  const params = new URLSearchParams();
  if (before) params.set('before', before);
  if (limit) params.set('limit', String(limit));
  const text = params.toString();
  return text ? `?${text}` : '';
};

export const staffMeetingsApi: StaffMeetingsApi = {
  list: (conversationId) => staffJson<ConnectMeetingList>(`/chat/conversations/${encodeURIComponent(conversationId)}/meetings`),
  create: (conversationId, body) => staffJson<ConnectMeetingView>(`/chat/conversations/${encodeURIComponent(conversationId)}/meetings`, 'POST', body),
  get: (id) => staffJson<ConnectMeetingView>(`/meetings/${encodeURIComponent(id)}`),
  cancel: (id) => staffJson<ConnectMeetingView>(`/meetings/${encodeURIComponent(id)}/cancel`, 'POST'),
  saveSession: (id, body) => staffJson<ConnectMeetingView>(`/meetings/${encodeURIComponent(id)}/session`, 'PUT', body),
  callsOfCustomer: (customerId, before, limit) => staffJson<ConnectCallLogPage>(`/customers/${encodeURIComponent(customerId)}/calls${page(before, limit)}`),
  callsOfConversation: (conversationId, before, limit) => staffJson<ConnectCallLogPage>(`/chat/conversations/${encodeURIComponent(conversationId)}/calls${page(before, limit)}`),
  candidates: (conversationId, q) => staffJson<ConnectCallCandidates>(`/chat/conversations/${encodeURIComponent(conversationId)}/call-candidates${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  settings: () => staffJson<ConnectCallSettings>('/call-settings'),
  saveSettings: (patch) => staffJson<ConnectCallSettings>('/call-settings', 'PUT', patch),
};

/** Đường trang họp trong cổng khách (`/<mã-dn>/hop/<id>`). Thiếu mã doanh nghiệp thì lấy đoạn đầu của địa chỉ đang mở (cổng khách luôn là `/<mã-dn>/...`). */
export function customerMeetingPath(meetingId: string, tenantCode?: string): string {
  const code = tenantCode || (typeof window !== 'undefined' ? (window.location.pathname.split('/').filter(Boolean)[0] ?? '') : '');
  return code ? `/${encodeURIComponent(code)}/hop/${encodeURIComponent(meetingId)}` : `/hop/${encodeURIComponent(meetingId)}`;
}

/** Sao chép chữ vào bộ nhớ tạm; trả `false` khi trình duyệt không cho. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
