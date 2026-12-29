/**
 * Cấu hình mã hoá tin nhắn khi lưu (encryption at rest), đọc từ biến môi trường:
 * - `CHAT_ENCRYPTION=on|off`: bật/tắt GHI bản mã. Tắt thì vẫn ĐỌC được bản mã cũ nếu còn khoá.
 * - `CHAT_ENCRYPTION_KEYS=v1:<base64 32 byte>,v2:<base64 32 byte>`: các khoá chủ (KEK), nhiều phiên bản để xoay vòng.
 * - `CHAT_ENCRYPTION_KEY_CURRENT=v2` (tuỳ chọn): khoá chủ hiện hành để bọc khoá dữ liệu mới; mặc định là khoá ghi CUỐI trong danh sách.
 *
 * Thiếu hoặc sai khoá thì hệ thống vẫn chạy, ghi bản rõ và cảnh báo MỘT lần. Không bao giờ log giá trị khoá.
 */

export interface MessageCryptoConfig {
  /** `CHAT_ENCRYPTION=on`. */
  readonly requested: boolean;
  /** Khoá chủ theo phiên bản (32 byte). */
  readonly keks: ReadonlyMap<string, Buffer>;
  /** Phiên bản khoá chủ hiện hành, null khi không có khoá hợp lệ. */
  readonly currentKek: string | null;
  /** Ghi bản mã được không: đã bật và có khoá chủ hiện hành. */
  readonly writeEnabled: boolean;
  /** Mô tả lỗi cấu hình (không chứa khoá) để cảnh báo một lần. */
  readonly problems: readonly string[];
}

const KEK_VERSION = /^[A-Za-z0-9_-]{1,32}$/;
const ON = new Set(['on', 'true', '1', 'yes']);

export function parseMessageCryptoConfig(env: Readonly<Record<string, string | undefined>>): MessageCryptoConfig {
  const requested = ON.has((env.CHAT_ENCRYPTION ?? '').trim().toLowerCase());
  const problems: string[] = [];
  const keks = new Map<string, Buffer>();
  let last: string | null = null;
  for (const raw of (env.CHAT_ENCRYPTION_KEYS ?? '').split(',')) {
    const entry = raw.trim();
    if (!entry) continue;
    const colon = entry.indexOf(':');
    const version = colon > 0 ? entry.slice(0, colon).trim() : '';
    const material = colon > 0 ? entry.slice(colon + 1).trim() : '';
    if (!KEK_VERSION.test(version)) {
      problems.push('CHAT_ENCRYPTION_KEYS có mục không đúng dạng <phiên bản>:<base64>.');
      continue;
    }
    const key = Buffer.from(material, 'base64');
    if (key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== material.replace(/=+$/, '')) {
      problems.push(`Khoá chủ ${version} không phải base64 của đúng 32 byte.`);
      continue;
    }
    if (keks.has(version)) problems.push(`Khoá chủ ${version} khai báo hai lần; dùng giá trị sau.`);
    keks.set(version, key);
    last = version;
  }
  let currentKek = last;
  const wanted = env.CHAT_ENCRYPTION_KEY_CURRENT?.trim();
  if (wanted) {
    if (keks.has(wanted)) currentKek = wanted;
    else {
      problems.push(`CHAT_ENCRYPTION_KEY_CURRENT=${KEK_VERSION.test(wanted) ? wanted : '?'} không có trong CHAT_ENCRYPTION_KEYS.`);
      currentKek = null;
    }
  }
  if (requested && !currentKek) problems.push('CHAT_ENCRYPTION=on nhưng chưa có khoá chủ hợp lệ: tin nhắn vẫn được ghi bản rõ.');
  return { requested, keks, currentKek, writeEnabled: requested && currentKek !== null, problems };
}

let current: MessageCryptoConfig | null = null;
const warned = new Set<string>();

/** Cảnh báo một lần cho mỗi nội dung (không lặp mỗi request). Không bao giờ truyền khoá hay bản rõ vào đây. */
export function warnOnce(message: string, level: 'warn' | 'error' = 'warn'): void {
  if (warned.has(message)) return;
  warned.add(message);
  if (level === 'error') console.error(`[ma-hoa-tin] ${message}`);
  else console.warn(`[ma-hoa-tin] ${message}`);
}

export function messageCryptoConfig(): MessageCryptoConfig {
  if (!current) {
    current = parseMessageCryptoConfig(process.env);
    for (const problem of current.problems) warnOnce(problem);
  }
  return current;
}

/** Chỉ dùng trong test: đặt cấu hình (null = đọc lại từ biến môi trường ở lần gọi sau). */
export function setMessageCryptoConfigForTests(config: MessageCryptoConfig | null): void {
  current = config;
  warned.clear();
}
