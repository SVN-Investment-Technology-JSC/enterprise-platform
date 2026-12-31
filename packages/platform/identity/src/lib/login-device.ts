import { createHash, randomBytes } from 'node:crypto';
import { LOGIN_DEVICE_COOKIE, LOGIN_DEVICE_HEADER, LOGIN_DEVICE_ID_PATTERN } from '@enterprise-platform/contracts-identity';
import type { Request, Response } from 'express';

/** Cookie mã thiết bị sống 2 năm, không bị xoá khi đăng xuất (đăng xuất chỉ xoá cookie phiên). */
const DEVICE_COOKIE_AGE = 2 * 365 * 24 * 60 * 60 * 1_000;

/** Cookie chỉ gửi qua HTTPS: `AUTH_COOKIE_SECURE` (true|false), mặc định bật khi chạy production. */
export function authCookieSecure(): boolean {
  const configured = process.env.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  if (configured && configured !== 'true' && configured !== 'false') throw new Error('AUTH_COOKIE_SECURE must be either true or false.');
  return configured ? configured === 'true' : process.env.NODE_ENV === 'production';
}

function valid(value: unknown): string | null {
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === 'string' && LOGIN_DEVICE_ID_PATTERN.test(text) ? text : null;
}

/**
 * Mã thiết bị của lần đăng nhập: app gửi header `x-ep-device` (mã cài đặt của app); trình duyệt (web, trợ lý máy tính) giữ cookie `ep_did` httpOnly. Trình duyệt chưa có
 * cookie (hoặc cookie hỏng) thì cấp mã mới ngay trong phản hồi này, kể cả khi đăng nhập sai, để lần sau nhận ra cùng thiết bị.
 */
export function ensureLoginDevice(request: Request | undefined, response: Response | undefined): string | null {
  if (!request) return null;
  const header = valid(request.headers?.[LOGIN_DEVICE_HEADER]);
  if (header) return header;
  const cookie = valid(request.cookies?.[LOGIN_DEVICE_COOKIE]);
  if (cookie) return cookie;
  if (!response || typeof response.cookie !== 'function') return null;
  const id = randomBytes(16).toString('base64url');
  response.cookie(LOGIN_DEVICE_COOKIE, id, { httpOnly: true, sameSite: 'lax', secure: authCookieSecure(), path: '/', maxAge: DEVICE_COOKIE_AGE });
  return id;
}

/** Dấu thiết bị ghi vào nhật ký (`detail.deviceId`): băm ngắn, không lưu mã thật (ai đọc nhật ký cũng không giả được cookie của máy khác). */
export function loginDeviceTag(id: string | null): string | null {
  return id ? createHash('sha256').update(`ep-login-device:${id}`).digest('hex').slice(0, 20) : null;
}
