import { timingSafeEqual } from 'node:crypto';
import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { Body, Controller, Delete, Get, HttpCode, HttpException, Inject, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppReleaseService } from './app-release.service.js';

/** Kiểm access token của Platform (trong module là `PlatformIdentityService`). */
export interface AppReleaseAuthenticator {
  verifyAccessToken(token: string): Promise<AuthenticatedPrincipal>;
}

export const APP_RELEASE_AUTHENTICATOR = 'APP_RELEASE_AUTHENTICATOR';

/**
 * Phiên bản ứng dụng di động. Đọc công khai `GET /public/mobile-app-version` (không cần đăng nhập, giới hạn tốc độ, cache ngắn) cho app
 * kiểm bản mới ở mọi lần mở; xem/sửa ở `/brand/mobile-app-version*` chỉ dành cho quản trị nền tảng (trang `/platform/mobile-app-version`).
 */
@Controller('platform/v1')
export class AppReleaseController {
  constructor(
    @Inject(AppReleaseService) private readonly releases: AppReleaseService,
    @Inject(APP_RELEASE_AUTHENTICATOR) private readonly authenticator: AppReleaseAuthenticator,
  ) {}

  @Get('public/mobile-app-version')
  async publicVersion(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    if (!this.releases.allow(request.ip ?? request.socket?.remoteAddress ?? 'unknown')) {
      response.setHeader('Retry-After', '60');
      throw new HttpException({ statusCode: 429, message: 'Quá nhiều yêu cầu. Vui lòng thử lại sau ít phút.' }, 429);
    }
    response.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    return this.releases.publicVersion();
  }

  @Get('brand/mobile-app-version')
  async get(@Req() request: Request) {
    await this.admin(request);
    return this.releases.get();
  }

  @Put('brand/mobile-app-version')
  async save(@Req() request: Request, @Body() body: unknown) {
    const admin = await this.admin(request);
    this.requireCsrf(request);
    return this.releases.save(admin.userId, body);
  }

  @Post('brand/mobile-app-version/push')
  @HttpCode(200)
  async pushNow(@Req() request: Request, @Body() body: { readonly platform?: unknown } | undefined) {
    const admin = await this.admin(request);
    this.requireCsrf(request);
    return this.releases.pushNow(admin.userId, body?.platform);
  }

  @Post('brand/mobile-app-version/store-lookup')
  @HttpCode(200)
  async storeLookup(@Req() request: Request, @Body() body: { readonly platform?: unknown } | undefined) {
    await this.admin(request);
    this.requireCsrf(request);
    return this.releases.storeLookup(body?.platform);
  }

  @Put('brand/mobile-app-version/play-credentials')
  async setPlayCredentials(@Req() request: Request, @Body() body: { readonly json?: unknown } | undefined) {
    const admin = await this.admin(request);
    this.requireCsrf(request);
    return this.releases.setPlayCredentials(admin.userId, body?.json);
  }

  @Delete('brand/mobile-app-version/play-credentials')
  async clearPlayCredentials(@Req() request: Request) {
    const admin = await this.admin(request);
    this.requireCsrf(request);
    return this.releases.clearPlayCredentials(admin.userId);
  }

  private async admin(request: Request): Promise<{ readonly userId: string }> {
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : (request.cookies?.ep_access as string | undefined);
    if (!token) throw this.fail(401, 'UNAUTHORIZED', 'Cần đăng nhập quản trị nền tảng.');
    let principal: AuthenticatedPrincipal;
    try {
      principal = await this.authenticator.verifyAccessToken(token);
    } catch {
      throw this.fail(401, 'UNAUTHORIZED', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
    }
    if (principal.kind !== 'platform-admin') throw this.fail(403, 'FORBIDDEN', 'Chỉ quản trị nền tảng được dùng chức năng này.');
    return { userId: principal.userId };
  }

  /** Request ghi phải mang `x-csrf-token` đúng bằng cookie `ep_csrf` (double-submit, như các API Platform khác). */
  private requireCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    const cookie = request.cookies?.ep_csrf as string | undefined;
    if (!value || !cookie) throw this.fail(403, 'CSRF_INVALID', 'Thiếu mã chống giả mạo yêu cầu.');
    const a = Buffer.from(value);
    const b = Buffer.from(cookie);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw this.fail(403, 'CSRF_INVALID', 'Mã chống giả mạo yêu cầu không khớp.');
  }

  private fail(status: number, code: string, message: string): HttpException {
    return new HttpException({ statusCode: status, code, message }, status);
  }
}
