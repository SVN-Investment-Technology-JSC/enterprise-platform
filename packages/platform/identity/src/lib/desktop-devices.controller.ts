import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { Request, Response } from 'express';
import { DesktopDevicesService, DesktopLinkError, type LinkRequestInput } from './desktop-devices.js';
import { DesktopInstallerSource, InstallerUnavailableError, installerFileName } from './desktop-installer.js';
import { PlatformIdentityService } from './platform-identity.service.js';

const ACCESS_COOKIE = 'ep_access';
const CSRF_COOKIE = 'ep_csrf';

/** Cửa sổ trượt đơn giản theo khoá (IP). Bộ nhớ của tiến trình: đủ để chặn bơm rác từ một nguồn; mỗi replica đếm riêng. */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Ghi một lần gọi; `false` khi vượt giới hạn. */
  allow(key: string): boolean {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.sweep(now);
    return true;
  }

  private sweep(now: number): void {
    for (const [key, list] of this.hits) if (!list.some((at) => at > now - this.windowMs)) this.hits.delete(key);
  }
}

function httpError(error: unknown): never {
  if (error instanceof DesktopLinkError) {
    const status =
      error.code === 'INVALID'
        ? HttpStatus.BAD_REQUEST
        : error.code === 'NOT_FOUND'
          ? HttpStatus.NOT_FOUND
          : error.code === 'EXPIRED'
            ? HttpStatus.GONE
            : error.code === 'FORBIDDEN'
              ? HttpStatus.FORBIDDEN
              : HttpStatus.SERVICE_UNAVAILABLE;
    throw new HttpException({ statusCode: status, code: error.code, message: error.message }, status);
  }
  throw error;
}

/**
 * Liên kết máy tính với tài khoản cho trợ lý SVN ERP. Các đường cho app (`link-requests`, `link-requests/token`, `me`) không
 * dùng cookie; các đường cho trang web dùng cookie phiên của người dùng, lệnh ghi cần mã CSRF như phần còn lại của web.
 */
@Controller('auth/v1/desktop')
export class DesktopDevicesController {
  private readonly createLimiter = new SlidingWindowLimiter(12, 10 * 60_000);
  private readonly tokenLimiter = new SlidingWindowLimiter(400, 10 * 60_000);
  private readonly verifyLimiter = new SlidingWindowLimiter(1_200, 60_000);
  private readonly decideLimiter = new SlidingWindowLimiter(30, 10 * 60_000);
  private readonly installerLimiter = new SlidingWindowLimiter(60, 10 * 60_000);
  private readonly installer = new DesktopInstallerSource();

  constructor(
    private readonly devices: DesktopDevicesService,
    private readonly identity: PlatformIdentityService,
  ) {}

  /** App xin mã liên kết (chưa đăng nhập). */
  @Post('link-requests')
  async create(@Body() body: LinkRequestInput, @Req() request: Request) {
    this.throttle(this.createLimiter, request);
    try {
      return await this.devices.createLinkRequest(body ?? {});
    } catch (error) {
      return httpError(error);
    }
  }

  /** App hỏi kết quả bằng mã bí mật; đã duyệt thì nhận khoá thiết bị MỘT lần. */
  @Post('link-requests/token')
  @HttpCode(200)
  async token(@Body() body: { deviceCode?: unknown } & LinkRequestInput, @Req() request: Request) {
    this.throttle(this.tokenLimiter, request);
    try {
      return await this.devices.exchange(body?.deviceCode, body ?? {});
    } catch (error) {
      return httpError(error);
    }
  }

  /** Trang web hiện tên máy trước khi người dùng bấm "Đồng ý". */
  @Get('link-requests/describe')
  async describe(@Query('code') code: string | undefined, @Req() request: Request) {
    await this.principal(request);
    try {
      return await this.devices.describeLinkRequest(code);
    } catch (error) {
      return httpError(error);
    }
  }

  /** Người dùng đã đăng nhập đồng ý (hoặc từ chối) liên kết máy có mã này. */
  @Post('link-requests/approve')
  @HttpCode(204)
  async approve(@Body() body: { userCode?: unknown; approve?: unknown }, @Req() request: Request): Promise<void> {
    const principal = await this.principal(request, true);
    this.throttle(this.decideLimiter, request);
    try {
      await this.devices.decide(principal.tenantId, principal.userId, body?.userCode, body?.approve !== false);
    } catch (error) {
      httpError(error);
    }
  }

  /** Cài một chạm từ web: tạo mã liên kết đã duyệt sẵn cho chính người đang đăng nhập (xem hợp đồng, mục 1b). */
  @Post('link-codes')
  async linkCode(@Req() request: Request) {
    const principal = await this.principal(request, true);
    this.throttle(this.decideLimiter, request);
    try {
      const link = await this.devices.createPreapprovedLink(principal.tenantId, principal.userId);
      // Đường tải file cài đặt mang sẵn mã trong tên file: chạy file là tự cài và tự liên kết (hợp đồng, mục 1d).
      return { ...link, downloadUrl: `/api/auth/v1/desktop/installer?code=${encodeURIComponent(link.deviceCode)}` };
    } catch (error) {
      return httpError(error);
    }
  }

  /**
   * Tải file cài đặt trợ lý, tên file chứa mã liên kết của người vừa bấm "Cài". Mã là bằng chứng quyền tải (không cần cookie vì
   * trình duyệt tải bằng một lần mở đường dẫn); mã sai/hết hạn thì 404 để không ai dùng máy chủ làm kho tải công khai.
   */
  @Get('installer')
  async download(@Query('code') code: string | undefined, @Req() request: Request, @Res() response: Response): Promise<void> {
    this.throttle(this.installerLimiter, request);
    // Không kèm mã (trang đăng nhập, chưa biết là ai): phát bộ cài chung. App sẽ tự mở trang liên kết bằng mã ngắn sau khi cài.
    const anonymous = code === undefined || code === '';
    if (!anonymous && !(await this.devices.isInstallCodeLive(code))) throw new NotFoundException('Mã cài đặt không đúng hoặc đã hết hạn. Hãy bấm "Cài trợ lý" lại trên web.');
    let bytes: Buffer;
    try {
      bytes = await this.installer.get();
    } catch (error) {
      if (error instanceof InstallerUnavailableError) throw new ServiceUnavailableException(error.message);
      throw error;
    }
    response
      .status(200)
      .setHeader('Content-Type', 'application/vnd.microsoft.portable-executable')
      .setHeader('Content-Length', String(bytes.length))
      .setHeader('Content-Disposition', `attachment; filename="${anonymous ? 'SVN-ERP-Assistant.exe' : installerFileName(code as string)}"`)
      .setHeader('Cache-Control', 'no-store')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .end(bytes);
  }

  @Get('devices')
  async list(@Req() request: Request) {
    const principal = await this.principal(request);
    return this.devices.listDevices(principal.tenantId, principal.userId);
  }

  /** App tự gỡ liên kết của chính nó (Authorization: Bearer khoá thiết bị). Đặt trước `devices/:id` để `self` không bị coi là mã máy. */
  @Delete('devices/self')
  @HttpCode(204)
  async revokeSelf(@Req() request: Request): Promise<void> {
    this.throttle(this.verifyLimiter, request);
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    if (!(await this.devices.revokeSelf(token))) throw new UnauthorizedException('Khoá thiết bị không còn hiệu lực.');
  }

  @Delete('devices/:id')
  @HttpCode(204)
  async revoke(@Param('id') id: string, @Req() request: Request): Promise<void> {
    const principal = await this.principal(request, true);
    if (!(await this.devices.revoke(principal.tenantId, principal.userId, id))) throw new NotFoundException('Không tìm thấy máy này.');
  }

  /** Realtime xác thực khoá thiết bị (Authorization: Bearer). Chỉ trả danh tính, không trả gì khác. */
  @Get('me')
  async me(@Req() request: Request) {
    this.throttle(this.verifyLimiter, request);
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    const identity = await this.devices.verifyDevice(token);
    if (!identity) throw new UnauthorizedException('Khoá thiết bị không còn hiệu lực.');
    return identity;
  }

  private throttle(limiter: SlidingWindowLimiter, request: Request): void {
    const key = request.ip ?? request.socket?.remoteAddress ?? 'unknown';
    if (!limiter.allow(key)) {
      throw new HttpException({ statusCode: 429, code: 'RATE_LIMITED', message: 'Thao tác quá nhanh, thử lại sau ít phút.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Người dùng doanh nghiệp đang đăng nhập; `write` đòi thêm mã CSRF trùng cookie (lệnh ghi). */
  private async principal(request: Request, write = false): Promise<TenantUserPrincipal> {
    const access = request.cookies?.[ACCESS_COOKIE] as string | undefined;
    if (!access) throw new UnauthorizedException();
    if (write) {
      const header = request.headers['x-csrf-token'];
      const value = Array.isArray(header) ? header[0] : header;
      const cookie = request.cookies?.[CSRF_COOKIE] as string | undefined;
      if (!value || !cookie || value !== cookie) throw new HttpException({ statusCode: 403, message: 'Thiếu mã CSRF.' }, HttpStatus.FORBIDDEN);
    }
    try {
      return await this.identity.verifyTenantSession(access);
    } catch {
      throw new UnauthorizedException('Phiên đăng nhập không còn hoạt động.');
    }
  }
}
