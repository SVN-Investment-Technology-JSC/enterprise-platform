import { MailDeliveryError, MailNotConfiguredError, SmtpMailer, isEmailAddress } from '@enterprise-platform/adapter-mail';
import type {
  AuthenticatedPrincipal,
  PlatformAdminPrincipal,
  PlatformMailSettings,
  PlatformMailTestResponse,
  SavePlatformMailSettingsRequest,
} from '@enterprise-platform/contracts-identity';
import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Put,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { mailNotConfigured } from './email-codes.js';
import { PlatformIdentityService } from './platform-identity.service.js';
import { SystemMailSettingsService } from './system-mail-settings.js';

/** Mỗi super admin gửi tối đa chừng này thư thử trong 10 phút (chặn dùng nút này để rải thư). */
const TEST_MAIL_LIMIT = 10;
const TEST_MAIL_WINDOW_MS = 10 * 60_000;

/**
 * Thư hệ thống (SMTP) ở cổng quản trị nền tảng: xem/sửa cấu hình (DB nền tảng, không có thì biến SMTP_* của `api`) và gửi thư thử
 * (docs/smtp.md). Chỉ super admin; ghi cần CSRF. Mật khẩu SMTP chỉ ghi, không bao giờ trả ra.
 */
@Controller('platform/v1/platform-settings/mail')
export class PlatformMailController {
  private readonly logger = new Logger('PlatformMail');
  private readonly sent = new Map<string, number[]>();

  constructor(
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
    @Inject(SmtpMailer) private readonly mailer: SmtpMailer,
    @Inject(SystemMailSettingsService) private readonly settings: SystemMailSettingsService,
  ) {}

  @Get()
  async get(@Req() request: Request): Promise<PlatformMailSettings> {
    await this.platformAdmin(request);
    return this.settings.settings();
  }

  @Put()
  async save(@Req() request: Request, @Body() body: unknown): Promise<PlatformMailSettings> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    if (typeof body !== 'object' || body === null || Array.isArray(body))
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Dữ liệu không hợp lệ.' });
    const saved = await this.settings.save(body as SavePlatformMailSettingsRequest, admin.userId);
    this.logger.log(`Cấu hình thư hệ thống được ${admin.email} lưu (máy chủ ${saved.host}:${saved.port}).`);
    return saved;
  }

  @Post('test')
  @HttpCode(200)
  async test(@Req() request: Request, @Body() body: unknown): Promise<PlatformMailTestResponse> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    const to = (body as { to?: unknown } | null)?.to;
    const recipient = typeof to === 'string' ? to.trim() : to;
    if (!isEmailAddress(recipient)) throw new BadRequestException('Địa chỉ nhận không hợp lệ.');
    if (!(await this.mailer.isConfigured())) throw mailNotConfigured();
    this.throttle(admin.userId);
    const sentAt = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    try {
      const result = await this.mailer.send({
        to: recipient,
        subject: 'SVN ERP: thư thử cấu hình SMTP',
        text: `Đây là thư thử từ cổng quản trị SVN ERP.\nGửi lúc ${sentAt} bởi ${admin.email}.\nNhận được thư này là máy chủ thư đã cấu hình đúng.`,
      });
      this.logger.log(`Thư thử SMTP gửi tới ${recipient} bởi ${admin.email}.`);
      return { ok: true, message: `Đã gửi thư thử tới ${recipient}.`, messageId: result.messageId };
    } catch (error) {
      if (error instanceof MailNotConfiguredError) throw mailNotConfigured();
      if (error instanceof MailDeliveryError) {
        this.logger.warn(`Thư thử SMTP lỗi (${error.code ?? 'không rõ mã'}): ${error.message}`);
        throw new BadGatewayException(error.message);
      }
      throw error;
    }
  }

  private throttle(userId: string): void {
    const now = Date.now();
    const recent = (this.sent.get(userId) ?? []).filter((at) => now - at < TEST_MAIL_WINDOW_MS);
    if (recent.length >= TEST_MAIL_LIMIT)
      throw new HttpException('Đã gửi nhiều thư thử. Vui lòng thử lại sau ít phút.', HttpStatus.TOO_MANY_REQUESTS);
    recent.push(now);
    this.sent.set(userId, recent);
  }

  private async platformAdmin(request: Request): Promise<PlatformAdminPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : (request.cookies?.['ep_access'] as string | undefined);
    if (!token) throw new UnauthorizedException();
    let principal: AuthenticatedPrincipal;
    try {
      principal = await this.identity.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedException();
    }
    if (principal.kind !== 'platform-admin') throw new ForbiddenException();
    return principal;
  }

  private requireCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || value !== request.cookies?.['ep_csrf']) throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
}
