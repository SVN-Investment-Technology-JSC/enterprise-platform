import type {
  CalendarAttendeeRole,
  CalendarMode,
  CalendarRecurrence,
  CalendarRecurrenceFrequency,
  CalendarResponse,
  SaveCalendarEventRequest,
} from '@enterprise-platform/contracts-calendar';
import { BadRequestException } from '@nestjs/common';
import { allOccurrences, CALENDAR_UTC_OFFSET_MS, localDateString, localDayStart, parseLocalDate } from './calendar-recurrence.js';

/**
 * Kiểm tra và chuẩn hoá dữ liệu người dùng gửi lên. Lỗi là `BadRequestException` với thông báo tiếng Việt.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const MAX_TITLE_LENGTH = 200;
export const MAX_ATTENDEES = 500;
export const MAX_REMINDERS = 5;
/** Nhắc trước tối đa 4 tuần. */
export const MAX_REMINDER_MINUTES = 4 * 7 * 24 * 60;
export const MAX_EVENT_DAYS = 366;
export const MAX_QUERY_DAYS = 400;
export const MAX_RECURRENCE_INTERVAL = 99;
export const MAX_RECURRENCE_COUNT = 1000;

export function fail(message: string, code = 'VALIDATION'): never {
  throw new BadRequestException({ statusCode: 400, code, message });
}

export function uuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) fail(`${label} không hợp lệ.`);
  return (value as string).toLowerCase();
}

export function uuidList(value: unknown, label: string, max = MAX_ATTENDEES): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(`${label} không hợp lệ.`);
  const ids = [...new Set((value as unknown[]).map((item) => uuid(item, label)))];
  if (ids.length > max) fail(`${label} tối đa ${max} mục.`);
  return ids;
}

export function text(value: unknown, label: string, options: { max: number; required?: boolean }): string | null {
  if (value === undefined || value === null || value === '') {
    if (options.required) fail(`Nhập ${label}.`);
    return null;
  }
  if (typeof value !== 'string') fail(`${label} không hợp lệ.`);
  const cleaned = (value as string).replace(/\r\n?/g, '\n').trim();
  if (!cleaned) {
    if (options.required) fail(`Nhập ${label}.`);
    return null;
  }
  if (cleaned.length > options.max) fail(`${label} tối đa ${options.max} ký tự.`);
  return cleaned;
}

export function color(value: unknown, fallback?: string): string {
  if ((value === undefined || value === null || value === '') && fallback) return fallback;
  if (typeof value !== 'string' || !HEX_COLOR.test(value)) fail('Màu phải có dạng #rrggbb.');
  return (value as string).toLowerCase();
}

export function bool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') fail('Giá trị bật/tắt không hợp lệ.');
  return value as boolean;
}

export function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(`${label} phải là số nguyên từ ${min} đến ${max}.`);
  }
  return value as number;
}

export function optionalInteger(value: unknown, label: string, min: number, max: number): number | null {
  if (value === undefined || value === null) return null;
  return integer(value, label, min, max);
}

/**
 * Thời điểm gửi lên: ISO 8601 có giờ (ví dụ `2026-12-01T02:00:00Z`, có múi giờ) hoặc ngày `yyyy-mm-dd`
 * (hiểu là 00:00 giờ địa phương).
 */
export function instant(value: unknown, label: string): Date {
  if (typeof value !== 'string') fail(`${label} không hợp lệ.`);
  const raw = (value as string).trim();
  const dayOnly = parseLocalDate(raw);
  if (dayOnly) return localDayStart(raw) as Date;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) fail(`${label} không hợp lệ.`);
  // Không có múi giờ thì hiểu là giờ địa phương, không phải giờ máy chủ.
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const parsed = new Date(hasZone ? raw : `${raw}${raw.length === 16 ? ':00' : ''}Z`);
  if (Number.isNaN(parsed.getTime())) fail(`${label} không hợp lệ.`);
  return hasZone ? parsed : new Date(parsed.getTime() - CALENDAR_UTC_OFFSET_MS);
}

export function range(from: unknown, to: unknown, maxDays = MAX_QUERY_DAYS): { from: Date; to: Date } {
  if (from === undefined || to === undefined || from === '' || to === '') fail('Nhập khoảng thời gian cần xem (from, to).');
  const start = instant(from, 'Thời điểm bắt đầu khoảng xem');
  const end = instant(to, 'Thời điểm kết thúc khoảng xem');
  if (end.getTime() <= start.getTime()) fail('Khoảng thời gian xem không hợp lệ.');
  if (end.getTime() - start.getTime() > maxDays * 24 * 60 * 60 * 1000) fail(`Chỉ xem được tối đa ${maxDays} ngày một lần.`);
  return { from: start, to: end };
}

/** Chuỗi phân tách bằng dấu phẩy trong query -> mảng; mảng giữ nguyên. */
export function csv(value: unknown): string[] {
  if (value === undefined || value === null || value === '') return [];
  const items = Array.isArray(value) ? value : String(value).split(',');
  return items.map((item) => String(item).trim()).filter(Boolean);
}

export function recurrence(value: unknown, start: Date): CalendarRecurrence {
  if (value === undefined || value === null) return { frequency: 'NONE', interval: 1 };
  if (typeof value !== 'object') fail('Lịch lặp không hợp lệ.');
  const raw = value as Record<string, unknown>;
  const frequency = raw['frequency'];
  if (!['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(String(frequency))) fail('Kiểu lặp không hợp lệ.');
  if (frequency === 'NONE') return { frequency: 'NONE', interval: 1 };
  const interval = raw['interval'] === undefined || raw['interval'] === null ? 1 : integer(raw['interval'], 'Khoảng cách lặp', 1, MAX_RECURRENCE_INTERVAL);
  const result: { -readonly [K in keyof CalendarRecurrence]: CalendarRecurrence[K] } = {
    frequency: frequency as CalendarRecurrenceFrequency,
    interval,
  };
  if (frequency === 'WEEKLY' && Array.isArray(raw['byWeekday']) && raw['byWeekday'].length > 0) {
    const days = (raw['byWeekday'] as unknown[]).map((day) => integer(day, 'Thứ trong tuần', 0, 6));
    result.byWeekday = [...new Set(days)].sort((a, b) => a - b);
  }
  const until = raw['until'];
  if (until !== undefined && until !== null && until !== '') {
    if (typeof until !== 'string' || !parseLocalDate(until)) fail('Ngày kết thúc lặp phải có dạng yyyy-mm-dd.');
    if ((until as string) < localDateString(start)) fail('Ngày kết thúc lặp phải từ ngày bắt đầu trở đi.');
    result.until = until as string;
  }
  const count = raw['count'];
  if (count !== undefined && count !== null) result.count = integer(count, 'Số lần lặp', 1, MAX_RECURRENCE_COUNT);
  return result;
}

export function reminders(value: unknown): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) fail('Nhắc trước không hợp lệ.');
  const minutes = [
    ...new Set((value as unknown[]).map((item) => integer(item, 'Số phút nhắc trước', 0, MAX_REMINDER_MINUTES))),
  ].sort((a, b) => b - a);
  if (minutes.length > MAX_REMINDERS) fail(`Chỉ đặt tối đa ${MAX_REMINDERS} mốc nhắc.`);
  return minutes;
}

export function timeOfDay(value: unknown, label: string): string {
  if (typeof value !== 'string' || !TIME.test(value)) fail(`${label} phải có dạng HH:mm.`);
  return value as string;
}

export function url(value: unknown, label: string): string | null {
  const cleaned = text(value, label, { max: 500 });
  if (!cleaned) return null;
  if (!/^https?:\/\/[^\s]+$/i.test(cleaned)) fail(`${label} phải bắt đầu bằng http:// hoặc https://.`);
  return cleaned;
}

export interface ValidatedEvent {
  readonly title: string;
  readonly typeId: string | null;
  readonly allDay: boolean;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly mode: CalendarMode;
  readonly onlineUrl: string | null;
  readonly location: string | null;
  readonly description: string | null;
  readonly isPrivate: boolean;
  readonly isAnonymous: boolean;
  readonly roomId: string | null;
  readonly toolIds: string[];
  readonly expectedAttendees: number | null;
  readonly hostUserIds: string[];
  readonly supportUserIds: string[];
  readonly attendeeUserIds: string[];
  readonly recurrence: CalendarRecurrence;
  /** undefined: dùng nhắc mặc định trong cấu hình. */
  readonly reminderMinutes: number[] | undefined;
  readonly notify: boolean;
}

/** Lịch lặp theo tuần mà ngày bắt đầu không trùng thứ được chọn: dời lần đầu tới thứ gần nhất kể từ ngày bắt đầu. */
export function alignFirstOccurrence(startAt: Date, endAt: Date, rule: CalendarRecurrence): { startAt: Date; endAt: Date } {
  if (rule.frequency !== 'WEEKLY' || !rule.byWeekday || rule.byWeekday.length === 0) return { startAt, endAt };
  const first = allOccurrences({ startAt, endAt, recurrence: rule })[0];
  if (!first || first.start.getTime() === startAt.getTime()) return { startAt, endAt };
  return { startAt: first.start, endAt: first.end };
}

export function parseEventRequest(body: SaveCalendarEventRequest | undefined | null): ValidatedEvent {
  if (!body || typeof body !== 'object') fail('Dữ liệu lịch không hợp lệ.');
  const request = body as unknown as Record<string, unknown>;
  const title = text(request['title'], 'Tiêu đề', { max: MAX_TITLE_LENGTH, required: true }) as string;
  const allDay = bool(request['allDay'], false);
  const requestedStart = instant(request['startAt'], 'Thời điểm bắt đầu');
  const requestedEnd = instant(request['endAt'], 'Thời điểm kết thúc');
  if (allDay ? requestedEnd.getTime() < requestedStart.getTime() : requestedEnd.getTime() <= requestedStart.getTime()) {
    fail('Giờ kết thúc phải sau giờ bắt đầu.');
  }
  if (requestedEnd.getTime() - requestedStart.getTime() > MAX_EVENT_DAYS * 24 * 60 * 60 * 1000) {
    fail(`Một lần diễn ra tối đa ${MAX_EVENT_DAYS} ngày.`);
  }
  const rule = recurrence(request['recurrence'], requestedStart);
  const { startAt, endAt } = alignFirstOccurrence(requestedStart, requestedEnd, rule);
  const mode = request['mode'] ?? 'OFFLINE';
  if (mode !== 'OFFLINE' && mode !== 'ONLINE') fail('Hình thức không hợp lệ.');
  const expected = optionalInteger(request['expectedAttendees'], 'Số người dự kiến', 0, 100000);
  const roomId = request['roomId'] === undefined || request['roomId'] === null || request['roomId'] === '' ? null : uuid(request['roomId'], 'Phòng họp');
  const typeId = request['typeId'] === undefined || request['typeId'] === null || request['typeId'] === '' ? null : uuid(request['typeId'], 'Loại lịch');
  return {
    title,
    typeId,
    allDay,
    startAt,
    endAt,
    mode: mode as CalendarMode,
    onlineUrl: mode === 'ONLINE' ? url(request['onlineUrl'], 'Đường dẫn họp trực tuyến') : null,
    location: text(request['location'], 'Địa điểm', { max: 300 }),
    description: text(request['description'], 'Mô tả', { max: 10000 }),
    isPrivate: bool(request['isPrivate'], false),
    isAnonymous: bool(request['isAnonymous'], false),
    roomId,
    toolIds: uuidList(request['toolIds'], 'Công cụ hỗ trợ', 100),
    expectedAttendees: expected,
    hostUserIds: uuidList(request['hostUserIds'], 'Người chủ trì'),
    supportUserIds: uuidList(request['supportUserIds'], 'Người hỗ trợ'),
    attendeeUserIds: uuidList(request['attendeeUserIds'], 'Người tham gia'),
    recurrence: rule,
    reminderMinutes: reminders(request['reminderMinutes']),
    notify: bool(request['notify'], true),
  };
}

export interface AttendeePlan {
  readonly userId: string;
  readonly role: CalendarAttendeeRole;
}

/**
 * Danh sách tham gia: chủ trì (mặc định là người tạo) > hỗ trợ > tham gia, mỗi người một vai (vai cao nhất).
 * Người tạo luôn có mặt (nếu không được xếp vai nào thì làm người tham gia). Lịch riêng tư chỉ có người tạo.
 */
export function planAttendees(input: {
  readonly creatorUserId: string;
  readonly isPrivate: boolean;
  readonly hostUserIds: readonly string[];
  readonly supportUserIds: readonly string[];
  readonly attendeeUserIds: readonly string[];
}): AttendeePlan[] {
  const creator = input.creatorUserId.toLowerCase();
  if (input.isPrivate) return [{ userId: creator, role: 'HOST' }];
  const roles = new Map<string, CalendarAttendeeRole>();
  const hosts = input.hostUserIds.length > 0 ? input.hostUserIds : [creator];
  for (const id of hosts) roles.set(id.toLowerCase(), 'HOST');
  for (const id of input.supportUserIds) if (!roles.has(id.toLowerCase())) roles.set(id.toLowerCase(), 'SUPPORT');
  for (const id of input.attendeeUserIds) if (!roles.has(id.toLowerCase())) roles.set(id.toLowerCase(), 'ATTENDEE');
  if (!roles.has(creator)) roles.set(creator, 'ATTENDEE');
  if (roles.size > MAX_ATTENDEES) fail(`Tối đa ${MAX_ATTENDEES} người tham gia.`);
  return [...roles.entries()].map(([userId, role]) => ({ userId, role }));
}

export const RESPONSES: readonly CalendarResponse[] = ['ACCEPTED', 'DECLINED', 'TENTATIVE'];

export function respondValue(value: unknown): CalendarResponse {
  if (typeof value !== 'string' || !RESPONSES.includes(value as CalendarResponse)) {
    fail('Phản hồi phải là ACCEPTED, DECLINED hoặc TENTATIVE.');
  }
  return value as CalendarResponse;
}

/** `dd/MM/yyyy` và `HH:mm` theo giờ địa phương, dùng trong nội dung thông báo. */
export function formatLocalDateTime(date: Date): string {
  const shifted = new Date(date.getTime() + CALENDAR_UTC_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())} ngày ${pad(shifted.getUTCDate())}/${pad(shifted.getUTCMonth() + 1)}/${shifted.getUTCFullYear()}`;
}
