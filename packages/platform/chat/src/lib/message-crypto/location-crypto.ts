import {
  isEncryptedValue,
  openJsonGroup,
  sealJsonGroup,
  type JsonGroupSpec,
  type MessageCipher,
  type MessageEncryptionRowTransform,
  type MessageField,
} from '@enterprise-platform/contracts-integration/message-crypto';

/**
 * Mã hoá khi lưu cho chia sẻ vị trí (chat nội bộ và Connect). Toạ độ là dữ liệu nhạy cảm nên không để bản rõ trong DB:
 * - `messages.location_meta`: `lat`, `lng`, `accuracy`, `label` gom thành MỘT bản mã ở khoá `sealed`; giờ bắt đầu/cập nhật/hết hạn/dừng và quãng
 *   đường để bản rõ (ứng dụng cần để tính còn hạn, không lộ vị trí). Không truy vấn SQL nào lọc theo toạ độ.
 * - `location_points`: khi mã hoá, `lat`/`lng`/`accuracy` để NULL, toạ độ nằm ở cột `coords` (bản mã của JSON `{lat,lng,accuracy}`, migration
 *   core 0091). Điểm bản rõ cũ đọc như trước.
 */
export const LOCATION_SEALED_GROUP: JsonGroupSpec = { keys: ['lat', 'lng', 'accuracy', 'label'], into: 'sealed' };

export function sealLocationMeta(cipher: MessageCipher, field: MessageField, meta: object): Record<string, unknown> {
  return sealJsonGroup(cipher, field, meta, LOCATION_SEALED_GROUP);
}

/** Đọc `location_meta`: bản mã thì giải mã; không đọc được (thiếu khoá, hỏng) thì null (tin hiện như tin chữ, không có bản đồ). */
export function openLocationMeta<T extends { readonly lat: number; readonly lng: number }>(
  cipher: MessageCipher,
  field: MessageField,
  value: unknown,
): T | null {
  if (!value || typeof value !== 'object') return null;
  const opened = openJsonGroup<T>(cipher, field, value as Record<string, unknown>, LOCATION_SEALED_GROUP);
  if (!opened || !Number.isFinite(opened.lat) || !Number.isFinite(opened.lng)) return null;
  return opened;
}

export interface PointCoordinates {
  readonly lat: number;
  readonly lng: number;
  readonly accuracy: number | null;
}

/** Giá trị cột để GHI một điểm hành trình. */
export function sealPoint(
  cipher: MessageCipher,
  field: MessageField,
  point: PointCoordinates,
): { lat: number | null; lng: number | null; accuracy: number | null; coords: string | null } {
  if (!cipher.encrypting) return { lat: point.lat, lng: point.lng, accuracy: point.accuracy, coords: null };
  return { lat: null, lng: null, accuracy: null, coords: cipher.seal(field, JSON.stringify({ lat: point.lat, lng: point.lng, accuracy: point.accuracy })) };
}

function parsePoint(text: string): PointCoordinates | null {
  try {
    const parsed = JSON.parse(text) as { lat?: unknown; lng?: unknown; accuracy?: unknown };
    const lat = Number(parsed.lat);
    const lng = Number(parsed.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng, accuracy: parsed.accuracy == null ? null : Number(parsed.accuracy) };
  } catch {
    return null;
  }
}

/** Đọc một điểm (`coords` là bản mã, hoặc `lat`/`lng` bản rõ cũ); không đọc được thì null (bỏ điểm đó). */
export function openPoint(
  cipher: MessageCipher,
  field: MessageField,
  row: { readonly lat?: unknown; readonly lng?: unknown; readonly accuracy?: unknown; readonly coords?: unknown },
): PointCoordinates | null {
  if (isEncryptedValue(row.coords)) return parsePoint(cipher.open(field, row.coords));
  if (row.lat == null || row.lng == null) return null;
  return { lat: Number(row.lat), lng: Number(row.lng), accuracy: row.accuracy == null ? null : Number(row.accuracy) };
}

/** Biến đổi của job mã hoá cho bảng `location_points` (khoá ghép `message_id`, `seq`). */
export function locationPointsTransform(field: MessageField): MessageEncryptionRowTransform {
  return {
    columns: [
      { name: 'lat', cast: 'double precision' },
      { name: 'lng', cast: 'double precision' },
      { name: 'accuracy', cast: 'real' },
      { name: 'coords', cast: 'text' },
    ],
    transform(cipher, mode, row, active) {
      const coords = row.coords;
      if (mode === 'decrypt') {
        if (!isEncryptedValue(coords)) return undefined;
        const point = parsePoint(cipher.openStrict(field, coords));
        if (!point) throw new Error('coords');
        return { lat: point.lat, lng: point.lng, accuracy: point.accuracy, coords: null };
      }
      if (isEncryptedValue(coords)) {
        if (coords.startsWith(`enc:v1:${active}:`)) return undefined;
        return { coords: cipher.seal(field, cipher.openStrict(field, coords)) };
      }
      if (row.lat == null || row.lng == null) return undefined;
      return sealPoint(cipher, field, { lat: Number(row.lat), lng: Number(row.lng), accuracy: row.accuracy == null ? null : Number(row.accuracy) });
    },
    pending(mode, active) {
      return mode === 'decrypt'
        ? `coords LIKE 'enc:%'`
        : `(coords IS NULL AND lat IS NOT NULL) OR (coords LIKE 'enc:%' AND coords NOT LIKE 'enc:v1:${active}:%')`;
    },
  };
}
