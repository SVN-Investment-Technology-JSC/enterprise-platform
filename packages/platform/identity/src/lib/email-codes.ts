import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { MailDeliveryError, MailNotConfiguredError, MAIL_NOT_CONFIGURED_MESSAGE } from '@enterprise-platform/adapter-mail';
import { EMAIL_CODE_LENGTH } from '@enterprise-platform/contracts-identity';
import { BadGatewayException, BadRequestException, ConflictException, HttpException, HttpStatus, type Logger } from '@nestjs/common';
import { AuthRateLimiter } from './auth-rate-limiter.js';

/**
 * Phần dùng chung của mã xác nhận gửi qua email (email cá nhân, quên mật khẩu): sinh mã, băm, so mã, sinh mật khẩu mới, lỗi chung
 * và bộ giới hạn tần suất. Mã chỉ lưu dạng băm `sha256("<id yêu cầu>:<mã>")` (id ngẫu nhiên làm muối); không bao giờ ghi mã hay mật khẩu vào log.
 */

export const CODE_INVALID_MESSAGE = 'Mã không đúng hoặc đã hết hạn.';
export const SEND_LIMIT_MESSAGE = 'Đã gửi quá nhiều mã. Vui lòng thử lại sau ít phút.';
export const SEND_FAILED_MESSAGE = 'Không gửi được thư. Vui lòng thử lại sau.';
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function generateEmailCode(): string {
  return String(randomInt(0, 10 ** EMAIL_CODE_LENGTH)).padStart(EMAIL_CODE_LENGTH, '0');
}

export function hashEmailCode(requestId: string, code: string): string {
  return createHash('sha256').update(`${requestId.toLowerCase()}:${code}`).digest('hex');
}

export function sameHash(stored: string, candidate: string): boolean {
  const a = Buffer.from(stored.trim(), 'utf8');
  const b = Buffer.from(candidate, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function hashEmail(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%*-_+=?';
export const GENERATED_PASSWORD_LENGTH = 14;

/** Mật khẩu ngẫu nhiên 14 ký tự, có đủ chữ thường, chữ hoa, số và ký tự đặc biệt; bỏ ký tự dễ nhầm (0/O, 1/l/I). */
export function generatePassword(length = GENERATED_PASSWORD_LENGTH): string {
  const all = LOWER + UPPER + DIGITS + SYMBOLS;
  const chars = [LOWER, UPPER, DIGITS, SYMBOLS].map((set) => set[randomInt(set.length)] as string);
  while (chars.length < length) chars.push(all[randomInt(all.length)] as string);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j] as string, chars[i] as string];
  }
  return chars.join('');
}

export const codeInvalid = () => new BadRequestException({ code: 'CODE_INVALID', message: CODE_INVALID_MESSAGE });
export const mailNotConfigured = () => new ConflictException({ code: 'MAIL_NOT_CONFIGURED', message: MAIL_NOT_CONFIGURED_MESSAGE });
export const waitBeforeResend = (seconds: number) =>
  new HttpException({ statusCode: 429, code: 'RESEND_TOO_SOON', message: `Vui lòng đợi ${Math.max(1, seconds)} giây rồi gửi lại.` }, HttpStatus.TOO_MANY_REQUESTS);

/** Lỗi gửi thư → lỗi HTTP cho người dùng (chi tiết kỹ thuật chỉ ghi log, không có mã hay mật khẩu). */
export function mailFailure(error: unknown, logger: Logger, what: string): HttpException {
  if (error instanceof MailNotConfiguredError) return mailNotConfigured();
  if (error instanceof MailDeliveryError) {
    logger.warn(`${what}: gửi thư lỗi (${error.code ?? 'không rõ mã'}): ${error.message}`);
    return new BadGatewayException({ code: 'MAIL_DELIVERY_FAILED', message: SEND_FAILED_MESSAGE });
  }
  if (error instanceof HttpException) return error;
  logger.warn(`${what}: gửi thư lỗi: ${error instanceof Error ? error.message : String(error)}`);
  return new BadGatewayException({ code: 'MAIL_DELIVERY_FAILED', message: SEND_FAILED_MESSAGE });
}

const enabled = () => process.env.AUTH_RATE_LIMIT_ENABLED !== 'false';

/** Giới hạn GỬI mã: mỗi tài khoản/email tối đa 5 thư mỗi giờ, mỗi IP 30 thư mỗi giờ (mỗi lần gửi tính một lượt, kể cả tài khoản không có). */
export function defaultSendLimiter(): AuthRateLimiter {
  return new AuthRateLimiter({ enabled: enabled(), emailRule: { max: 5, windowMs: 60 * 60_000 }, ipRule: { max: 30, windowMs: 60 * 60_000 }, maxKeys: 10_000, dedupeMs: 0 });
}

/** Giới hạn NHẬP SAI mã theo IP (ngoài 5 lần sai mỗi mã): 30 lần sai mỗi 15 phút. */
export function defaultVerifyLimiter(): AuthRateLimiter {
  return new AuthRateLimiter({ enabled: enabled(), emailRule: { max: 30, windowMs: 15 * 60_000 }, ipRule: { max: 30, windowMs: 15 * 60_000 }, maxKeys: 10_000, dedupeMs: 0 });
}

/** Như `assertAllowed` của bộ giới hạn nhưng câu báo nói về việc gửi mã (không phải "đăng nhập sai"). */
export function assertWithin(limiter: AuthRateLimiter, scope: string, ip: string, key?: string, message = SEND_LIMIT_MESSAGE): void {
  try {
    limiter.assertAllowed(scope, ip, key);
  } catch (error) {
    if (error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS)
      throw new HttpException({ statusCode: 429, code: 'RATE_LIMITED', message }, HttpStatus.TOO_MANY_REQUESTS);
    throw error;
  }
}

export function missingTable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === '42P01' || code === '42703' || code === '3F000';
}

const SIGNATURE = '\n\nSVN ERP';

export function recoveryCodeMail(code: string): { subject: string; text: string } {
  return {
    subject: `SVN ERP: mã xác nhận email ${code}`,
    text: `Mã xác nhận email cá nhân: ${code}\nMã có hiệu lực 10 phút. Không chia sẻ mã này với ai.${SIGNATURE}`,
  };
}

export function forgotCodeMail(code: string): { subject: string; text: string } {
  return {
    subject: `SVN ERP: mã đặt lại mật khẩu ${code}`,
    text: `Mã đặt lại mật khẩu: ${code}\nMã có hiệu lực 10 phút. Không phải bạn yêu cầu thì bỏ qua thư này.${SIGNATURE}`,
  };
}

export function newPasswordMail(loginEmail: string, password: string): { subject: string; text: string } {
  return {
    subject: 'SVN ERP: mật khẩu mới',
    text: `Tài khoản: ${loginEmail}\nMật khẩu mới: ${password}\n\nHãy đổi mật khẩu sau khi đăng nhập (Tài khoản của tôi > Đổi mật khẩu).${SIGNATURE}`,
  };
}
