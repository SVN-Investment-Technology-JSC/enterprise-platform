/**
 * Hàm thuần dựng cách hiển thị đơn làm thêm giờ (OT): thời lượng bằng GIỜ (không phải phút), từng khoảng của đơn nhiều
 * khoảng, và "Ngày hôm sau" của khoảng qua đêm. Dùng chung cho Duyệt đơn và Đơn của tôi.
 */
import type { HrmOtGroupRange } from '@enterprise-platform/contracts-hrm';
import {
  formatDateTimeVn,
  formatDateVn,
  formatHours,
} from './request-time-format';
import { weekdayVn } from './hrm-timesheet-format';

export type OtNextDayRest = 'NONE' | 'HALF' | 'FULL';

/** Số giờ kèm đơn vị, một đến hai chữ số thập phân, dấu phẩy: 2520 -> "42 giờ", 90 -> "1,5 giờ", 45 -> "0,75 giờ". */
export function formatOtHours(minutes: number | null | undefined): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0)
    return '—';
  return `${formatHours(minutes)} giờ`;
}

/** Nhãn "Ngày hôm sau" theo giá trị `nextDayRest`. */
export const OT_NEXT_DAY_REST_LABELS: Record<OtNextDayRest, string> = {
  NONE: 'Làm việc bình thường',
  HALF: 'Nghỉ nửa ngày',
  FULL: 'Nghỉ cả ngày',
};

/** Đơn cũ chưa trả `nextDayRest`: hệ thống coi như đi làm (NONE). */
export const OT_NEXT_DAY_REST_UNKNOWN = 'Chưa khai báo (mặc định: làm việc bình thường)';

export function otNextDayRestLabel(
  value: unknown,
  crossesMidnight: boolean,
): string {
  // Giá trị đã lưu luôn hiện (form cho chọn cả khi khoảng không qua đêm); chưa có giá trị và không qua đêm thì "—".
  if (value === 'NONE' || value === 'HALF' || value === 'FULL')
    return OT_NEXT_DAY_REST_LABELS[value];
  return crossesMidnight ? OT_NEXT_DAY_REST_UNKNOWN : '—';
}

/** Một khoảng làm thêm để hiển thị. */
export interface OtRangeView {
  id: string;
  /** "T5 26/11" (thứ và ngày/tháng của ngày bắt đầu). */
  dateLabel: string;
  /** "26/11/2026". */
  fullDate: string;
  /** "17:00". */
  fromTime: string;
  /** "03:00". */
  toTime: string;
  /** Số ngày từ ngày bắt đầu đến ngày kết thúc (0 hoặc 1). */
  endDayOffset: number;
  /** Kết thúc từ 00:00 ngày kế tiếp trở đi (kể cả đúng 00:00); chỉ khoảng này mới có "Ngày hôm sau". */
  crossesMidnight: boolean;
  minutes: number;
  hoursLabel: string;
  /** Giá trị API; undefined khi API cũ chưa trả. */
  nextDayRest?: OtNextDayRest;
  /** Nhãn "Ngày hôm sau": "—" nếu không qua đêm. */
  nextDayRestLabel: string;
  /** "26/11/2026 17:00 -> 27/11/2026 03:00" (hoặc "26/11/2026 (17:00 - 03:00)" với đơn cũ chưa có mốc đầy đủ). */
  periodText: string;
  /** "17:00 - 03:00 (hôm sau)". */
  timeSpanText: string;
}

export interface OtRequestView {
  ranges: OtRangeView[];
  count: number;
  /** Từ 2 khoảng trở lên. */
  multi: boolean;
  totalMinutes: number;
  totalLabel: string;
  /** Có ít nhất một khoảng qua đêm. */
  anyCrossesMidnight: boolean;
}

type OtLike = {
  id?: unknown;
  groupRanges?: unknown;
  workDate?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  fromAt?: unknown;
  toAt?: unknown;
  plannedMinutes?: unknown;
  nextDayRest?: unknown;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const hhmm = (v: unknown): string => str(v).slice(0, 5);
const restOf = (v: unknown): OtNextDayRest | undefined =>
  v === 'NONE' || v === 'HALF' || v === 'FULL' ? v : undefined;

function dayNumber(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m
    ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000
    : NaN;
}

/** dd/MM/yyyy -> YYYY-MM-DD. */
const isoOfVn = (vn: string): string => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(vn);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

function rangeView(r: OtLike, fallbackId: string): OtRangeView {
  const from = formatDateTimeVn(str(r.fromAt)); // "dd/MM/yyyy HH:mm" theo giờ Việt Nam
  const to = formatDateTimeVn(str(r.toAt));
  let startDate: string;
  let fromTime: string;
  let toTime: string;
  let endDayOffset: number;
  if (from && to) {
    startDate = isoOfVn(from.slice(0, 10));
    fromTime = from.slice(11);
    toTime = to.slice(11);
    const diff = dayNumber(isoOfVn(to.slice(0, 10))) - dayNumber(startDate);
    endDayOffset = Number.isFinite(diff) && diff > 0 ? Math.round(diff) : 0;
  } else {
    // Đơn cũ chỉ có ngày làm và giờ: kết thúc không sau giờ bắt đầu nghĩa là qua đêm.
    startDate = str(r.workDate).slice(0, 10);
    fromTime = hhmm(r.startTime);
    toTime = hhmm(r.endTime);
    endDayOffset = fromTime && toTime && toTime <= fromTime ? 1 : 0;
  }
  const crossesMidnight = endDayOffset >= 1;
  const minutes = Number(r.plannedMinutes) || 0;
  const nextDayRest = restOf(r.nextDayRest);
  const fullDate = formatDateVn(startDate);
  const weekday = weekdayVn(startDate);
  const timeSpanText = `${fromTime} - ${toTime}${crossesMidnight ? ' (hôm sau)' : ''}`;
  return {
    id: str(r.id) || fallbackId,
    dateLabel: [weekday, fullDate.slice(0, 5)].filter(Boolean).join(' '),
    fullDate,
    fromTime,
    toTime,
    endDayOffset,
    crossesMidnight,
    minutes,
    hoursLabel: formatOtHours(minutes),
    ...(nextDayRest ? { nextDayRest } : {}),
    nextDayRestLabel: otNextDayRestLabel(nextDayRest, crossesMidnight),
    periodText:
      from && to ? `${from} -> ${to}` : `${fullDate} (${fromTime} - ${toTime})`,
    timeSpanText,
  };
}

/** Các khoảng của đơn làm thêm: đơn nhiều khoảng lấy từ `groupRanges` (khoảng chính), đơn một khoảng là chính dòng đơn. */
export function otRequestView(raw: object): OtRequestView {
  const r = raw as OtLike;
  const value = r.groupRanges;
  const groups = Array.isArray(value)
    ? (value as readonly (HrmOtGroupRange | OtLike)[])
    : [];
  const sources: OtLike[] = groups.length >= 2 ? [...groups] : [r];
  const ranges = sources.map((g, i) => rangeView(g, `${str(r.id)}:${i}`));
  const totalMinutes = ranges.reduce((n, g) => n + g.minutes, 0);
  return {
    ranges,
    count: ranges.length,
    multi: ranges.length >= 2,
    totalMinutes,
    totalLabel: formatOtHours(totalMinutes),
    anyCrossesMidnight: ranges.some((g) => g.crossesMidnight),
  };
}

/**
 * Chữ gọn cho cột "Thời gian" của danh sách:
 *  - đơn một khoảng: "26/11/2026 17:00 -> 27/11/2026 03:00 · 10 giờ" (thêm dòng "Ngày hôm sau: ..." khi qua đêm);
 *  - đơn nhiều khoảng: dòng đầu là khoảng đầu, dòng hai "+4 khoảng · 42 giờ".
 * `title` liệt kê đủ các khoảng (dùng làm tooltip).
 */
export function otPeriodCompact(raw: object): {
  lines: string[];
  title: string;
} {
  const view = otRequestView(raw);
  const first = view.ranges[0];
  if (!first) return { lines: [], title: '' };
  if (!view.multi) {
    const lines = [`${first.periodText} · ${first.hoursLabel}`];
    if (first.nextDayRestLabel !== '—')
      lines.push(`Ngày hôm sau: ${first.nextDayRestLabel}`);
    return { lines, title: lines.join('\n') };
  }
  const title = [
    ...view.ranges.map(
      (g) =>
        `${g.dateLabel}: ${g.timeSpanText} · ${g.hoursLabel}${g.nextDayRestLabel !== '—' ? ` · Ngày hôm sau: ${g.nextDayRestLabel}` : ''}`,
    ),
    `Tổng: ${view.totalLabel}`,
  ].join('\n');
  return {
    lines: [first.periodText, `+${view.count - 1} khoảng · ${view.totalLabel}`],
    title,
  };
}
