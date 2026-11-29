/**
 * QUY TẮC CỘNG CHU KỲ (giao diện `schedule-rules.ts` `addCycle` phải sao y đúng quy tắc này).
 *
 * Mọi phép tính ngày theo LỊCH GIỜ VIỆT NAM (UTC+7, không có giờ mùa hè): đổi mốc thời gian sang giờ Việt Nam, tính
 * trên ngày-tháng-năm đó, giữ nguyên giờ trong ngày, rồi đổi ngược. Nhờ vậy hạn lưu lúc 00:00 giờ Việt Nam
 * (17:00 UTC hôm trước) không bị lệch sang ngày khác.
 *
 *  - Đơn vị `day`: cộng `count` ngày. Đơn vị `week`: cộng `count * 7` ngày.
 *  - Đơn vị `month` (và mọi đơn vị lạ): cộng `count` tháng. Đơn vị `year`: cộng `12 * count` tháng.
 *  - Cộng tháng giữ NGÀY NEO, không lấy ngày của hạn trước: ngày neo là ngày trong tháng của `start_date` của lịch
 *    (tham số `anchorDay`, 1..31); không có thì lấy ngày của chính hạn đang cộng. Tháng đích ngắn hơn ngày neo thì lấy
 *    ngày cuối tháng đó, đến tháng đủ ngày thì trở lại đúng ngày neo.
 *    Ví dụ ngày neo 31, chu kỳ 1 tháng: 31/01 -> 28/02 -> 31/03 -> 30/04 -> 31/05 (năm nhuận: 31/01 -> 29/02).
 *    Ví dụ ngày neo 29/02/2024, chu kỳ 1 năm: -> 28/02/2025 -> 28/02/2026 -> 28/02/2027 -> 29/02/2028.
 *    Cộng tháng KHÔNG bao giờ tràn sang tháng sau (không có chuyện 31/01 + 1 tháng = 03/03).
 *  - `count` không phải số nguyên dương thì coi là 1.
 *
 * Kỳ k của một lịch luôn bằng "ngày bắt đầu + k chu kỳ" tính một lèo, không phụ thuộc đã cộng từng bước hay nhảy cóc.
 */

const VIETNAM_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Ngày dạng `YYYY-MM-DD` có thật trên lịch (loại 2026-02-30, 2026-13-01). */
export function isDateOnly(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = DATE_ONLY.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

/** Mốc 00:00 giờ Việt Nam của một ngày `YYYY-MM-DD`. */
export function startOfVietnamDay(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - VIETNAM_OFFSET_MS);
}

/** Ngày trong tháng (1..31) của một chuỗi `YYYY-MM-DD`; dùng làm ngày neo của lịch. */
export function anchorDayOf(date: string): number | undefined {
  return isDateOnly(date) ? Number(date.slice(8, 10)) : undefined;
}

function positiveCount(count: number): number {
  return Number.isInteger(count) && count > 0 ? count : 1;
}

function validAnchor(anchorDay: number | undefined): number | undefined {
  return Number.isInteger(anchorDay) && (anchorDay as number) >= 1 && (anchorDay as number) <= 31 ? anchorDay : undefined;
}

/** Cộng `months` tháng vào `local` (đồng hồ giờ Việt Nam đọc bằng hàm UTC), giữ ngày neo, kẹp về ngày cuối tháng. */
function addMonthsOnLocal(local: Date, months: number, anchorDay: number | undefined): void {
  const day = validAnchor(anchorDay) ?? local.getUTCDate();
  const total = local.getUTCFullYear() * 12 + local.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  local.setUTCFullYear(year, month, Math.min(day, lastDay));
}

/** Hạn kế tiếp sau `date` theo chu kỳ `count` x `unit`. Xem quy tắc ở đầu file. */
export function addCycle(date: Date, unit: string, count: number, anchorDay?: number): Date {
  const n = positiveCount(count);
  const local = new Date(date.getTime() + VIETNAM_OFFSET_MS);
  if (unit === 'day') local.setUTCDate(local.getUTCDate() + n);
  else if (unit === 'week') local.setUTCDate(local.getUTCDate() + n * 7);
  else addMonthsOnLocal(local, unit === 'year' ? 12 * n : n, anchorDay);
  return new Date(local.getTime() - VIETNAM_OFFSET_MS);
}

/**
 * Hạn đầu tiên của một lịch mới: mốc chu kỳ ĐẦU TIÊN KHÔNG NHỎ HƠN hôm nay, tính theo nhịp xuất phát từ `startDate`.
 * `startDate` còn ở tương lai (hoặc đúng hôm nay) thì giữ nguyên. Ngày bắt đầu đã qua thì không sinh phiếu bù cho các kỳ
 * đã qua: dời thẳng tới kỳ sắp tới nhưng vẫn đúng nhịp (lịch tuần bắt đầu thứ Hai vẫn rơi vào thứ Hai).
 * Trả về ngày `YYYY-MM-DD` theo giờ Việt Nam; `startDate` và `today` đều phải là ngày hợp lệ.
 */
export function firstDueDate(startDate: string, today: string, unit: string, count: number): string {
  if (startDate >= today) return startDate;
  const n = positiveCount(count);
  const anchor = Number(startDate.slice(8, 10));
  const start = startOfVietnamDay(startDate);
  const floor = startOfVietnamDay(today).getTime();

  let due: Date;
  if (unit === 'day' || unit === 'week') {
    const stepMs = (unit === 'week' ? 7 : 1) * n * DAY_MS;
    due = new Date(start.getTime() + Math.ceil((floor - start.getTime()) / stepMs) * stepMs);
  } else {
    const stepMonths = unit === 'year' ? 12 * n : n;
    const monthsBetween = (Number(today.slice(0, 4)) - Number(startDate.slice(0, 4))) * 12 + (Number(today.slice(5, 7)) - Number(startDate.slice(5, 7)));
    const jumps = Math.max(0, Math.floor(monthsBetween / stepMonths) - 1);
    const local = new Date(start.getTime() + VIETNAM_OFFSET_MS);
    addMonthsOnLocal(local, jumps * stepMonths, anchor);
    due = new Date(local.getTime() - VIETNAM_OFFSET_MS);
    // Nhảy cóc dừng sớm hơn đích vài kỳ; đi nốt từng kỳ (tối đa vài bước).
    for (let guard = 0; due.getTime() < floor && guard < 1000; guard += 1) due = addCycle(due, unit, n, anchor);
  }
  return new Date(due.getTime() + VIETNAM_OFFSET_MS).toISOString().slice(0, 10);
}
