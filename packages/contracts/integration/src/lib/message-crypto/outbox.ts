import { MESSAGE_FIELDS, isEncryptedValue } from './cipher.js';
import { messageCipher, type MessageCipher, type Queryable } from './tenant-cipher.js';

/**
 * Mã hoá khi lưu cho BẢN SAO nội dung trong `integration_schema.outbox_events.payload` (đoạn trích tin, nội dung nhắc hẹn, nội dung thông báo).
 * - Khi ghi: các khoá nội dung (theo loại sự kiện, `OUTBOX_SEALED_PAYLOAD_KEYS`) của `payload` trong bao thư được thay bằng bản mã (cùng khoá dữ liệu
 *   của tenant với chat). Các khoá còn lại (id, người nhận, đường dẫn...) để bản rõ vì relay và consumer cần.
 * - Khi relay (worker) đọc để phát lên RabbitMQ: giải mã lại (`openOutboxEnvelope`), nên consumer (notification-worker, realtime-api) nhận bản rõ
 *   như cũ. Nội dung chỉ đi qua bộ nhớ và hàng đợi, không nằm bản rõ trong DB.
 * Tên loại sự kiện ghi bằng chữ (gói này không phụ thuộc hợp đồng của từng phân hệ); kiểm khớp hằng số ở test của từng phân hệ.
 */
export const OUTBOX_SEALED_PAYLOAD_KEYS: Readonly<Record<string, readonly string[]>> = {
  'core.chat.message': ['excerpt'],
  'core.chat.mention': ['excerpt'],
  'core.chat.reminder.due': ['title'],
  'connect.message.sent': ['excerpt'],
  'connect.notice': ['text'],
  'connect.staff.notice': ['title', 'body'],
  'workspace.mention.created': ['excerpt'],
  'workspace.chat.message.created': ['excerpt'],
  'workspace.chat.reminder.due': ['title'],
};

interface Envelope {
  readonly type?: unknown;
  readonly payload?: unknown;
}

const FIELD = MESSAGE_FIELDS.outboxPayload;

/** Bao thư để GHI: mã hoá các khoá nội dung của `payload` (không mã hoá thì trả nguyên). */
export function sealOutboxEnvelope<E extends Envelope>(cipher: MessageCipher, event: E): E {
  const keys = typeof event.type === 'string' ? OUTBOX_SEALED_PAYLOAD_KEYS[event.type] : undefined;
  if (!keys || !cipher.encrypting || !event.payload || typeof event.payload !== 'object') return event;
  const payload = event.payload as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const key of keys) {
    const value = payload[key];
    if (typeof value !== 'string' || value === '' || isEncryptedValue(value)) continue;
    out ??= { ...payload };
    out[key] = cipher.seal(FIELD, value);
  }
  return out ? { ...event, payload: out } : event;
}

/** Như `sealOutboxEnvelope` nhưng tự nạp khoá của tenant (chỉ khi loại sự kiện có nội dung cần mã hoá). */
export async function sealOutboxEnvelopeFor<E extends Envelope>(db: Queryable, event: E): Promise<E> {
  if (typeof event.type !== 'string' || !OUTBOX_SEALED_PAYLOAD_KEYS[event.type]) return event;
  return sealOutboxEnvelope(await messageCipher(db), event);
}

/** Bao thư có khoá nội dung nào đang là bản mã không (để relay chỉ nạp khoá khi cần). */
export function outboxEnvelopeSealed(event: Envelope): boolean {
  if (!event.payload || typeof event.payload !== 'object') return false;
  return Object.values(event.payload as Record<string, unknown>).some((value) => isEncryptedValue(value));
}

/** Bao thư khi relay ĐỌC: giải mã mọi khoá cấp một của `payload` là bản mã (không phụ thuộc danh sách, đổi danh sách vẫn đọc được). */
export function openOutboxEnvelope<E extends Envelope>(cipher: MessageCipher, event: E): E {
  if (!outboxEnvelopeSealed(event)) return event;
  const payload = { ...(event.payload as Record<string, unknown>) };
  for (const [key, value] of Object.entries(payload)) if (isEncryptedValue(value)) payload[key] = cipher.open(FIELD, value);
  return { ...event, payload };
}
