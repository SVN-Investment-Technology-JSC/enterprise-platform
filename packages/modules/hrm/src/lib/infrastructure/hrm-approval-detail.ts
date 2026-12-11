import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import { weekdayOfDate } from '../domain/auto-attendance-settings.js';
import { displayDate, isoDate } from './hrm-time.js';

const WEEKDAYS = ['Chủ nhật', 'thứ Hai', 'thứ Ba', 'thứ Tư', 'thứ Năm', 'thứ Sáu', 'thứ Bảy'];

/** "thứ Năm 12/03". */
function dayText(value: unknown): string {
  return `${WEEKDAYS[weekdayOfDate(isoDate(value))]} ${displayDate(value).slice(0, 5)}`;
}

/** "thứ Năm 12/03" hoặc "thứ Năm 12/03 – thứ Sáu 13/03", kèm "(2 ngày)" khi biết số ngày. */
function dayRangeText(from: unknown, to: unknown, days?: unknown): string {
  const range = isoDate(from) === isoDate(to) ? dayText(from) : `${dayText(from)} – ${dayText(to)}`;
  const count = Number(days);
  return count > 0 ? `${range} (${String(count).replace('.', ',')} ngày)` : range;
}

/** 180 → "3 giờ", 90 → "1 giờ 30 phút". */
function minutesText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} giờ` : '', rest ? `${rest} phút` : ''].filter(Boolean).join(' ');
}

/**
 * Ngày giờ của đơn để người duyệt đọc ngay trong thông báo, tính từ dòng đơn. Chỉ ngày, giờ và thời lượng: không ghi loại
 * nghỉ, lý do, mô tả hay số tiền. Thiếu dữ liệu, hoặc đơn nhiều khoảng (dòng đơn chỉ là khoảng chính), thì trả `undefined`.
 */
export function approvalDetail(
  kind: HrmRequestKind,
  row: Readonly<Record<string, unknown>>,
  leaveUnit?: unknown,
): string | undefined {
  if (row.group_id) return undefined;
  if (kind === 'ot' && row.work_date && row.start_time && row.end_time) {
    const time = (value: unknown) => String(value).slice(0, 5);
    const total = minutesText(Number(row.planned_minutes) || 0);
    return `${dayText(row.work_date)}, ${time(row.start_time)}–${time(row.end_time)}${total ? ` (${total})` : ''}`;
  }
  // Số lượng nghỉ của loại nghỉ theo giờ không phải số ngày.
  if (kind === 'leave' && row.from_date && row.to_date)
    return dayRangeText(row.from_date, row.to_date, leaveUnit === 'DAYS' ? row.duration : undefined);
  if (kind === 'business_trip' && row.from_date && row.to_date)
    return dayRangeText(row.from_date, row.to_date, row.days_count);
  if (kind === 'correction' && row.request_date) return dayText(row.request_date);
  if (kind === 'absence' && row.work_date && row.from_at && row.to_at) {
    const time = (value: unknown) =>
      new Date(value as string).toLocaleTimeString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' });
    const total = minutesText(Number(row.duration_minutes) || 0);
    return `${dayText(row.work_date)}, ${time(row.from_at)}–${time(row.to_at)}${total ? ` (${total})` : ''}`;
  }
  return undefined;
}
