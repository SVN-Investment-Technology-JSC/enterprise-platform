import { isEncryptedValue, type MessageField } from './cipher.js';
import type { MessageCipher } from './tenant-cipher.js';

/**
 * Mã hoá MỘT SỐ khoá trong cột jsonb (phần còn lại để bản rõ vì là siêu dữ liệu cần cho SQL):
 * - `string`: giá trị chuỗi được thay bằng bản mã (vd `system_event.title` của tin "đã tạo ghi chú");
 * - `object`: cả giá trị (đối tượng/mảng) được JSON hoá rồi thay bằng MỘT chuỗi bản mã (vd `audit_logs.detail.original` của kiểm duyệt).
 */
export type JsonKeyKind = 'string' | 'object';

export function sealJsonKeys<T extends Record<string, unknown>>(cipher: MessageCipher, field: MessageField, value: T, keys: readonly string[], kind: JsonKeyKind): T {
  if (!cipher.encrypting) return value;
  let out: Record<string, unknown> | null = null;
  for (const key of keys) {
    const current = value[key];
    if (current === undefined || current === null || isEncryptedValue(current)) continue;
    if (kind === 'string' && (typeof current !== 'string' || current === '')) continue;
    out ??= { ...value };
    out[key] = cipher.seal(field, kind === 'string' ? (current as string) : JSON.stringify(current));
  }
  return (out ?? value) as T;
}

export function openJsonKeys<T extends Record<string, unknown>>(cipher: MessageCipher, field: MessageField, value: T, keys: readonly string[], kind: JsonKeyKind): T {
  let out: Record<string, unknown> | null = null;
  for (const key of keys) {
    const current = value[key];
    if (!isEncryptedValue(current)) continue;
    out ??= { ...value };
    const text = cipher.open(field, current);
    if (kind === 'string') out[key] = text;
    else {
      try {
        out[key] = JSON.parse(text);
      } catch {
        out[key] = null;
      }
    }
  }
  return (out ?? value) as T;
}

/** Bản giải mã chặt (ném lỗi) cho job chuyển dữ liệu. */
export function openJsonKeysStrict<T extends Record<string, unknown>>(cipher: MessageCipher, field: MessageField, value: T, keys: readonly string[], kind: JsonKeyKind): T {
  let out: Record<string, unknown> | null = null;
  for (const key of keys) {
    const current = value[key];
    if (!isEncryptedValue(current)) continue;
    out ??= { ...value };
    const text = cipher.openStrict(field, current);
    out[key] = kind === 'string' ? text : JSON.parse(text);
  }
  return (out ?? value) as T;
}
