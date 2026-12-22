import {
  CONNECT_CALL_REST_ROOT,
  connectCallRestPath,
  type CallAcceptResponse,
  type CallAck,
  type CallConfig,
  type CallDeclineResponse,
  type CallEndResponse,
  type CallIncoming,
  type CallMedia,
  type CallStartResponse,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';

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
  endOnUnload(callId) {
    try {
      const sent = typeof navigator !== 'undefined' && navigator.sendBeacon?.(connectCallRestPath(callId, 'end'), new Blob(['{}'], { type: 'application/json' }));
      if (!sent) void fetch(connectCallRestPath(callId, 'end'), { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body: '{}' });
    } catch {
      // Không gửi được thì máy chủ cho rời sau thời gian chờ nối lại (30 giây).
    }
  },
};
