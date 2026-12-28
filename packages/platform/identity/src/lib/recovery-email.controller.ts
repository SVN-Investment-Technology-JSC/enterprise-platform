import type { RecoveryEmailCodeSent, RecoveryEmailState, RecoveryEmailVerified } from '@enterprise-platform/contracts-identity';
import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RecoveryEmailService } from './recovery-email.service.js';
import { TenantCoreAccess } from './tenant-core-access.js';

const clientIp = (request: Request) => request.ip ?? request.socket?.remoteAddress ?? 'unknown';

/**
 * Email cá nhân của chính mình (nhân viên doanh nghiệp, mọi người dùng đã đăng nhập; không cần quyền phân hệ). Web dùng cookie + CSRF,
 * mobile dùng Bearer (miễn CSRF như các route core khác).
 */
@Controller('platform/v1/me/recovery-email')
export class RecoveryEmailController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(RecoveryEmailService) private readonly recovery: RecoveryEmailService,
  ) {}

  @Get()
  async get(@Req() request: Request): Promise<RecoveryEmailState> {
    return this.recovery.get(await this.access.principal(request));
  }

  @Put()
  async request(@Req() request: Request, @Body() body: unknown): Promise<RecoveryEmailCodeSent> {
    const principal = await this.access.principal(request);
    this.access.requireCsrf(request);
    return this.recovery.request(principal, body, clientIp(request));
  }

  @Post('verify')
  @HttpCode(200)
  async verify(@Req() request: Request, @Body() body: unknown): Promise<RecoveryEmailVerified> {
    const principal = await this.access.principal(request);
    this.access.requireCsrf(request);
    return this.recovery.verify(principal, body, clientIp(request));
  }

  @Post('resend')
  @HttpCode(200)
  async resend(@Req() request: Request, @Body() body: unknown): Promise<RecoveryEmailCodeSent> {
    const principal = await this.access.principal(request);
    this.access.requireCsrf(request);
    return this.recovery.resend(principal, body, clientIp(request));
  }

  @Delete()
  @HttpCode(204)
  async remove(@Req() request: Request): Promise<void> {
    const principal = await this.access.principal(request);
    this.access.requireCsrf(request);
    await this.recovery.remove(principal);
  }
}
