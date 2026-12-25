import type { ModerateConnectMessageBody } from '@enterprise-platform/contracts-connect';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectModeration, type ModerationQuery } from './connect-moderation.service.js';

/**
 * API KIỂM DUYỆT của quản trị doanh nghiệp (`/api/platform/v1/connect/moderation/*`, quyền `connect.moderate`): gỡ tin của khách (lý do bắt buộc), nhật ký truy cập
 * của khách ở doanh nghiệp, nhật ký kiểm duyệt. Khoá / mở khoá khách: `PUT customers/:id/status` (ConnectStaffController). Ghi cần CSRF.
 */
@Controller('platform/v1/connect/moderation')
export class ConnectModerationController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectModeration) private readonly moderation: ConnectModeration,
  ) {}

  @Post('messages/:id')
  @HttpCode(204)
  async removeMessage(@Req() request: Request, @Param('id') id: string, @Body() body: ModerateConnectMessageBody): Promise<void> {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    await this.moderation.removeMessage(principal, id, body?.reason);
  }

  @Get('access-log')
  @Header('Cache-Control', 'no-store')
  async accessLog(@Req() request: Request, @Query() query: ModerationQuery) {
    return this.moderation.accessLog(await this.access.authorizedPrincipal(request), query ?? {});
  }

  @Get('log')
  @Header('Cache-Control', 'no-store')
  async log(@Req() request: Request, @Query() query: ModerationQuery) {
    return this.moderation.moderationLog(await this.access.authorizedPrincipal(request), query ?? {});
  }
}
