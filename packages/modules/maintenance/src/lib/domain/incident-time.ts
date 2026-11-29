import { MaintenanceError } from './maintenance.error.js';

/** Đồng hồ máy người dùng có thể nhanh hơn máy chủ vài phút; quá mức này mới coi là ở tương lai. */
export const INCIDENT_CLOCK_SKEW_MS = 5 * 60_000;
/** Sự cố báo muộn quá 90 ngày thì phải ghi lại bằng cách khác (nhập sai năm là lỗi thường gặp nhất). */
export const INCIDENT_MAX_AGE_MS = 90 * 86_400_000;

/**
 * Giờ xảy ra sự cố do người dùng nhập (ISO). Trả về ISO chuẩn hoá, hoặc `undefined` nếu bỏ trống (lúc ghi nhận).
 * - không đọc được: lỗi; ở tương lai quá {@link INCIDENT_CLOCK_SKEW_MS}: lỗi; lệch trong ngưỡng đó thì kẹp về `now`;
 * - cũ hơn {@link INCIDENT_MAX_AGE_MS}: lỗi.
 */
export function resolveIncidentOccurredAt(value: unknown, now: Date): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(parsed.getTime())) {
    throw new MaintenanceError('validation', 'Giờ xảy ra sự cố không hợp lệ.');
  }
  if (parsed.getTime() > now.getTime() + INCIDENT_CLOCK_SKEW_MS) {
    throw new MaintenanceError('validation', 'Giờ xảy ra sự cố không được ở tương lai.');
  }
  if (parsed.getTime() < now.getTime() - INCIDENT_MAX_AGE_MS) {
    throw new MaintenanceError('validation', 'Giờ xảy ra sự cố quá cũ (tối đa 90 ngày trước).');
  }
  return new Date(Math.min(parsed.getTime(), now.getTime())).toISOString();
}
