import {
  CHAT_LOCATION_LABEL_MAX,
  CHAT_LOCATION_LIVE_MINUTES,
  CHAT_LOCATION_MAX_POINTS,
  CHAT_LOCATION_MIN_INTERVAL_SECONDS,
  chatLocationMapLink,
  type ChatLocationMeta,
  type ChatLocationPoint,
  type SendChatLocation,
} from '@enterprise-platform/contracts-chat';
import { BadRequestException } from '@nestjs/common';
import type { ChatDb } from './chat.store.js';
import { MESSAGE_FIELDS, messageCipher, openLocationMeta, openPoint, sealLocationMeta, sealPoint } from '../message-crypto.js';

/**
 * Chia sẻ vị trí / hành trình trong chat. Tin vẫn là tin `text`; `chat_schema.messages.location_meta` mang toạ độ và thời hạn, bảng
 * `location_points` giữ các điểm hành trình của lần chia sẻ trực tiếp.
 */

/** Dữ liệu `location_meta` như lưu trong CSDL (`live` không lưu: tính theo giờ khi đọc). */
export interface StoredLocation {
  readonly lat: number;
  readonly lng: number;
  readonly accuracy: number | null;
  readonly label: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly liveUntil: string | null;
  readonly endedAt: string | null;
  readonly distanceMeters: number;
}

/** Điểm hành trình chỉ ghi khi đã đi quá ngần này mét hoặc quá ngần này giây kể từ điểm trước (tránh phình bảng khi đứng yên). */
const POINT_MIN_METERS = 5;
const POINT_MAX_GAP_SECONDS = 60;
/** Chênh lệch nhỏ hơn mức này coi là nhiễu GPS, không cộng vào quãng đường. */
const DISTANCE_NOISE_METERS = 3;
const EARTH_RADIUS_METERS = 6_371_000;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Khoảng cách trên mặt đất (mét) giữa hai toạ độ (công thức haversine). */
export function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Toạ độ hợp lệ (vĩ độ -90..90, kinh độ -180..180); sai thì 400. Làm tròn 6 chữ số thập phân (~0,1 m). */
export function cleanCoordinates(lat: unknown, lng: unknown): { lat: number; lng: number } {
  if (!finite(lat) || !finite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new BadRequestException('Toạ độ vị trí không hợp lệ.');
  }
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

export function cleanAccuracy(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (!finite(value) || value < 0) throw new BadRequestException('Sai số vị trí không hợp lệ.');
  return Math.min(Math.round(value), 100_000);
}

export function cleanLabel(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new BadRequestException('Mô tả vị trí không hợp lệ.');
  // eslint-disable-next-line no-control-regex
  const label = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!label) return null;
  if (label.length > CHAT_LOCATION_LABEL_MAX) throw new BadRequestException(`Mô tả vị trí tối đa ${CHAT_LOCATION_LABEL_MAX} ký tự.`);
  return label;
}

export function cleanLiveMinutes(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (!finite(value) || !(CHAT_LOCATION_LIVE_MINUTES as readonly number[]).includes(value)) {
    throw new BadRequestException('Thời gian chia sẻ trực tiếp không hợp lệ (chọn 15 phút, 1 giờ hoặc 8 giờ).');
  }
  return value;
}

/** Chữ dự phòng của tin (bản app cũ chỉ hiện chữ): dòng đầu cũng là phần xem trước trong danh sách hội thoại. */
export function locationFallbackBody(input: { lat: number; lng: number; label: string | null; live: boolean }): string {
  const head = input.live ? 'Vị trí trực tiếp' : 'Vị trí';
  return `${head}${input.label ? `: ${input.label}` : ''}\n${chatLocationMapLink(input.lat, input.lng)}`;
}

/** Kiểm yêu cầu gửi vị trí và dựng dữ liệu lưu. `now` để thử nghiệm. */
export function buildStoredLocation(input: SendChatLocation | undefined, now: Date): { stored: StoredLocation; live: boolean } {
  if (!input || typeof input !== 'object') throw new BadRequestException('Thiếu vị trí cần gửi.');
  const { lat, lng } = cleanCoordinates(input.lat, input.lng);
  const minutes = cleanLiveMinutes(input.liveMinutes);
  const at = now.toISOString();
  return {
    live: minutes !== null,
    stored: {
      lat,
      lng,
      accuracy: cleanAccuracy(input.accuracy),
      label: cleanLabel(input.label),
      startedAt: at,
      updatedAt: at,
      liveUntil: minutes === null ? null : new Date(now.getTime() + minutes * 60_000).toISOString(),
      endedAt: null,
      distanceMeters: 0,
    },
  };
}

/** Còn đang chia sẻ trực tiếp theo giờ `now`. */
export function isLiveNow(stored: StoredLocation, now: Date): boolean {
  return Boolean(stored.liveUntil) && !stored.endedAt && Date.parse(stored.liveUntil as string) > now.getTime();
}

/** Dạng gửi cho giao diện (thêm cờ `live` tính theo giờ hiện tại). */
export function locationView(stored: StoredLocation, now: Date): ChatLocationMeta {
  return {
    lat: stored.lat,
    lng: stored.lng,
    accuracy: stored.accuracy ?? null,
    label: stored.label ?? null,
    startedAt: stored.startedAt,
    updatedAt: stored.updatedAt,
    liveUntil: stored.liveUntil ?? null,
    endedAt: stored.endedAt ?? null,
    live: isLiveNow(stored, now),
    distanceMeters: Math.round(stored.distanceMeters ?? 0),
  };
}

/** Kết quả một lần cập nhật vị trí trực tiếp. */
export type LocationUpdateOutcome =
  | { readonly kind: 'updated'; readonly stored: StoredLocation }
  /** Đến quá sớm sau lần trước: bỏ qua, không lỗi (thiết bị gửi dày). */
  | { readonly kind: 'throttled'; readonly stored: StoredLocation }
  /** Đã hết hạn hoặc đã dừng. */
  | { readonly kind: 'ended'; readonly stored: StoredLocation };

/**
 * Tính trạng thái sau khi người gửi báo vị trí mới (thuần, dễ thử): bỏ qua nếu quá dày, kết thúc nếu hết hạn / đã dừng, còn lại cập nhật toạ độ và
 * cộng quãng đường (bỏ nhiễu GPS dưới vài mét).
 */
export function applyLocationUpdate(
  stored: StoredLocation,
  next: { lat: number; lng: number; accuracy: number | null },
  now: Date,
): LocationUpdateOutcome {
  if (!isLiveNow(stored, now)) return { kind: 'ended', stored };
  if (now.getTime() - Date.parse(stored.updatedAt) < CHAT_LOCATION_MIN_INTERVAL_SECONDS * 1_000) return { kind: 'throttled', stored };
  const moved = haversineMeters(stored, next);
  return {
    kind: 'updated',
    stored: {
      ...stored,
      lat: next.lat,
      lng: next.lng,
      accuracy: next.accuracy,
      updatedAt: now.toISOString(),
      distanceMeters: stored.distanceMeters + (moved >= DISTANCE_NOISE_METERS ? moved : 0),
    },
  };
}

/** Có nên ghi thêm một điểm hành trình: đã đi đủ xa hoặc đã lâu kể từ điểm trước. */
export function shouldRecordPoint(last: { lat: number; lng: number; at: string } | null, next: { lat: number; lng: number }, now: Date): boolean {
  if (!last) return true;
  return haversineMeters(last, next) >= POINT_MIN_METERS || now.getTime() - Date.parse(last.at) >= POINT_MAX_GAP_SECONDS * 1_000;
}

/* ------------------------------------ Kho ------------------------------------ */

interface PointRow {
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  /** Bản mã toạ độ (migration core 0091); đọc qua `to_jsonb` để tenant chưa có cột vẫn chạy. */
  coords: string | null;
  recorded_at: Date;
}

const POINT = MESSAGE_FIELDS.chatLocationPoint;
const POINT_SELECT = `lat, lng, accuracy, to_jsonb(p)->>'coords' AS coords, recorded_at`;

/** Ghi một điểm hành trình: khi mã hoá, toạ độ nằm ở `coords` (bản mã), `lat`/`lng` để NULL. */
async function insertPoint(db: ChatDb, messageId: string, seq: number, point: { lat: number; lng: number; accuracy: number | null }, at: string): Promise<void> {
  const cipher = await messageCipher(db);
  const sealed = sealPoint(cipher, POINT, point);
  await db.query(
    cipher.encrypting
      ? `INSERT INTO chat_schema.location_points (message_id, seq, lat, lng, accuracy, recorded_at, coords)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7) ON CONFLICT DO NOTHING`
      : `INSERT INTO chat_schema.location_points (message_id, seq, lat, lng, accuracy, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz) ON CONFLICT DO NOTHING`,
    [messageId, seq, sealed.lat, sealed.lng, sealed.accuracy, at, ...(cipher.encrypting ? [sealed.coords] : [])],
  );
}

/** Ghi điểm đầu của hành trình (ngay khi bắt đầu chia sẻ trực tiếp). */
export async function insertFirstPoint(db: ChatDb, messageId: string, stored: StoredLocation): Promise<void> {
  await insertPoint(db, messageId, 0, stored, stored.startedAt);
}

/** Điểm hành trình mới nhất của tin (để biết có cần ghi thêm không) và số điểm đã có. */
export async function lastPoint(db: ChatDb, messageId: string): Promise<{ seq: number; lat: number; lng: number; at: string } | null> {
  const result = await db.query<PointRow & { seq: number }>(
    `SELECT seq, ${POINT_SELECT} FROM chat_schema.location_points p WHERE message_id = $1 ORDER BY seq DESC LIMIT 1`,
    [messageId],
  );
  const row = result.rows[0];
  if (!row) return null;
  // Điểm không đọc được (thiếu khoá): vẫn trả số thứ tự để ghi tiếp, toạ độ coi như chưa có điểm trước (ghi điểm mới).
  const point = openPoint(await messageCipher(db), POINT, row);
  return { seq: row.seq, lat: point?.lat ?? Number.NaN, lng: point?.lng ?? Number.NaN, at: point ? row.recorded_at.toISOString() : new Date(0).toISOString() };
}

export async function appendPoint(db: ChatDb, messageId: string, seq: number, point: { lat: number; lng: number; accuracy: number | null }, now: Date): Promise<void> {
  if (seq >= CHAT_LOCATION_MAX_POINTS) return;
  await insertPoint(db, messageId, seq, point, now.toISOString());
}

export async function listPoints(db: ChatDb, messageId: string): Promise<ChatLocationPoint[]> {
  const result = await db.query<PointRow>(
    `SELECT ${POINT_SELECT} FROM chat_schema.location_points p WHERE message_id = $1 ORDER BY seq LIMIT ${CHAT_LOCATION_MAX_POINTS}`,
    [messageId],
  );
  const cipher = await messageCipher(db);
  return result.rows.flatMap((row) => {
    const point = openPoint(cipher, POINT, row);
    return point ? [{ lat: point.lat, lng: point.lng, at: row.recorded_at.toISOString() }] : [];
  });
}

const META = MESSAGE_FIELDS.chatLocationMeta;

/** `location_meta` để GHI (toạ độ + nhãn thành bản mã khi tenant bật mã hoá). Mọi chỗ ghi `chat_schema.messages.location_meta` đi qua đây. */
export async function sealStoredLocation(db: ChatDb, stored: StoredLocation): Promise<string> {
  return JSON.stringify(sealLocationMeta(await messageCipher(db), META, stored));
}

/** Đọc `location_meta` vừa lấy từ DB (bản rõ cũ hoặc bản mã); không đọc được thì null. */
export function openStoredLocation(cipher: Awaited<ReturnType<typeof messageCipher>>, value: unknown): StoredLocation | null {
  return openLocationMeta<StoredLocation>(cipher, META, value);
}

/** Tin chia sẻ vị trí (khoá dòng để hai lần cập nhật cùng lúc không đè nhau). */
export async function lockLocationMessage(
  db: ChatDb,
  messageId: string,
): Promise<{ conversationId: string; senderId: string; isDeleted: boolean; stored: StoredLocation | null } | null> {
  const result = await db.query<{ conversation_id: string; sender_id: string; is_deleted: boolean; location_meta: Record<string, unknown> | null }>(
    `SELECT conversation_id, sender_id, is_deleted, location_meta FROM chat_schema.messages WHERE id = $1 FOR UPDATE`,
    [messageId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const stored = row.location_meta ? openStoredLocation(await messageCipher(db), row.location_meta) : null;
  return { conversationId: row.conversation_id, senderId: row.sender_id, isDeleted: row.is_deleted, stored };
}

export async function saveLocation(db: ChatDb, messageId: string, stored: StoredLocation, body?: string): Promise<void> {
  if (body === undefined) {
    await db.query(`UPDATE chat_schema.messages SET location_meta = $2::jsonb WHERE id = $1`, [messageId, await sealStoredLocation(db, stored)]);
    return;
  }
  await db.query(`UPDATE chat_schema.messages SET location_meta = $2::jsonb, body = $3 WHERE id = $1`, [
    messageId,
    await sealStoredLocation(db, stored),
    (await messageCipher(db)).seal(MESSAGE_FIELDS.chatMessageBody, body),
  ]);
}
