/**
 * Ngày lễ lặp lại hằng năm theo dương lịch (hàm thuần, không DB).
 * Ngày lễ tính theo âm lịch (Tết Nguyên đán, Giỗ Tổ) đổi ngày dương mỗi năm nên không lặp được theo cách này.
 */

/** Loại ngày được phép lặp: Tết và ngày làm bù đổi ngày theo từng năm nên phải tạo riêng. */
export const REPEATABLE_HOLIDAY_KINDS: readonly string[] = ['HOLIDAY', 'SPECIAL'];

/** Số năm tới (tính từ năm hiện tại) mà ngày lễ lặp được sinh sẵn lúc tạo. */
export const HOLIDAY_SERIES_YEARS_AHEAD = 2;
/** Tác vụ nền luôn sinh sẵn tới hết năm kế tiếp. */
export const HOLIDAY_SERIES_BACKGROUND_YEARS_AHEAD = 1;

const DAY_MS = 86_400_000;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/** Tách ngày YYYY-MM-DD thành năm, tháng, ngày (kiểm tra ngày có thật). */
export function splitIsoDate(value: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) throw new RangeError(`Ngày không hợp lệ: ${value}`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (iso(Date.UTC(year, month - 1, day)) !== value) throw new RangeError(`Ngày không hợp lệ: ${value}`);
  return { year, month, day };
}

/** Số ngày liên tiếp của khoảng from..to (gồm cả hai đầu). */
export function spanDaysOf(from: string, to: string): number {
  const a = splitIsoDate(from);
  const b = splitIsoDate(to);
  const days = Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS) + 1;
  if (days < 1) throw new RangeError('Ngày kết thúc phải từ ngày bắt đầu');
  return days;
}

/**
 * Khoảng ngày của một năm cho khuôn (tháng, ngày bắt đầu, số ngày liên tiếp).
 * 29/02 ở năm không nhuận lấy 28/02. Khoảng lễ được phép vắt qua giao năm (toDate sang năm kế tiếp).
 */
export function holidayInstanceRange(
  startMonth: number,
  startDay: number,
  spanDays: number,
  year: number,
): { fromDate: string; toDate: string } {
  if (!Number.isInteger(year) || year < 1 || year > 9999) throw new RangeError('Năm không hợp lệ');
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) throw new RangeError('Tháng không hợp lệ');
  if (!Number.isInteger(spanDays) || spanDays < 1) throw new RangeError('Số ngày liên tiếp không hợp lệ');
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > 31) throw new RangeError('Ngày không hợp lệ');
  const day = Math.min(startDay, daysInMonth(year, startMonth));
  if (startDay > daysInMonth(2000, startMonth)) throw new RangeError('Ngày không hợp lệ');
  const start = Date.UTC(year, startMonth - 1, day);
  return {
    fromDate: `${pad(year, 4)}-${pad(startMonth, 2)}-${pad(day, 2)}`,
    toDate: iso(start + (spanDays - 1) * DAY_MS),
  };
}

/** Các năm cần có dòng ngày lễ: từ firstYear đến throughYear, bỏ những năm đã có dòng (kể cả đã huỷ). */
export function missingSeriesYears(firstYear: number, throughYear: number, existingYears: Iterable<number>): number[] {
  const have = new Set(existingYears);
  const years: number[] = [];
  for (let y = firstYear; y <= throughYear; y++) if (!have.has(y)) years.push(y);
  return years;
}

export const NOT_REPEATABLE_MESSAGE =
  'Chỉ ngày lễ thường và ngày đặc biệt mới lặp lại hằng năm. Tết và ngày làm bù đổi ngày theo từng năm nên cần tạo riêng mỗi năm.';
