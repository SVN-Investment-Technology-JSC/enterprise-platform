import type { CalendarRecurrence } from '@enterprise-platform/contracts-calendar';

/**
 * Mở rộng lịch lặp thành các lần diễn ra. Hàm thuần, không đọc DB và không đọc đồng hồ.
 *
 * Quy ước:
 * - Giờ địa phương là Asia/Ho_Chi_Minh (UTC+7, không có giờ mùa hè) nên cộng ngày/tuần là cộng đúng 24 giờ và giờ
 *   trong ngày giữ nguyên qua mọi lần lặp.
 * - Một lần lặp = `[start, start + (endAt - startAt))`. Thời lượng cố định theo lần đầu.
 * - Lặp tối đa 2 năm kể từ lần đầu (`RECURRENCE_MAX_YEARS`), dù `until`/`count` đặt xa hơn hoặc để trống.
 * - Tuần bắt đầu từ thứ Hai. `byWeekday` dùng 0 = Chủ nhật ... 6 = thứ Bảy (chỉ cho WEEKLY); để trống là thứ của lần đầu.
 * - Hằng tháng/năm giữ đúng ngày của lần đầu; tháng không có ngày đó (31, 30, 29/2) thì lùi về ngày cuối tháng.
 * - `until` là ngày yyyy-mm-dd (giờ địa phương), tính cả ngày đó. `count` là tổng số lần lặp kể cả lần đầu và kể cả
 *   lần đã xoá (exdates vẫn chiếm số đếm, như iCalendar).
 */

/** UTC+7. Việt Nam không dùng giờ mùa hè nên độ lệch là hằng số. */
export const CALENDAR_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
export const RECURRENCE_MAX_YEARS = 2;
/** Chặn cứng số lần lặp được duyệt, phòng dữ liệu hỏng. */
const MAX_OCCURRENCES = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RecurrenceSource {
  readonly startAt: string | Date;
  readonly endAt: string | Date;
  readonly recurrence?: CalendarRecurrence | null;
  /** Thời điểm bắt đầu của các lần lặp đã xoá. */
  readonly exdates?: readonly (string | Date)[];
}

export interface Occurrence {
  readonly start: Date;
  readonly end: Date;
  /** Thứ tự (0 là lần đầu) trong chuỗi, tính cả lần đã xoá. */
  readonly index: number;
}

interface LocalDate {
  readonly year: number;
  readonly month: number; // 0-11
  readonly day: number;
}

const toDate = (value: string | Date): Date => (value instanceof Date ? value : new Date(value));

/** Các trường giờ địa phương của một thời điểm. */
function localParts(date: Date): { date: LocalDate; msOfDay: number; weekday: number } {
  const shifted = new Date(date.getTime() + CALENDAR_UTC_OFFSET_MS);
  const msOfDay =
    ((shifted.getUTCHours() * 60 + shifted.getUTCMinutes()) * 60 + shifted.getUTCSeconds()) * 1000 +
    shifted.getUTCMilliseconds();
  return {
    date: { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() },
    msOfDay,
    weekday: shifted.getUTCDay(),
  };
}

/** Thời điểm UTC của (ngày địa phương, mili giây trong ngày). */
function fromLocal(date: LocalDate, msOfDay: number): Date {
  return new Date(Date.UTC(date.year, date.month, date.day) + msOfDay - CALENDAR_UTC_OFFSET_MS);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** Cộng `months` tháng, lùi về ngày cuối tháng nếu tháng đích không có ngày `day`. */
function addMonthsClamped(base: LocalDate, months: number): LocalDate {
  const total = base.year * 12 + base.month + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  return { year, month, day: Math.min(base.day, daysInMonth(year, month)) };
}

/** yyyy-mm-dd hợp lệ thì trả ngày, không thì null. */
export function parseLocalDate(value: string): LocalDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (month < 0 || month > 11 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** yyyy-mm-dd theo giờ địa phương của một thời điểm. */
export function localDateString(date: Date): string {
  const { date: d } = localParts(date);
  return `${String(d.year).padStart(4, '0')}-${String(d.month + 1).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

/** 00:00 giờ địa phương của ngày yyyy-mm-dd, dạng thời điểm UTC. */
export function localDayStart(value: string): Date | null {
  const parsed = parseLocalDate(value);
  return parsed ? fromLocal(parsed, 0) : null;
}

function localDateKey(date: LocalDate): number {
  return date.year * 10000 + date.month * 100 + date.day;
}

/** Mốc muộn nhất (khởi đầu lần lặp cuối) mà chuỗi lặp được phép có: lần đầu + 2 năm. */
export function recurrenceHorizon(startAt: Date): Date {
  const { date, msOfDay } = localParts(startAt);
  return fromLocal(addMonthsClamped(date, RECURRENCE_MAX_YEARS * 12), msOfDay);
}

/**
 * Các lần diễn ra giao với khoảng `[from, to)` (lần có `end > from` và `start < to`), đã bỏ các lần xoá,
 * theo thứ tự thời gian. Lịch một lần trả về nhiều nhất một phần tử.
 */
export function expandRecurrence(source: RecurrenceSource, from: Date, to: Date): Occurrence[] {
  const out: Occurrence[] = [];
  const excluded = new Set((source.exdates ?? []).map((value) => toDate(value).getTime()));
  for (const occurrence of iterateOccurrences(source)) {
    if (occurrence.start.getTime() >= to.getTime()) break;
    // Lần có thời lượng 0 coi như dài 1 mili giây để vẫn giao được với khoảng chứa nó.
    if (Math.max(occurrence.end.getTime(), occurrence.start.getTime() + 1) <= from.getTime()) continue;
    if (excluded.has(occurrence.start.getTime())) continue;
    out.push(occurrence);
  }
  return out;
}

/** Mọi lần lặp của chuỗi (kể cả đã xoá), tối đa 2 năm, theo thứ tự thời gian. */
export function allOccurrences(source: RecurrenceSource): Occurrence[] {
  return [...iterateOccurrences(source)];
}

/** Có đúng một lần bắt đầu tại `start` trong chuỗi (kể cả đã xoá) không. */
export function isOccurrenceStart(source: RecurrenceSource, start: Date): boolean {
  for (const occurrence of iterateOccurrences(source)) {
    if (occurrence.start.getTime() === start.getTime()) return true;
    if (occurrence.start.getTime() > start.getTime()) return false;
  }
  return false;
}

/** Kết thúc của lần lặp cuối của chuỗi; dùng làm `series_end_at` để lọc theo khoảng bằng chỉ mục. */
export function seriesEnd(source: RecurrenceSource): Date {
  let last = toDate(source.endAt);
  for (const occurrence of iterateOccurrences(source)) last = occurrence.end;
  return last;
}

function* iterateOccurrences(source: RecurrenceSource): Generator<Occurrence> {
  const start = toDate(source.startAt);
  const end = toDate(source.endAt);
  const duration = Math.max(0, end.getTime() - start.getTime());
  const recurrence = source.recurrence;
  const make = (occurrenceStart: Date, index: number): Occurrence => ({
    start: occurrenceStart,
    end: new Date(occurrenceStart.getTime() + duration),
    index,
  });

  if (!recurrence || recurrence.frequency === 'NONE') {
    yield make(start, 0);
    return;
  }

  const interval = Math.max(1, Math.floor(Number(recurrence.interval) || 1));
  const horizon = recurrenceHorizon(start).getTime();
  const countLimit =
    recurrence.count && recurrence.count > 0 ? Math.min(Math.floor(recurrence.count), MAX_OCCURRENCES) : MAX_OCCURRENCES;
  const untilDate = recurrence.until ? parseLocalDate(recurrence.until) : null;
  const untilKey = untilDate ? localDateKey(untilDate) : null;
  const first = localParts(start);

  let index = 0;
  const accept = (candidate: Date): 'ok' | 'stop' => {
    if (candidate.getTime() > horizon) return 'stop';
    if (untilKey !== null && localDateKey(localParts(candidate).date) > untilKey) return 'stop';
    return 'ok';
  };

  switch (recurrence.frequency) {
    case 'DAILY': {
      for (let step = 0; index < countLimit; step += 1) {
        const candidate = fromLocal(addDays(first.date, step * interval), first.msOfDay);
        if (accept(candidate) === 'stop') return;
        yield make(candidate, index);
        index += 1;
      }
      return;
    }
    case 'WEEKLY': {
      const weekdays = normalizeWeekdays(recurrence.byWeekday, first.weekday);
      // Thứ Hai của tuần chứa lần đầu.
      const mondayOffset = (first.weekday + 6) % 7;
      const weekAnchor = addDays(first.date, -mondayOffset);
      for (let week = 0; index < countLimit; week += 1) {
        const weekStart = addDays(weekAnchor, week * interval * 7);
        if (fromLocal(weekStart, 0).getTime() > horizon) return;
        for (const weekday of weekdays) {
          const candidate = fromLocal(addDays(weekStart, (weekday + 6) % 7), first.msOfDay);
          if (candidate.getTime() < start.getTime()) continue;
          if (accept(candidate) === 'stop') return;
          if (index >= countLimit) return;
          yield make(candidate, index);
          index += 1;
        }
      }
      return;
    }
    case 'MONTHLY':
    case 'YEARLY': {
      const stepMonths = recurrence.frequency === 'MONTHLY' ? interval : interval * 12;
      for (let step = 0; index < countLimit; step += 1) {
        const candidate = fromLocal(addMonthsClamped(first.date, step * stepMonths), first.msOfDay);
        if (accept(candidate) === 'stop') return;
        yield make(candidate, index);
        index += 1;
      }
      return;
    }
    default:
      yield make(start, 0);
  }
}

function addDays(base: LocalDate, days: number): LocalDate {
  const shifted = new Date(Date.UTC(base.year, base.month, base.day) + days * DAY_MS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() };
}

/** Thứ trong tuần đã loại trùng, sắp từ thứ Hai đến Chủ nhật; trống thì lấy thứ của lần đầu. */
function normalizeWeekdays(value: readonly number[] | undefined, fallback: number): number[] {
  const valid = [...new Set((value ?? []).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))];
  const list = valid.length > 0 ? valid : [fallback];
  return list.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}
