'use client';

import {
  CONNECT_CALL_REST_ROOT,
  connectCallRestPath,
  type CallAck,
  type CallAcceptResponse,
  type CallConfig,
  type CallDeclineResponse,
  type CallEndResponse,
  type CallIncoming,
  type CallMedia,
  type CallStartResponse,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import {
  CONNECT_CUSTOMER_SIGNAL_EVENT,
  DEFAULT_CONNECT_CUSTOMER_CALL_PREFS,
  normalizeConnectCustomerCallPrefs,
  type ConnectCallCandidates,
} from '@enterprise-platform/contracts-connect';
import { useEffect, useRef, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { CUSTOMER_API_ROOT } from '../connect-api';
import { CustomerCallProvider } from '../call/customer-call';
import type { CustomerCallApi } from '../call/customer-call-api';
import { personalBearer } from './personal-api';

const UNAVAILABLE = { ok: false as const, error: 'unavailable' as const, message: 'Mạng chập chờn, vui lòng thử lại.' };

/** Gọi REST cuộc gọi của khách bằng thẻ CÁ NHÂN (Bearer `cx1`), không cookie. realtime-api cho qua khi có Bearer (dù có Origin của cổng). */
async function callFetch(path: string, method: 'GET' | 'POST', body?: unknown): Promise<Response> {
  const token = personalBearer();
  return fetch(path, {
    method,
    credentials: 'omit',
    cache: 'no-store',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  });
}

async function post<T extends { ok: boolean }>(path: string, body?: unknown): Promise<T | typeof UNAVAILABLE> {
  try {
    const response = await callFetch(path, 'POST', body);
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;
      return { ...UNAVAILABLE, message: typeof payload?.message === 'string' ? payload.message : response.status === 401 ? 'Phiên của bạn đã hết hạn, vui lòng mở lại trang.' : 'Chưa xử lý được cuộc gọi.' };
    }
    return (await response.json()) as T;
  } catch (error) {
    return { ...UNAVAILABLE, message: error instanceof Error && error.message ? error.message : UNAVAILABLE.message };
  }
}

/**
 * Cổng REST cuộc gọi cho VÙNG CÁ NHÂN: giống `customerCallApi` nhưng dùng thẻ cá nhân (Bearer) thay cookie doanh nghiệp. `me/call-prefs` và `call-candidates` đi
 * qua api với cùng thẻ cá nhân (được `personalRouteAllowed` cho phép).
 */
export const personalCallApi: CustomerCallApi = {
  async config() {
    const off: CallConfig = { enabled: false, maxParticipants: 2 };
    try {
      const response = await callFetch(`${CONNECT_CALL_REST_ROOT}/config`, 'GET');
      if (!response.ok) return off;
      const body = (await response.json().catch(() => null)) as CallConfig | null;
      return body && typeof body === 'object' ? body : off;
    } catch {
      return off;
    }
  },
  start: (conversationId: string, media: CallMedia) => post<CallStartResponse>(CONNECT_CALL_REST_ROOT, { conversationId, media }),
  accept: (callId) => post<CallAcceptResponse>(connectCallRestPath(callId, 'accept')),
  decline: (callId) => post<CallDeclineResponse>(connectCallRestPath(callId, 'decline')),
  end: (callId) => post<CallEndResponse>(connectCallRestPath(callId, 'end')),
  heartbeat: (callId) => post<CallAck>(connectCallRestPath(callId, 'heartbeat')),
  token: async (callId) => {
    const response = await callFetch(connectCallRestPath(callId, 'token'), 'POST');
    if (!response.ok) throw Object.assign(new Error('Chưa lấy được thẻ vào phòng.'), { status: response.status });
    return (await response.json()) as CallTokenResponse;
  },
  async ringing() {
    try {
      const response = await callFetch(`${CONNECT_CALL_REST_ROOT}/ringing`, 'GET');
      if (!response.ok) return [];
      const body = (await response.json()) as { items?: unknown };
      return Array.isArray(body.items) ? (body.items as CallIncoming[]).filter((item) => item && typeof item === 'object' && item.call && typeof item.call.callId === 'string') : [];
    } catch {
      return [];
    }
  },
  add: (callId, people) => post<CallAck>(connectCallRestPath(callId, 'add'), { userIds: people.userIds ?? [], customerIds: people.customerIds ?? [] }),
  async candidates(conversationId) {
    const empty: ConnectCallCandidates = { enabled: false, maxParticipants: 2, staff: [], customers: [] };
    try {
      const response = await callFetch(`${CUSTOMER_API_ROOT}/chat/conversations/${encodeURIComponent(conversationId)}/call-candidates`, 'GET');
      if (!response.ok) return empty;
      const body = (await response.json()) as Partial<ConnectCallCandidates>;
      return { enabled: body.enabled === true, maxParticipants: Number(body.maxParticipants) || 2, staff: Array.isArray(body.staff) ? body.staff : [], customers: Array.isArray(body.customers) ? body.customers : [] };
    } catch {
      return empty;
    }
  },
  async prefs() {
    try {
      const response = await callFetch(`${CUSTOMER_API_ROOT}/me/call-prefs`, 'GET');
      return response.ok ? normalizeConnectCustomerCallPrefs((await response.json()) as Record<string, unknown>) : DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
    } catch {
      return DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
    }
  },
  events(callId, body, keepalive) {
    // Mốc đo đạc như cuộc gọi nội bộ: không chờ, lỗi bỏ qua.
    try {
      const token = personalBearer();
      void fetch(connectCallRestPath(callId, 'events'), {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        keepalive,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      }).catch(() => undefined);
    } catch {
      // Bỏ qua.
    }
  },
  endOnUnload(callId) {
    // sendBeacon không gửi được header Authorization → dùng fetch keepalive kèm Bearer.
    try {
      const token = personalBearer();
      void fetch(connectCallRestPath(callId, 'end'), { method: 'POST', credentials: 'omit', keepalive: true, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: '{}' });
    } catch {
      // Không gửi được thì máy chủ cho rời sau thời gian chờ nối lại.
    }
  },
};

/**
 * Cuộc gọi của VÙNG CÁ NHÂN (khách ↔ khách): gắn quanh khu Cá nhân. Dùng lại `CustomerCallProvider` (màn cuộc gọi xanh, chuông, nhặt chuông đã lỡ) nhưng:
 *  - thẻ cá nhân cho REST và cho socket (`auth.token`), không cookie doanh nghiệp;
 *  - KHÔNG đăng ký nút gọi toàn cục (khung chat cá nhân tự gọi `controller.start` qua `useCustomerCall`).
 */
export function ConnectPersonalCalls({ me, children }: { readonly me?: string; readonly children?: ReactNode }) {
  return (
    <CustomerCallProvider api={personalCallApi} token={personalBearer} registerSlot={false} {...(me ? { me } : {})}>
      {children}
    </CustomerCallProvider>
  );
}

/* --------------------------------------------- Realtime của vùng cá nhân trên web (thay cho tải lại định kỳ) --------------------------------------------- */

let shared: { socket: Socket; users: number } | undefined;

function acquirePersonalSocket(): Socket | undefined {
  if (shared) {
    shared.users += 1;
    return shared.socket;
  }
  try {
    // Thẻ cá nhân trong `auth.token` (không cookie): realtime-api cho vào đúng phòng riêng của khách trong tenant cá nhân.
    const socket = io('/', { path: '/realtime/socket.io', transports: ['websocket'], withCredentials: false, auth: (cb: (data: { token: string }) => void) => cb({ token: personalBearer() ?? '' }) });
    shared = { socket, users: 1 };
    return socket;
  } catch {
    return undefined;
  }
}

function releasePersonalSocket(socket: Socket | undefined): void {
  if (!socket || !shared || shared.socket !== socket) return;
  shared.users -= 1;
  if (shared.users > 0) return;
  shared = undefined;
  socket.disconnect();
}

/**
 * Nghe tín hiệu `connect.customer.changed` của VÙNG CÁ NHÂN qua socket thẻ cá nhân (thay cho tải lại 8–10 giây như trước). Vẫn có tải lại dự phòng thưa
 * (`fallbackMs`, chỉ khi tab hiện) phòng khi socket chưa nối. Chỉ dùng ở khu Cá nhân (thẻ cá nhân phải đã có).
 */
export function usePersonalRealtime(onSignal: () => void, fallbackMs = 30_000): void {
  const callback = useRef(onSignal);
  callback.current = onSignal;
  useEffect(() => {
    const socket = acquirePersonalSocket();
    const handler = () => callback.current();
    socket?.on(CONNECT_CUSTOMER_SIGNAL_EVENT, handler);
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') callback.current();
    }, fallbackMs);
    return () => {
      clearInterval(timer);
      socket?.off(CONNECT_CUSTOMER_SIGNAL_EVENT, handler);
      releasePersonalSocket(socket);
    };
  }, [fallbackMs]);
}
