/**
 * Chuẩn hoá và làm sạch chữ khách/nhân viên nhập (dùng chung cho API và giao diện). Tin nhắn là CHỮ THUẦN: giao diện luôn hiển thị
 * bằng textContent (React escape), máy chủ chỉ bỏ ký tự điều khiển, ký tự ẩn dùng để giả mạo hiển thị và chuẩn hoá xuống dòng.
 */

/** Ký tự điều khiển (trừ xuống dòng, tab), zero-width, đảo chiều chữ (bidi) và dấu thứ tự byte. */
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

export function cleanMessageText(input: unknown, maxLength = 4000): string {
  if (typeof input !== 'string') return '';
  return input
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, maxLength);
}

export function cleanDisplayName(input: unknown, maxLength = 80): string {
  if (typeof input !== 'string') return '';
  return input.normalize('NFC').replace(INVISIBLE, '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, maxLength);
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

/** Dạng Zalo ZNS cần: số điện thoại bắt đầu bằng mã nước, không có dấu cộng (84901234567). */
export function zaloPhone(e164: string): string {
  return e164.replace(/^\+/, '');
}

export function maskPhone(e164: string): string {
  return e164.length <= 6 ? '***' : `${e164.slice(0, 3)}${'*'.repeat(Math.max(3, e164.length - 6))}${e164.slice(-3)}`;
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim().toLowerCase();
  return value.length <= 254 && EMAIL.test(value) ? value : null;
}

/** Mã doanh nghiệp (slug tenant) chỉ gồm chữ thường, số và gạch ngang. */
export function normalizeTenantCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim().toLowerCase();
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 63 ? value : null;
}
