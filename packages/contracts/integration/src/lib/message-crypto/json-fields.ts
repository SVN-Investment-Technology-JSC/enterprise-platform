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

/**
 * Gom NHIỀU khoá của một đối tượng jsonb thành MỘT bản mã ở khoá `into` (vd toạ độ + nhãn của `location_meta` → `sealed`), phần còn lại để
 * bản rõ (giờ bắt đầu/kết thúc chia sẻ... mà SQL hoặc ứng dụng cần). Ít bản mã hơn mã hoá từng khoá, và không lộ khoá nào có mặt.
 */
export interface JsonGroupSpec {
  readonly keys: readonly string[];
  readonly into: string;
}

export function sealJsonGroup<T extends object>(cipher: MessageCipher, field: MessageField, value: T, group: JsonGroupSpec): Record<string, unknown> {
  const source = value as Record<string, unknown>;
  if (!cipher.encrypting || isEncryptedValue(source[group.into])) return source;
  const picked: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [key, current] of Object.entries(source)) {
    if (group.keys.includes(key)) picked[key] = current;
    else rest[key] = current;
  }
  if (Object.keys(picked).length === 0) return source;
  rest[group.into] = cipher.seal(field, JSON.stringify(picked));
  return rest;
}

function mergeGroup(value: Record<string, unknown>, group: JsonGroupSpec, text: string): Record<string, unknown> {
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('group');
  const out: Record<string, unknown> = { ...value };
  delete out[group.into];
  for (const key of group.keys) if (key in (parsed as Record<string, unknown>)) out[key] = (parsed as Record<string, unknown>)[key];
  return out;
}

/** Đọc: khoá `into` là bản mã thì giải mã và trả lại các khoá gốc; không đọc được (thiếu khoá, hỏng) thì trả null (log một lần ở `open`). */
export function openJsonGroup<T>(cipher: MessageCipher, field: MessageField, value: Record<string, unknown> | null | undefined, group: JsonGroupSpec): T | null {
  if (!value || typeof value !== 'object') return (value ?? null) as T | null;
  const sealed = value[group.into];
  if (!isEncryptedValue(sealed)) return value as T;
  try {
    return mergeGroup(value, group, cipher.open(field, sealed)) as T;
  } catch {
    return null;
  }
}

/** Bản giải mã chặt (ném lỗi) cho job chuyển dữ liệu. */
export function openJsonGroupStrict(cipher: MessageCipher, field: MessageField, value: Record<string, unknown>, group: JsonGroupSpec): Record<string, unknown> {
  const sealed = value[group.into];
  if (!isEncryptedValue(sealed)) return value;
  return mergeGroup(value, group, cipher.openStrict(field, sealed));
}
