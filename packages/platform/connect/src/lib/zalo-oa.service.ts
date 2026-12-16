import { randomUUID } from 'node:crypto';
import type { SaveZaloOaBody, ZaloOaStatus } from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import type { ConnectPlatformStore, OaRow } from './connect-platform-store.js';
import type { ConnectSecrets } from './connect-secrets.js';
import { ZaloApiError, type ZaloOaClient } from './zalo-oa-client.js';
import type { ZaloOtpSender } from './otp-providers.js';

/** Làm mới access token khi còn dưới ngần này (access token Zalo sống khoảng 25 giờ; làm mới từ rất sớm để lệch lịch vẫn an toàn). */
const REFRESH_AHEAD_MS = 2 * 60 * 60 * 1000;
/** Cảnh báo khi refresh token sắp hết hạn (Zalo cấp refresh token sống khoảng 3 tháng); chỉ để nhắc, không dùng để chặn. */
const REFRESH_TOKEN_WARN_AGE_MS = 80 * 24 * 60 * 60 * 1000;
const CLEAN = /^[\w.-]{0,64}$/;

const text = (value: unknown, label: string, max = 64): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadRequestException(`${label} không hợp lệ.`);
  const trimmed = value.trim();
  if (trimmed.length > max || (max === 64 && !CLEAN.test(trimmed))) throw new BadRequestException(`${label} không hợp lệ.`);
  return trimmed;
};

/**
 * Cấu hình và vòng đời token của Zalo OA CHUNG của hệ thống. Bí mật (app secret, refresh token, access token) mã hoá ở DB nền tảng,
 * không bao giờ trả ra API (chỉ trả trạng thái), không ghi log. Việc làm mới token khoá dòng cấu hình nên nhiều replica chạy cùng lúc vẫn an toàn.
 */
export class ZaloOaService implements ZaloOtpSender {
  private readonly logger = new Logger('ZaloOa');
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly store: ConnectPlatformStore,
    private readonly secrets: ConnectSecrets | undefined,
    private readonly client: ZaloOaClient,
    private readonly now: () => Date = () => new Date(),
    private readonly development = process.env['ZALO_ZNS_MODE'] === 'development',
  ) {}

  status(row?: OaRow): Promise<ZaloOaStatus> {
    return this.buildStatus(row);
  }

  private async buildStatus(given?: OaRow): Promise<ZaloOaStatus> {
    const row = given ?? (await this.store.oa());
    const now = this.now().getTime();
    const expires = row.access_token_expires_at?.getTime() ?? null;
    const hasSecret = Boolean(row.app_secret_cipher);
    const hasRefresh = Boolean(row.refresh_token_cipher);
    let lastError = row.last_error;
    if (!lastError && hasRefresh && row.refresh_token_obtained_at && now - row.refresh_token_obtained_at.getTime() > REFRESH_TOKEN_WARN_AGE_MS) {
      lastError = 'Refresh token sắp hết hạn (đã hơn 80 ngày chưa được cấp mới). Hãy lấy refresh token mới ở Zalo và nhập lại.';
    }
    return {
      configured: Boolean(row.app_id && row.oa_id && row.otp_template_id && hasSecret && hasRefresh),
      hasAppSecret: hasSecret,
      hasRefreshToken: hasRefresh,
      appId: row.app_id,
      oaId: row.oa_id,
      otpTemplateId: row.otp_template_id,
      otpParamName: row.otp_param_name,
      notifyTemplateId: row.notify_template_id, notifyParamName: row.notify_param_name, inviteTemplateId: row.invite_template_id, inviteNameParam: row.invite_name_param, inviteLinkParam: row.invite_link_param,
      accessTokenValid: expires !== null && expires > now,
      accessTokenExpiresAt: expires === null ? null : new Date(expires).toISOString(),
      lastRefreshedAt: row.last_refreshed_at?.toISOString() ?? null,
      lastError,
      lastErrorAt: row.last_error_at?.toISOString() ?? null,
      consecutiveFailures: row.consecutive_failures,
      encryptionReady: Boolean(this.secrets),
    };
  }

  /** Lưu cấu hình; ô secret bỏ trống = giữ nguyên. Không bao giờ trả secret. */
  async save(body: SaveZaloOaBody, adminId: string): Promise<ZaloOaStatus> {
    const plain = {
      appId: text(body.appId, 'App ID'),
      oaId: text(body.oaId, 'OA ID'),
      otpTemplateId: text(body.otpTemplateId, 'ID mẫu OTP'),
      otpParamName: text(body.otpParamName, 'Tên tham số mã OTP', 40),
      notifyTemplateId: text(body.notifyTemplateId, 'ID mẫu thông báo tin mới'),
      notifyParamName: text(body.notifyParamName, 'Tên tham số thông báo', 40),
      inviteTemplateId: text(body.inviteTemplateId, 'ID mẫu lời mời'),
      inviteNameParam: text(body.inviteNameParam, 'Tên tham số tên khách', 40),
      inviteLinkParam: text(body.inviteLinkParam, 'Tên tham số link', 40),
    };
    for (const key of ['notifyParamName', 'inviteNameParam', 'inviteLinkParam'] as const) {
      if (plain[key] !== undefined && !/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(plain[key] as string)) throw new BadRequestException('Tên tham số không hợp lệ.');
    }
    if (plain.otpParamName !== undefined && !/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(plain.otpParamName)) throw new BadRequestException('Tên tham số mã OTP không hợp lệ.');
    const appSecret = typeof body.appSecret === 'string' ? body.appSecret.trim() : '';
    const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
    if ((appSecret || refreshToken) && !this.secrets) {
      throw new ConflictException('Chưa đặt khoá mã hoá CONNECT_SECRET_KEY trên service api nên chưa lưu được bí mật của Zalo.');
    }
    if (appSecret.length > 256 || refreshToken.length > 2048) throw new BadRequestException('Giá trị bí mật quá dài.');
    await this.store.saveOaPlain(plain, adminId);
    if (appSecret && this.secrets) await this.store.saveAppSecret(this.secrets.encrypt(appSecret, 'zalo.app_secret'), adminId);
    if (refreshToken && this.secrets) await this.store.saveRefreshToken(this.secrets.encrypt(refreshToken, 'zalo.refresh_token'), adminId);
    return this.status();
  }

  /** `true` khi đủ thông tin để gửi tin (không chắc token còn dùng được). */
  async configured(): Promise<boolean> {
    return (await this.status()).configured && Boolean(this.secrets);
  }

  /** Access token còn dùng được; còn dưới 5 phút thì làm mới trước. */
  async accessToken(): Promise<string> {
    if (!this.secrets) throw new ConflictException('Chưa đặt khoá mã hoá CONNECT_SECRET_KEY.');
    const row = await this.store.oa();
    const expires = row.access_token_expires_at?.getTime() ?? 0;
    if (row.access_token_cipher && expires - this.now().getTime() > 5 * 60_000) return this.secrets.decrypt(row.access_token_cipher, 'zalo.access_token');
    return this.refreshNow();
  }

  /**
   * Làm mới token ngay (nút "Làm mới" và lịch tự động). Khoá dòng, kiểm lại sau khi giành khoá (replica khác có thể vừa làm xong), gọi Zalo, lưu cả refresh
   * token mới. Lỗi được ghi vào `last_error` (không kèm bí mật) rồi ném lại.
   */
  async refreshNow(force = false): Promise<string> {
    const secrets = this.secrets;
    if (!secrets) throw new ConflictException('Chưa đặt khoá mã hoá CONNECT_SECRET_KEY.');
    try {
      return await this.store.withOaLock(async (db, row) => {
        const expires = row.access_token_expires_at?.getTime() ?? 0;
        if (!force && row.access_token_cipher && expires - this.now().getTime() > 5 * 60_000) return secrets.decrypt(row.access_token_cipher, 'zalo.access_token');
        if (!row.app_id || !row.app_secret_cipher || !row.refresh_token_cipher) throw new ConflictException('Chưa nhập đủ App ID, App Secret và refresh token của Zalo OA.');
        const tokens = await this.client.refresh({
          appId: row.app_id,
          appSecret: secrets.decrypt(row.app_secret_cipher, 'zalo.app_secret'),
          refreshToken: secrets.decrypt(row.refresh_token_cipher, 'zalo.refresh_token'),
        });
        await this.store.storeTokens(db, {
          accessCipher: secrets.encrypt(tokens.accessToken, 'zalo.access_token'),
          refreshCipher: secrets.encrypt(tokens.refreshToken, 'zalo.refresh_token'),
          expiresAt: new Date(this.now().getTime() + tokens.expiresInSeconds * 1000),
        });
        return tokens.accessToken;
      });
    } catch (error) {
      if (!(error instanceof ConflictException)) {
        const message = error instanceof ZaloApiError ? error.message : 'Không làm mới được token Zalo OA.';
        this.logger.error(`Làm mới token Zalo OA lỗi: ${message}`);
        await this.store.recordOaError(message).catch(() => undefined);
      }
      throw error;
    }
  }

  async sendOtp(input: { readonly phoneE164: string; readonly code: string; readonly trackingId: string }): Promise<{ readonly messageId: string | null }> {
    const row = await this.store.oa();
    if (!row.otp_template_id) throw new ConflictException('Chưa nhập ID mẫu OTP của Zalo.');
    const attempt = async (token: string) =>
      this.client.sendOtp({
        accessToken: token, phoneE164: input.phoneE164, templateId: row.otp_template_id, paramName: row.otp_param_name || 'otp',
        code: input.code, trackingId: input.trackingId, development: this.development,
      });
    try {
      return await attempt(await this.accessToken());
    } catch (error) {
      if (error instanceof ZaloApiError && error.invalidToken) return attempt(await this.refreshNow(true));
      if (error instanceof ZaloApiError) await this.store.recordOaError(error.message).catch(() => undefined);
      throw error;
    }
  }

  /** Có thể gửi tin `notify` / `invite` (OA cấu hình đủ và mẫu tương ứng đã nhập). Chưa có thì giao diện ẩn nút và worker bỏ qua kênh Zalo. */
  async noticeReady(kind: 'notify' | 'invite'): Promise<boolean> {
    if (!(await this.configured())) return false;
    const row = await this.store.oa();
    return Boolean(kind === 'notify' ? row.notify_template_id : row.invite_template_id);
  }

  /** "Bạn có tin nhắn mới" (không kèm nội dung): tham số duy nhất là tên doanh nghiệp. */
  sendNewMessageNotice(input: { readonly phoneE164: string; readonly businessName: string; readonly trackingId: string }): Promise<{ readonly messageId: string | null }> {
    return this.sendNotice('notify', input.phoneE164, (row) => ({ [row.notify_param_name || 'name']: input.businessName.slice(0, 60) }), input.trackingId);
  }

  /** Lời mời vào chat qua Zalo: tên khách và link cá nhân. */
  sendInvite(input: { readonly phoneE164: string; readonly name: string; readonly link: string; readonly trackingId: string }): Promise<{ readonly messageId: string | null }> {
    return this.sendNotice('invite', input.phoneE164, (row) => ({ [row.invite_name_param || 'name']: input.name.slice(0, 60), [row.invite_link_param || 'link']: input.link }), input.trackingId);
  }

  private async sendNotice(kind: 'notify' | 'invite', phoneE164: string, data: (row: OaRow) => Record<string, string>, trackingId: string): Promise<{ readonly messageId: string | null }> {
    const row = await this.store.oa();
    const templateId = kind === 'notify' ? row.notify_template_id : row.invite_template_id;
    if (!templateId) throw new ConflictException('Chưa nhập ID mẫu Zalo cho loại tin này.');
    const attempt = (token: string) => this.client.sendTemplate({ accessToken: token, phoneE164, templateId, data: data(row), trackingId, development: this.development });
    try {
      return await attempt(await this.accessToken());
    } catch (error) {
      if (error instanceof ZaloApiError && error.invalidToken) return attempt(await this.refreshNow(true));
      if (error instanceof ZaloApiError) await this.store.recordOaError(error.message).catch(() => undefined);
      throw error;
    }
  }

  /** "Gửi thử" từ trang Super admin tới một số điện thoại (mã thử ngẫu nhiên, không gắn với phiên đăng nhập nào). */
  async sendTest(phoneE164: string): Promise<void> {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await this.sendOtp({ phoneE164, code, trackingId: `test-${randomUUID()}` });
  }

  /** Lịch tự làm mới: kiểm mỗi 10 phút, làm mới khi access token còn dưới 2 giờ. Có OA mới làm; lỗi chỉ ghi trạng thái. */
  start(intervalMs = 10 * 60_000): void {
    if (this.timer || !this.secrets) return;
    const tick = async () => {
      try {
        const row = await this.store.oa();
        if (!row.refresh_token_cipher || !row.app_secret_cipher) return;
        const expires = row.access_token_expires_at?.getTime() ?? 0;
        if (expires - this.now().getTime() > REFRESH_AHEAD_MS) return;
        await this.refreshNow();
      } catch {
        /* đã ghi last_error trong refreshNow */
      }
    };
    this.timer = setInterval(() => void tick(), intervalMs);
    this.timer.unref?.();
    setTimeout(() => void tick(), 15_000).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
