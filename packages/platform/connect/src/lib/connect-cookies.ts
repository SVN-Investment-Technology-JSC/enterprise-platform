import { CUSTOMER_ACCESS_COOKIE, CUSTOMER_CSRF_COOKIE, CUSTOMER_REFRESH_COOKIE } from '@enterprise-platform/contracts-connect';
import type { Request, Response } from 'express';
import type { IssuedSession } from './connect-auth.service.js';
import { CUSTOMER_ACCESS_TTL_MS } from './customer-tokens.js';
import { SESSION_DAYS } from './connect-auth.service.js';

/** Cookie phiên khách: CHỈ thuộc host của cổng khách (không đặt Domain), tên riêng, SameSite=Strict, không dùng chung với cookie ERP. */
export function writeCustomerCookies(response: Response, issued: IssuedSession): void {
  const configured = process.env['AUTH_COOKIE_SECURE']?.trim().toLowerCase();
  const secure = configured ? configured === 'true' : process.env['NODE_ENV'] === 'production';
  const refreshAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
  response.cookie(CUSTOMER_ACCESS_COOKIE, issued.accessToken, { httpOnly: true, sameSite: 'strict', secure, path: '/', maxAge: CUSTOMER_ACCESS_TTL_MS });
  response.cookie(CUSTOMER_REFRESH_COOKIE, issued.refreshToken, { httpOnly: true, sameSite: 'strict', secure, path: '/api/connect/v1/auth', maxAge: refreshAge });
  response.cookie(CUSTOMER_CSRF_COOKIE, issued.response.csrfToken, { httpOnly: false, sameSite: 'strict', secure, path: '/', maxAge: refreshAge });
}

export function clearCustomerCookies(response: Response): void {
  response.clearCookie(CUSTOMER_ACCESS_COOKIE, { path: '/' });
  response.clearCookie(CUSTOMER_REFRESH_COOKIE, { path: '/api/connect/v1/auth' });
  response.clearCookie(CUSTOMER_CSRF_COOKIE, { path: '/' });
}

/** App di động gửi `x-connect-client: mobile` để nhận thẻ trong thân phản hồi (Bearer) thay vì chỉ cookie. */
export function wantsTokens(request: Request): boolean {
  return request.headers['x-connect-client'] === 'mobile';
}

export function requestContext(request: Request): { ip: string; userAgent: string } {
  return { ip: request.ip ?? 'unknown', userAgent: String(request.headers['user-agent'] ?? '').slice(0, 300) };
}
