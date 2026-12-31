import { UnauthorizedException } from '@nestjs/common';
import type { AuditEventInput, LoginRequest } from '@enterprise-platform/contracts-identity';
import type { Request, Response } from 'express';
import type { AuditService } from './audit/audit.service';
import { AuthRateLimiter } from './auth-rate-limiter';
import { ensureLoginDevice, loginDeviceTag } from './login-device';
import { PlatformIdentityController } from './platform-identity.controller';
import type { PlatformIdentityService } from './platform-identity.service';

jest.mock('./platform-identity.service', () => ({
  PlatformIdentityService: class PlatformIdentityService {},
}));
jest.mock('./audit/audit.service.js', () => ({ AuditService: class AuditService {} }));

const request = (over: Partial<Request> = {}) => ({ headers: {}, cookies: {}, method: 'POST', path: '/api/auth/v1/login', ip: '117.3.0.135', ...over }) as unknown as Request;
const response = () => ({ cookie: jest.fn() }) as unknown as Response & { cookie: jest.Mock };

describe('mã thiết bị đăng nhập', () => {
  it('trình duyệt chưa có cookie: cấp mã mới (httpOnly, 2 năm); có cookie hay header app thì dùng lại, không cấp thêm', () => {
    const first = response();
    const id = ensureLoginDevice(request(), first);
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first.cookie).toHaveBeenCalledWith('ep_did', id, expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: expect.any(Number) }));
    expect((first.cookie.mock.calls[0][2] as { maxAge: number }).maxAge).toBeGreaterThan(365 * 24 * 3600_000);

    const again = response();
    expect(ensureLoginDevice(request({ cookies: { ep_did: id } }), again)).toBe(id);
    expect(again.cookie).not.toHaveBeenCalled();

    const app = response();
    expect(ensureLoginDevice(request({ headers: { 'x-ep-device': '0c6f3d2a-6b1e-4f6a-9d1c-2a3b4c5d6e7f' } }), app)).toBe('0c6f3d2a-6b1e-4f6a-9d1c-2a3b4c5d6e7f');
    expect(app.cookie).not.toHaveBeenCalled();

    // Giá trị rác bị bỏ, cấp mã mới.
    const junk = response();
    expect(ensureLoginDevice(request({ cookies: { ep_did: '<script>' }, headers: { 'x-ep-device': 'ngắn' } }), junk)).not.toBe('<script>');
    expect(junk.cookie).toHaveBeenCalledTimes(1);
  });

  it('nhật ký chỉ giữ dấu băm ngắn, cố định theo mã', () => {
    expect(loginDeviceTag('abcdefghijklmnop')).toMatch(/^[0-9a-f]{20}$/);
    expect(loginDeviceTag('abcdefghijklmnop')).toBe(loginDeviceTag('abcdefghijklmnop'));
    expect(loginDeviceTag('abcdefghijklmnoq')).not.toBe(loginDeviceTag('abcdefghijklmnop'));
    expect(loginDeviceTag(null)).toBeNull();
  });

  it('đăng nhập sai và đúng đều ghi dấu thiết bị vào nhật ký doanh nghiệp', async () => {
    const recorded: AuditEventInput[] = [];
    const audit = {
      recordTenant: jest.fn(async (_tenant: string, events: AuditEventInput[]) => void recorded.push(...events)),
      recordTenantQuietly: jest.fn((_tenant: string, events: AuditEventInput[]) => void recorded.push(...events)),
      recordPlatform: jest.fn(),
      recordPlatformQuietly: jest.fn(),
    } as unknown as AuditService;
    const principal = { kind: 'tenant-user', tenantId: 'T1', userId: 'U1', email: 'b@savina.vn', displayName: 'Trần Thị B', sessionId: 'S1' };
    const identity = {
      login: jest.fn().mockRejectedValueOnce(new UnauthorizedException()).mockResolvedValueOnce({ principal, accessToken: 'a', refreshToken: 'r', csrfToken: 'c' }),
      loginSubject: jest.fn().mockResolvedValue({ tenantId: 'T1', userId: 'U-ADMIN', displayName: 'admin', active: true }),
    } as unknown as PlatformIdentityService;
    const controller = new PlatformIdentityController(identity, new AuthRateLimiter({ enabled: false, emailRule: { max: 5, windowMs: 60_000 }, ipRule: { max: 50, windowMs: 60_000 }, maxKeys: 100 }), undefined, audit);
    const input: LoginRequest = { email: 'admin@savina.vn', password: 'sai', portal: 'tenant' };

    const res = response();
    await expect(controller.login(input, res, request())).rejects.toBeInstanceOf(UnauthorizedException);
    const issued = res.cookie.mock.calls.find(([name]) => name === 'ep_did')?.[1] as string;
    expect(issued).toBeTruthy();
    await new Promise((resolve) => setImmediate(resolve));
    expect(recorded[0]).toMatchObject({ action: 'auth.login.failed', actorId: 'U-ADMIN', detail: { deviceId: loginDeviceTag(issued) } });

    await controller.login({ ...input, email: 'b@savina.vn', password: 'đúng' }, response(), request({ cookies: { ep_did: issued } }));
    expect(recorded[1]).toMatchObject({ action: 'auth.login.success', actorId: 'U1', detail: { deviceId: loginDeviceTag(issued) } });
  });
});
