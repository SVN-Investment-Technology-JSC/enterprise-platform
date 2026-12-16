import type {
  AuthenticatedPrincipal,
  PlatformAdminPrincipal,
  SavePlatformGoogleDriveRequest,
} from '@enterprise-platform/contracts-identity';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Put,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { GoogleDriveAppService } from './google-drive-app.service.js';
import { PlatformIdentityService } from './platform-identity.service.js';

/**
 * Ứng dụng Google dùng chung cho "Google Drive cá nhân": cấu hình ở Super admin (chỉ web, ghi cần CSRF) và route nội bộ cho
 * `shared-api` (service token) lấy cấu hình đã giải mã. Mã bí mật không bao giờ có trong thân trả cho trình duyệt.
 */
@Controller('platform')
export class GoogleDriveAppController {
  constructor(
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
    @Inject(GoogleDriveAppService) private readonly app: GoogleDriveAppService,
  ) {}

  @Get('v1/platform-settings/google-drive')
  async settings(@Req() request: Request) {
    await this.platformAdmin(request);
    return this.app.settings();
  }

  @Put('v1/platform-settings/google-drive')
  async save(@Req() request: Request, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Dữ liệu không hợp lệ.' });
    }
    return this.app.save(body as SavePlatformGoogleDriveRequest, principal.userId);
  }

  /** Chỉ service nội bộ. Chưa cấu hình đủ: 404 để bên gọi coi như tính năng chưa sẵn sàng. */
  @Get('internal/v1/google-drive/app')
  async internal(@Req() request: Request) {
    if (!process.env.INTERNAL_SERVICE_TOKEN || request.headers['x-service-token'] !== process.env.INTERNAL_SERVICE_TOKEN) {
      throw new UnauthorizedException('Service identity không hợp lệ.');
    }
    const config = await this.app.internalConfig();
    if (!config) throw new NotFoundException({ code: 'GOOGLE_DRIVE_NOT_CONFIGURED' });
    return config;
  }

  private async platformAdmin(request: Request): Promise<PlatformAdminPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : (request.cookies?.ep_access as string | undefined);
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
    if (!value || value !== request.cookies?.ep_csrf) throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
}
