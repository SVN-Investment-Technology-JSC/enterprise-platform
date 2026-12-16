import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  CONNECT_LIMIT_OTP_DAY,
  CONNECT_LIMIT_OTP_MONTH,
  normalizeEmail,
  normalizePhone,
  normalizeTenantCode,
  OTP_CODE_LENGTH,
  type OtpChannel,
  type OtpSettings,
  type RequestOtpBody,
  type RequestOtpResponse,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, HttpException, HttpStatus, Logger, NotFoundException } from '@nestjs/common';
import type { ConnectPlatformStore, TenantRef } from './connect-platform-store.js';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import type { RateStore } from './connect-rate-limiter.js';
import type { ConnectSecrets } from './connect-secrets.js';
import * as store from './connect-store.js';
import { sha256 } from './connect-store.js';
import type { OtpProvider } from './otp-providers.js';

/** Điểm cắm captcha (Turnstile). Chưa cấu hình thì `siteKey = null` và `check` không làm gì. */
export interface CaptchaGate {
  readonly siteKey: string | null;
  check(input: { token: unknown; ip: string; action: string; client?: string }): Promise<void>;
}

export interface OtpProviders {
  readonly zalo?: OtpProvider;
  readonly email?: OtpProvider;
  readonly fake?: OtpProvider;
}

/** Trạng thái cấu hình các kênh tại thời điểm gửi (Zalo đã cấu hình đủ? SMTP có không?). */
export interface ChannelAvailability {
  zaloReady(): Promise<boolean>;
  emailReady(): boolean;
}

const GENERIC_FAILURE = 'Mã xác nhận không đúng hoặc đã hết hạn.';

export const genericOtpFailure = (): HttpException => new HttpException({ statusCode: 400, code: 'OTP_INVALID', message: GENERIC_FAILURE }, HttpStatus.BAD_REQUEST);

export function chooseChannel(input: { settings: OtpSettings; zaloReady: boolean; emailReady: boolean; hasEmail: boolean; fake: boolean }): OtpChannel {
  if (input.fake) return 'fake';
  if (input.settings.zaloEnabled && input.zaloReady) return 'zalo';
  if (input.settings.emailEnabled && input.emailReady && input.hasEmail) return 'email';
  return 'none';
}

export interface OtpRequestContext {
  readonly ip: string;
  readonly userAgent: string;
}

/**
 * Dịch vụ OTP: xin mã (giới hạn, chọn kênh, gửi) và đối chiếu mã. Phản hồi của "xin mã" GIỐNG HỆT dù tài khoản có hay không, kênh nào, có gửi hay không
 * (chống dò tài khoản). Mã chỉ lưu dạng HMAC; mỗi mã thử tối đa N lần, dùng một lần, hết hạn theo cấu hình của super admin.
 */
export class ConnectOtpService {
  private readonly logger = new Logger('ConnectOtp');

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly platform: ConnectPlatformStore,
    private readonly limits: ConnectLimits,
    private readonly rates: RateStore,
    private readonly secrets: ConnectSecrets,
    private readonly providers: OtpProviders,
    private readonly availability: ChannelAvailability,
    private readonly captcha: CaptchaGate,
  ) {}

  hashIp(ip: string): string {
    return this.secrets.hmac('ip', ip || 'unknown');
  }

  async settingsFor(tenantId: string): Promise<OtpSettings> {
    const [settings, override] = await Promise.all([this.platform.settings(), this.platform.tenantOverrides(tenantId)]);
    return {
      ...settings,
      otpTtlSeconds: override.otpTtlSeconds ?? settings.otpTtlSeconds,
      otpMaxAttempts: override.otpMaxAttempts ?? settings.otpMaxAttempts,
      otpResendSeconds: override.otpResendSeconds ?? settings.otpResendSeconds,
    };
  }

  codeHash(requestId: string, code: string): string {
    return this.secrets.hmac('otp', `${requestId}:${code}`);
  }

  private async tenant(code: unknown): Promise<TenantRef> {
    const slug = normalizeTenantCode(code);
    const tenant = slug ? await this.platform.tenantBySlug(slug) : null;
    if (!tenant) throw new NotFoundException('Không tìm thấy doanh nghiệp. Vui lòng kiểm tra mã doanh nghiệp.');
    return tenant;
  }

  async tenantOrThrow(code: unknown): Promise<TenantRef> {
    const tenant = await this.tenant(code);
    try {
      await this.limits.assertFeature(tenant.id, 'feature.connect');
    } catch {
      throw new NotFoundException('Không tìm thấy doanh nghiệp. Vui lòng kiểm tra mã doanh nghiệp.');
    }
    return tenant;
  }

  async request(body: RequestOtpBody, context: OtpRequestContext): Promise<RequestOtpResponse> {
    const phone = normalizePhone(body?.phone);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    const email = body?.email === undefined || body.email === '' ? null : normalizeEmail(body.email);
    if (body?.email && !email) throw new BadRequestException('Địa chỉ email không hợp lệ.');
    const tenant = await this.tenantOrThrow(body?.tenantCode);
    await this.captcha.check({ token: body?.captchaToken, ip: context.ip, action: 'connect-otp', client: context.userAgent.slice(0, 80) });

    const settings = await this.settingsFor(tenant.id);
    const ipHash = this.hashIp(context.ip);
    const phoneHash = this.secrets.hmac('phone', `${tenant.id}:${phone}`);

    // 1. Giới hạn theo IP, số điện thoại, giãn cách gửi lại: áp cho MỌI yêu cầu nên không tiết lộ tài khoản có thật hay không.
    const ipHit = await this.rates.hit(`otp:ip:${ipHash}`, 3600);
    if (ipHit.count > settings.perIpHour) await this.tooMany(tenant.id, ipHash, phoneHash, phone, 'ip_limit', ipHit.ttlSeconds);
    const phoneHit = await this.rates.hit(`otp:phone:${tenant.id}:${phoneHash}`, 3600);
    if (phoneHit.count > settings.perPhoneHour) await this.tooMany(tenant.id, ipHash, phoneHash, phone, 'phone_limit', phoneHit.ttlSeconds);
    const spacing = `otp:resend:${tenant.id}:${phoneHash}`;
    if (!(await this.rates.setFlag(spacing, settings.otpResendSeconds))) {
      await this.tooMany(tenant.id, ipHash, phoneHash, phone, 'resend_too_soon', Math.max(1, await this.rates.flagTtl(spacing)));
    }

    // 2. Hạn mức OTP của tenant (ngày, tháng) do super admin đặt.
    try {
      await this.limits.assertWithin(tenant.id, CONNECT_LIMIT_OTP_DAY, 1);
      await this.limits.assertWithin(tenant.id, CONNECT_LIMIT_OTP_MONTH, 1);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 402) {
        await this.platform.logOtp({ tenantId: tenant.id, channel: 'none', outcome: 'throttled', phoneHash, phoneTail: phone.slice(-3), ipHash, errorCode: 'tenant_quota', messageId: null }).catch(() => undefined);
        throw new HttpException({ statusCode: 429, code: 'OTP_QUOTA', message: 'Doanh nghiệp tạm thời chưa gửi thêm mã xác nhận được. Vui lòng thử lại sau hoặc liên hệ doanh nghiệp.' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      throw error;
    }

    const requestId = randomUUID();
    const db = await this.databases.pool(tenant.id);
    const account = await store.findAccountByIdentity(db, 'phone', phone);
    const blocked = account?.status === 'blocked';
    const invitation = body?.invitationCode ? await store.usableInvitation(db, sha256(String(body.invitationCode).trim())) : null;
    // Đăng ký mới chỉ qua lời mời hợp lệ; đăng nhập tài khoản có sẵn không cần lời mời.
    const eligible = !blocked && (account !== null || invitation !== null);
    const accountEmail = account ? await store.accountVerifiedEmail(db, account.id) : null;
    const emailTarget = account ? (accountEmail && (!email || email === accountEmail) ? accountEmail : null) : email;

    const fakeOn = Boolean(this.providers.fake);
    const channel = eligible
      ? chooseChannel({ settings, zaloReady: await this.availability.zaloReady(), emailReady: this.availability.emailReady(), hasEmail: emailTarget !== null, fake: fakeOn })
      : 'none';
    // Có thông tin nhưng không có kênh nào dùng được thì cũng im lặng như trường hợp không đủ điều kiện (phản hồi vẫn chung).
    const provider = channel === 'zalo' ? this.providers.zalo : channel === 'email' ? this.providers.email : channel === 'fake' ? this.providers.fake : undefined;
    const send = provider !== undefined;
    const code = String(randomInt(0, 10 ** OTP_CODE_LENGTH)).padStart(OTP_CODE_LENGTH, '0');
    await store.insertOtp(db, {
      id: requestId, tenantId: tenant.id, phone, email: emailTarget, channel: send ? channel : 'none', invitationId: invitation?.id ?? null,
      codeHash: this.codeHash(requestId, send ? code : randomUUID()), status: send ? 'pending' : 'suppressed', maxAttempts: settings.otpMaxAttempts,
      ttlSeconds: settings.otpTtlSeconds, resendSeconds: settings.otpResendSeconds, ipHash,
    });

    if (send && provider) {
      try {
        const sent = await provider.send({ requestId, tenantId: tenant.id, tenantName: tenant.name, phoneE164: phone, email: emailTarget, code, ttlSeconds: settings.otpTtlSeconds });
        await store.setOtpDelivery(db, requestId, sent.messageId, 'pending');
        await this.platform.logOtp({ tenantId: tenant.id, channel, outcome: 'sent', phoneHash, phoneTail: phone.slice(-3), ipHash, errorCode: null, messageId: sent.messageId }).catch(() => undefined);
      } catch (error) {
        // Không lộ lỗi gửi cho người gọi (có thể suy ra số có Zalo hay không); ghi nhật ký cho super admin xem.
        const errorCode = error instanceof Error && 'code' in error ? String((error as { code: unknown }).code).slice(0, 40) : 'send_error';
        this.logger.warn(`Gửi OTP (${channel}) lỗi cho tenant ${tenant.slug}: ${errorCode}`);
        await store.setOtpDelivery(db, requestId, null, 'suppressed');
        await this.platform.logOtp({ tenantId: tenant.id, channel, outcome: 'failed', phoneHash, phoneTail: phone.slice(-3), ipHash, errorCode, messageId: null }).catch(() => undefined);
      }
    } else {
      await this.platform.logOtp({ tenantId: tenant.id, channel: 'none', outcome: 'suppressed', phoneHash, phoneTail: phone.slice(-3), ipHash, errorCode: eligible ? 'no_channel' : 'not_eligible', messageId: null }).catch(() => undefined);
    }
    return { requestId, expiresInSeconds: settings.otpTtlSeconds, resendAfterSeconds: settings.otpResendSeconds };
  }

  private async tooMany(tenantId: string, ipHash: string, phoneHash: string, phone: string, reason: string, retryAfter: number): Promise<never> {
    await this.platform.logOtp({ tenantId, channel: 'none', outcome: 'throttled', phoneHash, phoneTail: phone.slice(-3), ipHash, errorCode: reason, messageId: null }).catch(() => undefined);
    throw new HttpException({ statusCode: 429, code: 'OTP_RATE_LIMITED', message: 'Bạn yêu cầu mã quá nhanh. Vui lòng thử lại sau ít phút.', retryAfterSeconds: retryAfter }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /**
   * Đối chiếu mã. Mọi lý do thất bại (sai, hết hạn, đã dùng, đã khoá, yêu cầu không có thật, bị chặn gửi) trả CÙNG một lỗi chung.
   * Trả hàng OTP đã khớp (CHƯA đánh dấu đã dùng: bước tạo phiên làm việc đó trong cùng giao dịch).
   */
  async check(tenantId: string, requestId: string, code: unknown, context: OtpRequestContext): Promise<store.OtpRow> {
    const ipHit = await this.rates.hit(`otp:verify:ip:${this.hashIp(context.ip)}`, 600);
    if (ipHit.count > 40) throw new HttpException({ statusCode: 429, code: 'OTP_RATE_LIMITED', message: 'Bạn thử quá nhiều lần. Vui lòng thử lại sau ít phút.', retryAfterSeconds: ipHit.ttlSeconds }, HttpStatus.TOO_MANY_REQUESTS);
    if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId) || typeof code !== 'string' || !new RegExp(`^\\d{${OTP_CODE_LENGTH}}$`).test(code.trim())) throw genericOtpFailure();
    const db = await this.databases.pool(tenantId);
    const row = await store.otpById(db, requestId.toLowerCase());
    if (!row || row.tenant_id !== tenantId || row.status === 'suppressed' || row.channel === 'none') throw genericOtpFailure();
    const attempt = await store.consumeOtpAttempt(db, row.id);
    if (!attempt) throw genericOtpFailure();
    const given = Buffer.from(this.codeHash(row.id, code.trim()), 'utf8');
    const expected = Buffer.from(row.code_hash, 'utf8');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw genericOtpFailure();
    return attempt;
  }
}
