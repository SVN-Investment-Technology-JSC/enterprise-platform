import { QUOTE_SIGNATURE_LIMITS, isQuoteSignatureEmpty } from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';

/**
 * Chữ ký báo giá: MỘT đoạn văn bản thuần nhiều dòng. Hàm thuần, không DB.
 *
 * Lưu theo người ở `crm_schema.settings` (khoá `quote.signature.<userId>`, không cần migration) và chụp một bản vào
 * từng phiên bản báo giá (`quote_versions.custom_fields`, khoá `s:signature`).
 *
 * Tương thích ngược: bản cũ lưu dạng đối tượng `{name,title,phone,email,lines}`; khi đọc được đổi thành văn bản nhiều dòng
 * (họ tên, chức danh, "Điện thoại: ...", "Email: ...", các dòng). Không sửa dữ liệu cũ hàng loạt: lưu lại thì ghi dạng mới.
 */

// Ký tự điều khiển (trừ xuống dòng): Postgres JSONB không nhận \u0000 và chúng làm hỏng bản in. Tab thành khoảng trắng.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/g;

/** Khoá lưu chữ ký của một người trong `crm_schema.settings`. */
export const quoteSignatureSettingKey = (userId: string): string => `quote.signature.${userId}`;

/** Đổi dữ liệu cũ dạng đối tượng thành văn bản nhiều dòng; không đúng dạng thì chuỗi rỗng. */
function legacyText(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const entry = raw as Record<string, unknown>;
  const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
  const phone = str(entry['phone']);
  const email = str(entry['email']);
  const lines = Array.isArray(entry['lines']) ? entry['lines'].map(str) : [];
  return [str(entry['name']), str(entry['title']), phone ? `Điện thoại: ${phone}` : '', email ? `Email: ${email}` : '', ...lines]
    .filter(Boolean)
    .join('\n');
}

/** Chuẩn hoá xuống dòng, bỏ ký tự điều khiển, cắt khoảng trắng cuối dòng và dòng trống đầu, cuối, gộp nhiều dòng trống liền nhau. */
function clean(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, '').replace(/^[ ]+/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Kiểm và chuẩn hoá chữ ký gửi lên. `undefined`, `null` hoặc chuỗi trống: không có chữ ký (`null`). Tối đa
 * `QUOTE_SIGNATURE_LIMITS.chars` ký tự và `QUOTE_SIGNATURE_LIMITS.lines` dòng. Client cũ còn gửi dạng đối tượng thì được đổi
 * thành văn bản.
 */
export function normalizeSignature(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  let text: string;
  if (typeof raw === 'string') text = raw;
  else if (typeof raw === 'object' && !Array.isArray(raw)) text = legacyText(raw);
  else throw new CrmValidationError('SIGNATURE_INVALID', 'Chữ ký không hợp lệ.');
  const value = clean(text);
  if (isQuoteSignatureEmpty(value)) return null;
  if (value.length > QUOTE_SIGNATURE_LIMITS.chars) {
    throw new CrmValidationError('SIGNATURE_INVALID', `Chữ ký tối đa ${QUOTE_SIGNATURE_LIMITS.chars} ký tự.`);
  }
  if (value.split('\n').length > QUOTE_SIGNATURE_LIMITS.lines) {
    throw new CrmValidationError('SIGNATURE_INVALID', `Chữ ký tối đa ${QUOTE_SIGNATURE_LIMITS.lines} dòng.`);
  }
  return value;
}

/** Đọc lại bản đã lưu (dạng mới hoặc dạng cũ); dữ liệu hỏng coi như không có, không bao giờ ném lỗi. */
export function parseStoredSignature(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw : legacyText(raw);
  const value = clean(text);
  return value ? value : null;
}
