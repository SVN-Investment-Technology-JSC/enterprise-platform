import { MailDeliveryError, SmtpMailer, isEmailAddress } from '@enterprise-platform/adapter-mail';
import type {
  AuthenticatedPrincipal,
  PlatformAdminPrincipal,
  PlatformMailStatus,
  PlatformMailTestResponse,
} from '@enterprise-platform/contracts-identity';
import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PlatformIdentityService } from './platform-identity.service.js';

/** Mỗi super admin gửi tối đa chừng này thư thử trong 10 phút (chặn dùng nút này để rải thư). */
const TEST_MAIL_LIMIT = 10;
const TEST_MAIL_WINDOW_MS = 10 * 60_000;

/**
 * Thư hệ thống (SMTP) ở cổng quản trị nền tảng: xem cấu hình SMTP_* đang chạy trên `api` và gửi thư thử để kiểm trước khi
 * dùng cho mã xác minh (docs/smtp.md). Chỉ super admin; gửi thư cần CSRF.
 */
@Controller('platform/v1/mail')
export class PlatformMailController {
  private readonly logger = new Logger('PlatformMail');
  private readonly sent = new Map<string, number[]>();

  constructor(
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
    @Inject(SmtpMailer) private readonly mailer: SmtpMailer,
  ) {}

  @Get()
  async status(@Req() request: Request): Promise<PlatformMailStatus> {
    await this.platformAdmin(request);
    return this.mailer.status();
  }

  @Post('test')
  @HttpCode(200)
  async test(@Req() request: Request, @Body() body: unknown): Promise<PlatformMailTestResponse> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    const to = (body as { to?: unknown } | null)?.to;
    const recipient = typeof to === 'string' ? to.trim() : to;
    if (!isEmailAddress(recipient)) throw new BadRequestException('Địa chỉ nhận không hợp lệ.');
    if (!this.mailer.configured) throw new ConflictException('Chưa cấu hình máy chủ thư (SMTP_HOST, SMTP_FROM) trên service api.');
    this.throttle(admin.userId);
    const sentAt = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    try {
      const result = await this.mailer.send({
        to: recipient,
        subject: 'SVN ERP: thư thử cấu hình SMTP',
        text: `Đây là thư thử từ cổng quản trị SVN ERP.\nGửi lúc ${sentAt} bởi ${admin.email}.\nNhận được thư này là máy chủ thư đã cấu hình đúng.`,
      });
      this.logger.log(`Thư thử SMTP gửi tới ${recipient} bởi ${admin.email}.`);
      return result;
    } catch (error) {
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
