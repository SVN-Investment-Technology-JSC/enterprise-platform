import { createHmac } from 'node:crypto';
import { CALL_DEFAULT_MAX_PARTICIPANTS, type CallIceConfig, type CallIceServer } from '@enterprise-platform/contracts-realtime';

/** Biến môi trường của tính năng gọi (xem docs/internal-calls.md). */
export interface CallEnvironment {
  readonly CALL_ENABLED?: string;
  /** Địa chỉ STUN, cách nhau dấu phẩy. Mặc định STUN công cộng của Google (chỉ lộ địa chỉ IP công cộng của máy). */
  readonly CALL_STUN_URLS?: string;
  /** Địa chỉ TURN (`turn:host:3478?transport=udp`, `turns:host:5349`...), cách nhau dấu phẩy. Vắng thì không có TURN. */
  readonly CALL_TURN_URLS?: string;
  /** Bí mật dùng chung với coturn (`static-auth-secret`). KHÔNG đưa vào mã nguồn. */
  readonly CALL_TURN_SECRET?: string;
  readonly CALL_TURN_TTL_SECONDS?: string;
  readonly CALL_MAX_MESH_PARTICIPANTS?: string;
}

const DEFAULT_STUN = 'stun:stun.l.google.com:19302';
const DEFAULT_TTL_SECONDS = 3_600;

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

function positiveInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function callEnabled(env: CallEnvironment): boolean {
  return !['0', 'false', 'off', 'no'].includes((env.CALL_ENABLED ?? 'true').trim().toLowerCase());
}

export function callMaxParticipants(env: CallEnvironment): number {
  return positiveInt(env.CALL_MAX_MESH_PARTICIPANTS, CALL_DEFAULT_MAX_PARTICIPANTS, 2, 8);
}

/**
 * Thông tin TURN tạm thời kiểu coturn `use-auth-secret`: tên đăng nhập là `<hạn dùng, giây Unix>:<userId>`, mật khẩu là
 * `base64(HMAC-SHA1(bí mật, tên đăng nhập))`. Coturn tự kiểm hạn và chữ ký nên không cần danh sách người dùng; lộ thông tin này chỉ
 * dùng được tới hết hạn.
 */
export function turnCredentials(secret: string, userId: string, nowMs: number, ttlSeconds: number): { username: string; credential: string } {
  const username = `${Math.floor(nowMs / 1000) + ttlSeconds}:${userId}`;
  return { username, credential: createHmac('sha1', secret).update(username).digest('base64') };
}

/**
 * Danh sách máy chủ ICE trả cho một người. Không đặt `CALL_TURN_URLS` + `CALL_TURN_SECRET` thì chỉ có STUN: gọi vẫn chạy trong mạng
 * LAN và giữa hai máy có địa chỉ công cộng, nhưng sau NAT/tường lửa khắt khe sẽ không nối được (cần TURN).
 */
export function buildIceConfig(env: CallEnvironment, userId: string, nowMs: number = Date.now()): CallIceConfig {
  const ttlSeconds = positiveInt(env.CALL_TURN_TTL_SECONDS, DEFAULT_TTL_SECONDS, 300, 86_400);
  const stun = list(env.CALL_STUN_URLS);
  const iceServers: CallIceServer[] = [{ urls: stun.length > 0 ? stun : [DEFAULT_STUN] }];
  const turnUrls = list(env.CALL_TURN_URLS);
  const secret = env.CALL_TURN_SECRET?.trim();
  if (turnUrls.length > 0 && secret) {
    iceServers.push({ urls: turnUrls, ...turnCredentials(secret, userId, nowMs, ttlSeconds) });
  }
  return { iceServers, ttlSeconds, maxParticipants: callMaxParticipants(env), enabled: callEnabled(env) };
}
