/**
 * "Thời điểm xảy ra" của sự cố: ngày (YYYY-MM-DD) và giờ (HH:mm) theo giờ máy. Máy chủ chỉ nhận thời điểm không ở
 * tương lai và không quá 90 ngày về trước; giao diện chặn sớm để người dùng sửa ngay trong form.
 */

export interface OccurredAtValue {
  /** `YYYY-MM-DD` */
  readonly date: string;
  /** `HH:mm` (24 giờ); đang gõ dở có thể chưa hợp lệ. */
  readonly time: string;
}

/** Số ngày tối đa được ghi lùi. */
export const MAX_BACKDATE_DAYS = 90;

const pad = (value: number) => String(value).padStart(2, '0');

/** Ngày theo giờ máy, `YYYY-MM-DD`. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Giờ theo giờ máy, `HH:mm`. */
export function localTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Giá trị mặc định: bây giờ theo giờ máy, làm tròn xuống phút. */
export function defaultOccurredAt(now: Date = new Date()): OccurredAtValue {
  return { date: localDay(now), time: localTime(now) };
}

/** Đổi "9:5", "09:05", "9h05"... về `HH:mm`; `undefined` khi không phải giờ hợp lệ. */
export function normalizeTime(text: string): string | undefined {
  const match = /^(\d{1,2})\s*[:hH]\s*(\d{1,2})$/.exec(text.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return `${pad(hour)}:${pad(minute)}`;
}

/** Thời điểm theo giờ máy; `undefined` khi ngày hoặc giờ chưa hợp lệ (kể cả ngày không có thật như 31/02). */
export function occurredAtToDate(value: OccurredAtValue): Date | undefined {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.date);
  const time = normalizeTime(value.time);
  if (!day || !time) return undefined;
  const [year, month, date] = [Number(day[1]), Number(day[2]), Number(day[3])];
  const [hour, minute] = time.split(':').map(Number);
  const result = new Date(year, month - 1, date, hour, minute, 0, 0);
  return result.getFullYear() === year && result.getMonth() === month - 1 && result.getDate() === date ? result : undefined;
}

/** Ngày sớm nhất và muộn nhất chọn được (`YYYY-MM-DD`). */
export function occurredAtBounds(now: Date = new Date()): { min: string; max: string } {
  const earliest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - MAX_BACKDATE_DAYS);
  return { min: localDay(earliest), max: localDay(now) };
}

/** Lời báo lỗi bằng tiếng Việt; `undefined` khi hợp lệ. */
export function validateOccurredAt(value: OccurredAtValue, now: Date = new Date()): string | undefined {
  if (!value.date) return 'Vui lòng chọn ngày xảy ra sự cố';
  if (!normalizeTime(value.time)) return 'Giờ chưa đúng, hãy nhập dạng HH:mm (VD: 08:30)';
  const at = occurredAtToDate(value);
  if (!at) return 'Ngày xảy ra sự cố không tồn tại';
  if (at.getTime() > now.getTime()) return 'Thời điểm xảy ra không được ở tương lai';
  if (at.getTime() < now.getTime() - MAX_BACKDATE_DAYS * 86_400_000) {
    return `Chỉ ghi nhận sự cố xảy ra trong ${MAX_BACKDATE_DAYS} ngày gần đây`;
  }
  return undefined;
}

/** Cùng một thời điểm (đến phút)? Dùng để biết người dùng có đổi khỏi mặc định không. */
export function sameOccurredAt(left: OccurredAtValue, right: OccurredAtValue): boolean {
  return left.date === right.date && (normalizeTime(left.time) ?? left.time) === (normalizeTime(right.time) ?? right.time);
}
