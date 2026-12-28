/**
 * Thư hệ thống (SMTP) ở cổng quản trị nền tảng: Super admin xem/sửa cấu hình và gửi thư thử. Cấu hình lưu ở DB nền tảng (mật khẩu mã hoá),
 * không có thì dùng biến `SMTP_*` của `api`. Chỉ super admin; ghi cần CSRF.
 */
export const PLATFORM_MAIL_SETTINGS_ENDPOINT = '/api/platform/v1/platform-settings/mail';
export const PLATFORM_MAIL_TEST_ENDPOINT = '/api/platform/v1/platform-settings/mail/test';

/** Nơi lấy cấu hình đang chạy: DB nền tảng (Super admin lưu), biến môi trường `SMTP_*`, hoặc chưa có. */
export type PlatformMailSource = 'database' | 'env' | 'none';
export const PLATFORM_MAIL_SOURCES: readonly PlatformMailSource[] = ['database', 'env', 'none'];

/** Cấu hình SMTP đang có hiệu lực; không bao giờ có mật khẩu. */
export interface PlatformMailSettings {
  readonly source: PlatformMailSource;
  /** Gửi được thư chưa (đủ máy chủ và địa chỉ gửi, mật khẩu giải mã được). */
  readonly configured: boolean;
  readonly host: string | null;
  readonly port: number | null;
  /** `true`: TLS ngay từ đầu (thường cổng 465); `false`: STARTTLS bắt buộc (thường cổng 587). */
  readonly secure: boolean;
  readonly user: string | null;
  readonly hasPassword: boolean;
  /** Địa chỉ gửi. */
  readonly from: string | null;
  /** Tên người gửi hiển thị. */
  readonly fromName: string | null;
  readonly updatedAt: string | null;
  /** Máy chủ có khoá mã hoá (`MAIL_SECRET_KEY`) để lưu mật khẩu SMTP chưa. */
  readonly encryptionReady: boolean;
  /** Có cấu hình trong DB nhưng không dùng được (vd. mật khẩu không giải mã được vì khoá đã đổi): câu báo cho Super admin. */
  readonly problem: string | null;
}

export interface SavePlatformMailSettingsRequest {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user?: string | null;
  /** Bỏ trống hoặc vắng = giữ mật khẩu cũ. Bỏ tài khoản (`user` rỗng) thì mật khẩu bị xoá theo. */
  readonly password?: string | null;
  readonly from: string;
  readonly fromName?: string | null;
}

export interface PlatformMailTestRequest {
  readonly to: string;
}

export interface PlatformMailTestResponse {
  readonly ok: true;
  readonly message: string;
  readonly messageId: string;
}

export function isPlatformMailSettings(value: unknown): value is PlatformMailSettings {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<PlatformMailSettings>;
  return (
    PLATFORM_MAIL_SOURCES.includes(item.source as PlatformMailSource) &&
    typeof item.configured === 'boolean' &&
    typeof item.hasPassword === 'boolean'
  );
}
