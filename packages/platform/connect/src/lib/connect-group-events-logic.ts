import {
  CONNECT_EVENT_MAX_REMINDER_MINUTES,
  CONNECT_EVENT_MAX_REMINDERS,
  CONNECT_GROUP_EVENT_TYPE_LABELS,
  CONNECT_GROUP_EVENT_TYPES,
  cleanDisplayName,
  cleanMessageText,
  type ConnectGroupEventType,
  type SaveGroupEventBody,
} from '@enterprise-platform/contracts-connect';

/**
 * Phần THUẦN của sự kiện nhóm (màn 22–23): đọc nhãn giờ, tính giờ bắt đầu theo giờ Việt Nam, lần lặp hàng năm, nhắc nào đến hạn, chữ thẻ/nhắc.
 * Không phụ thuộc NestJS hay CSDL (worker dùng trực tiếp; nhóm cá nhân phần W7 dùng lại).
 */

/** Giờ Việt Nam (UTC+7, không đổi giờ mùa hè). */
export const VN_OFFSET_MINUTES = 7 * 60;
const MINUTE = 60_000;

export class EventInputError extends Error {}

/** Nhãn giờ tự do → giờ:phút. "Buổi sáng – 08:30" → 8:30; "19h" → 19:00; "chiều" → 15:00; trống → 09:00. */
export function parseTimeLabel(label: string | null | undefined): { hour: number; minute: number } {
  const text = (label ?? '').toLowerCase();
  const match = /(\d{1,2})\s*(?::|h|g|giờ)\s*(\d{1,2})?/.exec(text) ?? /\b(\d{1,2})\s*$/.exec(text.trim());
  if (match) {
    let hour = Number(match[1]);
    const minute = match[2] ? Number(match[2]) : 0;
    // "7 giờ tối" / "8h chiều": cộng 12 khi nhãn nói buổi chiều/tối mà giờ < 12.
    if (hour < 12 && /(chiều|tối|đêm|pm)/.test(text)) hour += 12;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) return { hour, minute };
  }
  if (/trưa/.test(text)) return { hour: 12, minute: 0 };
  if (/chiều/.test(text)) return { hour: 15, minute: 0 };
  if (/tối/.test(text)) return { hour: 19, minute: 0 };
  if (/đêm/.test(text)) return { hour: 21, minute: 0 };
  if (/sáng/.test(text)) return { hour: 8, minute: 0 };
  return { hour: 9, minute: 0 };
}

/** `YYYY-MM-DD` hợp lệ (có thật trên lịch). */
export function parseEventDate(value: unknown): { year: number; month: number; day: number } | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  if (year < 1900 || year > 2200) return null;
  return { year, month, day };
}

/** Giờ bắt đầu (UTC) của một ngày + nhãn giờ theo giờ Việt Nam. */
export function eventStartsAt(date: string, timeLabel: string | null | undefined): Date {
  const parts = parseEventDate(date);
  if (!parts) throw new EventInputError('Ngày sự kiện không hợp lệ.');
  const { hour, minute } = parseTimeLabel(timeLabel);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, hour, minute) - VN_OFFSET_MINUTES * MINUTE);
}

/** Cùng ngày-tháng (giờ Việt Nam) ở năm khác; 29/02 ở năm không nhuận thành 28/02. */
export function sameDayInYear(at: Date, year: number): Date {
  const local = new Date(at.getTime() + VN_OFFSET_MINUTES * MINUTE);
  const month = local.getUTCMonth();
  let day = local.getUTCDate();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  if (day > daysInMonth) day = daysInMonth;
  return new Date(Date.UTC(year, month, day, local.getUTCHours(), local.getUTCMinutes()) - VN_OFFSET_MINUTES * MINUTE);
}

/** Lần diễn ra kế tiếp TỪ `now` (gồm cả lần đang tới đúng lúc này): không lặp mà đã qua thì null. */
export function nextOccurrence(startsAt: Date, repeatYearly: boolean, now: Date): Date | null {
  if (startsAt.getTime() >= now.getTime()) return startsAt;
  if (!repeatYearly) return null;
  const localNow = new Date(now.getTime() + VN_OFFSET_MINUTES * MINUTE);
  for (let year = localNow.getUTCFullYear(); year <= localNow.getUTCFullYear() + 1; year += 1) {
    const candidate = sameDayInYear(startsAt, year);
    if (candidate.getTime() >= now.getTime()) return candidate;
  }
  return sameDayInYear(startsAt, localNow.getUTCFullYear() + 2);
}

/**
 * Những mốc nhắc (phút trước giờ diễn ra) đã đến hạn cho lần `occurrenceAt`: giờ nhắc ≤ bây giờ < giờ diễn ra, chưa gửi, và giờ nhắc không sớm hơn `notBefore`
 * (lúc tạo/sửa sự kiện: tạo sự kiện 2 giờ trước giờ diễn ra thì không gửi nhắc "trước 1 ngày" đã lỡ).
 */
export function dueReminderOffsets(input: { readonly occurrenceAt: Date; readonly offsets: readonly number[]; readonly now: Date; readonly notBefore: Date; readonly sent: ReadonlySet<number> }): number[] {
  const at = input.occurrenceAt.getTime();
  const now = input.now.getTime();
  if (now >= at) return [];
  return [...new Set(input.offsets)]
    .filter((offset) => {
      const fireAt = at - offset * MINUTE;
      return !input.sent.has(offset) && fireAt <= now && fireAt >= input.notBefore.getTime() - MINUTE;
    })
    .sort((a, b) => b - a);
}

/** "24/02" theo giờ Việt Nam. */
export function shortDate(at: Date): string {
  const local = new Date(at.getTime() + VN_OFFSET_MINUTES * MINUTE);
  return `${String(local.getUTCDate()).padStart(2, '0')}/${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** "còn 1 ngày" / "còn 3 giờ" / "còn 30 phút". */
export function remainingText(offsetMinutes: number): string {
  if (offsetMinutes % 1440 === 0) return `còn ${offsetMinutes / 1440} ngày`;
  if (offsetMinutes % 60 === 0) return `còn ${offsetMinutes / 60} giờ`;
  return `còn ${offsetMinutes} phút`;
}

export function eventIcon(type: ConnectGroupEventType): string {
  return CONNECT_GROUP_EVENT_TYPE_LABELS[type]?.icon ?? 'calendar';
}

/** Chữ của tin thẻ sự kiện (bản giao diện cũ hiện chữ này): "🎂 Sinh nhật Lan · 15/03 · Buổi sáng (8:30)". */
export function eventCardText(event: { readonly type: ConnectGroupEventType; readonly title: string; readonly startsAt: Date; readonly timeLabel: string | null }): string {
  return `${eventIcon(event.type)} ${event.title} · ${shortDate(event.startsAt)}${event.timeLabel ? ` · ${event.timeLabel}` : ''}`.slice(0, 200);
}

/** Chữ nhắc: "⏰ Gặp mặt lớp 12A · 24/02 Buổi sáng – 08:30 (còn 1 ngày)". */
export function reminderText(event: { readonly type: ConnectGroupEventType; readonly title: string; readonly timeLabel: string | null; readonly place?: string | null }, occurrenceAt: Date, offsetMinutes: number): string {
  return `${eventIcon(event.type)} ${event.title} · ${shortDate(occurrenceAt)}${event.timeLabel ? ` ${event.timeLabel}` : ''}${event.place ? ` · ${event.place}` : ''} (${remainingText(offsetMinutes)})`.slice(0, 200);
}

export interface NormalizedEventInput {
  readonly type: ConnectGroupEventType;
  readonly title: string;
  readonly date: string;
  readonly timeLabel: string | null;
  readonly place: string | null;
  readonly repeatYearly: boolean;
  readonly rsvpEnabled: boolean;
  readonly reminderMinutes: number[];
  readonly contributionEnabled: boolean;
  readonly contributionNote: string | null;
  readonly startsAt: Date;
}

/** Chuẩn hoá dữ liệu sự kiện (tạo mới: đủ trường; sửa: ghép lên `current`). Sai → `EventInputError` (400). */
export function normalizeEventInput(body: SaveGroupEventBody | null | undefined, current?: Omit<NormalizedEventInput, 'startsAt'>, now: Date = new Date()): NormalizedEventInput {
  const pick = <K extends keyof Omit<NormalizedEventInput, 'startsAt'>>(key: K, fallback: NormalizedEventInput[K]): unknown => (body && body[key as keyof SaveGroupEventBody] !== undefined ? body[key as keyof SaveGroupEventBody] : (current?.[key] ?? fallback));
  const type = pick('type', 'other');
  if (!(CONNECT_GROUP_EVENT_TYPES as readonly unknown[]).includes(type)) throw new EventInputError('Loại sự kiện không hợp lệ.');
  const title = cleanDisplayName(pick('title', ''), 160);
  if (!title) throw new EventInputError('Tên sự kiện không được trống.');
  const date = String(pick('date', '') ?? '').trim();
  if (!parseEventDate(date)) throw new EventInputError('Ngày sự kiện không hợp lệ (dạng YYYY-MM-DD).');
  const timeLabel = cleanDisplayName(pick('timeLabel', null) ?? '', 60) || null;
  const place = cleanDisplayName(pick('place', null) ?? '', 200) || null;
  const repeatYearly = pick('repeatYearly', false) === true;
  const rsvpEnabled = pick('rsvpEnabled', true) !== false;
  const rawReminders = pick('reminderMinutes', []);
  const reminderMinutes = [...new Set((Array.isArray(rawReminders) ? rawReminders : []).map((m) => Math.floor(Number(m))))]
    .filter((m) => Number.isFinite(m) && m >= 5 && m <= CONNECT_EVENT_MAX_REMINDER_MINUTES)
    .sort((a, b) => b - a);
  if (reminderMinutes.length > CONNECT_EVENT_MAX_REMINDERS) throw new EventInputError(`Tối đa ${CONNECT_EVENT_MAX_REMINDERS} lần nhắc.`);
  const contributionEnabled = pick('contributionEnabled', false) === true;
  const contributionNote = contributionEnabled ? cleanMessageText(pick('contributionNote', null) ?? '', 200) || null : null;
  const startsAt = eventStartsAt(date, timeLabel);
  // Sự kiện mới không lặp phải ở tương lai (cho phép sớm hơn 1 ngày: tạo trong ngày diễn ra).
  if (!current && !repeatYearly && startsAt.getTime() < now.getTime() - 24 * 60 * MINUTE) throw new EventInputError('Ngày sự kiện đã qua.');
  return { type: type as ConnectGroupEventType, title, date, timeLabel, place, repeatYearly, rsvpEnabled, reminderMinutes, contributionEnabled, contributionNote, startsAt };
}
