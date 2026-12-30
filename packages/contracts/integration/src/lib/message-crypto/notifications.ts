import { MESSAGE_FIELDS, isEncryptedValue } from './cipher.js';
import type { MessageEncryptionRowTransform, MessageEncryptionTarget } from './backfill.js';
import type { MessageCipher } from './tenant-cipher.js';

/**
 * Mã hoá khi lưu cho THÔNG BÁO, nơi có bản sao nội dung trao đổi (đoạn trích tin được nhắc tên, nội dung nhắc hẹn...):
 * - `notification_schema.notifications.title`, `.body`: chuông thông báo của web/mobile;
 * - `notification_schema.notification_events.payload.notification.title/.body`: bản sao trong sự kiện đồng bộ (giữ 7 ngày);
 * - `core_schema.desktop_notices.title`, `.body`: hộp thông báo của trợ lý máy tính (realtime-api ghi).
 * Ghi ở module Thông báo (notification-worker) và realtime-api; job `CHAT_ENCRYPTION_JOB` ở worker chuyển dữ liệu cũ.
 */

const F = MESSAGE_FIELDS;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Payload sự kiện đồng bộ để GHI: mã hoá `notification.title/.body` nếu có (sự kiện khác để nguyên). */
export function sealNotificationEventPayload<T>(cipher: MessageCipher, payload: T): T {
  if (!cipher.encrypting || !isObject(payload) || !isObject(payload.notification)) return payload;
  const notification = { ...payload.notification };
  if (typeof notification.title === 'string' && !isEncryptedValue(notification.title)) notification.title = cipher.seal(F.notificationEventTitle, notification.title);
  if (typeof notification.body === 'string' && !isEncryptedValue(notification.body)) notification.body = cipher.seal(F.notificationEventBody, notification.body);
  return { ...payload, notification } as T;
}

/** Payload sự kiện đồng bộ khi ĐỌC (đồng bộ lại, relay giao realtime): giải mã `notification.title/.body`. */
export function openNotificationEventPayload<T>(cipher: MessageCipher, payload: T): T {
  if (!isObject(payload) || !isObject(payload.notification)) return payload;
  const source = payload.notification;
  if (!isEncryptedValue(source.title) && !isEncryptedValue(source.body)) return payload;
  const notification = { ...source };
  if (isEncryptedValue(source.title)) notification.title = cipher.open(F.notificationEventTitle, source.title);
  if (isEncryptedValue(source.body)) notification.body = cipher.open(F.notificationEventBody, source.body);
  return { ...payload, notification } as T;
}

/** Có bản mã trong payload sự kiện không (để chỉ nạp khoá khi cần). */
export function notificationEventPayloadSealed(payload: unknown): boolean {
  return isObject(payload) && isObject(payload.notification) && (isEncryptedValue(payload.notification.title) || isEncryptedValue(payload.notification.body));
}

/** Job: `notification_events.payload` (jsonb, khoá lồng `notification.title/.body`). */
const notificationEventsTransform: MessageEncryptionRowTransform = {
  columns: [{ name: 'payload', cast: 'jsonb' }],
  transform(cipher, mode, row, active) {
    const payload = row.payload;
    if (!isObject(payload) || !isObject(payload.notification)) return undefined;
    const current = payload.notification;
    const next = { ...current };
    let changed = false;
    for (const [key, field] of [
      ['title', F.notificationEventTitle],
      ['body', F.notificationEventBody],
    ] as const) {
      const value = current[key];
      if (typeof value !== 'string' || value === '') continue;
      if (mode === 'decrypt') {
        if (!isEncryptedValue(value)) continue;
        next[key] = cipher.openStrict(field, value);
      } else if (!isEncryptedValue(value)) next[key] = cipher.seal(field, value);
      else if (!value.startsWith(`enc:v1:${active}:`)) next[key] = cipher.seal(field, cipher.openStrict(field, value));
      else continue;
      changed = true;
    }
    return changed ? { payload: JSON.stringify({ ...payload, notification: next }) } : undefined;
  },
  pending(mode, active) {
    const title = `(payload->'notification'->>'title')`;
    const body = `(payload->'notification'->>'body')`;
    if (mode === 'decrypt') return `${title} LIKE 'enc:%' OR ${body} LIKE 'enc:%'`;
    return `jsonb_typeof(payload->'notification') = 'object' AND ((${title} <> '' AND ${title} NOT LIKE 'enc:v1:${active}:%') OR (${body} <> '' AND ${body} NOT LIKE 'enc:v1:${active}:%'))`;
  },
};

export const NOTIFICATION_MESSAGE_ENCRYPTION_TARGETS: readonly MessageEncryptionTarget[] = [
  {
    table: 'notification_schema.notifications',
    columns: [
      { column: 'title', field: F.notificationTitle },
      { column: 'body', field: F.notificationBody },
    ],
  },
  { table: 'notification_schema.notification_events', columns: [], custom: notificationEventsTransform },
  {
    table: 'core_schema.desktop_notices',
    keyColumns: [{ name: 'seq', cast: 'bigint' }],
    columns: [
      { column: 'title', field: F.desktopNoticeTitle },
      { column: 'body', field: F.desktopNoticeBody },
    ],
  },
];
