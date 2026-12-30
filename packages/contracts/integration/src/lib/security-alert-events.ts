/**
 * Cảnh báo bảo mật từ nhật ký hoạt động (docs/nhat-ky-hoat-dong.md). Worker phân tích `core_schema.audit_events` của từng doanh nghiệp,
 * ghi sự kiện `core.security.alert` vào outbox của doanh nghiệp đó; notification-worker tạo thông báo chuông/đẩy cho người trong
 * `userIds` (chính người dùng bị ảnh hưởng và/hoặc quản trị doanh nghiệp).
 */
export const CORE_SECURITY_ALERT = 'core.security.alert';

export type SecurityAlertKind = 'failed_logins' | 'new_device' | 'mass_export' | 'chain_broken';

export interface SecurityAlertPayload {
  readonly alertId: string;
  readonly kind: SecurityAlertKind;
  readonly title: string;
  readonly body: string;
  readonly userIds: readonly string[];
  /** Người bị ảnh hưởng (null với cảnh báo chung như nhật ký bị sửa). */
  readonly subjectUserId: string | null;
  readonly deepLink: string;
  readonly actorUserId: null;
}

/** Trang "Lịch sử hoạt động" của chính người dùng (web, mobile, trợ lý cùng hiểu). */
export const SECURITY_ALERT_SELF_LINK = '/account/activity';
/** Trang "Nhật ký hoạt động" của quản trị doanh nghiệp. */
export const SECURITY_ALERT_ADMIN_LINK = '/audit';
