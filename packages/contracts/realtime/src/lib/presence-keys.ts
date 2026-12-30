/**
 * Khoá Valkey của trạng thái trực tuyến (realtime-api ghi, api đọc để trả trạng thái cho chat với khách). MỘT nơi định nghĩa cho cả hai dịch vụ.
 *  - `sockets`: zset các socket còn hạn của một người (điểm = thời điểm hết hạn, ms).
 *  - `lastSeen`: hash người → lần cuối còn kết nối (ISO), chỉ ghi khi người đó hết socket.
 *  - `online`: zset người đang trực tuyến của một "không gian" (điểm = hạn).
 * Không gian của nhân viên là id công ty; của KHÁCH ERP Connect là {@link connectPresenceSpace} (tách hẳn: khách không bao giờ nằm trong danh sách trực tuyến
 * của công ty, ảnh chụp `GET /api/realtime/v1/presence` của nhân viên không có khách).
 */
export const PRESENCE_KEYS = {
  online: (space: string): string => `enterprise:presence:${space}:online`,
  lastSeen: (space: string): string => `enterprise:presence:${space}:last-seen`,
  sockets: (space: string, userId: string): string => `enterprise:presence:${space}:user:${userId}`,
  looking: (space: string, userId: string): string => `enterprise:presence:${space}:look:${userId}`,
} as const;

/** Không gian trạng thái trực tuyến của KHÁCH một doanh nghiệp (mã người trong không gian là mã tài khoản khách). */
export const connectPresenceSpace = (tenantId: string): string => `connect:${tenantId}`;
