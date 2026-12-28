import {
  isPlatformAnnouncementId,
  parseSendPlatformAnnouncement,
  type AuthenticatedPrincipal,
  type PlatformAdminPrincipal,
  type PlatformAnnouncement,
  type PlatformAnnouncementList,
  type PlatformAnnouncementTargets,
  type PlatformAnnouncementView,
  type TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PlatformAnnouncementsService } from './platform-announcements.service.js';
import { PlatformIdentityService } from './platform-identity.service.js';

/**
 * Thông báo hệ thống. Super admin (`platform-admin`, ghi cần CSRF): xem doanh nghiệp nhận được + số người, gửi, xem lịch sử.
 * Người dùng doanh nghiệp (`tenant-user`): đọc nội dung đầy đủ của thông báo đã gửi tới doanh nghiệp mình (mở từ thông báo).
 */
@Controller('platform/v1')
export class PlatformAnnouncementsController {
  private readonly logger = new Logger('PlatformAnnouncements');

  constructor(
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
    @Inject(PlatformAnnouncementsService) private readonly announcements: PlatformAnnouncementsService,
  ) {}

  @Get('platform-settings/announcements')
  async list(@Req() request: Request): Promise<PlatformAnnouncementList> {
    await this.platformAdmin(request);
    return { items: await this.announcements.list() };
  }

  @Get('platform-settings/announcements/targets')
  async targets(@Req() request: Request): Promise<PlatformAnnouncementTargets> {
    await this.platformAdmin(request);
    return { tenants: await this.announcements.targets() };
  }

  @Post('platform-settings/announcements')
  @HttpCode(200)
  async send(@Req() request: Request, @Body() body: unknown): Promise<PlatformAnnouncement> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    const parsed = parseSendPlatformAnnouncement(body);
    if (!parsed.ok) throw new BadRequestException({ code: 'INVALID_INPUT', message: parsed.message });
    const sent = await this.announcements.send(parsed.value, admin);
    this.logger.log(`Thông báo hệ thống ${sent.id} được ${admin.email} gửi tới ${sent.tenantCount} doanh nghiệp.`);
    return sent;
  }

  @Get('announcements/:id')
  async view(@Req() request: Request, @Param('id') id: string): Promise<PlatformAnnouncementView> {
    const user = await this.tenantUser(request);
    if (!isPlatformAnnouncementId(id)) throw new NotFoundException({ code: 'ANNOUNCEMENT_NOT_FOUND', message: 'Không tìm thấy thông báo.' });
    return this.announcements.viewForTenant(id, user.tenantId);
  }

  private async principal(request: Request): Promise<AuthenticatedPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : (request.cookies?.['ep_access'] as string | undefined);
    if (!token) throw new UnauthorizedException();
    try {
      return await this.identity.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedException();
    }
  }

  private async platformAdmin(request: Request): Promise<PlatformAdminPrincipal> {
    const principal = await this.principal(request);
    if (principal.kind !== 'platform-admin') throw new ForbiddenException();
    return principal;
  }

  private async tenantUser(request: Request): Promise<TenantUserPrincipal> {
    const principal = await this.principal(request);
    if (principal.kind !== 'tenant-user') throw new ForbiddenException();
    return principal;
  }

  private requireCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || value !== request.cookies?.['ep_csrf']) throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
}
