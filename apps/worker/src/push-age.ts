/**
 * Thông báo đẩy của tin chat chỉ có ích khi còn mới. Worker dừng lâu (sự cố, deploy hỏng) rồi chạy lại thì relay outbox phát bù hàng
 * trăm tin cũ: gửi thông báo điện thoại cho những tin đó chỉ làm phiền (tin đã thấy trên web/app từ lâu). Sự kiện quá tuổi này thì bỏ
 * phần đẩy, các xử lý khác (thu hồi, đã đọc, liên kết giữa phân hệ) vẫn chạy bình thường.
 */
export const DEFAULT_PUSH_MAX_AGE_MS = 30 * 60 * 1000;

/** Tuổi tối đa của sự kiện còn được đẩy (`WORKER_PUSH_MAX_AGE_MS`, mặc định 30 phút; `0` hoặc âm = không giới hạn). */
export function pushMaxAgeMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PUSH_MAX_AGE_MS;
  const value = Number(raw);
  return Number.isFinite(value) ? value : DEFAULT_PUSH_MAX_AGE_MS;
}

/** `true` khi sự kiện phát sinh quá `maxAgeMs` trước `nowMs`. Thiếu hay sai `occurredAt` thì coi như còn mới (không chặn nhầm). */
export function isStalePush(occurredAt: unknown, maxAgeMs: number, nowMs: number = Date.now()): boolean {
  if (!(maxAgeMs > 0) || typeof occurredAt !== 'string') return false;
  const at = Date.parse(occurredAt);
  return Number.isFinite(at) && nowMs - at > maxAgeMs;
}
