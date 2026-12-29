import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Nguyên tố mã hoá: AES-256-GCM của `node:crypto`, không thư viện ngoài.
 *
 * Giá trị đã mã hoá: `enc:v1:<phiên bản khoá dữ liệu>:<base64(iv 12 byte | bản mã | tag 16 byte)>`.
 * AAD gắn với cột (`<schema>.<bảng>.<cột>`) và phiên bản khoá: chép bản mã sang cột khác (vd thân tin sang ghi chú) thì giải mã lỗi.
 * Ràng buộc với tenant nằm ở khoá: mỗi tenant một khoá dữ liệu (DEK) ngẫu nhiên riêng, nên bản mã chuyển sang DB tenant khác không giải được.
 */

export const ENCRYPTED_PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VALUE = /^enc:v1:(\d{1,9}):([A-Za-z0-9+/]+={0,2})$/;
const WRAPPED = /^kw1:([A-Za-z0-9+/]+={0,2})$/;

/** Các cột được mã hoá. Tên là AAD nên KHÔNG đổi tên khi đã có dữ liệu. */
export const MESSAGE_FIELDS = {
  chatMessageBody: 'chat_schema.messages.body',
  /** Chuỗi nội dung trong `system_event` của tin "đã tạo ghi chú/bình chọn". */
  chatSystemEventText: 'chat_schema.messages.system_event',
  chatAttachmentName: 'chat_schema.attachments.file_name',
  chatNoteTitle: 'chat_schema.group_notes.title',
  chatNoteBody: 'chat_schema.group_notes.body',
  chatPollQuestion: 'chat_schema.polls.question',
  chatPollOption: 'chat_schema.poll_options.label',
  chatReminderTitle: 'chat_schema.reminders.title',
  connectMessageBody: 'connect_schema.messages.body',
  connectPreview: 'connect_schema.conversations.last_message_preview',
  connectAttachmentName: 'connect_schema.attachments.file_name',
  connectInternalNote: 'connect_schema.internal_notes.body',
  connectNoteTitle: 'connect_schema.group_notes.title',
  connectNoteBody: 'connect_schema.group_notes.body',
  connectPollQuestion: 'connect_schema.polls.question',
  connectPollOption: 'connect_schema.poll_options.label',
  connectReminderTitle: 'connect_schema.reminders.title',
  /** Bản gốc của tin bị gỡ (kiểm duyệt) trong `audit_logs.detail.original`: JSON được mã hoá thành một chuỗi. */
  connectModerationOriginal: 'connect_schema.audit_logs.detail.original',
  /** Phần toạ độ + nhãn của `location_meta` (một bản mã ở khoá `sealed`) và toạ độ điểm hành trình (`location_points.coords`). */
  chatLocationMeta: 'chat_schema.messages.location_meta',
  chatLocationPoint: 'chat_schema.location_points.coords',
  connectLocationMeta: 'connect_schema.messages.location_meta',
  connectLocationPoint: 'connect_schema.location_points.coords',
  /** Bản sao nội dung trong bao thư outbox (đoạn trích tin, nội dung nhắc hẹn, thông báo), xem `outbox.ts`. */
  outboxPayload: 'integration_schema.outbox_events.payload',
  /** Chuông thông báo (`notification_schema`) và hộp thông báo của trợ lý máy tính (`core_schema.desktop_notices`), xem `notifications.ts`. */
  notificationTitle: 'notification_schema.notifications.title',
  notificationBody: 'notification_schema.notifications.body',
  notificationEventTitle: 'notification_schema.notification_events.payload.notification.title',
  notificationEventBody: 'notification_schema.notification_events.payload.notification.body',
  desktopNoticeTitle: 'core_schema.desktop_notices.title',
  desktopNoticeBody: 'core_schema.desktop_notices.body',
  /** Chat công việc/dự án của Workspace. */
  workspaceChatBody: 'workspace_schema.chat_messages.body',
  workspaceReminderTitle: 'workspace_schema.chat_reminders.title',
} as const;

export type MessageField = (typeof MESSAGE_FIELDS)[keyof typeof MESSAGE_FIELDS];

export class MessageDecryptError extends Error {
  constructor(readonly reason: 'format' | 'unknown-version' | 'auth') {
    super(`Không giải mã được giá trị (${reason}).`);
    this.name = 'MessageDecryptError';
  }
}

export function isEncryptedValue(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX);
}

/** Phiên bản khoá dữ liệu của một bản mã; null nếu là bản rõ hoặc sai dạng. */
export function encryptedVersion(value: string): number | null {
  const match = VALUE.exec(value);
  return match ? Number(match[1]) : null;
}

function aad(field: string, version: number): Buffer {
  return Buffer.from(`erp-msg|v1|${field}|${version}`, 'utf8');
}

/** Khoá con suy ra từ khoá dữ liệu: một để mã hoá, một cho chỉ mục tìm kiếm mù (không dùng thẳng DEK cho hai việc). */
export interface DerivedKeys {
  readonly version: number;
  readonly encryption: Buffer;
  readonly search: Buffer;
}

export function deriveKeys(version: number, dek: Buffer): DerivedKeys {
  if (dek.length !== 32) throw new Error('Khoá dữ liệu phải dài 32 byte.');
  const salt = Buffer.from('erp-message-dek', 'utf8');
  return {
    version,
    encryption: Buffer.from(hkdfSync('sha256', dek, salt, Buffer.from('encryption-v1'), 32)),
    search: Buffer.from(hkdfSync('sha256', dek, salt, Buffer.from('blind-index-v1'), 32)),
  };
}

export function encryptValue(keys: DerivedKeys, field: string, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keys.encryption, iv);
  cipher.setAAD(aad(field, keys.version));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${ENCRYPTED_PREFIX}${keys.version}:${Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64')}`;
}

export function decryptValue(lookup: (version: number) => DerivedKeys | undefined, field: string, value: string): string {
  const match = VALUE.exec(value);
  if (!match) throw new MessageDecryptError('format');
  const version = Number(match[1]);
  const keys = lookup(version);
  if (!keys) throw new MessageDecryptError('unknown-version');
  const raw = Buffer.from(match[2], 'base64');
  if (raw.length < IV_BYTES + TAG_BYTES) throw new MessageDecryptError('format');
  try {
    const decipher = createDecipheriv('aes-256-gcm', keys.encryption, raw.subarray(0, IV_BYTES));
    decipher.setAAD(aad(field, version));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    throw new MessageDecryptError('auth');
  }
}

/** Bọc khoá dữ liệu bằng khoá chủ (AES-256-GCM, AAD gắn phiên bản DEK + phiên bản KEK). */
export function wrapDataKey(kek: Buffer, kekVersion: string, dekVersion: number, dek: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', kek, iv);
  cipher.setAAD(Buffer.from(`erp-dek|v1|${dekVersion}|${kekVersion}`, 'utf8'));
  const body = Buffer.concat([cipher.update(dek), cipher.final()]);
  return `kw1:${Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64')}`;
}

export function unwrapDataKey(kek: Buffer, kekVersion: string, dekVersion: number, wrapped: string): Buffer {
  const match = WRAPPED.exec(wrapped);
  if (!match) throw new MessageDecryptError('format');
  const raw = Buffer.from(match[1], 'base64');
  try {
    const decipher = createDecipheriv('aes-256-gcm', kek, raw.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(`erp-dek|v1|${dekVersion}|${kekVersion}`, 'utf8'));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    const dek = Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]);
    if (dek.length !== 32) throw new Error('length');
    return dek;
  } catch {
    throw new MessageDecryptError('auth');
  }
}

export function newDataKey(): Buffer {
  return randomBytes(32);
}

/** HMAC một từ đã chuẩn hoá thành số bigint 64 bit có dấu (dạng chuỗi thập phân cho tham số `bigint[]` của Postgres). */
export function blindToken(searchKey: Buffer, field: string, term: string): string {
  return createHmac('sha256', searchKey).update(field).update('\u0000').update(term, 'utf8').digest().readBigInt64BE(0).toString();
}
