import { AUDIT_AUTH_ACTIONS, LOGIN_CAPTCHA_ACTION, type AuditEventInput, type AuthenticatedPrincipal, type LoginOptionsResponse, type LoginRequest } from '@enterprise-platform/contracts-identity';
import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpException, Optional, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PlatformIdentityService } from './platform-identity.service.js';
import { createHmac, randomBytes } from 'node:crypto';
import { AuthRateLimiter, defaultAuthRateLimiter } from './auth-rate-limiter.js';
import { TurnstileService } from './turnstile.service.js';
import { AuditService } from './audit/audit.service.js';
import { requestTrace } from './audit/audit-trace.js';
import { authCookieSecure, ensureLoginDevice, loginDeviceTag } from './login-device.js';

/** Turnstile tắt: dùng khi dựng controller không qua module (test cũ). */
const turnstileOff = new TurnstileService({ config: null });

/** Khoá ngẫu nhiên theo tiến trình để băm mật khẩu vừa thử thành dấu vân tay ngắn (chỉ giữ ~1 giây trong bộ nhớ, để loại request gửi đôi). */
const FINGERPRINT_KEY = randomBytes(16);
const passwordFingerprint = (password: unknown) =>
  typeof password === 'string' ? createHmac('sha256', FINGERPRINT_KEY).update(password).digest('hex').slice(0, 16) : undefined;

const ACCESS_COOKIE = 'ep_access';
const REFRESH_COOKIE = 'ep_refresh';
const CSRF_COOKIE = 'ep_csrf';
/** Thời điểm access token hết hạn (epoch ms) cho trình duyệt hẹn giờ làm mới; không phải bí mật nên không httpOnly. */
const ACCESS_EXPIRY_COOKIE = 'ep_access_exp';
const ACCESS_COOKIE_AGE = 60 * 60 * 1_000;
const REFRESH_COOKIE_AGE = 30 * 24 * 60 * 60 * 1_000;

@Controller('auth/v1')
export class PlatformIdentityController {
  constructor(
    private readonly identity: PlatformIdentityService,
    @Optional() private readonly limiter: AuthRateLimiter = defaultAuthRateLimiter,
    @Optional() private readonly captcha: TurnstileService = turnstileOff,
    @Optional() private readonly audit?: AuditService,
  ) {}

  private clientIp(request?: Request) {
    return request?.ip ?? request?.socket?.remoteAddress ?? 'unknown';
  }

  /** Trang đăng nhập web hỏi trước khi vẽ form: có cần ô Turnstile không và site key nào. */
  @Get('login-options')
  loginOptions(): LoginOptionsResponse {
    const siteKey = this.captcha.siteKey;
    return { captcha: siteKey ? { provider: 'turnstile', siteKey, action: LOGIN_CAPTCHA_ACTION } : null };
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() input: LoginRequest,
    @Res({ passthrough: true }) response: Response,
    @Req() request?: Request,
  ) {
    const ip = this.clientIp(request);
    // Mã thiết bị (cookie `ep_did` / header app): ghi vào nhật ký mọi lần đăng nhập để biết lần thử sai đến từ máy của ai.
    const device = loginDeviceTag(ensureLoginDevice(request, response));
    try {
      this.limiter.assertAllowed('login', ip, input?.email);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) this.auditLoginFailure(request, input, 'too_many_attempts', AUDIT_AUTH_ACTIONS.loginBlocked, device);
      throw error;
    }
    try {
      const agent = request?.headers?.['user-agent'];
      await this.captcha.check({
        token: input?.captchaToken,
        ip,
        action: LOGIN_CAPTCHA_ACTION,
        client: `${String(input?.portal ?? '')}; ${typeof agent === 'string' ? agent.slice(0, 120) : ''}`,
      });
    } catch (error) {
      // Chỉ đếm theo IP: lỗi xác minh không được tính vào email, kẻo ai cũng khoá được tài khoản người khác mà không cần giải ô xác minh.
      if (error instanceof ForbiddenException) {
        this.limiter.recordFailure('login', ip);
        this.auditLoginFailure(request, input, 'captcha_failed', AUDIT_AUTH_ACTIONS.loginFailed, device);
      }
      throw error;
    }
    let session: Awaited<ReturnType<PlatformIdentityService['login']>>;
    try {
      session = await this.identity.login(input);
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof ForbiddenException) {
        this.limiter.recordFailure('login', ip, input?.email, passwordFingerprint(input?.password));
        this.auditLoginFailure(request, input, null, AUDIT_AUTH_ACTIONS.loginFailed, device);
      }
      throw error;
    }
    this.limiter.recordSuccess('login', input?.email);
    this.auditPrincipal(request, session.principal, AUDIT_AUTH_ACTIONS.loginSuccess, 'auth', 'success', { portal: input?.portal ?? null, ...(device ? { deviceId: device } : {}) });
    this.writeCookies(response, session);
    return {
      principal: session.principal,
      redirectTo: session.principal.kind === 'platform-admin' ? '/platform' : '/dashboard',
    };
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const refreshToken = request.cookies?.[REFRESH_COOKIE] as string | undefined;
    const csrfToken = this.validCsrf(request);
    const ip = this.clientIp(request);
    this.limiter.assertAllowed('refresh', ip);
    if (!refreshToken || !csrfToken) {
      this.limiter.recordFailure('refresh', ip);
      throw new UnauthorizedException();
    }
    let session: Awaited<ReturnType<PlatformIdentityService['refresh']>>;
    try {
      session = await this.identity.refresh(refreshToken, csrfToken);
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof ForbiddenException)
        this.limiter.recordFailure('refresh', ip);
      throw error;
    }
    this.writeCookies(response, session);
    return { principal: session.principal };
  }

  @Post('tenant-password-reset')
  @HttpCode(204)
  async resetTenantPassword(
    @Body() input: { token?: string; password?: string },
    @Req() request?: Request,
  ) {
    const ip = this.clientIp(request);
    this.limiter.assertAllowed('reset', ip);
    let subject: { tenantId: string; userId: string };
    try {
      subject = await this.identity.resetTenantPassword(input);
    } catch (error) {
      this.limiter.recordFailure('reset', ip);
      throw error;
    }
    if (request && subject) {
      this.audit?.recordTenantQuietly(subject.tenantId, [
        { ...this.base(request, AUDIT_AUTH_ACTIONS.passwordReset, 'security', 'success'), tenantId: subject.tenantId, actorId: subject.userId, actorKind: 'tenant-user' },
      ]);
    }
  }

  @Post('password')
  @HttpCode(200)
  async changePassword(
    @Body() input: { currentPassword?: unknown; newPassword?: unknown },
    @Req() request: Request,
  ) {
    const principal = await this.requirePrincipal(request);
    if (!this.validCsrf(request)) throw new UnauthorizedException('CSRF token không hợp lệ.');
    const ip = this.clientIp(request);
    this.limiter.assertAllowed('password-change', ip, principal.email);
    try {
      const result = await this.identity.changeOwnPassword(principal, input);
      this.limiter.recordSuccess('password-change', principal.email);
      this.auditPrincipal(request, principal, AUDIT_AUTH_ACTIONS.passwordChanged, 'security', 'success');
      return result;
    } catch (error) {
      if (error instanceof BadRequestException) {
        this.limiter.recordFailure('password-change', ip, principal.email);
        this.auditPrincipal(request, principal, AUDIT_AUTH_ACTIONS.passwordChanged, 'security', 'failed', {}, 'wrong_password');
      }
      throw error;
    }
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const principal = await this.requirePrincipal(request);
    const bearer = request.headers.authorization;
    const hasBearer = Boolean(bearer?.startsWith('Bearer ') && bearer.slice(7).trim());
    if (!hasBearer && !this.validCsrf(request)) throw new UnauthorizedException('CSRF token không hợp lệ.');
    await this.identity.logout(principal.sessionId);
    this.auditPrincipal(request, principal, AUDIT_AUTH_ACTIONS.logout, 'auth', 'success');
    response.clearCookie(ACCESS_COOKIE, { path: '/' });
    response.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    response.clearCookie(CSRF_COOKIE, { path: '/' });
    response.clearCookie(ACCESS_EXPIRY_COOKIE, { path: '/' });
  }

  /**
   * Phiên hiện tại. Trợ lý máy tính nạp `?assistant=explorer|meetings` làm "trang nền" rồi script của app thay bằng giao diện Tài liệu/Họp:
   * trả HTML rỗng thay vì JSON, vì trình xem JSON của Edge/WebView2 (có số dòng) tự vẽ lại trang sau khi script chạy và che mất giao diện.
   * Vẫn phải đăng nhập (chưa đăng nhập thì 401 như cũ, app dựa vào đó để đòi đăng nhập lại).
   */
  @Get('me')
  async me(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<AuthenticatedPrincipal | string> {
    const principal = await this.requirePrincipal(request);
    const assistant = request.query?.['assistant'];
    if (assistant !== 'explorer' && assistant !== 'meetings') return principal;
    response.type('html');
    response.setHeader('Cache-Control', 'no-store');
    return '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>SVN ERP</title></head><body></body></html>';
  }

  @Get('jwks')
  jwks() { return this.identity.jwks(); }

  /** Phần chung của một sự kiện đăng nhập/bảo mật (IP thật, thiết bị, đường dẫn). */
  private base(request: Request, action: string, category: AuditEventInput['category'], outcome: AuditEventInput['outcome']): AuditEventInput {
    return {
      ...requestTrace(request),
      tenantId: null,
      actorId: null,
      occurredAt: new Date().toISOString(),
      category,
      action,
      module: 'auth',
      service: 'api',
      method: request.method,
      route: request.route?.path ?? request.path,
      path: request.path,
      outcome,
      status: outcome === 'success' ? 200 : 401,
    };
  }

  /** Sự kiện của người đã xác định (đăng nhập thành công, đăng xuất, đổi mật khẩu): tenant-user → nhật ký doanh nghiệp, Super admin → nền tảng. */
  private auditPrincipal(
    request: Request | undefined,
    principal: AuthenticatedPrincipal,
    action: string,
    category: AuditEventInput['category'],
    outcome: AuditEventInput['outcome'],
    detail: Record<string, unknown> = {},
    reason: string | null = null,
  ): void {
    if (!this.audit || !request) return;
    const event: AuditEventInput = {
      ...this.base(request, action, category, outcome),
      actorId: principal.userId,
      actorKind: principal.kind,
      actorName: principal.displayName,
      actorEmail: principal.email,
      sessionId: principal.sessionId,
      reason,
      detail,
    };
    if (principal.kind === 'tenant-user') this.audit.recordTenantQuietly(principal.tenantId, [{ ...event, tenantId: principal.tenantId }]);
    else this.audit.recordPlatformQuietly([event]);
  }

  /**
   * Đăng nhập thất bại / bị chặn: tra (nền, không làm chậm phản hồi) doanh nghiệp và người dùng theo email để ghi vào đúng nhật ký
   * doanh nghiệp; không xác định được doanh nghiệp thì ghi nhật ký nền tảng kèm email đã gõ.
   */
  private auditLoginFailure(
    request: Request | undefined,
    input: LoginRequest | undefined,
    reason: string | null,
    action: string = AUDIT_AUTH_ACTIONS.loginFailed,
    device: string | null = null,
  ): void {
    if (!this.audit || !request) return;
    const email = typeof input?.email === 'string' ? input.email.trim().slice(0, 200) : '';
    const base = this.base(request, action, 'auth', action === AUDIT_AUTH_ACTIONS.loginBlocked ? 'denied' : 'failed');
    const status = action === AUDIT_AUTH_ACTIONS.loginBlocked ? 429 : reason === 'captcha_failed' ? 403 : 401;
    void (async () => {
      const subject = input?.portal === 'tenant' && email ? await this.identity.loginSubject(email) : null;
      const why = reason ?? (subject?.userId ? (subject.active ? 'wrong_password' : 'inactive_account') : subject?.tenantId ? 'unknown_account' : 'unknown_company');
      const event: AuditEventInput = {
        ...base,
        status,
        reason: why,
        actorId: subject?.userId ?? null,
        actorKind: subject?.userId ? 'tenant-user' : 'anonymous',
        actorName: subject?.displayName ?? null,
        actorEmail: email || null,
        detail: { portal: input?.portal ?? null, identifier: email || null, ...(device ? { deviceId: device } : {}) },
      };
      if (subject?.tenantId) await this.audit?.recordTenant(subject.tenantId, [{ ...event, tenantId: subject.tenantId }]);
      else await this.audit?.recordPlatform([event]);
    })().catch(() => undefined);
  }

  private async requirePrincipal(request: Request): Promise<AuthenticatedPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : request.cookies?.[ACCESS_COOKIE] as string | undefined;
    if (!token) throw new UnauthorizedException();
    try { return await this.identity.verifyAccessToken(token); }
    catch { throw new UnauthorizedException('Access token không hợp lệ.'); }
  }

  private validCsrf(request: Request): string | undefined {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    const cookie = request.cookies?.[CSRF_COOKIE] as string | undefined;
    return value && cookie && value === cookie ? value : undefined;
  }

  private writeCookies(response: Response, session: { accessToken: string; refreshToken: string; csrfToken: string }): void {
    const secure = authCookieSecure();
    response.cookie(ACCESS_COOKIE, session.accessToken, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: ACCESS_COOKIE_AGE });
    response.cookie(REFRESH_COOKIE, session.refreshToken, { httpOnly: true, sameSite: 'lax', secure, path: '/api/auth', maxAge: REFRESH_COOKIE_AGE });
    response.cookie(CSRF_COOKIE, session.csrfToken, { httpOnly: false, sameSite: 'lax', secure, path: '/', maxAge: REFRESH_COOKIE_AGE });
    response.cookie(ACCESS_EXPIRY_COOKIE, String(Date.now() + ACCESS_COOKIE_AGE), { httpOnly: false, sameSite: 'lax', secure, path: '/', maxAge: REFRESH_COOKIE_AGE });
  }
}
