import {
  CALL_ACCEPT_CLIENT_EVENT,
  CALL_ADD_CLIENT_EVENT,
  CALL_DECLINE_CLIENT_EVENT,
  CALL_END_CLIENT_EVENT,
  CALL_HEARTBEAT_CLIENT_EVENT,
  CALL_INVITE_CLIENT_EVENT,
  CALL_MODERATE_CLIENT_EVENT,
  type CallAck,
  type CallConfig,
  type CallIncoming,
  type CallMedia,
  type CallModerateAction,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import { authFetch, requestRealtime } from '@enterprise-platform/shared-ui';

/** Cổng nói chuyện với máy chủ cho cuộc gọi (tách ra để thử nghiệm dùng bản giả). */
export interface CallApi {
  invite(conversationId: string, media: CallMedia): Promise<CallAck>;
  accept(callId: string): Promise<CallAck>;
  decline(callId: string): Promise<CallAck>;
  end(callId: string, all?: boolean): Promise<CallAck>;
  add(callId: string, userIds: readonly string[]): Promise<CallAck>;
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

async function http<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) {
    let message = 'Không vào được cuộc gọi, vui lòng thử lại.';
    try {
      const body = (await response.json()) as { message?: unknown };
      if (typeof body.message === 'string') message = body.message;
    } catch {
      // Giữ câu mặc định.
    }
    throw new Error(message);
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
  accept: (callId) => send(CALL_ACCEPT_CLIENT_EVENT, { callId }),
  decline: (callId) => send(CALL_DECLINE_CLIENT_EVENT, { callId }),
  end: (callId, all) => send(CALL_END_CLIENT_EVENT, { callId, ...(all ? { all: true } : {}) }),
  add: (callId, userIds) => send(CALL_ADD_CLIENT_EVENT, { callId, userIds }),
  moderate: (callId, userId, action) => send(CALL_MODERATE_CLIENT_EVENT, { callId, userId, action }),
  heartbeat: (callId) => send(CALL_HEARTBEAT_CLIENT_EVENT, { callId }),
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
