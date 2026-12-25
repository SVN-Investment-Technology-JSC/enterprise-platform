/**
 * Thông báo hệ thống của Super admin (bảo trì, nghỉ lễ...). Bên phát là `packages/platform/identity` (DB nền tảng): mỗi doanh nghiệp
 * nhận MỘT sự kiện `platform.announcement.published` (tenantId của doanh nghiệp đó), ghi vào outbox nền tảng cùng giao dịch với dòng
 * lịch sử `subscription_schema.platform_announcements`. notification-worker tạo thông báo chuông cho mọi người dùng đang hoạt động
 * của doanh nghiệp; lỗi ở một doanh nghiệp không chặn doanh nghiệp khác vì mỗi doanh nghiệp là một sự kiện riêng.
 */
export const PLATFORM_ANNOUNCEMENT_PUBLISHED = 'platform.announcement.published';

export type PlatformAnnouncementEventKind = 'maintenance' | 'holiday' | 'other';

export interface PlatformAnnouncementPublishedPayload {
  readonly announcementId: string;
  readonly kind: PlatformAnnouncementEventKind;
  readonly title: string;
  readonly body: string;
  /** Super admin không phải người dùng của doanh nghiệp nên luôn null. */
  readonly actorUserId: null;
}

/**
 * Liên kết mở nội dung đầy đủ: Bảng điều khiển (luôn có, mobile và trợ lý đều hiểu) kèm `?announcement=<id>`; trang web mở hộp xem.
 * Tên tham số phải khớp `PLATFORM_ANNOUNCEMENT_QUERY` của contracts-identity.
 */
export function platformAnnouncementDeepLink(announcementId: string): string {
  return `/dashboard?announcement=${encodeURIComponent(announcementId)}`;
}
