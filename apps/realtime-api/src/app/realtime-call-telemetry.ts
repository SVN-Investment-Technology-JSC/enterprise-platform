import {
  CALL_CLIENT_DETAIL_MAX,
  CALL_CLIENT_EVENTS_MAX,
  CALL_CLIENT_NETWORKS,
  CALL_CLIENT_PLATFORMS,
  CALL_CLIENT_STAGES,
  CALL_CLIENT_VERSION_MAX,
  type CallClientNetwork,
  type CallClientPlatform,
  type CallClientStage,
} from '@enterprise-platform/contracts-realtime';

/**
 * Đọc thân `POST .../calls/:callId/events` (đo đạc phía máy khách, hợp đồng `call-telemetry.ts` của contracts-realtime) một cách dung sai: sai dạng thì bỏ
 * phần sai, không bao giờ ném. Chuỗi do máy khách gửi được làm sạch (bỏ ký tự điều khiển) và cắt ngắn trước khi ghi nhật ký.
 */

/** Một người gửi tối đa chừng này lần mỗi phút (mỗi replica); quá thì bỏ lặng lẽ (đo đạc không được làm phiền cuộc gọi). */
export const CALL_CLIENT_REQUESTS_PER_MINUTE = 30;
/** Thân `POST .../calls/:id/events` lớn nhất (20 mốc, ghi chú ≤ 200 ký tự: chỉ vài KB). */
export const CALL_CLIENT_EVENTS_MAX_BYTES = 32 * 1024;
/** Lệch giờ máy khách lớn hơn chừng này thì coi như `sentAt` sai, không bù. */
const MAX_SKEW_MS = 12 * 60 * 60 * 1000;

export interface ClientCallEvent {
  readonly stage: CallClientStage;
  /** Giờ máy khách như máy khách gửi (ISO đã chuẩn hoá). */
  readonly clientAt: string;
  /** Giờ của mốc trên đồng hồ máy chủ (đã bù lệch giờ nếu có `sentAt`). */
  readonly atMs: number;
  readonly detail?: string;
}

export interface ClientCallEvents {
  readonly platform: CallClientPlatform | 'unknown';
  readonly appVersion?: string;
  readonly network: CallClientNetwork;
  /** Giờ máy chủ - giờ máy khách (0 khi máy khách không gửi `sentAt`: tin đồng hồ của máy khách). */
  readonly skewMs: number;
  readonly events: readonly ClientCallEvent[];
  /** Tên mốc máy khách gửi mà máy chủ không biết (đã làm sạch, tối đa 5): ghi nhật ký để phát hiện app gửi lệch hợp đồng. */
  readonly unknownStages?: readonly string[];
}

/** Thay ký tự điều khiển (kể cả xuống dòng, U+2028/2029) bằng khoảng trắng: một mốc là đúng một dòng nhật ký. */
function stripControl(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? ' ' : char;
  }
  return out;
}

/** Chuỗi của máy khách: bỏ ký tự điều khiển / xuống dòng, gọn khoảng trắng, cắt `max` ký tự; rỗng thì `undefined`. */
export function cleanClientText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = stripControl(value.slice(0, max * 4)).replace(/\s+/g, ' ').trim().slice(0, max);
  return text || undefined;
}

/** Tên mạng hay gặp ở app (vd. `connectivity_plus` của Flutter báo `mobile`) quy về hợp đồng. */
const NETWORK_ALIASES: Readonly<Partial<Record<string, CallClientNetwork>>> = {
  mobile: 'cellular',
  cell: 'cellular',
  '2g': 'cellular',
  '3g': 'cellular',
  '4g': 'cellular',
  '5g': 'cellular',
  lte: 'cellular',
  'wi-fi': 'wifi',
  wlan: 'wifi',
  lan: 'ethernet',
  offline: 'none',
};

function networkOf(value: unknown): CallClientNetwork {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return oneOf(CALL_CLIENT_NETWORKS, text) ?? NETWORK_ALIASES[text] ?? 'unknown';
}

/** Giờ của mốc: chuỗi ISO (hợp đồng) hoặc số mili-giây epoch (dung sai cho app gửi số). */
function timeOf(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : Number.NaN;
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

function oneOf<T extends string>(list: readonly T[], value: unknown, fallback: T): T;
function oneOf<T extends string>(list: readonly T[], value: unknown): T | undefined;
function oneOf<T extends string>(list: readonly T[], value: unknown, fallback?: T): T | undefined {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return list.find((item) => item === text) ?? fallback;
}

/** Đọc thân; không phải đối tượng có `events` là mảng thì `null`. Mốc lạ, giờ sai, quá {@link CALL_CLIENT_EVENTS_MAX} mốc thì bỏ. */
export function parseClientCallEvents(raw: unknown, nowMs: number): ClientCallEvents | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const list: unknown = body['events'];
  if (!Array.isArray(list)) return null;
  const sentAt = timeOf(body['sentAt']);
  const skew = Number.isFinite(sentAt) ? nowMs - sentAt : 0;
  const skewMs = Math.abs(skew) <= MAX_SKEW_MS ? skew : 0;
  const events: ClientCallEvent[] = [];
  const unknownStages: string[] = [];
  for (const item of (list as unknown[]).slice(0, CALL_CLIENT_EVENTS_MAX)) {
    if (typeof item !== 'object' || item === null) continue;
    const entry = item as Record<string, unknown>;
    const stage = oneOf(CALL_CLIENT_STAGES, entry['stage']);
    if (!stage) {
      const name = cleanClientText(entry['stage'], 40);
      if (name && unknownStages.length < 5 && !unknownStages.includes(name)) unknownStages.push(name);
      continue;
    }
    const at = timeOf(entry['at']);
    if (!Number.isFinite(at)) continue;
    const detail = cleanClientText(entry['detail'], CALL_CLIENT_DETAIL_MAX);
    events.push({ stage, clientAt: new Date(at).toISOString(), atMs: at + skewMs, ...(detail ? { detail } : {}) });
  }
  const appVersion = cleanClientText(body['appVersion'], CALL_CLIENT_VERSION_MAX);
  return {
    platform: oneOf<CallClientPlatform | 'unknown'>(CALL_CLIENT_PLATFORMS, body['platform'], 'unknown'),
    ...(appVersion ? { appVersion } : {}),
    network: networkOf(body['network']),
    skewMs,
    events,
    ...(unknownStages.length > 0 ? { unknownStages } : {}),
  };
}

/** Giới hạn tần suất gửi đo đạc theo người (cửa sổ trượt một phút, trong bộ nhớ của replica). */
export class ClientEventsLimiter {
  private readonly log = new Map<string, number[]>();

  constructor(private readonly perMinute = CALL_CLIENT_REQUESTS_PER_MINUTE) {}

  /** `true` nếu được ghi; `first` = lần đầu bị chặn trong cửa sổ này (để chỉ ghi nhật ký một lần). */
  take(key: string, nowMs: number): { readonly allowed: boolean; readonly first: boolean } {
    const recent = (this.log.get(key) ?? []).filter((at) => nowMs - at < 60_000);
    if (recent.length >= this.perMinute) {
      const first = recent.length === this.perMinute;
      // Đánh dấu đã báo (thêm một mốc) để lần chặn sau trong cùng cửa sổ không ghi nhật ký nữa.
      if (first) recent.push(nowMs);
      this.log.set(key, recent);
      return { allowed: false, first };
    }
    recent.push(nowMs);
    if (this.log.size > 5_000) {
      for (const [k, times] of this.log) if (times.every((at) => nowMs - at >= 60_000)) this.log.delete(k);
    }
    this.log.set(key, recent);
    return { allowed: true, first: false };
  }
}
