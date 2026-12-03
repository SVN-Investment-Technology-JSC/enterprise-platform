import type { Response } from 'express';

export const ACCESS_COOKIE = 'ep_access';
export const REFRESH_COOKIE = 'ep_refresh';
export const CSRF_COOKIE = 'ep_csrf';
/** Thời điểm access token hết hạn (epoch ms) cho trình duyệt hẹn giờ làm mới; không phải bí mật nên không httpOnly. */
export const ACCESS_EXPIRY_COOKIE = 'ep_access_exp';
const ACCESS_COOKIE_AGE = 60 * 60 * 1_000;
const REFRESH_COOKIE_AGE = 30 * 24 * 60 * 60 * 1_000;

/** Cookie phiên web, dùng chung cho đăng nhập, làm mới phiên và phiên cửa sổ chat của trợ lý máy tính. */
export function writeSessionCookies(response: Response, session: { accessToken: string; refreshToken: string; csrfToken: string }): void {
  const configuredSecure = process.env.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  if (configuredSecure && configuredSecure !== 'true' && configuredSecure !== 'false') {
    throw new Error('AUTH_COOKIE_SECURE must be either true or false.');
  }
  const secure = configuredSecure ? configuredSecure === 'true' : process.env.NODE_ENV === 'production';
  response.cookie(ACCESS_COOKIE, session.accessToken, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: ACCESS_COOKIE_AGE });
  response.cookie(REFRESH_COOKIE, session.refreshToken, { httpOnly: true, sameSite: 'lax', secure, path: '/api/auth', maxAge: REFRESH_COOKIE_AGE });
  response.cookie(CSRF_COOKIE, session.csrfToken, { httpOnly: false, sameSite: 'lax', secure, path: '/', maxAge: REFRESH_COOKIE_AGE });
  response.cookie(ACCESS_EXPIRY_COOKIE, String(Date.now() + ACCESS_COOKIE_AGE), { httpOnly: false, sameSite: 'lax', secure, path: '/', maxAge: REFRESH_COOKIE_AGE });
}
