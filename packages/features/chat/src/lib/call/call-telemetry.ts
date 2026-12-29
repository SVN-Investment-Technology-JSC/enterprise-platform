import {
  CALL_CLIENT_DETAIL_MAX,
  CALL_CLIENT_EVENTS_MAX,
  type CallClientEvent,
  type CallClientEventsRequest,
  type CallClientNetwork,
  type CallClientPlatform,
  type CallClientStage,
} from '@enterprise-platform/contracts-realtime';

/**
 * Đo đạc cuộc gọi phía web / trợ lý máy tính (hợp đồng `call-telemetry.ts` của contracts-realtime): bộ điều khiển báo các mốc (hiện chuông, bấm nghe, nhận
 * xong, có thẻ, đang nối phòng, đã vào phòng, nghe được tiếng bên kia, rớt/nối lại, bỏ cuộc, kết thúc). Gom theo cuộc gọi và gửi sau một nhịp ngắn; mốc quan
 * trọng (nghe được tiếng, bỏ cuộc, kết thúc) gửi ngay để máy chủ kịp dùng. Không bao giờ ném, không chặn cuộc gọi.
 */

export interface CallTelemetry {
  /** Ghi một mốc của cuộc `callId` (`detail`: lý do ngắn, KHÔNG có tên người / số điện thoại / thẻ). */
  mark(callId: string, stage: CallClientStage, detail?: string): void;
  /** Gửi ngay mọi mốc đang chờ; `keepalive` khi trang đang đóng. */
  flush(keepalive?: boolean): void;
}

export interface CallTelemetryOptions {
  readonly send: (callId: string, body: CallClientEventsRequest, keepalive: boolean) => void;
  readonly platform: CallClientPlatform;
  readonly appVersion?: string;
  readonly now?: () => number;
  readonly network?: () => CallClientNetwork;
  /** Hẹn gửi gom; trả hàm huỷ. */
  readonly schedule?: (fn: () => void, ms: number) => () => void;
}

/** Gom mốc trong chừng này rồi mới gửi (đỡ một yêu cầu mỗi mốc). */
export const CALL_TELEMETRY_BATCH_MS = 1_000;
/**
 * Mốc gửi ngay (máy chủ dùng `remote_audio` làm mốc "có tiếng"; `audio_heard` để so lúc nghe thật với lúc máy chủ coi là có tiếng; kết thúc/bỏ cuộc phải
 * tới trước khi trang đóng).
 */
const IMMEDIATE: ReadonlySet<CallClientStage> = new Set<CallClientStage>(['remote_audio', 'audio_heard', 'connect_failed', 'ended_local']);
/**
 * Mốc chỉ có nghĩa lần đầu trong một cuộc gọi (kết thúc: lần đầu mang lý do thật; máy chủ xác nhận kết thúc sau đó không gửi lại; micro/tiếng: chỉ lần đầu,
 * vào lại phòng giữa cuộc không ghi lại).
 */
const ONCE: ReadonlySet<CallClientStage> = new Set<CallClientStage>([
  'incoming_shown',
  'answer_tapped',
  'accept_ok',
  'token_ok',
  'remote_audio',
  'ended_local',
  'mic_opening',
  'mic_published',
  'mic_failed',
  'remote_mic',
  'audio_heard',
]);
/** Nhớ mốc "một lần" của chừng này cuộc gọi gần nhất. */
const REMEMBER_CALLS = 20;

/** Loại mạng theo trình duyệt (Network Information API chỉ có ở một số trình duyệt; không biết thì `unknown`). */
export function browserNetwork(): CallClientNetwork {
  if (typeof navigator === 'undefined') return 'unknown';
  if (navigator.onLine === false) return 'none';
  const type = (navigator as Navigator & { connection?: { type?: unknown } }).connection?.type;
  return type === 'wifi' || type === 'cellular' || type === 'ethernet' || type === 'none' ? type : 'unknown';
}

export function createCallTelemetry(options: CallTelemetryOptions): CallTelemetry {
  const now = options.now ?? Date.now;
  const network = options.network ?? browserNetwork;
  const schedule =
    options.schedule ??
    ((fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    });
  const pending = new Map<string, CallClientEvent[]>();
  const seen = new Map<string, Set<CallClientStage>>();
  let cancelTimer: (() => void) | null = null;

  const send = (callId: string, events: CallClientEvent[], keepalive: boolean) => {
    for (let index = 0; index < events.length; index += CALL_CLIENT_EVENTS_MAX) {
      const body: CallClientEventsRequest = {
        platform: options.platform,
        ...(options.appVersion ? { appVersion: options.appVersion } : {}),
        network: network(),
        sentAt: new Date(now()).toISOString(),
        events: events.slice(index, index + CALL_CLIENT_EVENTS_MAX),
      };
      try {
        options.send(callId, body, keepalive);
      } catch {
        // Gửi hỏng: bỏ (đo đạc không được làm phiền cuộc gọi).
      }
    }
  };

  const flush = (keepalive = false) => {
    cancelTimer?.();
    cancelTimer = null;
    const batches = [...pending.entries()];
    pending.clear();
    for (const [callId, events] of batches) if (events.length > 0) send(callId, events, keepalive);
  };

  return {
    mark(callId, stage, detail) {
      try {
        if (!callId) return;
        let stages = seen.get(callId);
        if (!stages) {
          stages = new Set();
          seen.set(callId, stages);
          if (seen.size > REMEMBER_CALLS) seen.delete(seen.keys().next().value as string);
        }
        if (ONCE.has(stage) && stages.has(stage)) return;
        stages.add(stage);
        const text = typeof detail === 'string' ? detail.replace(/\s+/g, ' ').trim().slice(0, CALL_CLIENT_DETAIL_MAX) : '';
        const event: CallClientEvent = { stage, at: new Date(now()).toISOString(), ...(text ? { detail: text } : {}) };
        const list = pending.get(callId) ?? [];
        list.push(event);
        pending.set(callId, list);
        if (IMMEDIATE.has(stage)) {
          flush();
          return;
        }
        if (!cancelTimer) {
          cancelTimer = schedule(() => {
            cancelTimer = null;
            flush();
          }, CALL_TELEMETRY_BATCH_MS);
        }
      } catch {
        // Bỏ qua.
      }
    },
    flush,
  };
}
