import type { CalendarEvent, CalendarRecurrence, CalendarResponse, CalendarAttendeeRole } from '@enterprise-platform/contracts-calendar';
import { dayDiff, formatDateOf, formatVnDate, hhmmOfIso, startOfDay } from './date-utils';
import { WEEKDAY_CHOICES, FREQUENCY_UNIT } from './reminder-options';

/** Hàm thuần cho ngăn chi tiết lịch: khoảng thời gian của một lần lặp, tóm tắt lịch lặp, nhãn phản hồi. */

export const RESPONSE_LABEL: Readonly<Record<CalendarResponse, string>> = {
  PENDING: 'Chưa phản hồi',
  ACCEPTED: 'Tham gia',
  TENTATIVE: 'Có thể',
  DECLINED: 'Từ chối',
};

export const ROLE_LABEL: Readonly<Record<CalendarAttendeeRole, string>> = { HOST: 'Chủ trì', SUPPORT: 'Hỗ trợ', ATTENDEE: 'Tham gia' };

/** Khoảng thời gian của lần lặp `occurrenceStart` (cùng độ dài với lần đầu); không có thì là lần đầu. */
export function occurrenceRange(event: Pick<CalendarEvent, 'startAt' | 'endAt'>, occurrenceStart?: string | null): { readonly startAt: string; readonly endAt: string } {
  if (!occurrenceStart || Number.isNaN(new Date(occurrenceStart).getTime())) return { startAt: event.startAt, endAt: event.endAt };
  const duration = new Date(event.endAt).getTime() - new Date(event.startAt).getTime();
  return { startAt: new Date(occurrenceStart).toISOString(), endAt: new Date(new Date(occurrenceStart).getTime() + duration).toISOString() };
}

/** "09:00 - 10:00, 01/12/2026" hoặc "Cả ngày, 01/12/2026 - 03/12/2026". */
export function rangeText(range: { readonly startAt: string; readonly endAt: string }, allDay: boolean): string {
  const first = startOfDay(new Date(range.startAt));
  const lastRaw = new Date(range.endAt);
  const last = startOfDay(lastRaw.getHours() === 0 && lastRaw.getMinutes() === 0 && lastRaw > new Date(range.startAt) ? new Date(lastRaw.getTime() - 1) : lastRaw);
  const sameDay = dayDiff(first, last) <= 0;
  if (allDay) return sameDay ? `Cả ngày, ${formatDateOf(first)}` : `Cả ngày, ${formatDateOf(first)} - ${formatDateOf(last)}`;
  return sameDay
    ? `${hhmmOfIso(range.startAt)} - ${hhmmOfIso(range.endAt)}, ${formatDateOf(first)}`
    : `${hhmmOfIso(range.startAt)} ${formatDateOf(first)} - ${hhmmOfIso(range.endAt)} ${formatDateOf(last)}`;
}

export function recurrenceSummary(recurrence: CalendarRecurrence): string {
  if (recurrence.frequency === 'NONE') return 'Không lặp';
  const unit = FREQUENCY_UNIT[recurrence.frequency] ?? '';
  const every = recurrence.interval > 1 ? `Lặp mỗi ${recurrence.interval} ${unit}` : `Lặp hằng ${unit}`;
  const days =
    recurrence.frequency === 'WEEKLY' && recurrence.byWeekday?.length
      ? ` vào ${WEEKDAY_CHOICES.filter((day) => recurrence.byWeekday?.includes(day.value))
          .map((day) => day.label)
          .join(', ')}`
      : '';
  const end = recurrence.until ? `, đến ${formatVnDate(recurrence.until.slice(0, 10))}` : recurrence.count ? `, ${recurrence.count} lần` : ', tối đa 2 năm';
  return `${every}${days}${end}`;
}

export function isRecurring(event: Pick<CalendarEvent, 'recurrence'>): boolean {
  return event.recurrence.frequency !== 'NONE';
}
