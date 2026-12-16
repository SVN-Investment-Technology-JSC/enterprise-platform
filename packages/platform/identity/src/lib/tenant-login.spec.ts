import {
  composeTenantEmail,
  dominantTenantEmailSuffix,
  isValidTenantEmailSuffix,
  normalizeTenantEmailSuffix,
  tenantEmailSuffixOf,
} from '@enterprise-platform/contracts-identity';
import { PlatformIdentityService } from './platform-identity.service';
import { parseTenantEmail, tenantSlugFromEmail } from './tenant-login';

jest.mock('jose', () => ({}));

describe('tenantSlugFromEmail', () => {
  it.each([
    ['user@savina.com', 'savina'],
    ['USER@ACME-GROUP.COM', 'acme-group'],
    ['  user@tenant1.com  ', 'tenant1'],
    ['admin@savina.local', 'savina'],
    ['user@tenant.vn', 'tenant'],
    ['user@tenant.com.vn', 'tenant'],
    ['user@posotec.net', 'posotec'],
    ['user@posotec.io', 'posotec'],
    ['user@posotec.dev', 'posotec'],
    ['user@truong.edu.vn', 'truong'],
    ['first.last+tag@savinajsc.com', 'savinajsc'],
  ])('resolves the tenant slug from %s', (email, expected) => {
    expect(tenantSlugFromEmail(email)).toBe(expected);
  });

  it.each([
    undefined,
    '',
    'tenant.com',
    '@tenant.com',
    'user@tenant',
    'user@.com',
    'user@tenant_.com',
    'user@-tenant.com',
    'user@tenant-.com',
    'user@ten ant.com',
    'us er@tenant.com',
    'a@b@tenant.com',
    // Đuôi hai nhãn chỉ nhận tên miền cấp hai quen thuộc, để không hiểu nhầm "sub" là tenant.
    'user@sub.tenant.com',
    'user@tenant.abc.vn',
    'user@tenant.com.vn.x',
    // Tài khoản đã khoá được đổi sang đuôi `.invalid`: không bao giờ phân giải thành tenant.
    'old.user@inactive.invalid',
    'user@tenant.com.invalid',
    'user@tenant.c',
    'user@tenant.123',
    'user@tenant.v1',
  ])('rejects an unsupported tenant email: %s', (email) => {
    expect(tenantSlugFromEmail(email)).toBeUndefined();
  });

  it('splits local part, slug and suffix', () => {
    expect(parseTenantEmail(' Nguyen.Van.A@Posotec.COM.VN ')).toEqual({ local: 'nguyen.van.a', slug: 'posotec', suffix: 'com.vn' });
  });
});

describe('tenant email suffix helpers', () => {
  it('validates and normalizes suffixes', () => {
    expect(normalizeTenantEmailSuffix(' .COM.vn. ')).toBe('com.vn');
    expect(['com', 'vn', 'com.vn', 'local', 'io'].every(isValidTenantEmailSuffix)).toBe(true);
    expect(['', 'invalid', 'a.b.c', 'tenant.com', 'v1', 'c'].some(isValidTenantEmailSuffix)).toBe(false);
  });

  it('reads the suffix only when the email belongs to the tenant', () => {
    expect(tenantEmailSuffixOf('a@posotec.vn', 'posotec')).toBe('vn');
    expect(tenantEmailSuffixOf('a@savina.com', 'posotec')).toBeUndefined();
    expect(tenantEmailSuffixOf('a@inactive.invalid', 'posotec')).toBeUndefined();
  });

  it('suggests the most used suffix among the tenant users, else the fallback', () => {
    expect(dominantTenantEmailSuffix(['a@posotec.vn', 'b@posotec.vn', 'c@posotec.com', 'x@inactive.invalid', 'y@other.vn'], 'posotec')).toBe('vn');
    expect(dominantTenantEmailSuffix(['x@inactive.invalid', null], 'posotec')).toBe('com');
    expect(dominantTenantEmailSuffix([], 'posotec', 'com.vn')).toBe('com.vn');
  });

  it('composes the email with a default suffix when empty', () => {
    expect(composeTenantEmail('a', 'posotec', '.VN')).toBe('a@posotec.vn');
    expect(composeTenantEmail('a', 'posotec', '')).toBe('a@posotec.com');
  });
});

describe('PlatformIdentityService.login (portal tenant) phân giải tenant theo nhãn sau @', () => {
  function setup() {
    const service = new PlatformIdentityService();
    const query = jest.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    (service as unknown as { pool: { query: jest.Mock } }).pool = { query };
    return { service, query };
  }

  it.each([
    ['an@posotec.vn', 'posotec'],
    ['an@posotec.com.vn', 'posotec'],
    ['AN@SAVINAJSC.COM', 'savinajsc'],
  ])('%s tìm tenant %s (không có tenant thì báo sai thông tin như cũ)', async (email, slug) => {
    const { service, query } = setup();
    await expect(service.login({ email, password: 'x', portal: 'tenant' })).rejects.toMatchObject({ status: 401 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toEqual([slug]);
  });

  it.each(['an@inactive.invalid', 'an@sub.posotec.com', 'an'])('%s bị từ chối mà không truy vấn tenant', async (email) => {
    const { service, query } = setup();
    await expect(service.login({ email, password: 'x', portal: 'tenant' })).rejects.toMatchObject({ status: 401 });
    expect(query).not.toHaveBeenCalled();
  });
});
