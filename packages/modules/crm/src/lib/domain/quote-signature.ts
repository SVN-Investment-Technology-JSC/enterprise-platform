import { EMPTY_QUOTE_SIGNATURE, QUOTE_SIGNATURE_LIMITS, isQuoteSignatureEmpty, type QuoteSignature } from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';

/**
 * Chữ ký báo giá của từng người: hàm thuần, không DB.
 *
 * Lưu theo người ở `crm_schema.settings` (khoá `quote.signature.<userId>`, không cần migration) và chụp một bản vào
 * từng phiên bản báo giá (`quote_versions.custom_fields`, khoá `s:signature`).
 */

// Ký tự điều khiển (trừ tab): chữ ký là các dòng ngắn, không xuống dòng trong một ô.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;

/** Khoá lưu chữ ký của một người trong `crm_schema.settings`. */
export const quoteSignatureSettingKey = (userId: string): string => `quote.signature.${userId}`;

function text(raw: unknown, label: string, max: number): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new CrmValidationError('SIGNATURE_INVALID', `${label} của chữ ký phải là văn bản.`);
  const value = raw.normalize('NFC').replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  if (value.length > max) throw new CrmValidationError('SIGNATURE_INVALID', `${label} của chữ ký tối đa ${max} ký tự.`);
  return value;
}

/**
 * Kiểm và chuẩn hoá chữ ký gửi lên. `undefined` hoặc `null`: không có chữ ký. Chữ ký rỗng hẳn (mọi ô trống) cũng là
 * không có (`null`). Dòng tự do: bỏ dòng trống, tối đa `QUOTE_SIGNATURE_LIMITS.lines` dòng.
 */
export function normalizeSignature(raw: unknown): QuoteSignature | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new CrmValidationError('SIGNATURE_INVALID', 'Chữ ký không hợp lệ.');
  const entry = raw as Record<string, unknown>;
  const limits = QUOTE_SIGNATURE_LIMITS;
  const rawLines = entry['lines'];
  if (rawLines !== undefined && rawLines !== null && !Array.isArray(rawLines)) {
    throw new CrmValidationError('SIGNATURE_INVALID', 'Các dòng của chữ ký không hợp lệ.');
  }
  const lines = ((rawLines as unknown[] | undefined | null) ?? []).map((line) => text(line, 'Dòng tự do', limits.line)).filter(Boolean);
  if (lines.length > limits.lines) {
    throw new CrmValidationError('SIGNATURE_INVALID', `Chữ ký chỉ có tối đa ${limits.lines} dòng tự do.`);
  }
  const signature: QuoteSignature = {
    name: text(entry['name'], 'Họ tên', limits.name),
    title: text(entry['title'], 'Chức danh', limits.title),
    phone: text(entry['phone'], 'Điện thoại', limits.phone),
    email: text(entry['email'], 'Email', limits.email),
    lines,
  };
  return isQuoteSignatureEmpty(signature) ? null : signature;
}

/** Đọc lại bản đã lưu; dữ liệu hỏng thì coi như không có (không làm vỡ báo giá). */
export function parseStoredSignature(raw: unknown): QuoteSignature | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const str = (value: unknown): string => (typeof value === 'string' ? value : '');
  const lines = Array.isArray(entry['lines']) ? entry['lines'].filter((line): line is string => typeof line === 'string') : [];
  const signature: QuoteSignature = { ...EMPTY_QUOTE_SIGNATURE, name: str(entry['name']), title: str(entry['title']), phone: str(entry['phone']), email: str(entry['email']), lines };
  return isQuoteSignatureEmpty(signature) ? null : signature;
}
