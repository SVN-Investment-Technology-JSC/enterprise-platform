import {
  CONNECT_CALL_REST_ROOT,
  connectCallRestPath,
  type CallAcceptResponse,
  type CallAck,
  type CallClientEventsRequest,
  type CallConfig,
  type CallDeclineResponse,
  type CallEndResponse,
  type CallIncoming,
  type CallMedia,
  type CallStartResponse,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import {
  CONNECT_PARTNER_API_ROOT,
  CUSTOMER_CSRF_COOKIE,
  CUSTOMER_CSRF_HEADER,
  DEFAULT_CONNECT_CUSTOMER_CALL_PREFS,
  connectPartnerCallRestPath,
  connectPartnerCallRestRoot,
  normalizeConnectCustomerCallPrefs,
  type ConnectCallCandidates,
  type ConnectCustomerCallPrefs,
  type ConnectPartnerCallAction,
} from '@enterprise-platform/contracts-connect';
import { authFetch } from '@enterprise-platform/shared-ui';

/** Cổng REST cuộc gọi của KHÁCH (`/api/connect/v1/calls`, realtime-api). Tách ra để bộ điều khiển thử nghiệm được bằng bản giả. */
export interface CustomerCallApi {
  config(): Promise<CallConfig>;
  start(conversationId: string, media: CallMedia): Promise<CallStartResponse>;
  accept(callId: string): Promise<CallAcceptResponse>;
  decline(callId: string): Promise<CallDeclineResponse>;
  end(callId: string): Promise<CallEndResponse>;
  heartbeat(callId: string): Promise<CallAck>;
  token(callId: string): Promise<CallTokenResponse>;
  ringing(): Promise<readonly CallIncoming[]>;
  /** Đóng trang khi đang gọi: báo rời bằng `sendBeacon` (gửi được cả khi trang đang đóng; trình duyệt tự kèm cookie và Origin). */
  endOnUnload(callId: string): void;
  /** "👥 Thêm người": mời thêm nhân viên/khách của hội thoại vào cuộc đang gọi (`POST calls/:id/add`). Vắng ở bản giả cũ: nút ẩn. */
  add?(callId: string, people: { readonly userIds?: readonly string[]; readonly customerIds?: readonly string[] }): Promise<CallAck>;
  /** Người mời thêm được (`GET /api/connect/v1/chat/conversations/:id/call-candidates`, api). */
  candidates?(conversationId: string): Promise<ConnectCallCandidates>;
  /** Thiết bị mặc định của khách (`GET /api/connect/v1/me/call-prefs`); lỗi thì mặc định. */
  prefs?(): Promise<ConnectCustomerCallPrefs>;
  /**
   * Mốc đo đạc phía máy khách (`POST .../calls/:id/events`, hợp đồng `CallClientEventsRequest`, như cuộc gọi nội bộ). Không chờ, không ném; `keepalive` khi
   * trang đang đóng. Vắng thì không đo.
   */
  events?(callId: string, body: CallClientEventsRequest, keepalive: boolean): void;
}

/** Gửi một lượt mốc đo đạc: không chờ, lỗi bỏ qua (đo đạc không bao giờ được làm phiền cuộc gọi). */
function postEvents(url: string, body: CallClientEventsRequest, keepalive: boolean, init: (url: string, init: RequestInit) => Promise<Response>): void {
  try {
    void init(url, { method: 'POST', cache: 'no-store', keepalive, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined);
  } catch {
    // Bỏ qua.
  }
}

const UNAVAILABLE = { ok: false as const, error: 'unavailable' as const, message: 'Mạng chập chờn, vui lòng thử lại.' };

async function post<T>(path: string): Promise<T> {
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}', cache: 'no-store' });
  if (response.status === 401) throw Object.assign(new Error('Phiên của bạn đã hết hạn, vui lòng tải lại trang.'), { status: 401 });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    throw Object.assign(new Error(typeof body?.message === 'string' ? body.message : 'Chưa xử lý được cuộc gọi.'), { status: response.status });
  }
  return (await response.json()) as T;
}

function csrf(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CUSTOMER_CSRF_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(CUSTOMER_CSRF_COOKIE.length + 1)) : '';
}

async function safe<T extends { ok: boolean }>(work: () => Promise<T>): Promise<T | typeof UNAVAILABLE> {
  try {
    return await work();
  } catch (error) {
    return { ...UNAVAILABLE, message: error instanceof Error && error.message ? error.message : UNAVAILABLE.message };
  }
}

/** Bản thật: cookie `ep_connect` của cổng khách (cùng origin), không cần CSRF vì máy chủ kiểm `Origin`. */
export const customerCallApi: CustomerCallApi = {
  async config() {
    try {
      const response = await fetch(`${CONNECT_CALL_REST_ROOT}/config`, { credentials: 'same-origin', cache: 'no-store' });
      return response.ok ? ((await response.json()) as CallConfig) : { enabled: false, maxParticipants: 2 };
    } catch {
      return { enabled: false, maxParticipants: 2 };
    }
  },
  start: async (conversationId, media) =>
    safe(async () => {
      const response = await fetch(CONNECT_CALL_REST_ROOT, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversationId, media }),
      });
      if (!response.ok) throw new Error(response.status === 401 ? 'Phiên của bạn đã hết hạn, vui lòng tải lại trang.' : 'Chưa gọi được, vui lòng thử lại.');
      return (await response.json()) as CallStartResponse;
    }),
  accept: (callId) => safe(() => post<CallAcceptResponse>(connectCallRestPath(callId, 'accept'))),
  decline: (callId) => safe(() => post<CallDeclineResponse>(connectCallRestPath(callId, 'decline'))),
  end: (callId) => safe(() => post<CallEndResponse>(connectCallRestPath(callId, 'end'))),
  heartbeat: (callId) => safe(() => post<CallAck>(connectCallRestPath(callId, 'heartbeat'))),
  token: (callId) => post<CallTokenResponse>(connectCallRestPath(callId, 'token')),
  async ringing() {
    try {
      const response = await fetch(`${CONNECT_CALL_REST_ROOT}/ringing`, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return [];
      const body = (await response.json()) as { items?: unknown };
      return Array.isArray(body.items) ? (body.items as CallIncoming[]).filter((item) => item && typeof item === 'object' && item.call && typeof item.call.callId === 'string') : [];
    } catch {
      return [];
    }
  },
  add: (callId, people) =>
    safe(async () => {
      const response = await fetch(connectCallRestPath(callId, 'add'), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userIds: people.userIds ?? [], customerIds: people.customerIds ?? [] }),
      });
      if (!response.ok) throw new Error(response.status === 401 ? 'Phiên của bạn đã hết hạn, vui lòng tải lại trang.' : 'Chưa mời thêm được, vui lòng thử lại.');
      return (await response.json()) as CallAck;
    }),
  async candidates(conversationId) {
    const empty: ConnectCallCandidates = { enabled: false, maxParticipants: 2, staff: [], customers: [] };
    try {
      const response = await fetch(`/api/connect/v1/chat/conversations/${encodeURIComponent(conversationId)}/call-candidates`, { credentials: 'same-origin', cache: 'no-store', headers: { [CUSTOMER_CSRF_HEADER]: csrf() } });
      if (!response.ok) return empty;
      const body = (await response.json()) as Partial<ConnectCallCandidates>;
      return { enabled: body.enabled === true, maxParticipants: Number(body.maxParticipants) || 2, staff: Array.isArray(body.staff) ? body.staff : [], customers: Array.isArray(body.customers) ? body.customers : [] };
    } catch {
      return empty;
    }
  },
  async prefs() {
    try {
      const response = await fetch('/api/connect/v1/me/call-prefs', { credentials: 'same-origin', cache: 'no-store' });
      return response.ok ? normalizeConnectCustomerCallPrefs((await response.json()) as Record<string, unknown>) : DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
    } catch {
      return DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
    }
  },
  events(callId, body, keepalive) {
    postEvents(connectCallRestPath(callId, 'events'), body, keepalive, (url, init) => fetch(url, { ...init, credentials: 'same-origin' }));
  },
  endOnUnload(callId) {
    try {
      const sent = typeof navigator !== 'undefined' && navigator.sendBeacon?.(connectCallRestPath(callId, 'end'), new Blob(['{}'], { type: 'application/json' }));
      if (!sent) void fetch(connectCallRestPath(callId, 'end'), { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body: '{}' });
    } catch {
      // Không gửi được thì máy chủ cho rời sau thời gian chờ nối lại (30 giây).
    }
  },
};

/**
 * Bản của CẦU NỐI tài khoản ERP (docs/connect-tai-khoan-erp.md): người dùng ERP gọi/nghe với doanh nghiệp `tenantCode` mình là khách, ngay trong ERP. Cuộc gọi đi
 * realtime-api `/api/realtime/v1/connect-partner/<mã-dn>/calls/...` bằng phiên ERP (cookie + `x-csrf-token` của `authFetch`); người mời thêm và thiết bị mặc định đi cầu
 * nối api `partner/<mã-dn>/...`. Cùng hợp đồng phản hồi với bản của khách.
 */
export function partnerCallApi(tenantCode: string): CustomerCallApi {
  const root = connectPartnerCallRestRoot(tenantCode);
  const path = (callId: string, action: ConnectPartnerCallAction) => connectPartnerCallRestPath(tenantCode, callId, action);
  const bridge = (rest: string) => `${CONNECT_PARTNER_API_ROOT}/${encodeURIComponent(tenantCode)}/${rest}`;
  const send = async <T,>(url: string, body: unknown = {}): Promise<T> => {
    const response = await authFetch(url, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status === 401) throw Object.assign(new Error('Phiên đăng nhập đã hết hạn, vui lòng tải lại trang.'), { status: 401 });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;
      throw Object.assign(new Error(typeof payload?.message === 'string' ? payload.message : 'Chưa xử lý được cuộc gọi.'), { status: response.status });
    }
    return (await response.json()) as T;
  };
  return {
    async config() {
      try {
        const response = await authFetch(`${root}/config`, { cache: 'no-store' });
        return response.ok ? ((await response.json()) as CallConfig) : { enabled: false, maxParticipants: 2 };
      } catch {
        return { enabled: false, maxParticipants: 2 };
      }
    },
    start: (conversationId, media) => safe(() => send<CallStartResponse>(root, { conversationId, media })),
    accept: (callId) => safe(() => send<CallAcceptResponse>(path(callId, 'accept'))),
    decline: (callId) => safe(() => send<CallDeclineResponse>(path(callId, 'decline'))),
    end: (callId) => safe(() => send<CallEndResponse>(path(callId, 'end'))),
    heartbeat: (callId) => safe(() => send<CallAck>(path(callId, 'heartbeat'))),
    token: (callId) => send<CallTokenResponse>(path(callId, 'token')),
    async ringing() {
      try {
        const response = await authFetch(`${root}/ringing`, { cache: 'no-store' });
        if (!response.ok) return [];
        const body = (await response.json()) as { items?: unknown };
        return Array.isArray(body.items) ? (body.items as CallIncoming[]).filter((item) => item && typeof item === 'object' && item.call && typeof item.call.callId === 'string') : [];
      } catch {
        return [];
      }
    },
    add: (callId, people) => safe(() => send<CallAck>(path(callId, 'add'), { userIds: people.userIds ?? [], customerIds: people.customerIds ?? [] })),
    async candidates(conversationId) {
      const empty: ConnectCallCandidates = { enabled: false, maxParticipants: 2, staff: [], customers: [] };
      try {
        const response = await authFetch(bridge(`chat/conversations/${encodeURIComponent(conversationId)}/call-candidates`), { cache: 'no-store' });
        if (!response.ok) return empty;
        const body = (await response.json()) as Partial<ConnectCallCandidates>;
        return { enabled: body.enabled === true, maxParticipants: Number(body.maxParticipants) || 2, staff: Array.isArray(body.staff) ? body.staff : [], customers: Array.isArray(body.customers) ? body.customers : [] };
      } catch {
        return empty;
      }
    },
    async prefs() {
      try {
        const response = await authFetch(bridge('me/call-prefs'), { cache: 'no-store' });
        return response.ok ? normalizeConnectCustomerCallPrefs((await response.json()) as Record<string, unknown>) : DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
      } catch {
        return DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
      }
    },
    events(callId, body, keepalive) {
      postEvents(path(callId, 'events'), body, keepalive, (url, init) => authFetch(url, init));
    },
    endOnUnload(callId) {
      try {
        // `sendBeacon` gửi kèm cookie phiên ERP và Origin; không có `x-csrf-token` nhưng realtime-api không đòi (kiểm Origin như REST cuộc gọi nội bộ).
        const sent = typeof navigator !== 'undefined' && navigator.sendBeacon?.(path(callId, 'end'), new Blob(['{}'], { type: 'application/json' }));
        if (!sent) void fetch(path(callId, 'end'), { method: 'POST', credentials: 'include', keepalive: true, headers: { 'content-type': 'application/json' }, body: '{}' });
      } catch {
        // Máy chủ cho rời sau thời gian chờ nối lại.
      }
    },
  };
}
