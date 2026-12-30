import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AUDIT_AUTH_ACTIONS, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { Request, Response } from 'express';
import { DESKTOP_CHAT_PATH, DesktopDevicesService, DesktopLinkError, hashSecret, type LinkRequestInput } from './desktop-devices.js';
import { DesktopInstallerSource, DesktopLatestSource, InstallerUnavailableError, INSTALLER_FILE_NAME, withLinkCode } from './desktop-installer.js';
import { writeSessionCookies } from './session-cookies.js';
import { PlatformIdentityService } from './platform-identity.service.js';
import { AuditService } from './audit/audit.service.js';
import { requestTrace } from './audit/audit-trace.js';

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

/** Khoá đếm theo mã/khoá bí mật: chỉ dùng băm (không giữ bí mật thô trong bộ nhớ của bộ đếm). */
function secretKey(value: unknown): string {
  return typeof value === 'string' && value.length <= 300 ? hashSecret(value) : 'invalid';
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
  // Cả công ty thường ra mạng qua MỘT IP tĩnh (50 máy cài và chạy cùng lúc), nên giới hạn theo IP chỉ là trần chống bơm rác, đặt
  // rộng; giới hạn chặt đặt theo người dùng, theo máy hoặc theo mã (bên dưới).
  private readonly createLimiter = new SlidingWindowLimiter(300, 10 * 60_000);
  private readonly tokenLimiter = new SlidingWindowLimiter(20_000, 10 * 60_000);
  /** Mỗi mã liên kết: app hỏi mỗi ~3 giây trong tối đa 15 phút. */
  private readonly perCodeLimiter = new SlidingWindowLimiter(400, 10 * 60_000);
  private readonly verifyLimiter = new SlidingWindowLimiter(1_200, 60_000);
  private readonly decideLimiter = new SlidingWindowLimiter(30, 10 * 60_000);
  private readonly linkCodeLimiter = new SlidingWindowLimiter(30, 10 * 60_000);
  private readonly installerLimiter = new SlidingWindowLimiter(1_000, 10 * 60_000);
  private readonly perDeviceWebSessionLimiter = new SlidingWindowLimiter(30, 10 * 60_000);
  private readonly installer = new DesktopInstallerSource();
  private readonly latestSource = new DesktopLatestSource();
  private readonly webSessionLimiter = new SlidingWindowLimiter(3_000, 10 * 60_000);

  constructor(
    private readonly devices: DesktopDevicesService,
    private readonly identity: PlatformIdentityService,
    @Optional() private readonly audit?: AuditService,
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
    this.throttleKey(this.perCodeLimiter, `code:${secretKey(body?.deviceCode)}`);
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
    this.throttleKey(this.decideLimiter, `${principal.tenantId}:${principal.userId}`);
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
    // Theo NGƯỜI dùng, không theo IP: cả công ty thường ra mạng qua một IP, mà web xin mã sẵn mỗi khi thẻ mời/trang trợ lý hiện.
    this.throttleKey(this.linkCodeLimiter, `${principal.tenantId}:${principal.userId}`);
    try {
      const link = await this.devices.createPreapprovedLink(principal.tenantId, principal.userId);
      // Đường tải file cài đặt mang sẵn mã trong NỘI DUNG file (tên file cố định): chạy file là tự cài và tự liên kết (hợp đồng, mục 1d).
      return { ...link, downloadUrl: `/api/auth/v1/desktop/installer?code=${encodeURIComponent(link.deviceCode)}` };
    } catch (error) {
      return httpError(error);
    }
  }

  /**
   * Tải file cài đặt trợ lý: tên file cố định `SVN-ERP-Assistant.exe`, mã liên kết của người vừa bấm "Cài" gắn ở cuối nội dung file. Mã là bằng chứng quyền tải (không cần cookie vì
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
      const installer = await this.installer.get();
      // Mã nằm trong nội dung file (cuối file), tên file luôn cố định: chạy file là tự cài và tự liên kết, không lộ mã trong tên file.
      bytes = anonymous ? installer : withLinkCode(installer, code as string);
    } catch (error) {
      if (error instanceof InstallerUnavailableError) throw new ServiceUnavailableException(error.message);
      throw error;
    }
    response
      .status(200)
      .setHeader('Content-Type', 'application/vnd.microsoft.portable-executable')
      .setHeader('Content-Length', String(bytes.length))
      .setHeader('Content-Disposition', `attachment; filename="${INSTALLER_FILE_NAME}"`)
      .setHeader('Cache-Control', 'no-store')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .end(bytes);
  }

  /**
   * App hỏi mã dựng sẵn này thuộc tài khoản nào (không tiêu thụ mã) để hỏi người dùng trước khi chuyển tài khoản của trợ lý.
   * Mã là bằng chứng quyền: mã sai/hết hạn → 404.
   */
  @Post('link-codes/describe')
  @HttpCode(200)
  async describeLinkCode(@Body() body: { deviceCode?: unknown } | undefined, @Req() request: Request) {
    this.throttle(this.tokenLimiter, request);
    this.throttleKey(this.perCodeLimiter, `describe:${secretKey(body?.deviceCode)}`);
    const owner = await this.devices.describeInstallCode(body?.deviceCode);
    if (!owner) throw new NotFoundException('Mã liên kết không đúng hoặc đã hết hạn.');
    const userName = await this.identity.tenantUserDisplayName(owner.tenantId, owner.userId).catch(() => undefined);
    return { userId: owner.userId, ...(userName ? { userName } : {}) };
  }

  /** Máy trợ lý mà trình duyệt này nhớ (đã liên kết trên chính máy này) giờ thuộc ai: `mine` / `other` / `gone`. */
  @Get('devices/:id/status')
  async deviceStatus(@Param('id') id: string, @Req() request: Request) {
    const principal = await this.principal(request);
    return { state: await this.devices.deviceStatus(principal.tenantId, principal.userId, id) };
  }

  @Get('devices')
  async list(@Req() request: Request) {
    const principal = await this.principal(request);
    return this.devices.listDevices(principal.tenantId, principal.userId);
  }

  /** Mục 5e: bản trợ lý mới nhất (phiên bản, sha256) để app tự cập nhật. Không cần đăng nhập. */
  @Get('latest')
  async latest(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    this.throttle(this.verifyLimiter, request);
    try {
      const value = await this.latestSource.get();
      response.setHeader('Cache-Control', 'no-store');
      return value;
    } catch (error) {
      if (error instanceof InstallerUnavailableError) throw new ServiceUnavailableException(error.message);
      throw error;
    }
  }

  /** Mục 5b: app (Bearer khoá thiết bị) xin mã dùng một lần để cửa sổ chat của nó có phiên web, không cần nhập mật khẩu. */
  @Post('web-session')
  @HttpCode(200)
  async webSession(@Body() body: { next?: unknown } | undefined, @Req() request: Request) {
    this.throttle(this.webSessionLimiter, request);
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    this.throttleKey(this.perDeviceWebSessionLimiter, `device:${secretKey(token)}`);
    const handoff = await this.devices.createWebHandoff(token, body?.next);
    if (!handoff) throw new UnauthorizedException('Khoá thiết bị không còn hiệu lực.');
    return { url: `/api/auth/v1/desktop/web-session/redeem?code=${encodeURIComponent(handoff.code)}`, next: handoff.next };
  }

  /** WebView của app mở đường này: đổi mã → cookie phiên web của đúng chủ máy → chuyển tới trang chat. Lỗi thì về trang chat báo hết hạn. */
  @Get('web-session/redeem')
  async redeemWebSession(@Query('code') code: string | undefined, @Req() request: Request, @Res() response: Response): Promise<void> {
    this.throttle(this.webSessionLimiter, request);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const redeemed = await this.devices.redeemWebHandoff(code);
    if (!redeemed) {
      response.redirect(303, `${DESKTOP_CHAT_PATH}?expired=1`);
      return;
    }
    try {
      const session = await this.identity.createDesktopWebSession(redeemed.tenantId, redeemed.userId, redeemed.deviceId);
      writeSessionCookies(response, session);
      // Nhật ký hoạt động: đăng nhập trên trợ lý máy tính (phiên web của cửa sổ chat, không dùng mật khẩu).
      this.audit?.recordTenantQuietly(redeemed.tenantId, [
        {
          ...requestTrace(request),
          tenantId: redeemed.tenantId,
          actorId: redeemed.userId,
          actorKind: 'tenant-user',
          actorName: session.principal.displayName,
          actorEmail: session.principal.email,
          sessionId: session.principal.sessionId,
          device: 'Trợ lý máy tính',
          occurredAt: new Date().toISOString(),
          category: 'auth',
          action: AUDIT_AUTH_ACTIONS.desktopSession,
          module: 'auth',
          service: 'api',
          method: 'GET',
          route: '/api/auth/v1/desktop/web-session/redeem',
          targetType: 'desktop-device',
          targetId: redeemed.deviceId,
          outcome: 'success',
          status: 303,
        },
      ]);
      response.redirect(303, redeemed.next);
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) throw error;
      response.redirect(303, `${DESKTOP_CHAT_PATH}?expired=1`);
    }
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
    this.throttleKey(limiter, request.ip ?? request.socket?.remoteAddress ?? 'unknown');
  }

  private throttleKey(limiter: SlidingWindowLimiter, key: string): void {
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
