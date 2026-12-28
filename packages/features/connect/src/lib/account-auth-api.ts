import type {
  ConnectAccountClaimBody,
  ConnectAccountLinkBody,
  ConnectAccountLinkResponse,
  ConnectAccountLoginBody,
  ConnectAccountLoginResponse,
  ConnectAccountMeResponse,
  ConnectAccountRegisterBody,
  ConnectAccountSessionResponse,
  ConnectAccountTerms,
  ConnectInviteLoginBody,
  ConnectInvitePhoneBody,
  ConnectInvitePhoneResponse,
  ConnectInviteResetPasswordBody,
  CustomerSessionResponse,
  RequestOtpResponse,
  ResolveInviteShortCodeResponse,
} from '@enterprise-platform/contracts-connect';
import { ConnectApiError, CUSTOMER_API_ROOT, customerFetch } from './connect-api';

/**
 * Gọi API TÀI KHOẢN khách dùng chung (slice W0: đăng nhập, đăng ký, nhận tài khoản, liên kết, đổi thẻ doanh nghiệp, mã mời gõ tay, thoả thuận).
 * Phần Cài đặt (hồ sơ, ảnh, số, mật khẩu, quyền riêng tư, phiên…) ở `account-settings-api.ts` (slice W1). Mobile gọi cùng các route này (docs/svn-connect-mau/w0.md).
 */

/** Lỗi có `code` máy chủ trả (`CONNECT_ACCOUNT_ERRORS`: phone_taken, terms_outdated…). */
export class ConnectAccountApiError extends ConnectApiError {
  constructor(
    message: string,
    status: number,
    readonly code: string | null,
  ) {
    super(message, status);
    this.name = 'ConnectAccountApiError';
  }
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[]; code?: string };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw new ConnectAccountApiError(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status, typeof payload.code === 'string' ? payload.code : null);
  }
  return payload as T;
}

const call = <T,>(path: string, method = 'GET', body?: unknown) =>
  customerFetch(`${CUSTOMER_API_ROOT}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));

export const accountAuthApi = {
  /** Ô đăng nhập chung trên cổng khách (đặt cookie tài khoản). Trang ERP dùng `handoff: true` (xem login-form của apps/web). */
  login: (body: ConnectAccountLoginBody) => call<ConnectAccountLoginResponse>('/account/login', 'POST', body),
  /** `/dang-nhap#<mã>`: đổi mã một lần từ trang ERP lấy phiên tài khoản. */
  handoff: (code: string) => call<ConnectAccountSessionResponse>('/account/handoff', 'POST', { code }),
  /** Tạo tài khoản từ lời mời; vào luôn doanh nghiệp (cookie doanh nghiệp đã đặt). 409 `phone_taken` / `terms_outdated`. */
  register: (body: ConnectAccountRegisterBody) => call<ConnectAccountSessionResponse>('/account/register', 'POST', body),
  /** Trang mời, bước "Xác nhận số điện thoại": số có tài khoản chưa, lời mời gắn sẵn số không, cần OTP không. */
  invitePhone: (body: ConnectInvitePhoneBody) => call<ConnectInvitePhoneResponse>('/account/invite/phone', 'POST', body),
  /** Trang mời, số đã có tài khoản: đăng nhập bằng mật khẩu và áp lời mời (cookie tài khoản + doanh nghiệp). */
  inviteLogin: (body: ConnectInviteLoginBody) => call<ConnectAccountSessionResponse>('/account/invite/login', 'POST', body),
  /** Trang mời, "Quên mật khẩu" bằng link doanh nghiệp cấp cho đúng tài khoản. 403 `reset_not_allowed`. */
  inviteResetPassword: (body: ConnectInviteResetPasswordBody) => call<ConnectAccountSessionResponse>('/account/invite/reset-password', 'POST', body),
  /** Xin mã OTP (Zalo) cho bước xác nhận số khi nền tảng bật OTP; lời mời gắn sẵn số thì bỏ `phone`. Phản hồi chung (chống dò). */
  requestOtp: (body: { tenantCode: string; invitationCode: string; phone?: string; captchaToken?: string }) => call<RequestOtpResponse>('/auth/otp/request', 'POST', body),
  /** Đang ở phiên doanh nghiệp (vào bằng link): tạo tài khoản, hoặc `existing` để nối vào tài khoản đã có. */
  claim: (body: ConnectAccountClaimBody) => call<ConnectAccountSessionResponse>('/account/claim', 'POST', body),
  /** Đang đăng nhập tài khoản, mở lời mời của doanh nghiệp khác: nối vào và nhận phiên doanh nghiệp đó. */
  link: (body: ConnectAccountLinkBody) => call<ConnectAccountLinkResponse>('/account/link', 'POST', body),
  /** Thẻ tài khoản → phiên của một doanh nghiệp đã nối. */
  companyToken: (tenantCode: string) => call<CustomerSessionResponse>(`/account/companies/${encodeURIComponent(tenantCode)}/token`, 'POST'),
  /** Mã mời gõ tay (ABC-7K2Q) → đường dẫn mở lời mời. Sai/hết hạn: 404. */
  resolveInviteCode: (code: string) => call<ResolveInviteShortCodeResponse>('/invite-code/resolve', 'POST', { code }),
  /** Thoả thuận hiện hành (không cần đăng nhập). */
  currentTerms: () => call<ConnectAccountTerms>('/account/terms/current'),
  logout: () => call<void>('/account/logout', 'POST'),
  /**
   * Phiên tài khoản hiện tại của trình duyệt (null khi chưa đăng nhập). Thẻ ngắn hạn hết hạn thì làm mới một lần qua `identity/refresh` (cookie refresh của phiên tài khoản
   * chỉ gửi tới đường dẫn đó).
   */
  current: async (): Promise<ConnectAccountMeResponse | null> => {
    try {
      return await call<ConnectAccountMeResponse>('/account/me');
    } catch (cause) {
      if (!(cause instanceof ConnectApiError) || cause.status !== 401) throw cause;
    }
    try {
      await call<unknown>('/identity/refresh', 'POST');
      return await call<ConnectAccountMeResponse>('/account/me');
    } catch (cause) {
      if (cause instanceof ConnectApiError && cause.status < 500) return null;
      throw cause;
    }
  },
};

/** Đường dẫn trong cổng sau khi vào một doanh nghiệp (mở sẵn hội thoại/nhóm vừa vào nếu có). */
export function companyHomePath(tenantCode: string, joinedConversationId?: string | null): string {
  return joinedConversationId ? `/${tenantCode}?c=${encodeURIComponent(joinedConversationId)}` : `/${tenantCode}`;
}
