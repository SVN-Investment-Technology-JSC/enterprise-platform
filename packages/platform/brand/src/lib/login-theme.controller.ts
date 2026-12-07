import { timingSafeEqual } from 'node:crypto';
import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { Body, Controller, Get, HttpException, Inject, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { BRAND_AUTHENTICATOR, type BrandAuthenticator } from './brand.controller.js';
import { brandErrors } from './brand.errors.js';
import { LoginThemeService } from './login-theme.service.js';

/**
 * Giao diện trang đăng nhập chung của nền tảng. Đọc công khai `GET /public/login-theme` (không tham số, không cần đăng nhập, có
 * giới hạn tốc độ và cache ngắn) cho `/login` và `/login/admin`; xem và đổi ở `/brand/login-theme` chỉ dành cho quản trị nền tảng.
 */
@Controller('platform/v1')
export class LoginThemeController {
  constructor(
    @Inject(LoginThemeService) private readonly themes: LoginThemeService,
    @Inject(BRAND_AUTHENTICATOR) private readonly authenticator: BrandAuthenticator,
  ) {}

  @Get('public/login-theme')
  async publicTheme(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    if (!this.themes.allow(request.ip ?? request.socket?.remoteAddress ?? 'unknown')) {
      response.setHeader('Retry-After', '60');
      throw new HttpException({ statusCode: 429, message: 'Quá nhiều yêu cầu. Vui lòng thử lại sau ít phút.' }, 429);
    }
    response.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    return this.themes.publicTheme();
  }

  @Get('brand/login-theme')
  async get(@Req() request: Request) {
    await this.admin(request);
    return this.themes.get();
  }

  @Put('brand/login-theme')
  async save(@Req() request: Request, @Body() body: unknown) {
    const admin = await this.admin(request);
    this.requireCsrf(request);
    return this.themes.save(admin.userId, body);
  }

  private async admin(request: Request): Promise<{ readonly userId: string }> {
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : (request.cookies?.ep_access as string | undefined);
    if (!token) throw this.fail(brandErrors.unauthorized());
    let principal: AuthenticatedPrincipal;
    try {
      principal = await this.authenticator.verifyAccessToken(token);
    } catch {
      throw this.fail(brandErrors.unauthorized());
    }
    if (principal.kind !== 'platform-admin') throw this.fail(brandErrors.forbidden());
    return { userId: principal.userId };
  }

  /** Request ghi phải mang `x-csrf-token` đúng bằng cookie `ep_csrf` (double-submit, như các API Platform khác). */
  private requireCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    const cookie = request.cookies?.ep_csrf as string | undefined;
    if (!value || !cookie) throw this.fail(brandErrors.csrfInvalid());
    const a = Buffer.from(value);
    const b = Buffer.from(cookie);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw this.fail(brandErrors.csrfInvalid());
  }

  private fail(error: { readonly status: number; readonly code: string; readonly message: string }): HttpException {
    return new HttpException({ statusCode: error.status, code: error.code, message: error.message }, error.status);
  }
}
