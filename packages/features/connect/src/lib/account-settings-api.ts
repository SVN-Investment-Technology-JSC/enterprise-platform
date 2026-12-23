import {
  CUSTOMER_CSRF_COOKIE,
  CUSTOMER_CSRF_HEADER,
  normalizeAccountPrivacy,
  type ChangeConnectAccountPhoneBody,
  type ConnectAccountCompany,
  type ConnectAccountCompanyTokenResponse,
  type ConnectAccountLoginMethods,
  type ConnectAccountMeResponse,
  type ConnectAccountPrivacy,
  type ConnectAccountProfile,
  type ConnectAccountSessionRow,
  type ConnectAccountTerms,
  type ConnectClearAllResponse,
  type ConnectPrivacyState,
  type ConnectStorageSummary,
  type DeleteConnectAccountBody,
  type SetConnectAccountPasswordBody,
  type UpdateConnectAccountBody,
  type UpdateConnectPrivacyBody,
} from '@enterprise-platform/contracts-connect';

/**
 * Máy khách của phần CÀI ĐẶT ở cổng khách (phần W1). Hai nhóm route:
 *  - `account/*` (phiên TÀI KHOẢN, cookie `ep_connect_id`; máy chủ ở phần W0, hợp đồng `connect-account.ts`): hồ sơ, ảnh, số đăng nhập, mật khẩu, quyền riêng tư,
 *    thoả thuận, phiên, phương thức đăng nhập, xoá tài khoản, đăng xuất, danh sách doanh nghiệp và đổi sang phiên doanh nghiệp;
 *  - route theo DOANH NGHIỆP (cookie `ep_connect`; phần W1): `me/privacy` (khách chưa có tài khoản), `chat/conversations/clear-all`, xuất PDF, `chat/storage`.
 * Không phụ thuộc `connect-api.ts` (kiểm thử giao diện giả lập từng tệp riêng). Đăng nhập/đăng ký/nhận tài khoản là `account-auth-api.ts` (phần W0).
 */
export const ACCOUNT_API_ROOT = '/api/connect/v1';

export class AccountApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'AccountApiError';
  }
}

function csrf(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CUSTOMER_CSRF_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(CUSTOMER_CSRF_COOKIE.length + 1)) : '';
}

async function call<T>(path: string, method: string, body?: unknown): Promise<T> {
  const form = typeof FormData !== 'undefined' && body instanceof FormData;
  const response = await fetch(`${ACCOUNT_API_ROOT}${path}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}), [CUSTOMER_CSRF_HEADER]: csrf() },
    ...(body === undefined ? {} : { body: form ? (body as FormData) : JSON.stringify(body) }),
  });
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[]; code?: string };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw new AccountApiError(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status, payload.code);
  }
  return payload as T;
}

/** Máy chủ có thể bọc kết quả (`{ account }`, `{ companies }`...) hoặc trả thẳng: nhận cả hai. */
const unwrap = <T,>(value: unknown, key: string): T => (value && typeof value === 'object' && key in (value as object) ? (value as Record<string, T>)[key] : (value as T));

export const accountApi = {
  /** Phiên tài khoản hiện có không: 401/403 (chưa có tài khoản, chỉ có phiên doanh nghiệp) → null; lỗi mạng/máy chủ cũ cũng coi như không có. */
  me: async (): Promise<ConnectAccountMeResponse | null> => {
    const read = async () => {
      const value = await call<ConnectAccountMeResponse>('/account/me', 'GET');
      return value && typeof value === 'object' && 'account' in value ? { ...value, privacy: normalizeAccountPrivacy(value.privacy) } : null;
    };
    try {
      return await read();
    } catch (cause) {
      // Thẻ tài khoản ngắn hạn hết hạn: làm mới bằng refresh token danh tính (cookie) rồi thử lại một lần.
      if (!(cause instanceof AccountApiError) || cause.status !== 401) return null;
      try {
        await call('/identity/refresh', 'POST');
        return await read();
      } catch {
        return null;
      }
    }
  },
  updateProfile: async (body: UpdateConnectAccountBody): Promise<ConnectAccountProfile> => unwrap<ConnectAccountProfile>(await call('/account/me', 'PATCH', body), 'account'),
  /** Ảnh đại diện (JPG/PNG ≤ 5 MB, đã cắt tròn ở máy): trả URL ảnh mới. */
  uploadAvatar: async (file: Blob, fileName = 'avatar.jpg'): Promise<string | null> => {
    const form = new FormData();
    form.append('file', file, fileName);
    const result = await call<{ avatarUrl?: string | null; account?: ConnectAccountProfile }>('/account/me/avatar', 'POST', form);
    return result?.avatarUrl ?? result?.account?.avatarUrl ?? null;
  },
  removeAvatar: (): Promise<void> => call('/account/me/avatar', 'DELETE'),
  /** Đổi số đăng nhập (cần mật khẩu). 409: số đã thuộc tài khoản khác. */
  changePhone: async (body: ChangeConnectAccountPhoneBody): Promise<ConnectAccountProfile> => unwrap<ConnectAccountProfile>(await call('/account/me/phone', 'PUT', body), 'account'),
  /** Đổi mật khẩu; các phiên KHÁC bị đăng xuất. */
  setPassword: (body: SetConnectAccountPasswordBody): Promise<void> => call('/account/password', 'PUT', body),
  privacy: async (): Promise<ConnectAccountPrivacy> => normalizeAccountPrivacy(unwrap(await call('/account/privacy', 'GET'), 'privacy')),
  updatePrivacy: async (body: UpdateConnectPrivacyBody): Promise<ConnectAccountPrivacy> => normalizeAccountPrivacy(unwrap(await call('/account/privacy', 'PUT', body), 'privacy')),
  terms: (): Promise<ConnectAccountTerms> => call('/account/terms', 'GET'),
  acceptTerms: (version: string): Promise<ConnectAccountTerms> => call('/account/terms/accept', 'POST', { version }),
  sessions: async (): Promise<ConnectAccountSessionRow[]> => unwrap<ConnectAccountSessionRow[]>(await call('/account/sessions', 'GET'), 'sessions') ?? [],
  revokeSession: (id: string): Promise<void> => call(`/account/sessions/${encodeURIComponent(id)}`, 'DELETE'),
  loginMethods: (): Promise<ConnectAccountLoginMethods> => call('/account/login-methods', 'GET'),
  /** Xoá tài khoản (gõ "XOÁ" + mật khẩu): rời mọi doanh nghiệp, xoá dữ liệu Cá nhân, thu hồi mọi phiên. */
  deleteAccount: (body: DeleteConnectAccountBody): Promise<void> => call('/account/delete', 'POST', body),
  logout: (): Promise<void> => call('/account/logout', 'POST'),
  companies: async (): Promise<ConnectAccountCompany[]> => unwrap<ConnectAccountCompany[]>(await call('/account/companies', 'GET'), 'companies') ?? [],
  /** Mở một doanh nghiệp: đổi phiên tài khoản lấy phiên doanh nghiệp (máy chủ đặt cookie `ep_connect`). */
  companyToken: (tenantCode: string): Promise<ConnectAccountCompanyTokenResponse> => call(`/account/companies/${encodeURIComponent(tenantCode)}/token`, 'POST'),
};

/** Route của phần W1 theo DOANH NGHIỆP đang mở (thẻ `cx1`). */
export const companySettingsApi = {
  privacy: async (): Promise<ConnectPrivacyState> => {
    const value = await call<ConnectPrivacyState>('/me/privacy', 'GET');
    return { ...value, privacy: normalizeAccountPrivacy(value.privacy) };
  },
  updatePrivacy: async (body: UpdateConnectPrivacyBody): Promise<ConnectPrivacyState> => {
    const value = await call<ConnectPrivacyState>('/me/privacy', 'PUT', body);
    return { ...value, privacy: normalizeAccountPrivacy(value.privacy) };
  },
  /** Tên hiển thị của khách trong doanh nghiệp này (khách chưa có tài khoản; có tài khoản thì đổi ở `account/me`). */
  updateName: (displayName: string): Promise<{ displayName: string }> => call('/me', 'PATCH', { displayName }),
  clearAll: (): Promise<ConnectClearAllResponse> => call('/chat/conversations/clear-all', 'POST'),
  storage: (limit = 100): Promise<ConnectStorageSummary> => call(`/chat/storage?limit=${limit}`, 'GET'),
  /** Đường tải PDF một cuộc trò chuyện (GET, cookie cùng host; trình duyệt tự tải về). */
  exportUrl: (conversationId: string): string => `${ACCOUNT_API_ROOT}/chat/conversations/${encodeURIComponent(conversationId)}/export.pdf`,
};
