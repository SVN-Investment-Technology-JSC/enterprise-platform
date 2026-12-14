interface PrincipalBase {
  readonly userId: string;
  readonly sessionId: string;
  readonly email: string;
  readonly displayName: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

export interface PlatformAdminPrincipal extends PrincipalBase {
  readonly kind: 'platform-admin';
}

export interface TenantUserPrincipal extends PrincipalBase {
  /** Tên hiển thị theo khóa vai trò, để giao diện không phải in khóa `custom-<uuid>`. */
  readonly roleNames?: Readonly<Record<string, string>>;
  readonly moduleKeys?: readonly string[];
  /** Phạm vi dữ liệu theo action (xem `TenantAuthorization.permissionScopes`). */
  readonly permissionScopes?: import('./data-scope.js').PermissionScopes;
  readonly authorizationRevision?: string;
  readonly kind: 'tenant-user';
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly membershipId: string;
}

export type AuthenticatedPrincipal =
  | PlatformAdminPrincipal
  | TenantUserPrincipal;

export type LoginPortal = 'platform' | 'tenant';

export interface LoginRequest {
  readonly email: string;
  readonly password: string;
  readonly portal: LoginPortal;
  /** Mã Cloudflare Turnstile do trang đăng nhập web lấy. App và tích hợp chưa gắn Turnstile thì bỏ trống. */
  readonly captchaToken?: string;
}

/** Cấu hình công khai trang đăng nhập cần biết trước khi vẽ form (máy chủ web đọc ở mỗi lần mở trang). */
export const LOGIN_OPTIONS_ENDPOINT = '/api/auth/v1/login-options';

/** `action` của ô Turnstile ở form đăng nhập; API chỉ nhận mã có đúng action này. */
export const LOGIN_CAPTCHA_ACTION = 'login';

export interface LoginCaptchaOptions {
  readonly provider: 'turnstile';
  readonly siteKey: string;
  readonly action: string;
}

export interface LoginOptionsResponse {
  /** `null`: nền tảng chưa bật Turnstile, form đăng nhập không hiện ô xác minh. */
  readonly captcha: LoginCaptchaOptions | null;
}

/** Đọc phản hồi `LOGIN_OPTIONS_ENDPOINT`; sai hình dạng thì coi như chưa bật. */
export function parseLoginOptionsResponse(value: unknown): LoginOptionsResponse {
  const captcha = (value as { captcha?: unknown } | null)?.captcha as Partial<LoginCaptchaOptions> | null | undefined;
  if (
    !captcha ||
    captcha.provider !== 'turnstile' ||
    typeof captcha.siteKey !== 'string' ||
    !captcha.siteKey ||
    typeof captcha.action !== 'string' ||
    !captcha.action
  )
    return { captcha: null };
  return { captcha: { provider: 'turnstile', siteKey: captcha.siteKey, action: captcha.action } };
}

export interface LoginResponse {
  readonly principal: AuthenticatedPrincipal;
  readonly redirectTo: string;
}

export interface AccessDecisionRequest {
  readonly sessionId: string;
  readonly userId: string;
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly permission: string;
}

export interface AccessDecisionResponse {
  readonly allowed: boolean;
  readonly code?:
    | 'SESSION_INACTIVE'
    | 'MEMBERSHIP_INACTIVE'
    | 'MODULE_NOT_ENTITLED'
    | 'MODULE_ROLE_FORBIDDEN'
    | 'PERMISSION_DENIED';
  readonly principal?: TenantUserPrincipal;
  readonly database?: import('@enterprise-platform/contracts-tenancy').TenantDatabaseReference;
  readonly expiresAt?: string;
}
