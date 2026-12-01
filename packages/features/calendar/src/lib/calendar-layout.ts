import type { CalendarItem } from '@enterprise-platform/contracts-calendar';
import { addDays, dayDiff, minutesOfDay, startOfDay, startOfMonth, startOfWeek, toYmd } from './date-utils';

/**
 * Dựng lưới Lịch biểu (hàm thuần, không phụ thuộc React): dải ngày của từng chế độ xem, thanh nhiều ngày xếp theo làn,
 * nhóm "+ N lịch khác", cột giờ cho lưới tuần/ngày, và gộp mục trùng khi xem lịch nhiều người.
 */

export type CalendarViewKind = 'month' | 'week' | 'day' | 'agenda';

/** Mục hiển thị: `CalendarItem` kèm tên những người mà mục này xuất hiện trên lịch của họ. */
export interface DisplayItem extends CalendarItem {
  readonly subjects: readonly string[];
}

// ------------------------------------------------------------------ khoảng ngày của mục

function isLocalMidnight(date: Date): boolean {
  return date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0 && date.getMilliseconds() === 0;
}

/**
 * Ngày đầu và ngày cuối (theo ngày địa phương) mà mục chiếm. Giờ kết thúc đúng 0 giờ (và sau giờ bắt đầu) được hiểu là
 * mốc loại trừ nên ngày cuối là ngày hôm trước; kết thúc 23:59 hay giữa ngày thì ngày cuối là chính ngày đó.
 */
export function itemDays(item: Pick<CalendarItem, 'startAt' | 'endAt'>): { readonly first: Date; readonly last: Date } {
  const start = new Date(item.startAt);
  const end = new Date(item.endAt);
  const first = startOfDay(start);
  const lastInstant = end.getTime() > start.getTime() && isLocalMidnight(end) ? new Date(end.getTime() - 1) : end;
  const last = startOfDay(lastInstant);
  return { first, last: last.getTime() < first.getTime() ? first : last };
}

/** Mục vẽ thành thanh ngang: cả ngày hoặc trải qua nhiều ngày. Mục còn lại là mục có giờ trong một ngày. */
export function isBarItem(item: Pick<CalendarItem, 'allDay' | 'startAt' | 'endAt'>): boolean {
  if (item.allDay) return true;
  const { first, last } = itemDays(item);
  return dayDiff(first, last) > 0;
}

function compareItems(a: CalendarItem, b: CalendarItem): number {
  const bar = Number(isBarItem(b)) - Number(isBarItem(a));
  if (bar !== 0) return bar;
  return a.startAt.localeCompare(b.startAt) || a.title.localeCompare(b.title, 'vi') || a.key.localeCompare(b.key);
}

// ------------------------------------------------------------------ gộp mục trùng khi xem nhiều người

function identityOf(item: CalendarItem): string {
  if (item.refId) return `${item.source}:${item.refId}:${item.occurrenceStart ?? ''}`;
  return `${item.source}:${item.title}:${item.startAt}:${item.endAt}:${item.subjectUserId ?? ''}`;
}

/** Cùng một lịch họp xuất hiện ở lịch của nhiều người thì gộp thành một mục, ghi tên các người. */
export function mergeItems(items: readonly CalendarItem[]): DisplayItem[] {
  const merged = new Map<string, { item: CalendarItem; subjects: string[] }>();
  for (const item of items) {
    const id = identityOf(item);
    const current = merged.get(id);
    const name = item.subjectName?.trim();
    if (!current) merged.set(id, { item, subjects: name ? [name] : [] });
    else if (name && !current.subjects.includes(name)) current.subjects.push(name);
  }
  return [...merged.values()].map(({ item, subjects }) => ({ ...item, subjects })).sort(compareItems);
}

// ------------------------------------------------------------------ dải ngày

/** Các ngày của lưới tháng: bắt đầu từ thứ Hai của tuần chứa mùng 1, đủ 5 hoặc 6 tuần. */
export function monthGrid(anchor: Date): Date[] {
  const first = startOfMonth(anchor);
  const start = startOfWeek(first);
  const daysInMonth = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((dayDiff(start, first) + daysInMonth) / 7);
  return Array.from({ length: weeks * 7 }, (_, index) => addDays(start, index));
}

export function weekDays(anchor: Date): Date[] {
  const start = startOfWeek(anchor);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** Các ngày mà chế độ xem hiển thị. Danh sách (agenda) trải cả tháng của ngày đang chọn. */
export function viewDays(view: CalendarViewKind, anchor: Date): Date[] {
  if (view === 'month') return monthGrid(anchor);
  if (view === 'week') return weekDays(anchor);
  if (view === 'day') return [startOfDay(anchor)];
  const first = startOfMonth(anchor);
  const count = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
  return Array.from({ length: count }, (_, index) => addDays(first, index));
}

/** Khoảng `from`/`to` (ISO, `to` là mốc loại trừ) để hỏi API cho một chế độ xem. */
export function viewRange(view: CalendarViewKind, anchor: Date): { readonly from: string; readonly to: string } {
  const days = viewDays(view, anchor);
  return { from: days[0].toISOString(), to: addDays(days[days.length - 1], 1).toISOString() };
}

export function chunkWeeks(days: readonly Date[]): Date[][] {
  const weeks: Date[][] = [];
  for (let index = 0; index < days.length; index += 7) weeks.push(days.slice(index, index + 7));
  return weeks;
}

// ------------------------------------------------------------------ thanh ngang theo làn

export interface WeekSegment {
  readonly item: DisplayItem;
  /** Cột đầu và cuối trong tuần (0 = thứ Hai), gồm cả hai đầu. */
  readonly startCol: number;
  readonly endCol: number;
  /** Làn (hàng) từ 0. */
  readonly lane: number;
  /** Thanh bị cắt ở đầu/cuối tuần (mục bắt đầu trước tuần hoặc kết thúc sau tuần). */
  readonly clippedStart: boolean;
  readonly clippedEnd: boolean;
}

export interface WeekLayout {
  readonly segments: readonly WeekSegment[];
  /** Số mục bị ẩn mỗi ngày (làn vượt quá `maxLanes`), dùng cho "+ N lịch khác". */
  readonly hidden: readonly number[];
  /** Tổng số mục mỗi ngày (kể cả đang hiện). */
  readonly totals: readonly number[];
  readonly laneCount: number;
}

/**
 * Xếp mục của một tuần vào các làn: thanh dài và dài hơn xếp trước, mục có giờ xếp sau theo giờ bắt đầu. Làn từ `maxLanes`
 * trở đi bị ẩn và được đếm theo từng ngày.
 */
export function layoutWeek(items: readonly DisplayItem[], weekStart: Date, maxLanes = Number.POSITIVE_INFINITY): WeekLayout {
  const start = startOfDay(weekStart);
  const candidates = items
    .map((item) => {
      const { first, last } = itemDays(item);
      const startCol = Math.max(0, dayDiff(start, first));
      const endCol = Math.min(6, dayDiff(start, last));
      return { item, startCol, endCol, clippedStart: dayDiff(start, first) < 0, clippedEnd: dayDiff(start, last) > 6 };
    })
    .filter((entry) => entry.endCol >= 0 && entry.startCol <= 6 && entry.endCol >= entry.startCol)
    .sort(
      (a, b) =>
        a.startCol - b.startCol ||
        Number(isBarItem(b.item)) - Number(isBarItem(a.item)) ||
        b.endCol - b.startCol - (a.endCol - a.startCol) ||
        compareItems(a.item, b.item),
    );

  const lanes: boolean[][] = [];
  const segments: WeekSegment[] = [];
  const hidden = Array<number>(7).fill(0);
  const totals = Array<number>(7).fill(0);
  for (const entry of candidates) {
    let lane = 0;
    while (lanes[lane]?.slice(entry.startCol, entry.endCol + 1).some(Boolean)) lane += 1;
    lanes[lane] ??= Array<boolean>(7).fill(false);
    for (let col = entry.startCol; col <= entry.endCol; col += 1) {
      lanes[lane][col] = true;
      totals[col] += 1;
    }
    if (lane < maxLanes) segments.push({ ...entry, lane });
    else for (let col = entry.startCol; col <= entry.endCol; col += 1) hidden[col] += 1;
  }
  return { segments, hidden, totals, laneCount: Math.min(lanes.length, maxLanes) };
}

// ------------------------------------------------------------------ nhóm theo ngày

/** Mục của từng ngày (mục nhiều ngày có mặt ở mọi ngày nó trải qua). Khoá là `yyyy-mm-dd`. */
export function groupByDay(items: readonly DisplayItem[], days: readonly Date[]): Map<string, DisplayItem[]> {
  const map = new Map<string, DisplayItem[]>(days.map((day) => [toYmd(day), []]));
  for (const item of items) {
    const { first, last } = itemDays(item);
    for (let day = first; day.getTime() <= last.getTime(); day = addDays(day, 1)) map.get(toYmd(day))?.push(item);
  }
  for (const list of map.values()) list.sort(compareItems);
  return map;
}

// ------------------------------------------------------------------ lưới giờ (tuần, ngày)

export interface TimedBox {
  readonly item: DisplayItem;
  /** Phút từ 0 giờ, đã kẹp trong khung giờ hiển thị. */
  readonly startMin: number;
  readonly endMin: number;
  readonly col: number;
  readonly cols: number;
}

/** Mục có giờ nằm trong một ngày: bắt đầu trong ngày, không phải thanh nhiều ngày. */
export function timedItemsOfDay(items: readonly DisplayItem[], day: Date): DisplayItem[] {
  const key = toYmd(day);
  return items.filter((item) => !isBarItem(item) && toYmd(itemDays(item).first) === key);
}

const MIN_BOX_MINUTES = 30;

/**
 * Xếp các mục có giờ của một ngày thành cột chia sẻ: mục chồng giờ nhau đứng cạnh nhau, mỗi nhóm chồng chia đều bề ngang.
 * `rangeStart`/`rangeEnd` là khung giờ hiển thị (phút); mục nằm ngoài khung bị kẹp vào mép để vẫn thấy được.
 */
export function layoutTimedColumns(items: readonly DisplayItem[], rangeStart: number, rangeEnd: number): TimedBox[] {
  const entries = items
    .map((item) => {
      const start = new Date(item.startAt);
      const end = new Date(item.endAt);
      const rawStart = minutesOfDay(start);
      const rawEnd = startOfDay(end).getTime() > startOfDay(start).getTime() ? 24 * 60 : minutesOfDay(end);
      const startMin = Math.min(Math.max(rawStart, rangeStart), rangeEnd - MIN_BOX_MINUTES);
      const endMin = Math.min(Math.max(rawEnd, startMin + MIN_BOX_MINUTES), rangeEnd);
      return { item, startMin, endMin };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.item.key.localeCompare(b.item.key));

  const boxes: TimedBox[] = [];
  let cluster: { item: DisplayItem; startMin: number; endMin: number; col: number }[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -1;
  const flush = () => {
    for (const entry of cluster) boxes.push({ ...entry, cols: colEnds.length });
    cluster = [];
    colEnds = [];
    clusterEnd = -1;
  };
  for (const entry of entries) {
    if (cluster.length > 0 && entry.startMin >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= entry.startMin);
    if (col < 0) col = colEnds.length;
    colEnds[col] = entry.endMin;
    clusterEnd = Math.max(clusterEnd, entry.endMin);
    cluster.push({ ...entry, col });
  }
  flush();
  return boxes;
}
