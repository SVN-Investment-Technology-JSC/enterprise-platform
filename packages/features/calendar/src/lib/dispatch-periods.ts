import type { CalendarDispatch } from '@enterprise-platform/contracts-calendar';
import { addDays, parseYmd, startOfDay, toIso, toYmd } from './date-utils';

/** Một khoảng thời gian trong form điều xe: ngày và giờ đi, ngày và giờ về. */
export interface Period {
  readonly startDate: string;
  readonly startTime: string;
  readonly endDate: string;
  readonly endTime: string;
}

export interface PeriodIso {
  readonly startAt: string;
  readonly endAt: string;
}

/** Khoảng đổi ra ISO; null khi thiếu hoặc giờ về không sau giờ đi. */
export function periodIso(period: Period): PeriodIso | null {
  const startAt = toIso(period.startDate, period.startTime);
  const endAt = toIso(period.endDate, period.endTime);
  if (!startAt || !endAt) return null;
  return new Date(endAt).getTime() > new Date(startAt).getTime() ? { startAt, endAt } : null;
}

/** Lịch (đã có) giao với khoảng [startAt, endAt). */
export function overlaps(item: Pick<CalendarDispatch, 'startAt' | 'endAt'>, range: PeriodIso): boolean {
  return new Date(item.startAt).getTime() < new Date(range.endAt).getTime() && new Date(item.endAt).getTime() > new Date(range.startAt).getTime();
}

/** Khoảng kế tiếp khi bấm "Thêm khoảng thời gian": ngày liền sau khoảng cuối, giữ nguyên giờ đi và giờ về. */
export function nextPeriod(last: Period): Period {
  const base = parseYmd(last.endDate) ?? new Date();
  const day = toYmd(addDays(startOfDay(base), 1));
  const span = (() => {
    const start = parseYmd(last.startDate);
    const end = parseYmd(last.endDate);
    return start && end ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 86_400_000)) : 0;
  })();
  const endDay = toYmd(addDays(startOfDay(parseYmd(day) ?? base), span));
  return { startDate: day, startTime: last.startTime, endDate: endDay, endTime: last.endTime };
}

/** Hai khoảng bất kỳ trong danh sách chồng nhau (giờ liền kề không tính). Trả cặp chỉ số đầu tiên, hoặc null. */
export function overlappingPair(periods: readonly Period[]): [number, number] | null {
  const ranges = periods.map(periodIso);
  for (let i = 0; i < ranges.length; i += 1) {
    for (let j = i + 1; j < ranges.length; j += 1) {
      const a = ranges[i];
      const b = ranges[j];
      if (a && b && overlaps(a, b)) return [i, j];
    }
  }
  return null;
}

/**
 * Chia một khoảng nhiều ngày thành các khoảng nhỏ BỎ các ngày xe/tài xế đang bận: ví dụ 01-05/12 mà bận ngày 03 thì ra 01-02
 * và 04-05. Mỗi khoảng nhỏ giữ giờ đi của khoảng gốc ở ngày đầu và giờ về của khoảng gốc ở ngày cuối. Ngày bận là ngày có lịch
 * khác chạm vào bất kỳ lúc nào. Khoảng nhỏ có giờ về không sau giờ đi (khi chỉ còn một ngày) bị bỏ. Không còn ngày rảnh thì
 * trả mảng rỗng.
 */
export function splitAroundBusy(period: Period, busy: readonly Pick<CalendarDispatch, 'startAt' | 'endAt'>[]): Period[] {
  const first = parseYmd(period.startDate);
  const last = parseYmd(period.endDate);
  if (!first || !last || last.getTime() < first.getTime()) return [];
  const days: Date[] = [];
  for (let day = startOfDay(first); day.getTime() <= last.getTime(); day = addDays(day, 1)) days.push(day);
  const isBusy = (day: Date) => {
    const whole = { startAt: day.toISOString(), endAt: addDays(day, 1).toISOString() };
    return busy.some((item) => overlaps(item, whole));
  };
  const pieces: Period[] = [];
  let run: Date[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const piece: Period = { startDate: toYmd(run[0] as Date), startTime: period.startTime, endDate: toYmd(run[run.length - 1] as Date), endTime: period.endTime };
    if (periodIso(piece)) pieces.push(piece);
    run = [];
  };
  for (const day of days) {
    if (isBusy(day)) flush();
    else run.push(day);
  }
  flush();
  return pieces;
}
