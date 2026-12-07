import { LOGIN_THEME_ENDPOINT, defaultLoginTheme, parseLoginThemeResponse, type LoginThemeResponse } from '@enterprise-platform/contracts-identity';

/**
 * Giao diện đăng nhập chung của nền tảng, đọc ở máy chủ trước khi vẽ trang để màu có ngay trong HTML đầu tiên (không nháy).
 * Chờ tối đa 1,5 giây; API lỗi, chậm hay chưa cấu hình thì dùng mặc định trong code, nên trang đăng nhập không bao giờ hỏng vì việc này.
 */
export async function loadLoginTheme(fetcher: typeof fetch = fetch): Promise<LoginThemeResponse> {
  const api = (process.env['API_BASE_URL'] ?? 'http://localhost:3333').trim().replace(/\/$/, '');
  try {
    const response = await fetcher(`${api}${LOGIN_THEME_ENDPOINT}`, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    if (!response.ok) return defaultLoginTheme();
    return parseLoginThemeResponse(await response.json());
  } catch {
    return defaultLoginTheme();
  }
}
