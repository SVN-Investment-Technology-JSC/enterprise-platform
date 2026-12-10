/**
 * Hạn mức số lần đi muộn + về sớm: một số chung cho cả hai (cộng chung), tính theo kỳ công (mỗi tháng một kỳ), lưu ở
 * `config_json.lateEarlyAllowedPerMonth` của phiên bản chính sách chấm công (ATTENDANCE) nên có hiệu lực theo ngày như các
 * cấu hình chấm công khác. Thiếu hoặc null = không giới hạn. Hệ thống chỉ cung cấp SỐ LẦN VƯỢT (LATE_EARLY_EXCESS_TIMES) cho
 * công thức / chính sách lương; số tiền phạt do công ty tự đặt, không có tiền cố định trong mã.
 */
export const LATE_EARLY_CONFIG_KEY = 'lateEarlyAllowedPerMonth';

/** Số lần được phép mỗi tháng trong cấu hình chính sách chấm công; null = không giới hạn (thiếu, rỗng hoặc không hợp lệ). */
export function lateEarlyAllowedOf(config: Record<string, unknown> | null | undefined): number | null {
  const value = config?.[LATE_EARLY_CONFIG_KEY];
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 1000 ? n : null;
}

/** Kiểm tra số lần do người dùng nhập: null / rỗng = không giới hạn; ngược lại số nguyên 0 đến 1000. */
export function parseLateEarlyAllowed(value: unknown): { value: number | null } | { error: string } {
  if (value === null || value === undefined || value === '') return { value: null };
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1000) return { error: 'Số lần đi muộn / về sớm được phép phải là số nguyên từ 0 đến 1000' };
  return { value: n };
}

/** Khoá cấu hình: đi trễ / về sớm quá N phút trong một ngày thì tính vắng nửa ca không phép (trống = tắt, mặc định tắt). */
export const LATE_HALF_DAY_KEY = 'lateAsHalfDayAfterMinutes';
export const EARLY_HALF_DAY_KEY = 'earlyAsHalfDayAfterMinutes';

function minutesOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 600 ? n : null;
}

/** Ngưỡng vắng nửa ca của cấu hình chính sách chấm công; null = tắt. */
export function halfDayRuleOf(config: Record<string, unknown> | null | undefined): {
  lateAfterMinutes: number | null;
  earlyAfterMinutes: number | null;
} {
  return { lateAfterMinutes: minutesOrNull(config?.[LATE_HALF_DAY_KEY]), earlyAfterMinutes: minutesOrNull(config?.[EARLY_HALF_DAY_KEY]) };
}

/** Kiểm tra ngưỡng người dùng nhập: trống / null = tắt; ngược lại số nguyên 0 đến 600 phút. */
export function parseHalfDayMinutes(value: unknown, label: string): { value: number | null } | { error: string } {
  if (value === null || value === undefined || value === '') return { value: null };
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 600) return { error: `${label} phải là số nguyên từ 0 đến 600 phút (để trống là tắt)` };
  return { value: n };
}
