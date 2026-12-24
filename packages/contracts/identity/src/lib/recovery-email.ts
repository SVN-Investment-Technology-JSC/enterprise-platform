/**
 * EMAIL CÁ NHÂN (email khôi phục) của nhân viên doanh nghiệp và QUÊN MẬT KHẨU bằng email đó. Web, mobile và trợ lý dùng chung
 * (docs/smtp.md mục "Email cá nhân và quên mật khẩu"). Lỗi trả `{ message }` tiếng Việt.
 */

/** Đã đăng nhập (phiên nhân viên): GET, PUT `{ email }`, DELETE. */
export const RECOVERY_EMAIL_ENDPOINT = '/api/platform/v1/me/recovery-email';
export const RECOVERY_EMAIL_VERIFY_ENDPOINT = '/api/platform/v1/me/recovery-email/verify';
export const RECOVERY_EMAIL_RESEND_ENDPOINT = '/api/platform/v1/me/recovery-email/resend';

/** Công khai (trang đăng nhập): `{ email }` là email đăng nhập, cùng trường với POST /api/auth/v1/login. */
export const PASSWORD_FORGOT_ENDPOINT = '/api/auth/v1/password/forgot';
export const PASSWORD_FORGOT_VERIFY_ENDPOINT = '/api/auth/v1/password/forgot/verify';
export const PASSWORD_FORGOT_RESEND_ENDPOINT = '/api/auth/v1/password/forgot/resend';

export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_TTL_SECONDS = 10 * 60;
export const EMAIL_CODE_RESEND_SECONDS = 60;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;

export interface RecoveryEmailState {
  /** Email cá nhân ĐÃ xác nhận (dùng để nhận mật khẩu mới); `null` khi chưa có. */
  readonly email: string | null;
  readonly verified: boolean;
  readonly verifiedAt: string | null;
  /** Email đang chờ nhập mã (đổi email: email cũ vẫn dùng cho tới khi email mới được xác nhận). */
  readonly pendingEmail: string | null;
  /** Mã đang chờ nhập của `pendingEmail` (còn hạn) để nhập tiếp sau khi tải lại trang; `null` khi không có. */
  readonly pendingRequestId: string | null;
  readonly expiresInSeconds: number | null;
  readonly resendAfterSeconds: number | null;
}

export interface RecoveryEmailCodeSent {
  readonly requestId: string;
  readonly maskedEmail: string;
  readonly expiresInSeconds: number;
  readonly resendAfterSeconds: number;
}

export interface RecoveryEmailVerified {
  readonly email: string;
  readonly verified: true;
  readonly verifiedAt: string;
}

export interface PasswordForgotRequest {
  readonly email: string;
}

/** LUÔN trả khi email đúng định dạng: tài khoản không có hoặc chưa có email đã xác nhận thì `maskedEmail = null` và không gửi gì. */
export interface PasswordForgotResponse {
  readonly requestId: string;
  readonly maskedEmail: string | null;
  readonly expiresInSeconds: number;
  readonly resendAfterSeconds: number;
}

export interface PasswordForgotVerifyRequest {
  readonly requestId: string;
  readonly code: string;
}

export interface PasswordForgotVerifyResponse {
  readonly sent: true;
}

/** `ng***@gmail.com`: giữ tối đa 2 ký tự đầu của phần tên và cả tên miền. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const keep = local.length <= 2 ? 1 : 2;
  return `${local.slice(0, keep)}***${email.slice(at)}`;
}

export function isEmailCode(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(`^\\d{${EMAIL_CODE_LENGTH}}$`).test(value);
}
