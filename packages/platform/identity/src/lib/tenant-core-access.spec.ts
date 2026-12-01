import type { Request } from 'express';
import { ForbiddenException } from '@nestjs/common';
import { TenantCoreAccess } from './tenant-core-access.js';

jest.mock('./platform-identity.service.js', () => ({
  PlatformIdentityService: class PlatformIdentityService {},
}));

describe('TenantCoreAccess.requireCsrf', () => {
  const access = new TenantCoreAccess({} as never);

  it('cho phép client di động xác thực bằng Authorization: Bearer bỏ qua cookie CSRF', () => {
    const req = {
      headers: { authorization: 'Bearer valid-mobile-jwt' },
      cookies: {},
    } as unknown as Request;
    expect(() => access.requireCsrf(req)).not.toThrow();
  });

  it('bắt buộc x-csrf-token khớp cookie ep_csrf khi dùng phiên trình duyệt', () => {
    const missing = {
      headers: {},
      cookies: { ep_access: 'jwt' },
    } as unknown as Request;
    expect(() => access.requireCsrf(missing)).toThrow(ForbiddenException);

    const mismatch = {
      headers: { 'x-csrf-token': 'wrong' },
      cookies: { ep_access: 'jwt', ep_csrf: 'right' },
    } as unknown as Request;
    expect(() => access.requireCsrf(mismatch)).toThrow(ForbiddenException);

    const valid = {
      headers: { 'x-csrf-token': 'csrf-123' },
      cookies: { ep_access: 'jwt', ep_csrf: 'csrf-123' },
    } as unknown as Request;
    expect(() => access.requireCsrf(valid)).not.toThrow();
  });
});

describe('TenantCoreAccess.authorizedPrincipal', () => {
  const tenantUser = { kind: 'tenant-user', userId: 'u1', permissions: ['core.calendar.read'], roles: ['tenant-user'] };

  it('giải lại quyền qua verifyAccessToken (token không mang quyền)', async () => {
    const verifyAccessToken = jest.fn().mockResolvedValue(tenantUser);
    const access = new TenantCoreAccess({ verifyAccessToken } as never);
    const req = { headers: {}, cookies: { ep_access: 'jwt' } } as unknown as Request;
    await expect(access.authorizedPrincipal(req)).resolves.toBe(tenantUser);
    expect(verifyAccessToken).toHaveBeenCalledWith('jwt');
  });

  it('nhận cả Bearer, từ chối khi thiếu token, phiên hỏng, hoặc không phải người dùng doanh nghiệp', async () => {
    const verifyAccessToken = jest.fn().mockResolvedValue(tenantUser);
    const access = new TenantCoreAccess({ verifyAccessToken } as never);
    await access.authorizedPrincipal({ headers: { authorization: 'Bearer abc' }, cookies: {} } as unknown as Request);
    expect(verifyAccessToken).toHaveBeenCalledWith('abc');
    await expect(access.authorizedPrincipal({ headers: {}, cookies: {} } as unknown as Request)).rejects.toThrow('Vui lòng đăng nhập');
    verifyAccessToken.mockRejectedValueOnce(new Error('expired'));
    await expect(access.authorizedPrincipal({ headers: {}, cookies: { ep_access: 'x' } } as unknown as Request)).rejects.toThrow('hết hạn');
    verifyAccessToken.mockResolvedValueOnce({ kind: 'platform-admin', userId: 'a' });
    await expect(access.authorizedPrincipal({ headers: {}, cookies: { ep_access: 'x' } } as unknown as Request)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
