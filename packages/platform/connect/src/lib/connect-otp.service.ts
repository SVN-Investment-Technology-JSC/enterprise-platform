import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  CONNECT_LIMIT_OTP_DAY,
  CONNECT_LIMIT_OTP_MONTH,
  normalizePhone,
  normalizeTenantCode,
  OTP_CODE_LENGTH,
  type OtpChannel,
  type OtpSettings,
  type RequestOtpBody,
  type RequestOtpResponse,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, HttpException, HttpStatus, Logger, NotFoundException } from '@nestjs/common';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import type { RateStore } from './connect-rate-limiter.js';
import type { ConnectPlatformStore, IdentityRow, OtpRow, TenantRef } from './connect-platform-store.js';
import type { ConnectSecrets } from './connect-secrets.js';
import * as store from './connect-store.js';
import { sha256 } from './connect-store.js';
import type { OtpProvider } from './otp-providers.js';
import { isPersonalTenant } from './connect-personal-space.js';

/** Điểm cắm captcha (Turnstile). Chưa cấu hình thì `siteKey = null` và `check` không làm gì. */
/**
 * Nhóm IP để giới hạn tốc độ: IPv4 giữ nguyên; IPv6 gom theo /64 (một thuê bao có cả dải /64 nên đổi địa chỉ trong dải không né được giới hạn).
 */
export function ipBucket(ip: string): string {
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(8 - left.length - right.length, 0)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}/64`;
}

/** Địa chỉ đã che để hiển thị cho người duyệt (203.0.113.x; IPv6 chỉ giữ 3 nhóm đầu). */
/**
 * IP gốc của client để LƯU (theo yêu cầu pháp lý: nhật ký truy cập có IP): `request.ip` đã lấy đúng IP thật qua `trust proxy` (xem apps/api main.ts);
 * bỏ tiền tố IPv4-mapped `::ffff:`, tối đa 64 ký tự; không có thì null.
 */
export function clientIp(ip: string | undefined | null): string | null {
  const value = (ip ?? '').trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  return value && value !== 'unknown' ? value.slice(0, 64) : null;
}

export function maskIp(ip: string): string {
  if (!ip) return '';
  if (ip.includes(':')) return `${ipBucket(ip).split(':').slice(0, 3).join(':')}::/48`;
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.x` : '';
}

export interface CaptchaGate {
  readonly siteKey: string | null;
  check(input: { token: unknown; ip: string; action: string; client?: string }): Promise<void>;
}

export interface OtpProviders {
  readonly zalo?: OtpProvider;
  readonly fake?: OtpProvider;
}

/** Trạng thái cấu hình kênh tại thời điểm gửi: Zalo OA đã cấu hình đủ và bật chưa. */
export interface ChannelAvailability {
  zaloReady(): Promise<boolean>;
}

const GENERIC_FAILURE = 'Mã xác nhận không đúng hoặc đã hết hạn.';

export const genericOtpFailure = (): HttpException => new HttpException({ statusCode: 400, code: 'OTP_INVALID', message: GENERIC_FAILURE }, HttpStatus.BAD_REQUEST);

/** Chọn kênh gửi mã. Chỉ có Zalo (và bản giả khi test): KHÔNG SMS, KHÔNG email. Không có kênh thì `none` (xác minh số bị ẩn, khách dùng link/QR). */
export function chooseChannel(input: { settings: OtpSettings; zaloReady: boolean; fake: boolean }): OtpChannel {
  if (input.fake) return 'fake';
  if (input.settings.zaloEnabled && input.zaloReady) return 'zalo';
  return 'none';
}

export interface OtpRequestContext {
  readonly ip: string;
  readonly userAgent: string;
  /** Yêu cầu đến từ app di động (header `x-connect-client: mobile`): app không giải được captcha trình duyệt nên đi đường hạn mức chặt hơn. */
  readonly app?: boolean;
}

/**
 * Hạn mức khi xin OTP từ app KHÔNG kèm captcha (chỉ áp khi máy chủ bật captcha): mỗi IP và mỗi số tối đa từng này mã mỗi giờ.
 * Header của app tự khai nên kẻ xấu giả được; vì vậy đường này chặt hơn hẳn đường có captcha (cùng chặn theo IP, số, giãn cách gửi lại).
 */
export const APP_OTP_NO_CAPTCHA_PER_IP_HOUR = 5;
export const APP_OTP_NO_CAPTCHA_PER_PHONE_HOUR = 3;

/** Có bỏ qua captcha cho yêu cầu này không: chỉ khi từ app, máy chủ đang bật captcha và yêu cầu không mang token captcha. */
export function skipsCaptchaForApp(input: { app: boolean | undefined; siteKey: string | null; token: unknown }): boolean {
  return input.app === true && input.siteKey !== null && (typeof input.token !== 'string' || input.token.trim() === '');
}

export interface RequestOtpResult extends RequestOtpResponse {
  readonly requestId: string;
}

interface IssueInput {
  readonly purpose: 'login' | 'change_phone' | 'change_phone_old' | 'delete' | 'upgrade';
  readonly tenant: TenantRef | null;
  readonly identity: IdentityRow | null;
  readonly accountId?: string;
  /** Số nhận mã. */
  readonly phone: string;
  readonly eligible: boolean;
  readonly invitationHash: string | null;
  readonly context: OtpRequestContext;
}

/**
 * Dịch vụ OTP ở MỨC DANH TÍNH (số điện thoại): xin mã (giới hạn, gửi qua Zalo) và đối chiếu mã. Phản hồi của "xin mã" GIỐNG HỆT dù danh tính có hay không, có gửi hay không
 * (chống dò tài khoản). Mã chỉ lưu dạng HMAC; mỗi mã thử tối đa N lần, dùng một lần, hết hạn theo cấu hình của super admin. Mã gắn với một doanh nghiệp (mã doanh nghiệp,
 * lời mời, nâng cấp tài khoản vãng lai) được tính vào hạn mức OTP ngày/tháng của doanh nghiệp đó.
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
    return this.secrets.hmac('ip', ipBucket(ip || 'unknown'));
  }

  hashPhone(phone: string): string {
    return this.secrets.hmac('identity-phone', phone);
  }

  async settingsFor(tenantId: string | null): Promise<OtpSettings> {
    const settings = await this.platform.settings();
    if (!tenantId) return settings;
    const override = await this.platform.tenantOverrides(tenantId);
    return {
      ...settings,
      otpTtlSeconds: override.otpTtlSeconds ?? settings.otpTtlSeconds,
      otpMaxAttempts: override.otpMaxAttempts ?? settings.otpMaxAttempts,
      otpResendSeconds: override.otpResendSeconds ?? settings.otpResendSeconds,
    };
  }

  /** Xác minh số điện thoại có dùng được không (Zalo OA đã cấu hình và bật): giao diện ẩn nút xác minh khi chưa. */
  async verificationAvailable(): Promise<boolean> {
    if (this.providers.fake) return true;
    const settings = await this.platform.settings();
    return settings.zaloEnabled && (await this.availability.zaloReady());
  }

  /**
   * Móc OTP của bước "Xác nhận số điện thoại" khi khách vào bằng link: CHỈ khi Zalo OA thật đã cấu hình và bật (kênh giả của bộ kiểm thử không tính). Bật thì đăng ký
   * tài khoản từ lời mời phải kèm mã OTP của chính số đó. Hiện OA chưa bật nên mặc định không có bước mã.
   */
  async signupOtpRequired(): Promise<boolean> {
    const settings = await this.platform.settings();
    return settings.zaloEnabled && (await this.availability.zaloReady());
  }

  /** Giới hạn "Bắt đầu" của khách vãng lai theo IP (dùng chung mọi replica) + captcha; ném 429 khi vượt. */
  async guestThrottle(token: unknown, context: OtpRequestContext, perHour: number): Promise<void> {
    await this.captcha.check({ token, ip: context.ip, action: 'connect-guest', client: context.userAgent.slice(0, 80) });
    const hit = await this.rates.hit(`guest:ip:${this.hashIp(context.ip)}`, 3600);
    if (hit.count > perHour) throw new HttpException({ statusCode: 429, code: 'GUEST_RATE_LIMITED', message: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.', retryAfterSeconds: hit.ttlSeconds }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /** Giới hạn dùng chung (ghép thiết bị...): ném 429 khi vượt `limit` trong `windowSeconds`. */
  async throttle(key: string, limit: number, windowSeconds: number): Promise<void> {
    const hit = await this.rates.hit(key, windowSeconds);
    if (hit.count > limit) throw new HttpException({ statusCode: 429, code: 'RATE_LIMITED', message: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.', retryAfterSeconds: hit.ttlSeconds }, HttpStatus.TOO_MANY_REQUESTS);
  }

  codeHash(requestId: string, code: string): string {
    return this.secrets.hmac('otp', `${requestId}:${code}`);
  }

  async tenantOrThrow(code: unknown): Promise<TenantRef> {
    const slug = normalizeTenantCode(code);
    const tenant = slug ? await this.platform.tenantBySlug(slug) : null;
    // Vùng Cá nhân (tenant hệ thống, phần W7) KHÔNG phải doanh nghiệp: mọi luồng của doanh nghiệp (trang mời, vào nhanh, đăng ký/nối tài khoản, đổi thẻ...) không thấy nó.
    if (!tenant || (await isPersonalTenant(tenant.id))) throw new NotFoundException('Không tìm thấy doanh nghiệp. Vui lòng kiểm tra mã doanh nghiệp.');
    try {
      await this.limits.assertFeature(tenant.id, 'feature.connect');
    } catch {
      throw new NotFoundException('Không tìm thấy doanh nghiệp. Vui lòng kiểm tra mã doanh nghiệp.');
    }
    return tenant;
  }

  /** Xin mã đăng nhập bằng SỐ ĐIỆN THOẠI (qua Zalo); `tenantCode`/`invitationCode` tuỳ chọn. */
  async request(body: RequestOtpBody, context: OtpRequestContext): Promise<RequestOtpResult> {
    if (body?.invitationCode && !body?.tenantCode) throw new BadRequestException('Thiếu mã doanh nghiệp của lời mời.');
    const tenant = body?.tenantCode ? await this.tenantOrThrow(body.tenantCode) : null;
    let phone = normalizePhone(body?.phone);
    // Lời mời cá nhân gắn sẵn số: khách không biết/không gõ lại số đầy đủ (trang chỉ hiện dạng che) → mã gửi tới số của lời mời; gõ số khác thì vẫn gửi số khác
    // (bước đăng ký sau đó sẽ từ chối 409 vì không khớp lời mời).
    if (!phone && tenant && body?.invitationCode) {
      const invitation = await store.usableInvitation(await this.databases.pool(tenant.id), sha256(String(body.invitationCode).trim()));
      phone = invitation ? normalizePhone(await store.invitationPhone(await this.databases.pool(tenant.id), invitation)) : null;
    }
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    const identity = await this.platform.identityByPhone(phone);
    let invitationHash: string | null = null;
    let invitationOk = false;
    if (tenant && body?.invitationCode) {
      invitationHash = sha256(String(body.invitationCode).trim());
      invitationOk = (await store.usableInvitation(await this.databases.pool(tenant.id), invitationHash)) !== null;
    }
    const eligible = (identity !== null && identity.status === 'active') || invitationOk;
    return this.issue({ purpose: 'login', tenant, identity: identity?.status === 'active' ? identity : null, phone, eligible, invitationHash: invitationOk ? invitationHash : null, context }, body?.captchaToken);
  }

  /** Xin mã cho thao tác nhạy cảm của danh tính đã đăng nhập: đổi số (mã tới SỐ MỚI) hoặc xoá danh tính (mã tới số hiện tại). */
  async requestForIdentity(identity: IdentityRow, purpose: 'change_phone' | 'change_phone_old' | 'delete', newPhone: unknown, context: OtpRequestContext, captchaToken?: unknown): Promise<RequestOtpResult> {
    let phone = identity.phone_e164;
    let eligible = true;
    if (purpose === 'change_phone') {
      const normalized = normalizePhone(newPhone);
      if (!normalized) throw new BadRequestException('Số điện thoại mới không hợp lệ.');
      phone = normalized;
      // Số đã thuộc danh tính khác: không gửi, phản hồi vẫn chung (không lộ số đã có người dùng).
      const other = await this.platform.identityByPhone(normalized);
      eligible = !other || other.id === identity.id ? normalized !== identity.phone_e164 : false;
    }
    return this.issue({ purpose, tenant: null, identity, phone, eligible, invitationHash: null, context }, captchaToken);
  }

  /** Khách vãng lai xác minh số điện thoại (tuỳ chọn) để nâng cấp tài khoản: mã tới số nhập vào, tính vào hạn mức OTP của doanh nghiệp. */
  async requestUpgrade(tenant: TenantRef, accountId: string, phone: string, context: OtpRequestContext, captchaToken?: unknown): Promise<RequestOtpResult> {
    return this.issue({ purpose: 'upgrade', tenant, identity: null, phone, eligible: true, invitationHash: null, context, accountId }, captchaToken);
  }

  /**
   * Cân bằng thời gian phản hồi: gửi OTP thật chậm hơn nhiều so với bỏ qua (số chưa có tài khoản), nên đo độ trễ sẽ dò được số nào đã có danh tính. Mọi phản hồi (thành công,
   * bỏ qua, hay lỗi giới hạn) đều đợi cho đủ `CONNECT_OTP_MIN_RESPONSE_MS` (mặc định 1500 ms ở production, 0 ở môi trường khác).
   */
  private async issue(input: IssueInput, captchaToken?: unknown): Promise<RequestOtpResult> {
    const started = Date.now();
    const minMs = Number(process.env['CONNECT_OTP_MIN_RESPONSE_MS'] ?? (process.env['NODE_ENV'] === 'production' ? 1500 : 0)) || 0;
    const wait = async () => {
      const remaining = minMs - (Date.now() - started);
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining + Math.floor(Math.random() * 100)));
    };
    try {
      const result = await this.issueNow(input, captchaToken);
      await wait();
      return result;
    } catch (error) {
      await wait();
      throw error;
    }
  }

  private async issueNow(input: IssueInput, captchaToken?: unknown): Promise<RequestOtpResult> {
    const { tenant, phone, context } = input;
    const appNoCaptcha = skipsCaptchaForApp({ app: context.app, siteKey: this.captcha.siteKey, token: captchaToken });
    if (!appNoCaptcha) await this.captcha.check({ token: captchaToken, ip: context.ip, action: 'connect-otp', client: context.userAgent.slice(0, 80) });
    const settings = await this.settingsFor(tenant?.id ?? null);
    const ipHash = this.hashIp(context.ip);
    const ip = clientIp(context.ip);
    const phoneHash = this.hashPhone(phone);
    const logTenant = tenant?.id ?? '00000000-0000-0000-0000-000000000000';
    const tail = phone.slice(-3);

    const lockTtl = await this.rates.flagTtl(`otp:lock:${phoneHash}`);
    if (lockTtl > 0) await this.tooMany(logTenant, ipHash, ip, phoneHash, tail, 'locked', lockTtl);
    // 1. Giới hạn theo IP, số điện thoại, giãn cách gửi lại: áp cho MỌI yêu cầu nên không tiết lộ danh tính có thật hay không.
    const ipHit = await this.rates.hit(`otp:ip:${ipHash}`, 3600);
    if (ipHit.count > settings.perIpHour) await this.tooMany(logTenant, ipHash, ip, phoneHash, tail, 'ip_limit', ipHit.ttlSeconds);
    const phoneHit = await this.rates.hit(`otp:phone:${phoneHash}`, 3600);
    if (phoneHit.count > settings.perPhoneHour) await this.tooMany(logTenant, ipHash, ip, phoneHash, tail, 'phone_limit', phoneHit.ttlSeconds);
    if (appNoCaptcha) {
      // Đường app không captcha: thêm hạn mức riêng, chặt hơn (đếm riêng nên không lấy mất lượt của web có captcha).
      const appIp = await this.rates.hit(`otp:app:ip:${ipHash}`, 3600);
      if (appIp.count > APP_OTP_NO_CAPTCHA_PER_IP_HOUR) await this.tooMany(logTenant, ipHash, ip, phoneHash, tail, 'app_ip_limit', appIp.ttlSeconds);
      const appPhone = await this.rates.hit(`otp:app:phone:${phoneHash}`, 3600);
      if (appPhone.count > APP_OTP_NO_CAPTCHA_PER_PHONE_HOUR) await this.tooMany(logTenant, ipHash, ip, phoneHash, tail, 'app_phone_limit', appPhone.ttlSeconds);
    }
    const spacing = `otp:resend:${phoneHash}`;
    if (!(await this.rates.setFlag(spacing, settings.otpResendSeconds))) {
      await this.tooMany(logTenant, ipHash, ip, phoneHash, tail, 'resend_too_soon', Math.max(1, await this.rates.flagTtl(spacing)));
    }

    // 2. Hạn mức OTP của doanh nghiệp (ngày, tháng) do super admin đặt, khi mã gắn với một doanh nghiệp.
    if (tenant) {
      try {
        await this.limits.assertWithin(tenant.id, CONNECT_LIMIT_OTP_DAY, 1);
        await this.limits.assertWithin(tenant.id, CONNECT_LIMIT_OTP_MONTH, 1);
      } catch (error) {
        if (error instanceof HttpException && error.getStatus() === 402) {
          await this.platform.logOtp({ tenantId: tenant.id, channel: 'none', outcome: 'throttled', phoneHash, phoneTail: tail, ipHash, ip, errorCode: 'tenant_quota', messageId: null }).catch(() => undefined);
          throw new HttpException({ statusCode: 429, code: 'OTP_QUOTA', message: 'Doanh nghiệp tạm thời chưa gửi thêm mã xác nhận được. Vui lòng thử lại sau hoặc liên hệ doanh nghiệp.' }, HttpStatus.TOO_MANY_REQUESTS);
        }
        throw error;
      }
    }

    const requestId = randomUUID();
    const channel: OtpChannel = input.eligible ? chooseChannel({ settings, zaloReady: await this.availability.zaloReady(), fake: Boolean(this.providers.fake) }) : 'none';
    const provider = channel === 'zalo' ? this.providers.zalo : channel === 'fake' ? this.providers.fake : undefined;
    const code = String(randomInt(0, 10 ** OTP_CODE_LENGTH)).padStart(OTP_CODE_LENGTH, '0');
    await this.platform.insertOtp({
      id: requestId, purpose: input.purpose, tenantId: tenant?.id ?? null, identityId: input.identity?.id ?? null, accountId: input.accountId ?? null, phone,
      channel: provider ? channel : 'none', invitationHash: input.invitationHash, codeHash: this.codeHash(requestId, provider ? code : randomUUID()), status: provider ? 'pending' : 'suppressed',
      maxAttempts: settings.otpMaxAttempts, ttlSeconds: settings.otpTtlSeconds, resendSeconds: settings.otpResendSeconds, ipHash, ip,
    });

    if (provider) {
      try {
        const sent = await provider.send({ requestId, tenantId: logTenant, tenantName: tenant?.name ?? 'ERP Connect', phoneE164: phone, code, ttlSeconds: settings.otpTtlSeconds });
        await this.platform.setOtpDelivery(requestId, sent.messageId, 'pending');
        if (tenant) await (await this.databases.pool(tenant.id)).query(`INSERT INTO connect_schema.otp_ledger (channel) VALUES ($1)`, [channel]).catch(() => undefined);
        await this.platform.logOtp({ tenantId: logTenant, channel, outcome: 'sent', phoneHash, phoneTail: tail, ipHash, ip, errorCode: null, messageId: sent.messageId }).catch(() => undefined);
      } catch (error) {
        // Không lộ lỗi gửi cho người gọi (có thể suy ra số có Zalo hay không); ghi nhật ký cho super admin xem.
        const errorCode = error instanceof Error && 'code' in error ? String((error as { code: unknown }).code).slice(0, 40) : 'send_error';
        this.logger.warn(`Gửi OTP (${channel}) lỗi: ${errorCode}`);
        await this.platform.setOtpDelivery(requestId, null, 'suppressed');
        await this.platform.logOtp({ tenantId: logTenant, channel, outcome: 'failed', phoneHash, phoneTail: tail, ipHash, ip, errorCode, messageId: null }).catch(() => undefined);
      }
    } else {
      await this.platform.logOtp({ tenantId: logTenant, channel: 'none', outcome: 'suppressed', phoneHash, phoneTail: tail, ipHash, ip, errorCode: input.eligible ? 'no_channel' : 'not_eligible', messageId: null }).catch(() => undefined);
    }
    return { requestId, expiresInSeconds: settings.otpTtlSeconds, resendAfterSeconds: settings.otpResendSeconds };
  }

  private async tooMany(tenantId: string, ipHash: string, ip: string | null, phoneHash: string, tail: string, reason: string, retryAfter: number): Promise<never> {
    await this.platform.logOtp({ tenantId, channel: 'none', outcome: 'throttled', phoneHash, phoneTail: tail, ipHash, ip, errorCode: reason, messageId: null }).catch(() => undefined);
    throw new HttpException({ statusCode: 429, code: 'OTP_RATE_LIMITED', message: 'Bạn yêu cầu mã quá nhanh. Vui lòng thử lại sau ít phút.', retryAfterSeconds: retryAfter }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /**
   * Đối chiếu mã. Mọi lý do thất bại (sai, hết hạn, đã dùng, đã khoá, yêu cầu không có thật, bị chặn gửi, sai mục đích) trả CÙNG một lỗi chung.
   * Trả hàng OTP đã khớp (CHƯA đánh dấu đã dùng: bước tạo phiên làm việc đó).
   */
  async check(requestId: unknown, code: unknown, purpose: OtpRow['purpose'], context: OtpRequestContext, identityId?: string): Promise<OtpRow> {
    const ipHit = await this.rates.hit(`otp:verify:ip:${this.hashIp(context.ip)}`, 600);
    if (ipHit.count > 40) throw new HttpException({ statusCode: 429, code: 'OTP_RATE_LIMITED', message: 'Bạn thử quá nhiều lần. Vui lòng thử lại sau ít phút.', retryAfterSeconds: ipHit.ttlSeconds }, HttpStatus.TOO_MANY_REQUESTS);
    if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId) || typeof code !== 'string' || !new RegExp(`^\\d{${OTP_CODE_LENGTH}}$`).test(code.trim())) throw genericOtpFailure();
    const row = await this.platform.otpById(requestId.toLowerCase());
    if (!row || row.purpose !== purpose || row.status === 'suppressed' || row.channel === 'none') throw genericOtpFailure();
    if (identityId !== undefined && row.identity_id !== identityId) throw genericOtpFailure();
    const attempt = await this.platform.consumeOtpAttempt(row.id);
    if (!attempt) throw genericOtpFailure();
    const given = Buffer.from(this.codeHash(row.id, code.trim()), 'utf8');
    const expected = Buffer.from(row.code_hash, 'utf8');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      // Sai quá số lần cho phép: khoá số này `lockSeconds` (không xin được mã mới trong thời gian đó).
      if (attempt.attempts >= attempt.max_attempts) await this.rates.setFlag(`otp:lock:${this.hashPhone(row.phone)}`, (await this.settingsFor(row.tenant_id)).lockSeconds);
      throw genericOtpFailure();
    }
    return attempt;
  }
}
