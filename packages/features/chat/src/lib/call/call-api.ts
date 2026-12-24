import {
  callRestPath,
  CALL_ACCEPT_CLIENT_EVENT,
  CALL_ADD_CLIENT_EVENT,
  CALL_DECLINE_CLIENT_EVENT,
  CALL_END_CLIENT_EVENT,
  CALL_HEARTBEAT_CLIENT_EVENT,
  CALL_INVITE_CLIENT_EVENT,
  CONNECT_CALL_INVITE_CLIENT_EVENT,
  CALL_MODERATE_CLIENT_EVENT,
  type CallAck,
  type CallAcceptResponse,
  type CallClientEventsRequest,
  type CallConfig,
  type CallErrorCode,
  type CallIncoming,
  type CallMedia,
  type CallModerateAction,
  type CallState,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import { authFetch, requestRealtime } from '@enterprise-platform/shared-ui';

/** Cổng nói chuyện với máy chủ cho cuộc gọi (tách ra để thử nghiệm dùng bản giả). */
export interface CallApi {
  invite(conversationId: string, media: CallMedia): Promise<CallAck>;
  /** Gọi KHÁCH trong hội thoại ERP Connect (socket `connect.call.invite`). Vắng ở bản giả cũ. */
  inviteConnect?(conversationId: string, media: CallMedia): Promise<CallAck>;
  accept(callId: string): Promise<CallAck>;
  decline(callId: string): Promise<CallAck>;
  end(callId: string, all?: boolean): Promise<CallAck>;
  /** `customerIds`: chỉ cuộc gọi ERP Connect (mời khách của hội thoại vào cuộc đang gọi). */
  add(callId: string, userIds: readonly string[], customerIds?: readonly string[]): Promise<CallAck>;
  moderate(callId: string, userId: string, action: CallModerateAction): Promise<CallAck>;
  heartbeat(callId: string): Promise<CallAck>;
  token(callId: string): Promise<CallTokenResponse>;
  config(): Promise<CallConfig>;
  /** Cuộc gọi đang đổ chuông cho mình (nhặt lại khi lỡ tín hiệu `call.incoming`); máy chủ chưa có đường dẫn này (404) hoặc lỗi thì trả rỗng. */
  ringing(): Promise<readonly CallIncoming[]>;
  /**
   * Hỏi máy chủ có được ghi âm không (`feature.call_recording` theo gói của công ty). Ném `Error` kèm thông báo tiếng Việt của máy
   * chủ khi tính năng bị tắt; máy chủ cũ (404), mất mạng hay lỗi khác thì cho qua như trước.
   */
  authorizeRecording?(callId: string): Promise<void>;
  /**
   * NHẬN + thẻ vào phòng trong MỘT lượt HTTP (`POST calls/:id/accept`), không cần socket. `null` = máy chủ cũ chưa có đường này (404/405):
   * người gọi lùi về {@link accept} + {@link token}.
   */
  acceptWithToken?(callId: string): Promise<{ readonly ack: CallAck; readonly token?: CallTokenResponse } | null>;
  /** Báo rời cuộc gọi khi trang đang đóng (`navigator.sendBeacon`, không chờ trả lời). */
  endOnUnload?(callId: string): void;
  /**
   * Gửi mốc đo đạc phía máy khách (`POST calls/:id/events`, hợp đồng `CallClientEventsRequest`). Không chờ, không ném; `keepalive` khi trang đang đóng.
   * Vắng ở bản giả cũ.
   */
  sendEvents?(callId: string, body: CallClientEventsRequest, keepalive: boolean): void;
}

const ROOT = '/api/realtime/v1/calls';
const OFFLINE: CallAck = { ok: false, error: 'unavailable', message: 'Chưa kết nối máy chủ, vui lòng kiểm tra mạng rồi thử lại.' };

async function send(event: string, payload: unknown): Promise<CallAck> {
  try {
    const ack = await requestRealtime<CallAck | undefined>(event, payload);
    return ack && typeof ack === 'object' && 'ok' in ack ? ack : OFFLINE;
  } catch {
    return OFFLINE;
  }
}

/** Máy chủ cũ chưa có đường REST này. */
const OLD_SERVER = Symbol('old-server');

/**
 * POST một thao tác REST của cuộc gọi (`accept`, `decline`, `end`, `heartbeat`). Lỗi nghiệp vụ máy chủ trả HTTP 200 `{ ok: false }`. 404/405 = máy
 * chủ cũ ({@link OLD_SERVER}); mất mạng / lỗi khác = "chưa kết nối" (người gọi tự lùi về socket nếu cần).
 */
async function post<T extends { readonly ok: boolean }>(callId: string, action: 'accept' | 'decline' | 'end' | 'heartbeat'): Promise<T | typeof OLD_SERVER | null> {
  let response: Response;
  try {
    response = await authFetch(callRestPath(callId, action), {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
  } catch {
    return null;
  }
  if (response.status === 404 || response.status === 405) return OLD_SERVER;
  // 409 = lỗi nghiệp vụ có mã (vd. `answered_elsewhere`: đã nhận ở thiết bị khác), thân vẫn là `{ ok: false, error, message }`.
  if (!response.ok && response.status !== 409) return null;
  try {
    const body = (await response.json()) as T;
    return body && typeof body === 'object' && typeof body.ok === 'boolean' ? body : null;
  } catch {
    return null;
  }
}

const failure = (error: CallErrorCode, message: string): CallAck => ({ ok: false, error, message });

/** Nhận máy bằng REST (một lượt: nhận + thẻ). `null` = máy chủ cũ, dùng đường socket. */
async function acceptWithToken(callId: string): Promise<{ readonly ack: CallAck; readonly token?: CallTokenResponse } | null> {
  const body = await post<CallAcceptResponse>(callId, 'accept');
  if (body === OLD_SERVER) return null;
  if (!body) return { ack: OFFLINE };
  if (!body.ok) return { ack: failure(body.error, body.message) };
  const token = body.token as Partial<CallTokenResponse> | undefined;
  if (!body.call || !token || typeof token.url !== 'string' || typeof token.token !== 'string') return { ack: OFFLINE };
  return { ack: { ok: true, call: body.call }, token: body.token };
}

/** Từ chối: REST trước (không cần socket: cửa sổ vừa mở, socket chưa nối), máy chủ cũ hoặc mất mạng thì socket. */
async function decline(callId: string): Promise<CallAck> {
  const body = await post<{ ok: true } | { ok: false; error: CallErrorCode; message: string }>(callId, 'decline');
  // REST không trả trạng thái cuộc gọi; trạng thái thật tới qua `call.state` (người dùng ở trang này chỉ cần biết đã từ chối xong).
  if (body && body !== OLD_SERVER) return body.ok ? { ok: true, call: { callId } as unknown as CallState } : failure(body.error, body.message);
  return send(CALL_DECLINE_CLIENT_EVENT, { callId });
}

/** Nhịp tim: socket (để socket này giữ mình trong cuộc); socket chưa nối thì REST (máy chủ vẫn biết mình còn sống). */
async function heartbeat(callId: string): Promise<CallAck> {
  const ack = await send(CALL_HEARTBEAT_CLIENT_EVENT, { callId });
  if (ack.ok || ack.error !== 'unavailable') return ack;
  const body = await post<CallAck>(callId, 'heartbeat');
  return body && body !== OLD_SERVER ? body : ack;
}

/** Mốc đo đạc: một lượt POST, không chờ, lỗi bỏ qua (đo đạc không bao giờ được làm phiền cuộc gọi). `keepalive` gửi được cả khi trang đang đóng. */
function sendEvents(callId: string, body: CallClientEventsRequest, keepalive: boolean): void {
  try {
    void authFetch(callRestPath(callId, 'events'), {
      method: 'POST',
      cache: 'no-store',
      keepalive,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => undefined);
  } catch {
    // Không có fetch (môi trường lạ): bỏ.
  }
}

function endOnUnload(callId: string): void {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return;
    navigator.sendBeacon(callRestPath(callId, 'end'), new Blob(['{}'], { type: 'text/plain' }));
  } catch {
    // Trang đang đóng: không làm được gì thêm, máy chủ tự cho rời sau thời gian chờ nối lại.
  }
}

/** Lỗi HTTP của đường gọi: kèm mã trạng thái và mã lỗi của máy chủ (vd. 409 `answered_elsewhere`) để bên gọi xử lý đúng. */
export class CallHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'CallHttpError';
  }
}

async function http<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) {
    let message = 'Không vào được cuộc gọi, vui lòng thử lại.';
    let code: string | null = null;
    try {
      const body = (await response.json()) as { message?: unknown; code?: unknown; error?: unknown };
      if (typeof body.message === 'string') message = body.message;
      if (typeof body.code === 'string') code = body.code;
      else if (typeof body.error === 'string') code = body.error;
    } catch {
      // Giữ câu mặc định.
    }
    throw new CallHttpError(message, response.status, code);
  }
  return (await response.json()) as T;
}

/** Chỉ nhận mục có dạng `CallIncoming` hợp lệ: máy chủ trả sai dạng thì bỏ qua, không làm hỏng giao diện. */
function asIncoming(value: unknown): CallIncoming | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as { call?: unknown; ringTimeoutMs?: unknown; ringOn?: unknown };
  const call = item.call as { callId?: unknown; participants?: unknown } | undefined;
  if (!call || typeof call.callId !== 'string' || !Array.isArray(call.participants)) return null;
  if (typeof item.ringTimeoutMs !== 'number' || !Number.isFinite(item.ringTimeoutMs)) return null;
  return { call: call as unknown as CallIncoming['call'], ringTimeoutMs: item.ringTimeoutMs, ringOn: item.ringOn === 'desktop' ? 'desktop' : 'all' };
}

async function ringing(): Promise<readonly CallIncoming[]> {
  try {
    const response = await authFetch(`${ROOT}/ringing`, { cache: 'no-store' });
    // 404 (máy chủ cũ chưa có đường dẫn này), 401 hay lỗi khác: lặng lẽ coi như không có cuộc nào đang chuông.
    if (!response.ok) return [];
    const body = (await response.json()) as { items?: unknown };
    return Array.isArray(body.items) ? body.items.map(asIncoming).filter((item): item is CallIncoming => item !== null) : [];
  } catch {
    return [];
  }
}

export const callApi: CallApi = {
  invite: (conversationId, media) => send(CALL_INVITE_CLIENT_EVENT, { conversationId, media }),
  inviteConnect: (conversationId, media) => send(CONNECT_CALL_INVITE_CLIENT_EVENT, { conversationId, media }),
  accept: (callId) => send(CALL_ACCEPT_CLIENT_EVENT, { callId }),
  decline,
  end: (callId, all) => send(CALL_END_CLIENT_EVENT, { callId, ...(all ? { all: true } : {}) }),
  add: (callId, userIds, customerIds) => send(CALL_ADD_CLIENT_EVENT, { callId, userIds, ...(customerIds && customerIds.length ? { customerIds } : {}) }),
  moderate: (callId, userId, action) => send(CALL_MODERATE_CLIENT_EVENT, { callId, userId, action }),
  heartbeat,
  acceptWithToken,
  endOnUnload,
  sendEvents,
  token: (callId) => http<CallTokenResponse>(`${ROOT}/${encodeURIComponent(callId)}/token`, { method: 'POST' }),
  config: () => http<CallConfig>(`${ROOT}/config`),
  ringing,
  async authorizeRecording(callId) {
    let response: Response;
    try {
      response = await authFetch(`${ROOT}/${encodeURIComponent(callId)}/recording`, { method: 'POST', cache: 'no-store' });
    } catch {
      return;
    }
    if (response.status !== 403) return;
    let message = 'Tính năng ghi âm chưa được bật cho gói của bạn.';
    try {
      const body = (await response.json()) as { code?: unknown; message?: unknown };
      // 403 do tính năng bị tắt; 403 khác (chưa tham gia cuộc gọi) không phải việc của hàng rào này.
      if (body.code !== 'TENANT_FEATURE_DISABLED') return;
      if (typeof body.message === 'string' && body.message) message = body.message;
    } catch {
      return;
    }
    throw new Error(message);
  },
};
