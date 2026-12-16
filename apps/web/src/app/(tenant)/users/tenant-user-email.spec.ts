import {
  buildTenantEmail,
  sanitizeTenantEmailLocal,
  sanitizeTenantEmailSuffix,
  splitTenantEmailInput,
  tenantEmailSuffixError,
} from './tenant-user-email';

describe('tenant user email', () => {
  it('keeps only the local part when a full email is pasted', () => {
    expect(sanitizeTenantEmailLocal(' member@another-company.com ')).toBe(
      'member',
    );
  });

  it('builds an email with the current tenant slug and the chosen suffix', () => {
    expect(buildTenantEmail('member', 'savina', 'com')).toBe('member@savina.com');
    expect(buildTenantEmail('member', 'posotec', 'vn')).toBe('member@posotec.vn');
    expect(buildTenantEmail('member', 'posotec', '.com.vn')).toBe('member@posotec.com.vn');
    expect(buildTenantEmail('member', 'posotec', '')).toBe('member@posotec.com');
  });

  it('takes the suffix from a pasted email of the same tenant only', () => {
    expect(splitTenantEmailInput('an@posotec.vn', 'posotec')).toEqual({ local: 'an', suffix: 'vn' });
    expect(splitTenantEmailInput('an@other.vn', 'posotec')).toEqual({ local: 'an' });
    expect(splitTenantEmailInput('an', 'posotec')).toEqual({ local: 'an' });
  });

  it('sanitizes and validates the suffix', () => {
    expect(sanitizeTenantEmailSuffix(' .Com.VN ')).toBe('com.vn');
    expect(sanitizeTenantEmailSuffix('com.')).toBe('com.');
    expect(buildTenantEmail('a', 'posotec', 'com.')).toBe('a@posotec.com');
    expect(sanitizeTenantEmailSuffix('v-n1')).toBe('vn');
    expect(tenantEmailSuffixError('vn')).toBeUndefined();
    expect(tenantEmailSuffixError('com.vn')).toBeUndefined();
    expect(tenantEmailSuffixError('')).toBeDefined();
    expect(tenantEmailSuffixError('invalid')).toBeDefined();
    expect(tenantEmailSuffixError('a.b.c')).toBeDefined();
  });
});
