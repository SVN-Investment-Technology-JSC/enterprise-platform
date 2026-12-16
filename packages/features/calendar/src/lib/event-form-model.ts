import type {
  CalendarEvent,
  CalendarMode,
  CalendarRecurrence,
  CalendarRecurrenceFrequency,
  CalendarSettings,
  SaveCalendarEventRequest,
} from '@enterprise-platform/contracts-calendar';
import { addMinutesToHhmm, hhmmOfIso, parseYmd, toIso, ymdOfIso } from './date-utils';
import { safeHttpUrl } from './item-view';

/** Trạng thái form tạo/sửa lịch và các hàm thuần quanh nó: khởi tạo, kiểm tra, ghép thành request, so sánh "đã nhập dở". */

export type RecurrenceEnd = 'NEVER' | 'UNTIL' | 'COUNT';

export interface RecurrenceForm {
  readonly frequency: CalendarRecurrenceFrequency;
  /** Khoảng cách lặp, dạng chữ để ô nhập không bị ép số khi đang gõ. */
  readonly interval: string;
  /** 0 = Chủ nhật ... 6 = thứ Bảy (đúng quy ước của hợp đồng). */
  readonly byWeekday: readonly number[];
  readonly endKind: RecurrenceEnd;
  readonly until: string;
  readonly count: string;
}

export interface EventForm {
  readonly title: string;
  readonly isPrivate: boolean;
  readonly isAnonymous: boolean;
  readonly typeId: string;
  readonly mode: CalendarMode;
  readonly onlineUrl: string;
  readonly location: string;
  readonly allDay: boolean;
  readonly startDate: string;
  readonly startTime: string;
  readonly endDate: string;
  readonly endTime: string;
  readonly expected: string;
  readonly toolIds: readonly string[];
  readonly roomId: string;
  readonly hostIds: readonly string[];
  readonly supportIds: readonly string[];
  readonly attendeeIds: readonly string[];
  readonly recurrence: RecurrenceForm;
  readonly reminders: readonly number[];
  readonly notify: boolean;
  readonly description: string;
}

export type FormErrors = Partial<Record<'title' | 'startDate' | 'startTime' | 'endDate' | 'endTime' | 'onlineUrl' | 'expected' | 'interval' | 'byWeekday' | 'until' | 'count', string>>;

export interface FormDefaults {
  readonly startDate: string;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly roomId?: string | null;
  readonly typeId?: string | null;
}

export const DEFAULT_RECURRENCE: RecurrenceForm = { frequency: 'NONE', interval: '1', byWeekday: [], endKind: 'NEVER', until: '', count: '' };

export const MAX_TITLE = 200;

export function emptyForm(selfUserId: string, settings: CalendarSettings | null, defaults: FormDefaults): EventForm {
  const startTime = defaults.startTime ?? DEFAULT_START_TIME;
  const type = settings?.eventTypes.filter((entry) => entry.active).sort((a, b) => a.sortOrder - b.sortOrder)[0];
  return {
    title: '',
    isPrivate: false,
    isAnonymous: false,
    typeId: defaults.typeId ?? type?.id ?? '',
    mode: 'OFFLINE',
    onlineUrl: '',
    location: '',
    allDay: false,
    startDate: defaults.startDate,
    startTime,
    endDate: defaults.startDate,
    endTime: defaults.endTime ?? (defaults.startTime ? addMinutesToHhmm(startTime, 60) : DEFAULT_END_TIME),
    expected: '',
    toolIds: [],
    roomId: defaults.roomId ?? '',
    hostIds: [selfUserId],
    supportIds: [],
    attendeeIds: [],
    recurrence: DEFAULT_RECURRENCE,
    reminders: [...(settings?.defaultReminderMinutes ?? [])],
    notify: true,
    description: '',
  };
}

export function formFromEvent(event: CalendarEvent): EventForm {
  const idsOf = (role: 'HOST' | 'SUPPORT' | 'ATTENDEE') => event.attendees.filter((entry) => entry.role === role).map((entry) => entry.userId);
  const recurrence = event.recurrence;
  return {
    title: event.title,
    isPrivate: event.isPrivate,
    isAnonymous: event.isAnonymous,
    typeId: event.typeId ?? '',
    mode: event.mode,
    onlineUrl: event.onlineUrl ?? '',
    location: event.location ?? '',
    allDay: event.allDay,
    startDate: ymdOfIso(event.startAt),
    startTime: event.allDay ? '09:00' : hhmmOfIso(event.startAt),
    endDate: ymdOfIso(event.endAt),
    endTime: event.allDay ? '10:00' : hhmmOfIso(event.endAt),
    expected: event.expectedAttendees === null ? '' : String(event.expectedAttendees),
    toolIds: [...event.toolIds],
    roomId: event.roomId ?? '',
    hostIds: idsOf('HOST'),
    supportIds: idsOf('SUPPORT'),
    attendeeIds: idsOf('ATTENDEE'),
    recurrence: {
      frequency: recurrence.frequency,
      interval: String(recurrence.interval || 1),
      byWeekday: [...(recurrence.byWeekday ?? [])],
      endKind: recurrence.until ? 'UNTIL' : recurrence.count ? 'COUNT' : 'NEVER',
      until: recurrence.until ?? '',
      count: recurrence.count ? String(recurrence.count) : '',
    },
    reminders: [...event.reminderMinutes],
    notify: true,
    description: event.description ?? '',
  };
}

// ------------------------------------------------------------------ kiểm tra

function positiveInt(text: string): number | null {
  return /^\d+$/.test(text.trim()) && Number(text) > 0 ? Number(text) : null;
}

/** Kiểm tra form; rỗng là hợp lệ. Thông báo tiếng Việt, hiện ngay cạnh ô. */
export function validateForm(form: EventForm): FormErrors {
  const errors: { -readonly [K in keyof FormErrors]: string } = {};
  const title = form.title.trim();
  if (!title) errors.title = 'Vui lòng nhập tiêu đề.';
  else if (title.length > MAX_TITLE) errors.title = `Tiêu đề tối đa ${MAX_TITLE} ký tự.`;

  const startDay = parseYmd(form.startDate);
  const endDay = parseYmd(form.endDate);
  if (!startDay) errors.startDate = 'Chọn ngày bắt đầu.';
  if (!endDay) errors.endDate = 'Chọn ngày kết thúc.';
  if (startDay && endDay && endDay.getTime() < startDay.getTime()) errors.endDate = 'Ngày kết thúc phải từ ngày bắt đầu trở đi.';
  if (!form.allDay) {
    if (!toIso(form.startDate || '', form.startTime)) errors.startTime = 'Chọn giờ bắt đầu.';
    if (!toIso(form.endDate || '', form.endTime)) errors.endTime = 'Chọn giờ kết thúc.';
    const start = toIso(form.startDate, form.startTime);
    const end = toIso(form.endDate, form.endTime);
    if (start && end && !errors.endDate && new Date(end).getTime() <= new Date(start).getTime()) errors.endTime = 'Giờ kết thúc phải sau giờ bắt đầu.';
  }

  if (form.mode === 'ONLINE' && form.onlineUrl.trim() && !safeHttpUrl(form.onlineUrl)) errors.onlineUrl = 'Đường dẫn họp phải bắt đầu bằng http:// hoặc https://.';
  if (form.expected.trim() && !positiveInt(form.expected)) errors.expected = 'Số người dự kiến phải là số nguyên dương.';

  const recurrence = form.recurrence;
  if (recurrence.frequency !== 'NONE') {
    const interval = positiveInt(recurrence.interval);
    if (!interval || interval > 99) errors.interval = 'Khoảng cách lặp từ 1 đến 99.';
    if (recurrence.frequency === 'WEEKLY' && recurrence.byWeekday.length === 0) errors.byWeekday = 'Chọn ít nhất một thứ trong tuần.';
    if (recurrence.endKind === 'UNTIL') {
      const until = parseYmd(recurrence.until);
      if (!until) errors.until = 'Chọn ngày kết thúc lặp.';
      else if (startDay && until.getTime() < startDay.getTime()) errors.until = 'Ngày kết thúc lặp phải từ ngày bắt đầu trở đi.';
    }
    if (recurrence.endKind === 'COUNT') {
      const count = positiveInt(recurrence.count);
      if (!count || count > 500) errors.count = 'Số lần lặp từ 1 đến 500.';
    }
  }
  return errors;
}

export const hasErrors = (errors: FormErrors): boolean => Object.keys(errors).length > 0;

// ------------------------------------------------------------------ ghép request

export function recurrenceOf(form: RecurrenceForm): CalendarRecurrence {
  if (form.frequency === 'NONE') return { frequency: 'NONE', interval: 1 };
  return {
    frequency: form.frequency,
    interval: positiveInt(form.interval) ?? 1,
    ...(form.frequency === 'WEEKLY' ? { byWeekday: [...form.byWeekday].sort((a, b) => a - b) } : {}),
    until: form.endKind === 'UNTIL' ? form.until : null,
    count: form.endKind === 'COUNT' ? positiveInt(form.count) : null,
  };
}

/**
 * Ghép form thành request lưu lịch. Cả ngày: từ 00:00 ngày đầu đến 23:59 ngày cuối. Lịch của riêng mình không có người khác
 * và không ẩn danh. Trực tuyến chỉ gửi đường dẫn, trực tiếp chỉ gửi địa điểm. Gọi sau khi `validateForm` rỗng.
 */
export function toSaveRequest(form: EventForm): SaveCalendarEventRequest {
  const startAt = toIso(form.startDate, form.allDay ? '00:00' : form.startTime) ?? '';
  const endAt = toIso(form.endDate, form.allDay ? '23:59' : form.endTime) ?? '';
  const online = form.mode === 'ONLINE';
  const text = (value: string) => value.trim() || null;
  return {
    title: form.title.trim(),
    typeId: form.typeId || null,
    allDay: form.allDay,
    startAt,
    endAt,
    mode: form.mode,
    onlineUrl: online ? text(form.onlineUrl) : null,
    location: online ? null : text(form.location),
    description: text(form.description),
    isPrivate: form.isPrivate,
    isAnonymous: form.isPrivate ? false : form.isAnonymous,
    roomId: form.roomId || null,
    toolIds: [...form.toolIds],
    expectedAttendees: positiveInt(form.expected),
    ...(form.isPrivate
      ? {}
      : { hostUserIds: [...form.hostIds], supportUserIds: [...form.supportIds], attendeeUserIds: [...form.attendeeIds] }),
    recurrence: recurrenceOf(form.recurrence),
    reminderMinutes: [...new Set(form.reminders)].sort((a, b) => a - b),
    notify: form.isPrivate ? false : form.notify,
  };
}

// ------------------------------------------------------------------ dirty

const sorted = <T extends number | string>(values: readonly T[]) => [...values].sort();

function comparable(form: EventForm): unknown {
  return {
    ...form,
    title: form.title.trim(),
    description: form.description.trim(),
    toolIds: sorted(form.toolIds),
    hostIds: sorted(form.hostIds),
    supportIds: sorted(form.supportIds),
    attendeeIds: sorted(form.attendeeIds),
    reminders: sorted(form.reminders),
    recurrence: { ...form.recurrence, byWeekday: sorted(form.recurrence.byWeekday) },
  };
}

/** Form đã khác giá trị ban đầu (tạo mới: khác bản trống). Dùng cho hỏi lại khi đóng. */
export function isFormDirty(initial: EventForm, current: EventForm): boolean {
  return JSON.stringify(comparable(initial)) !== JSON.stringify(comparable(current));
}

/** Đặt giờ kết thúc cách giờ bắt đầu cùng khoảng như trước khi đổi giờ bắt đầu (kiểu Google Calendar). */
export function shiftEndWithStart(form: EventForm, nextDate: string, nextTime: string): EventForm {
  const oldStart = toIso(form.startDate, form.startTime);
  const oldEnd = toIso(form.endDate, form.endTime);
  const newStart = toIso(nextDate, nextTime);
  if (!oldStart || !oldEnd || !newStart) return { ...form, startDate: nextDate, startTime: nextTime };
  const duration = Math.max(new Date(oldEnd).getTime() - new Date(oldStart).getTime(), 15 * 60_000);
  const end = new Date(new Date(newStart).getTime() + duration);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    ...form,
    startDate: nextDate,
    startTime: nextTime,
    endDate: `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`,
    endTime: `${pad(end.getHours())}:${pad(end.getMinutes())}`,
  };
}

// ------------------------------------------------------------------ vai trò người tham gia

export type AttendeeRoleKey = 'hostIds' | 'supportIds' | 'attendeeIds';

/** Thứ tự ưu tiên: chủ trì, rồi hỗ trợ, rồi tham gia. Một người chỉ giữ một vai trò, vai trò cao hơn thắng. */
const ROLE_ORDER: readonly AttendeeRoleKey[] = ['hostIds', 'supportIds', 'attendeeIds'];

/** Những người đang giữ vai trò khác `role` (không chọn thêm được ở ô của `role`). */
export function lockedForRole(form: EventForm, role: AttendeeRoleKey): ReadonlySet<string> {
  return new Set(ROLE_ORDER.filter((key) => key !== role).flatMap((key) => form[key]));
}

/**
 * Đặt danh sách người cho một vai trò. Người đã giữ vai trò cao hơn thì bị bỏ khỏi danh sách này (chọn cả đơn vị không làm
 * chủ trì mất chỗ); người được thêm vào vai trò cao hơn thì bị bỏ khỏi vai trò thấp hơn.
 */
export function assignRole(form: EventForm, role: AttendeeRoleKey, ids: readonly string[]): EventForm {
  const rank = ROLE_ORDER.indexOf(role);
  const higher = new Set(ROLE_ORDER.slice(0, rank).flatMap((key) => form[key]));
  const unique = [...new Set(ids)].filter((id) => !higher.has(id));
  const next: { -readonly [K in keyof EventForm]: EventForm[K] } = { ...form, [role]: unique };
  for (const key of ROLE_ORDER.slice(rank + 1)) next[key] = form[key].filter((id) => !unique.includes(id));
  return next;
}

// ------------------------------------------------------------------ giờ gợi ý khi tạo lịch

/** Giờ mặc định khi mở form tạo lịch mà không có giờ gợi ý (không bấm vào khung giờ trên lưới tuần/ngày): 07:30 đến 17:00. */
export const DEFAULT_START_TIME = '07:30';
export const DEFAULT_END_TIME = '17:00';

export function suggestStart(): { readonly startTime: string; readonly endTime: string } {
  return { startTime: DEFAULT_START_TIME, endTime: DEFAULT_END_TIME };
}

/** Tiêu đề tối đa của phòng họp bằng link (`MEETING_TITLE_MAX_LENGTH` của contracts-chat). */
const MEETING_ROOM_TITLE_MAX = 120;

/**
 * Yêu cầu tạo phòng họp cho lịch Online: tên = tiêu đề lịch (cắt 120 ký tự), giờ = giờ lịch theo giờ máy. Lịch cả ngày thì không đặt giờ; giờ kết
 * thúc chỉ gửi khi sau giờ bắt đầu và trong 7 ngày (luật của API phòng họp). Chưa có tiêu đề thì trả lỗi để báo người dùng.
 */
export function meetingRoomRequest(form: EventForm): { readonly title: string; readonly scheduledAt?: string; readonly endAt?: string } | { readonly error: string } {
  const title = form.title.replace(/\s+/g, ' ').trim().slice(0, MEETING_ROOM_TITLE_MAX).trim();
  if (!title) return { error: 'Nhập tiêu đề lịch trước khi tạo phòng họp.' };
  if (form.allDay || !form.startDate || !form.startTime) return { title };
  const start = new Date(`${form.startDate}T${form.startTime}:00`);
  if (Number.isNaN(start.getTime())) return { title };
  const end = form.endDate && form.endTime ? new Date(`${form.endDate}T${form.endTime}:00`) : null;
  const week = 7 * 24 * 60 * 60 * 1000;
  const validEnd = end && !Number.isNaN(end.getTime()) && end.getTime() > start.getTime() && end.getTime() - start.getTime() <= week;
  return { title, scheduledAt: start.toISOString(), ...(validEnd ? { endAt: (end as Date).toISOString() } : {}) };
}

