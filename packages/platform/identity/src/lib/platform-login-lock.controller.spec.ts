import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import type { Request } from 'express';
import { AuthRateLimiter } from './auth-rate-limiter.js';
import { PlatformAccessController } from './platform-access.controller.js';
import type { PlatformIdentityService } from './platform-identity.service.js';

jest.mock('./platform-identity.service.js', () => ({
  PlatformIdentityService: class {},
}));

describe('Mở khoá đăng nhập bị giới hạn (quản trị)', () => {
  const request = {
    headers: { 'x-csrf-token': 'csrf' },
    cookies: { ep_access: 'token', ep_csrf: 'csrf' },
  } as unknown as Request;
  const noCsrf = { headers: {}, cookies: { ep_access: 'token', ep_csrf: 'csrf' } } as unknown as Request;
  const options = {
    enabled: true,
    emailRule: { max: 3, windowMs: 60_000 },
    ipRule: { max: 5, windowMs: 60_000 },
    maxKeys: 100,
  };
  let principal: AuthenticatedPrincipal;
  let limiter: AuthRateLimiter;
  let identity: {
    verifyAccessToken: jest.Mock;
    coreUser: jest.Mock;
    recordLoginUnlock: jest.Mock;
  };
  let controller: PlatformAccessController;

  const tenantUser = (overrides: Partial<Extract<AuthenticatedPrincipal, { kind: 'tenant-user' }>> = {}) =>
    ({
      kind: 'tenant-user',
      tenantId: 'tenant-a',
      tenantSlug: 'a',
      userId: 'admin-a',
      sessionId: 's',
      membershipId: 'admin-a',
      email: 'admin@a.test',
      displayName: 'Admin A',
      roles: ['tenant-user'],
      // Quyền hiệu lực đã bung bao hàm: `core.users.update` gồm `status.manage` (khoá, mở khoá tài khoản).
      permissions: ['core.users.update', 'core.users.status.manage'],
      ...overrides,
    }) as AuthenticatedPrincipal;
  const block = (email: string) => {
    for (let i = 0; i < 3; i += 1) limiter.recordFailure('login', `10.0.0.${i}`, email);
  };

  beforeEach(() => {
    limiter = new AuthRateLimiter(options);
    principal = tenantUser();
    identity = {
      verifyAccessToken: jest.fn(async () => principal),
      // Chỉ trả người dùng của tenant-a; tenant khác không có người này.
      coreUser: jest.fn(async (tenantId: string, userId: string) => {
        if (tenantId === 'tenant-a' && userId === 'u1') return { id: 'u1', email: 'Quynh.NTN@A.test' };
        throw Object.assign(new Error('Không tìm thấy người dùng.'), { status: 404 });
      }),
      recordLoginUnlock: jest.fn(async () => undefined),
    };
    controller = new PlatformAccessController(identity as unknown as PlatformIdentityService, limiter);
  });

  it('xem trạng thái: báo đang bị chặn, theo email chuẩn hoá chữ thường, kèm thời gian còn lại', async () => {
    block('quynh.ntn@a.test');
    const status = await controller.userLoginLock(request, 'u1');
    expect(status).toMatchObject({ blocked: true, emailBlocked: true, failures: 3, maxFailures: 3 });
    expect(status.retryAfterSeconds).toBeGreaterThan(0);
    expect(identity.coreUser).toHaveBeenCalledWith('tenant-a', 'u1');
  });

  it('mở khoá: xoá bộ đếm của đúng email, ghi nhật ký và đăng nhập lại được', async () => {
    block('quynh.ntn@a.test');
    expect(() => limiter.assertAllowed('login', '1.1.1.1', 'quynh.ntn@a.test')).toThrow();
    await expect(controller.unlockUserLogin(request, 'u1')).resolves.toEqual({ unlocked: true, clearedKeys: 1 });
    expect(() => limiter.assertAllowed('login', '1.1.1.1', 'quynh.ntn@a.test')).not.toThrow();
    expect(identity.recordLoginUnlock).toHaveBeenCalledWith('admin-a', 'tenant-a', { email: 'quynh.ntn@a.test', clearedKeys: 1 });
  });

  it('người dùng của tenant khác không mở khoá/xem được (email lấy theo tenant của người gọi)', async () => {
    principal = tenantUser({ tenantId: 'tenant-b', tenantSlug: 'b' });
    block('quynh.ntn@a.test');
    await expect(controller.unlockUserLogin(request, 'u1')).rejects.toMatchObject({ status: 404 });
    await expect(controller.userLoginLock(request, 'u1')).rejects.toMatchObject({ status: 404 });
    expect(() => limiter.assertAllowed('login', '1.1.1.1', 'quynh.ntn@a.test')).toThrow();
  });

  it('cần quyền sửa người dùng, CSRF hợp lệ; quản trị tenant mặc định được phép', async () => {
    principal = tenantUser({ permissions: ['core.users.read'] });
    await expect(controller.unlockUserLogin(request, 'u1')).rejects.toMatchObject({ status: 403 });
    await expect(controller.userLoginLock(request, 'u1')).rejects.toMatchObject({ status: 403 });
    principal = tenantUser();
    await expect(controller.unlockUserLogin(noCsrf, 'u1')).rejects.toMatchObject({ status: 403 });
    principal = tenantUser({ roles: ['tenant-admin'], permissions: [] });
    await expect(controller.unlockUserLogin(request, 'u1')).resolves.toMatchObject({ unlocked: true });
  });

  it('quản trị nền tảng mở khoá theo email hoặc IP; người dùng tenant bị từ chối', async () => {
    for (let i = 0; i < 5; i += 1) limiter.recordFailure('login', '7.7.7.7', `u${i}@x.test`);
    principal = tenantUser({ roles: ['tenant-admin'] });
    await expect(controller.unlockLogins(request, { ip: '7.7.7.7' })).rejects.toMatchObject({ status: 403 });
    await expect(controller.loginLocks(request, undefined, '7.7.7.7')).rejects.toMatchObject({ status: 403 });

    principal = { kind: 'platform-admin', userId: 'p1', sessionId: 's', email: 'p@x.test', displayName: 'P', roles: ['platform-admin'], permissions: [] };
    await expect(controller.loginLocks(request, undefined, ' 7.7.7.7 ')).resolves.toMatchObject({ blocked: true, ipBlocked: true });
    await expect(controller.unlockLogins(request, { ip: '7.7.7.7' })).resolves.toMatchObject({ unlocked: true });
    await expect(controller.loginLocks(request, undefined, '7.7.7.7')).resolves.toMatchObject({ blocked: false, ipBlocked: false });
    expect(identity.recordLoginUnlock).toHaveBeenCalledWith('p1', null, expect.objectContaining({ ip: '7.7.7.7' }));
    await expect(controller.unlockLogins(request, {})).rejects.toMatchObject({ status: 400 });
  });
});
