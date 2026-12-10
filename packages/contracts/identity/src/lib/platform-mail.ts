/** Thư hệ thống (SMTP) ở cổng quản trị nền tảng: xem cấu hình đang chạy và gửi thư thử. Chỉ super admin. */
export const PLATFORM_MAIL_ENDPOINT = '/api/platform/v1/mail';
export const PLATFORM_MAIL_TEST_ENDPOINT = '/api/platform/v1/mail/test';

/** Cấu hình SMTP đọc từ biến môi trường của `api`; không có tài khoản hay mật khẩu. */
export interface PlatformMailStatus {
  readonly configured: boolean;
  readonly host?: string;
  readonly port?: number;
  /** `true`: TLS ngay từ đầu; `false`: STARTTLS bắt buộc. */
  readonly secure?: boolean;
  readonly from?: string;
  /** Có đăng nhập SMTP hay không. */
  readonly authenticated?: boolean;
}

export interface PlatformMailTestRequest {
  readonly to: string;
}

export interface PlatformMailTestResponse {
  readonly messageId: string;
}

export function isPlatformMailStatus(value: unknown): value is PlatformMailStatus {
  return typeof value === 'object' && value !== null && typeof (value as { configured?: unknown }).configured === 'boolean';
}
