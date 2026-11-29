import type { MaintenanceOccurrence, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import { isOverdueOccurrence } from './occurrence-rules';
import { addCycle, anchorDayOf, normalizeDayISO, type FrequencyInfo } from './schedule-rules';

/**
 * Dữ liệu cho màn Lịch: mỗi việc là một "mục" gắn với một ngày. Hai nguồn:
 *  - phiếu đã có (quá hạn, đang mở, đã hoàn thành) theo ngày đến hạn;
 *  - việc SẮP tới: phiếu định kỳ chỉ được sinh khi lịch đến hạn nên các kỳ tương lai không có phiếu, được suy ra từ
 *    hạn kế tiếp (`nextDueAt`) của lịch đang chạy cộng dần theo chu kỳ.
 */

export type CalendarTone = 'overdue' | 'open' | 'upcoming' | 'done';

export interface CalendarEntry {
  readonly id: string;
  /** Ngày theo giờ máy, `YYYY-MM-DD`. */
  readonly date: string;
  readonly tone: CalendarTone;
  /** Thiết bị (tên, nếu chưa có thì mã). */
  readonly title: string;
  readonly assetCode: string;
  /** Tần suất ("Tháng") hoặc "Sự cố". */
  readonly sub?: string;
  readonly assignee?: string;
  readonly kind: 'preventive' | 'incident' | 'schedule';
  readonly occurrenceId?: string;
  readonly scheduleId?: string;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Ngày theo giờ máy dạng `YYYY-MM-DD`. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDayKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** Các ngày hiển thị của lưới tháng: bắt đầu từ thứ Hai của tuần chứa ngày 1, đủ tuần chứa ngày cuối tháng. */
export function monthGrid(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const total = Math.ceil((lead + last.getDate()) / 7) * 7;
  return Array.from({ length: total }, (_, index) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + index));
}

/** Bảy ngày của tuần chứa `date`, bắt đầu từ thứ Hai. */
export function weekDays(date: Date): Date[] {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - ((date.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index));
}

export interface CalendarInput {
  readonly schedules: readonly MaintenanceSchedule[];
  readonly occurrences: readonly MaintenanceOccurrence[];
  readonly assetNames?: ReadonlyMap<string, string>;
  readonly frequency: (code: string) => FrequencyInfo;
  /** Khoảng ngày cần dựng (gồm cả hai đầu), `YYYY-MM-DD`. */
  readonly from: string;
  readonly to: string;
  readonly now?: Date;
}

const MAX_PROJECTION = 400;

/** Các mục của lịch trong khoảng `from`–`to`, theo thứ tự ngày rồi mức khẩn cấp. */
export function buildCalendarEntries(input: CalendarInput): CalendarEntry[] {
  const now = input.now ?? new Date();
  const names = input.assetNames ?? new Map<string, string>();
  const nameOf = (item: { assetCode: string; assetName?: string }) => item.assetName ?? names.get(item.assetCode) ?? item.assetCode;
  const scheduleById = new Map(input.schedules.map((schedule) => [schedule.id, schedule]));
  const entries: CalendarEntry[] = [];

  for (const item of input.occurrences) {
    const due = new Date(item.dueAt);
    if (Number.isNaN(due.getTime())) continue;
    const date = dayKey(due);
    if (date < input.from || date > input.to) continue;
    const schedule = item.scheduleId ? scheduleById.get(item.scheduleId) : undefined;
    entries.push({
      id: `o:${item.id}`,
      date,
      tone: item.status === 'completed' ? 'done' : isOverdueOccurrence(item, now) ? 'overdue' : 'open',
      title: nameOf(item),
      assetCode: item.assetCode,
      sub: item.kind === 'incident' ? 'Sự cố' : schedule ? input.frequency(schedule.frequency).label : undefined,
      assignee: item.assigneeName,
      kind: item.kind,
      occurrenceId: item.id,
      scheduleId: item.scheduleId,
    });
  }

  const today = dayKey(now);
  for (const schedule of input.schedules) {
    if (schedule.status !== 'active' || !schedule.nextDueAt) continue;
    const info = input.frequency(schedule.frequency);
    if (!info.unit || !info.count) continue;
    let due = new Date(schedule.nextDueAt);
    if (Number.isNaN(due.getTime())) continue;
    // Ngày neo của tháng/quý/năm là ngày trong tháng của ngày bắt đầu lịch (không phải ngày của hạn hiện tại, có thể đã bị
    // lùi về cuối tháng ngắn). Thiếu ngày bắt đầu thì `addCycle` lấy ngày (giờ Việt Nam) của hạn đang cộng.
    const anchor = anchorDayOf(normalizeDayISO(schedule.startDate, due));
    for (let step = 0; step < MAX_PROJECTION; step += 1) {
      const date = dayKey(due);
      if (date > input.to) break;
      // Hạn đã qua mà chưa sinh phiếu (lịch vừa bật lại): module sẽ sinh phiếu ở lượt chạy kế tiếp, không vẽ ở quá khứ.
      if (date >= input.from && date >= today) {
        entries.push({
          id: `s:${schedule.id}:${date}`,
          date,
          tone: 'upcoming',
          title: nameOf(schedule),
          assetCode: schedule.assetCode,
          sub: info.label,
          assignee: schedule.assigneeName,
          kind: 'schedule',
          scheduleId: schedule.id,
        });
      }
      due = addCycle(due, info.unit, info.count, anchor);
    }
  }

  const rank: Record<CalendarTone, number> = { overdue: 0, open: 1, upcoming: 2, done: 3 };
  return entries.sort((left, right) => left.date.localeCompare(right.date) || rank[left.tone] - rank[right.tone] || left.title.localeCompare(right.title, 'vi'));
}

/** Gom mục theo ngày. */
export function groupByDay(entries: readonly CalendarEntry[]): Map<string, CalendarEntry[]> {
  const map = new Map<string, CalendarEntry[]>();
  for (const entry of entries) map.set(entry.date, [...(map.get(entry.date) ?? []), entry]);
  return map;
}

/** Mức khẩn cấp cao nhất trong một ngày, để tô màu ô gọn. */
export function worstTone(entries: readonly CalendarEntry[]): CalendarTone | undefined {
  for (const tone of ['overdue', 'open', 'upcoming', 'done'] as const) if (entries.some((entry) => entry.tone === tone)) return tone;
  return undefined;
}
