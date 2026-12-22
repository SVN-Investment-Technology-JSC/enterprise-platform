import { CUSTOMER_ACCESS_COOKIE, CUSTOMER_CSRF_COOKIE, CUSTOMER_REFRESH_COOKIE, IDENTITY_ACCESS_COOKIE, IDENTITY_REFRESH_COOKIE } from '@enterprise-platform/contracts-connect';
import type { Request, Response } from 'express';
import { SESSION_DAYS, type IssuedIdentity, type IssuedSession } from './connect-auth.service.js';
import { CUSTOMER_ACCESS_TTL_MS } from './customer-tokens.js';

const DAY = 24 * 60 * 60 * 1000;

function secure(): boolean {
  const configured = process.env['AUTH_COOKIE_SECURE']?.trim().toLowerCase();
  return configured ? configured === 'true' : process.env['NODE_ENV'] === 'production';
}

/**
 * Cookie phiên khách: CHỈ thuộc host của cổng khách (không đặt Domain), tên riêng, SameSite=Strict, không dùng chung với cookie ERP.
 * Hai bộ: thẻ THEO TENANT (`ep_connect`, dùng cho API chat) và thẻ DANH TÍNH (`ep_connect_id`, chỉ để liệt kê/đổi doanh nghiệp).
 */
export function writeTenantCookies(response: Response, issued: IssuedSession): void {
  const flags = { httpOnly: true, sameSite: 'strict' as const, secure: secure() };
  const refreshAge = issued.sessionDays * DAY;
  response.cookie(CUSTOMER_ACCESS_COOKIE, issued.accessToken, { ...flags, path: '/', maxAge: CUSTOMER_ACCESS_TTL_MS });
  response.cookie(CUSTOMER_REFRESH_COOKIE, issued.refreshToken, { ...flags, path: '/api/connect/v1/auth', maxAge: refreshAge });
  response.cookie(CUSTOMER_CSRF_COOKIE, issued.response.csrfToken, { httpOnly: false, sameSite: 'strict', secure: secure(), path: '/', maxAge: refreshAge });
}

export function writeIdentityCookies(response: Response, issued: IssuedIdentity): void {
  const flags = { httpOnly: true, sameSite: 'strict' as const, secure: secure() };
  const refreshAge = SESSION_DAYS * DAY;
  response.cookie(IDENTITY_ACCESS_COOKIE, issued.accessToken, { ...flags, path: '/', maxAge: CUSTOMER_ACCESS_TTL_MS });
  response.cookie(IDENTITY_REFRESH_COOKIE, issued.refreshToken, { ...flags, path: '/api/connect/v1/identity', maxAge: refreshAge });
  response.cookie(CUSTOMER_CSRF_COOKIE, issued.response.csrfToken, { httpOnly: false, sameSite: 'strict', secure: secure(), path: '/', maxAge: refreshAge });
  if (issued.tenantSession) writeTenantCookies(response, { ...issued.tenantSession, response: { ...issued.tenantSession.response, csrfToken: issued.response.csrfToken } });
}

export function clearTenantCookies(response: Response): void {
  response.clearCookie(CUSTOMER_ACCESS_COOKIE, { path: '/' });
  response.clearCookie(CUSTOMER_REFRESH_COOKIE, { path: '/api/connect/v1/auth' });
}

export function clearIdentityCookies(response: Response): void {
  clearTenantCookies(response);
  response.clearCookie(IDENTITY_ACCESS_COOKIE, { path: '/' });
  response.clearCookie(IDENTITY_REFRESH_COOKIE, { path: '/api/connect/v1/identity' });
  response.clearCookie(CUSTOMER_CSRF_COOKIE, { path: '/' });
}

/** App di động gửi `x-connect-client: mobile` để nhận thẻ trong thân phản hồi (Bearer) thay vì chỉ cookie. */
export function wantsTokens(request: Request): boolean {
  return request.headers['x-connect-client'] === 'mobile';
}

export function requestContext(request: Request): { ip: string; userAgent: string; app: boolean } {
  return { ip: request.ip ?? 'unknown', userAgent: String(request.headers['user-agent'] ?? '').slice(0, 300), app: wantsTokens(request) };
}
