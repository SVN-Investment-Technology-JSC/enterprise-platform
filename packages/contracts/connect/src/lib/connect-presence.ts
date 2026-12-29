/**
 * Trạng thái trực tuyến trong chat với khách (ERP Connect), hai phía, cùng hậu tố:
 *  - Nhân viên: `GET /api/platform/v1/connect/chat/presence?conversationIds=<id>,<id>` → khách của các hội thoại 1-1 mình xem được (phạm vi như mọi đường đọc),
 *    CHỈ khách bật "Hiện trạng thái trực tuyến" (`ConnectAccountPrivacy.showOnlineStatus`). Khách tắt: không có mục nào (giao diện không hiện gì).
 *  - Khách (và tài khoản ERP làm khách qua cầu nối `partner/<mã-dn>/chat/presence`): `GET /api/connect/v1/chat/presence?conversationIds=` → nhân viên khách đã được biết
 *    trong hội thoại 1-1 của mình (người phụ trách / nhân viên đã nhắn), không bao giờ là nhân viên khác.
 * Hội thoại không xem được / không phải 1-1 bị bỏ qua (không lỗi). Tối đa {@link CONNECT_PRESENCE_MAX_IDS} mã mỗi lần.
 * Tín hiệu đẩy: nhân viên nhận `connect.presence.changed` (`ConnectPresenceSignal`) ở phòng cá nhân khi khách của mình vào/rời mạng (người phụ trách, người được giao,
 * nhân viên trong hội thoại 1-1 của khách; chỉ khi khách cho hiện). Khách không có tín hiệu đẩy: hỏi lại định kỳ (giao diện web: 30 giây khi trang hiện).
 */
export const CONNECT_PRESENCE_MAX_IDS = 50;

/** Sự kiện realtime tới NHÂN VIÊN khi một khách vào/rời mạng (`data`: {@link ConnectPresenceSignal}). */
export const CONNECT_PRESENCE_EVENT = 'connect.presence.changed';

export interface ConnectPresenceItem {
  readonly conversationId: string;
  /** Nhân viên xem: luôn `customer`; khách xem: luôn `staff`. */
  readonly participantType: 'customer' | 'staff';
  /** Mã khách (tài khoản khách của doanh nghiệp) hoặc mã nhân viên, cùng không gian với `senderId` của tin. */
  readonly participantId: string;
  readonly online: boolean;
  /** Lần cuối còn kết nối (ISO); null khi đang trực tuyến hoặc chưa biết. */
  readonly lastSeenAt: string | null;
}

export interface ConnectPresenceResponse {
  readonly items: readonly ConnectPresenceItem[];
}

/** `data` của bao thư `connect.presence.changed`. */
export interface ConnectPresenceSignal {
  readonly participantType: 'customer';
  readonly participantId: string;
  readonly online: boolean;
  readonly lastSeenAt: string | null;
}

/** Đọc danh sách mã hội thoại của truy vấn (`a,b,c` hoặc lặp tham số): chỉ UUID, bỏ trùng, chữ thường, tối đa {@link CONNECT_PRESENCE_MAX_IDS}. */
export function parsePresenceIds(raw: unknown): string[] {
  const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((value) => (typeof value === 'string' ? value.split(',') : []));
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return [...new Set(parts.map((part) => part.trim().toLowerCase()).filter((part) => uuid.test(part)))].slice(0, CONNECT_PRESENCE_MAX_IDS);
}
