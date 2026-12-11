import { LOGIN_OPTIONS_ENDPOINT, parseLoginOptionsResponse, type LoginOptionsResponse } from '@enterprise-platform/contracts-identity';

/**
 * Cấu hình form đăng nhập (ô Turnstile, site key), đọc ở máy chủ mỗi lần mở trang nên đổi trên Coolify không cần build lại.
 * Chờ tối đa 1,5 giây; API lỗi hay chậm thì vẽ form không có ô xác minh (ở chế độ chạy thử API vẫn cho đăng nhập).
 */
export async function loadLoginOptions(fetcher: typeof fetch = fetch): Promise<LoginOptionsResponse> {
  const api = (process.env['API_BASE_URL'] ?? 'http://localhost:3333').trim().replace(/\/$/, '');
  try {
    const response = await fetcher(`${api}${LOGIN_OPTIONS_ENDPOINT}`, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    if (!response.ok) return { captcha: null };
    return parseLoginOptionsResponse(await response.json());
  } catch {
    return { captcha: null };
  }
}
