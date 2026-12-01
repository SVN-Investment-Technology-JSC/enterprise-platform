/**
 * Hàm ngày giờ thuần cho Lịch biểu. Mọi phép tính theo giờ địa phương của trình duyệt (tenant dùng Asia/Ho_Chi_Minh);
 * ngày dạng `yyyy-mm-dd`, giờ dạng `HH:mm`, thời điểm gửi lên máy chủ là ISO UTC. Tuần bắt đầu từ thứ Hai.
 */

export const pad2 = (value: number): string => String(value).padStart(2, '0');

/** Tên thứ, bắt đầu từ thứ Hai (cột 0) đến Chủ nhật (cột 6). */
export const WEEKDAY_SHORT: readonly string[] = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];
export const WEEKDAY_TINY: readonly string[] = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

export function toYmd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** `yyyy-mm-dd` -> 0 giờ địa phương của ngày đó; chuỗi sai trả `null`. */
export function parseYmd(value: string | null | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? '').trim());
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3])
    ? date
    : null;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function addMonths(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), lastDay));
}

/** Cột trong tuần bắt đầu từ thứ Hai: 0 = thứ Hai ... 6 = Chủ nhật. */
export function weekdayIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
}

export function startOfWeek(date: Date): Date {
  return addDays(startOfDay(date), -weekdayIndex(date));
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Số ngày giữa hai ngày (b - a), bỏ qua giờ và giờ mùa. */
export function dayDiff(a: Date, b: Date): number {
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000);
}

export function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

/** `yyyy-mm-dd` + `HH:mm` -> ISO UTC; thiếu hoặc sai trả `null`. */
export function toIso(ymd: string, hhmm: string): string | null {
  const day = parseYmd(ymd);
  const time = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!day || !time || Number(time[1]) > 23 || Number(time[2]) > 59) return null;
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), Number(time[1]), Number(time[2])).toISOString();
}

export function ymdOfIso(iso: string): string {
  return toYmd(new Date(iso));
}

export function hhmmOfIso(iso: string): string {
  const date = new Date(iso);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** `yyyy-mm-dd` -> `dd/MM/yyyy`; sai trả chuỗi rỗng. */
export function formatVnDate(ymd: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd ?? '').trim());
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

export function formatDateOf(date: Date): string {
  return formatVnDate(toYmd(date));
}

export function formatTimeOf(iso: string): string {
  return hhmmOfIso(iso);
}

/** `HH:mm` -> số phút từ 0 giờ; sai trả `null`. */
export function parseHhmm(value: string | null | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value ?? '').trim());
  if (!match || Number(match[1]) > 24 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function monthTitle(date: Date): string {
  return `Tháng ${date.getMonth() + 1}, ${date.getFullYear()}`;
}

/** "Thứ 2, 01/12/2026". */
export function dayTitle(date: Date): string {
  return `${WEEKDAY_SHORT[weekdayIndex(date)]}, ${formatDateOf(date)}`;
}

/** Cộng phút vào "HH:mm" (không qua nửa đêm, kẹp ở 23:59). */
export function addMinutesToHhmm(hhmm: string, minutes: number): string {
  const base = parseHhmm(hhmm) ?? 0;
  const next = Math.min(Math.max(base + minutes, 0), 23 * 60 + 59);
  return `${pad2(Math.floor(next / 60))}:${pad2(next % 60)}`;
}
