import { isPlatformScopedPath } from './scoped-tenant-theme';

describe('isPlatformScopedPath', () => {
  it.each(['/platform', '/platform/tenants/abc', '/platform/brand-studio/standards', '/login', '/login/admin'])(
    '%s dùng giao diện nền tảng, không theo công ty',
    (path) => expect(isPlatformScopedPath(path)).toBe(true),
  );

  it.each(['/dashboard', '/appearance', '/applications', '/plan', '/meet/abc', '/platformer', '/login-help', '/', null, undefined])(
    '%s theo giao diện công ty',
    (path) => expect(isPlatformScopedPath(path)).toBe(false),
  );
});
