/**
 * Ngày hôm nay theo giờ Việt Nam (UTC+7), dạng `YYYY-MM-DD`. Tenant của hệ thống chạy giờ Việt Nam
 * (`Asia/Ho_Chi_Minh`, như múi giờ ghi trên mỗi lịch): lấy ngày theo UTC thì từ 0 đến 7 giờ sáng ra ngày hôm qua.
 */
export function todayInVietnam(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}
