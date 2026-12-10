import type { AuthenticatedPrincipal, LoginRequest } from '@enterprise-platform/contracts-identity';
import type { Response } from 'express';
import { PlatformIdentityController } from './platform-identity.controller';
import type { PlatformIdentityService } from './platform-identity.service';

jest.mock('./platform-identity.service', () => ({
  PlatformIdentityService: class PlatformIdentityService {},
}));

describe('PlatformIdentityController login routing', () => {
  const tenantPrincipal: AuthenticatedPrincipal = {
    kind: 'tenant-user',
    userId: 'user-1',
    sessionId: 'session-1',
    email: 'admin@savina.com',
    displayName: 'Savina Admin',
    roles: ['tenant-admin'],
    permissions: ['tenant.manage'],
    tenantId: 'tenant-1',
    tenantSlug: 'savina',
    membershipId: 'user-1',
  };

  it.each([
    [tenantPrincipal, '/dashboard'],
    [{ ...tenantPrincipal, kind: 'platform-admin' } as AuthenticatedPrincipal, '/platform'],
  ])('returns the correct home for $kind', async (principal, redirectTo) => {
    const identity = {
      login: jest.fn().mockResolvedValue({
        principal,
        accessToken: 'access',
        refreshToken: 'refresh',
        csrfToken: 'csrf',
      }),
    } as unknown as PlatformIdentityService;
    const response = { cookie: jest.fn() } as unknown as Response;
    const controller = new PlatformIdentityController(identity);
    const input: LoginRequest = {
      email: principal.email,
      password: 'password',
      portal: principal.kind === 'platform-admin' ? 'platform' : 'tenant',
    };

    await expect(controller.login(input, response)).resolves.toEqual({
      principal,
      redirectTo,
    });
    // access, refresh, csrf và thời điểm hết hạn của access token (cho trình duyệt hẹn giờ làm mới).
    expect(response.cookie).toHaveBeenCalledTimes(4);
    const expiryCall = (response.cookie as jest.Mock).mock.calls.find(([name]) => name === 'ep_access_exp');
    expect(expiryCall).toBeDefined();
    expect(Number(expiryCall?.[1])).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(expiryCall?.[2]).toMatchObject({ httpOnly: false });
  });
});

describe('PlatformIdentityController rate limiting', () => {
  it('returns 429 after repeated failures and still allows a valid login for another email', async () => {
    const { UnauthorizedException } = await import('@nestjs/common');
    const { AuthRateLimiter } = await import('./auth-rate-limiter.js');
    const limiter = new AuthRateLimiter({
      enabled: true,
      emailRule: { max: 2, windowMs: 60_000 },
      ipRule: { max: 50, windowMs: 60_000 },
      maxKeys: 100,
    });
    const login = jest
      .fn()
      .mockRejectedValue(new UnauthorizedException('Email hoặc mật khẩu không đúng.'));
    const controller = new PlatformIdentityController(
      { login } as unknown as PlatformIdentityService,
      limiter,
    );
    const response = { cookie: jest.fn() } as unknown as Response;
    const req = { ip: '10.0.0.1' } as never;
    const input = { email: 'a@x.com', password: 'bad', portal: 'tenant' } as LoginRequest;
    await expect(controller.login(input, response, req)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.login(input, response, req)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.login(input, response, req)).rejects.toMatchObject({ status: 429 });
    expect(login).toHaveBeenCalledTimes(2);
    login.mockResolvedValue({
      principal: { kind: 'tenant-user' },
      accessToken: 'a',
      refreshToken: 'r',
      csrfToken: 'c',
    });
    await expect(
      controller.login({ ...input, email: 'b@x.com' }, response, req),
    ).resolves.toMatchObject({ redirectTo: '/dashboard' });
  });
});

describe('PlatformIdentityController Turnstile', () => {
  const enforced = {
    siteKey: 'site-key',
    secretKey: 'secret-key',
    expectedHostnames: ['erp.svndts.com'],
    enforce: true,
    testKeys: false,
  };

  it('login-options: chưa bật thì không có captcha; bật thì trả site key và action của form đăng nhập', async () => {
    const { TurnstileService } = await import('./turnstile.service.js');
    const identity = {} as PlatformIdentityService;
    expect(new PlatformIdentityController(identity).loginOptions()).toEqual({ captcha: null });
    const service = new TurnstileService({ config: enforced }, jest.fn() as unknown as typeof fetch);
    expect(new PlatformIdentityController(identity, undefined, service).loginOptions()).toEqual({
      captcha: { provider: 'turnstile', siteKey: 'site-key', action: 'login' },
    });
  });

  it('Nest tiêm TurnstileService của module vào controller, không rơi về bản tắt mặc định', async () => {
    const { Test } = await import('@nestjs/testing');
    const { PlatformIdentityService } = await import('./platform-identity.service.js');
    const { TurnstileService } = await import('./turnstile.service.js');
    const moduleRef = await Test.createTestingModule({
      controllers: [PlatformIdentityController],
      providers: [
        { provide: PlatformIdentityService, useValue: {} },
        { provide: TurnstileService, useFactory: () => new TurnstileService({ config: enforced }, jest.fn() as unknown as typeof fetch) },
      ],
    }).compile();
    expect(moduleRef.get(PlatformIdentityController).loginOptions()).toEqual({
      captcha: { provider: 'turnstile', siteKey: 'site-key', action: 'login' },
    });
    await moduleRef.close();
  });

  it('bắt buộc mà thiếu mã: chặn 403 trước khi kiểm mật khẩu, chỉ tính lỗi theo IP (không khoá email)', async () => {
    const { ForbiddenException } = await import('@nestjs/common');
    const { AuthRateLimiter } = await import('./auth-rate-limiter.js');
    const { TurnstileService } = await import('./turnstile.service.js');
    const limiter = new AuthRateLimiter({
      enabled: true,
      emailRule: { max: 1, windowMs: 60_000 },
      ipRule: { max: 50, windowMs: 60_000 },
      maxKeys: 100,
    });
    const recordFailure = jest.spyOn(limiter, 'recordFailure');
    const login = jest.fn().mockResolvedValue({ principal: { kind: 'tenant-user' }, accessToken: 'a', refreshToken: 'r', csrfToken: 'c' });
    const fetcher = jest.fn();
    const controller = new PlatformIdentityController(
      { login } as unknown as PlatformIdentityService,
      limiter,
      new TurnstileService({ config: enforced }, fetcher as unknown as typeof fetch),
    );
    const response = { cookie: jest.fn() } as unknown as Response;
    const req = { ip: '10.0.0.9', headers: { 'user-agent': 'okhttp/4' } } as never;
    const input = { email: 'victim@x.com', password: 'secret', portal: 'tenant' } as LoginRequest;

    const error = await controller.login(input, response, req).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as InstanceType<typeof ForbiddenException>).getResponse()).toMatchObject({ code: 'CAPTCHA_REQUIRED' });
    expect(login).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(recordFailure).toHaveBeenCalledWith('login', '10.0.0.9');

    // Email chưa bị tính lần sai nào: có mã hợp lệ là đăng nhập được ngay (ngưỡng email ở đây chỉ là 1).
    fetcher.mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true, hostname: 'erp.svndts.com', action: 'login' }) });
    await expect(controller.login({ ...input, captchaToken: 'token' }, response, req)).resolves.toMatchObject({ redirectTo: '/dashboard' });
    expect(login).toHaveBeenCalledTimes(1);
  });
});

describe('PlatformIdentityController change password', () => {
  const principal = {
    kind: 'tenant-user',
    userId: 'user-1',
    sessionId: 'session-1',
    email: 'member@savina.com',
  } as AuthenticatedPrincipal;
  const request = (csrf = 'csrf') => ({
    ip: '10.0.0.2',
    headers: { 'x-csrf-token': csrf },
    cookies: { ep_access: 'access', ep_csrf: 'csrf' },
  }) as never;

  it('changes the password of the signed-in principal', async () => {
    const changeOwnPassword = jest.fn().mockResolvedValue({ revokedSessions: 2 });
    const controller = new PlatformIdentityController({
      verifyAccessToken: jest.fn().mockResolvedValue(principal),
      changeOwnPassword,
    } as unknown as PlatformIdentityService);
    const input = { currentPassword: 'old-password-1', newPassword: 'new-password-12' };

    await expect(controller.changePassword(input, request())).resolves.toEqual({ revokedSessions: 2 });
    expect(changeOwnPassword).toHaveBeenCalledWith(principal, input);
  });

  it('rejects a request without a matching CSRF token', async () => {
    const changeOwnPassword = jest.fn();
    const controller = new PlatformIdentityController({
      verifyAccessToken: jest.fn().mockResolvedValue(principal),
      changeOwnPassword,
    } as unknown as PlatformIdentityService);

    await expect(
      controller.changePassword({ currentPassword: 'a', newPassword: 'b' }, request('other')),
    ).rejects.toMatchObject({ status: 401 });
    expect(changeOwnPassword).not.toHaveBeenCalled();
  });

  it('returns 429 after repeated wrong current passwords', async () => {
    const { BadRequestException } = await import('@nestjs/common');
    const { AuthRateLimiter } = await import('./auth-rate-limiter.js');
    const limiter = new AuthRateLimiter({
      enabled: true,
      emailRule: { max: 2, windowMs: 60_000 },
      ipRule: { max: 50, windowMs: 60_000 },
      maxKeys: 100,
    });
    const changeOwnPassword = jest
      .fn()
      .mockRejectedValue(new BadRequestException('Mật khẩu hiện tại không đúng.'));
    const controller = new PlatformIdentityController(
      {
        verifyAccessToken: jest.fn().mockResolvedValue(principal),
        changeOwnPassword,
      } as unknown as PlatformIdentityService,
      limiter,
    );
    const input = { currentPassword: 'wrong', newPassword: 'new-password-12' };

    await expect(controller.changePassword(input, request())).rejects.toMatchObject({ status: 400 });
    await expect(controller.changePassword(input, request())).rejects.toMatchObject({ status: 400 });
    await expect(controller.changePassword(input, request())).rejects.toMatchObject({ status: 429 });
    expect(changeOwnPassword).toHaveBeenCalledTimes(2);
  });

  it('allows mobile Bearer logout without CSRF cookie while still requiring CSRF for cookie sessions', async () => {
    const logout = jest.fn().mockResolvedValue(undefined);
    const controller = new PlatformIdentityController({
      verifyAccessToken: jest.fn().mockResolvedValue(principal),
      logout,
    } as unknown as PlatformIdentityService);
    const response = { clearCookie: jest.fn() } as unknown as Response;

    const bearerReq = {
      headers: { authorization: 'Bearer mobile-access-token' },
      cookies: {},
    } as never;
    await expect(controller.logout(bearerReq, response)).resolves.toBeUndefined();
    expect(logout).toHaveBeenCalledWith('session-1');

    const cookieReqMissingCsrf = {
      headers: {},
      cookies: { ep_access: 'cookie-token' },
    } as never;
    await expect(controller.logout(cookieReqMissingCsrf, response)).rejects.toMatchObject({ status: 401 });
  });
});

describe('PlatformIdentityController me', () => {
  const principal = { kind: 'tenant-user', userId: 'u1', sessionId: 's1', email: 'a@b.vn', displayName: 'A', roles: [], permissions: [], tenantId: 't1', tenantSlug: 't', membershipId: 'u1' } as AuthenticatedPrincipal;
  const build = () => {
    const identity = { verifyAccessToken: jest.fn().mockResolvedValue(principal) } as unknown as PlatformIdentityService;
    return new PlatformIdentityController(identity);
  };
  const request = (query: Record<string, string> = {}) => ({ headers: {}, cookies: { ep_access: 'jwt' }, query }) as never;
  const response = () => ({ type: jest.fn(), setHeader: jest.fn() }) as unknown as Response;

  it('mặc định trả phiên (JSON) như cũ', async () => {
    const res = response();
    await expect(build().me(request(), res)).resolves.toBe(principal);
    expect(res.type).not.toHaveBeenCalled();
  });

  it.each(['explorer', 'meetings'])('trang nền của trợ lý (?assistant=%s) trả HTML rỗng, không phải JSON', async (kind) => {
    const res = response();
    const body = await build().me(request({ assistant: kind }), res);
    expect(typeof body).toBe('string');
    expect(res.type).toHaveBeenCalledWith('html');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('chưa đăng nhập thì vẫn 401, kể cả với trang nền của trợ lý', async () => {
    const noCookie = { headers: {}, cookies: {}, query: { assistant: 'explorer' } } as never;
    await expect(build().me(noCookie, response())).rejects.toThrow();
  });
});
