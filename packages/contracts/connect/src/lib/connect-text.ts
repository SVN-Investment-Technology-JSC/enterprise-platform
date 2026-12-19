/**
 * Chuẩn hoá và làm sạch chữ khách/nhân viên nhập (dùng chung cho API và giao diện). Tin nhắn là CHỮ THUẦN: giao diện luôn hiển thị
 * bằng textContent (React escape), máy chủ chỉ bỏ ký tự điều khiển, ký tự ẩn dùng để giả mạo hiển thị và chuẩn hoá xuống dòng.
 */

/**
 * Ký tự điều khiển (trừ xuống dòng, tab), ký tự ẩn (zero-width), ký tự đảo chiều chữ (bidi) và dấu thứ tự byte: dùng để giả mạo hiển thị.
 * Kiểm theo mã ký tự (không dùng biểu thức chính quy chứa ký tự điều khiển).
 */
function isInvisible(code: number): boolean {
  if (code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f) return true;
  return (
    (code >= 0x200b && code <= 0x200f) || // zero-width, dấu hướng chữ
    (code >= 0x202a && code <= 0x202e) || // bidi nhúng/ghi đè
    (code >= 0x2060 && code <= 0x2064) ||
    (code >= 0x2066 && code <= 0x2069) || // bidi cô lập
    code === 0xfeff
  );
}

function stripInvisible(value: string): string {
  let out = '';
  for (const char of value) if (!isInvisible(char.codePointAt(0) ?? 0)) out += char;
  return out;
}

export function cleanMessageText(input: unknown, maxLength = 4000): string {
  if (typeof input !== 'string') return '';
  return stripInvisible(input.normalize('NFC').replace(/\r\n?/g, '\n'))
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, maxLength);
}

export function cleanDisplayName(input: unknown, maxLength = 80): string {
  if (typeof input !== 'string') return '';
  return stripInvisible(input.normalize('NFC')).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, maxLength);
}

/**
 * Số điện thoại về dạng E.164 (`+84901234567`). Nhận `0901 234 567`, `+84 901 234 567`, `84901234567`, `0084...`.
 * Số không có số 0 đầu hay mã nước thì từ chối (nhập thiếu dễ nhầm). `null` khi không hợp lệ.
 */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const compact = input.replace(/[\s.\-()]/g, '');
  if (!/^\+?\d{8,17}$/.test(compact)) return null;
  let digits: string;
  if (compact.startsWith('+')) digits = compact.slice(1);
  else if (compact.startsWith('00')) digits = compact.slice(2);
  else if (compact.startsWith('0')) digits = `84${compact.slice(1)}`;
  else if (compact.startsWith('84')) digits = compact;
  else return null;
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  // Số Việt Nam: 84 + 9 chữ số, đầu số di động 3, 5, 7, 8, 9.
  if (digits.startsWith('84') && !/^84[35789]\d{8}$/.test(digits)) return null;
  return `+${digits}`;
}

/** Số hiển thị kiểu Việt Nam cho người đọc (`+84901234567` → `0901 234 567`); số nước ngoài giữ nguyên E.164. */
export function localPhoneLabel(e164: string): string {
  const vn = /^\+84(\d{9})$/.exec(e164);
  if (!vn) return e164;
  const local = `0${vn[1]}`;
  return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
}

/** Dạng Zalo ZNS cần: số điện thoại bắt đầu bằng mã nước, không có dấu cộng (84901234567). */
export function zaloPhone(e164: string): string {
  return e164.replace(/^\+/, '');
}

export function maskPhone(e164: string): string {
  return e164.length <= 6 ? '***' : `${e164.slice(0, 3)}${'*'.repeat(Math.max(3, e164.length - 6))}${e164.slice(-3)}`;
}

/** Mã doanh nghiệp (slug tenant) chỉ gồm chữ thường, số và gạch ngang. */
export function normalizeTenantCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim().toLowerCase();
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 63 ? value : null;
}
