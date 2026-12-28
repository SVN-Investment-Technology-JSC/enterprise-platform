import { effectiveGroupRole, effectiveMembership, mayEditCompanyIdentity, mayManageCompany } from './chat-group-policy.js';

const plain = { roles: ['tenant-user'], permissions: [] as string[] };
const manager = { roles: ['tenant-user'], permissions: ['core.chat.company.manage'] };
const admin = { roles: ['tenant-user', 'tenant-admin'], permissions: [] as string[] };

describe('quyền ở nhóm chung toàn công ty', () => {
  it('quyền quản lý cuộc chung: core.chat.company.manage, tenant.manage hoặc vai trò tenant-admin', () => {
    expect(mayManageCompany(plain)).toBe(false);
    expect(mayManageCompany(manager)).toBe(true);
    expect(mayManageCompany(admin)).toBe(true);
    expect(mayManageCompany({ roles: [], permissions: ['tenant.manage'] })).toBe(true);
  });

  it('người có quyền là thành viên thường được coi như phó nhóm, chỉ ở nhóm chung', () => {
    expect(effectiveGroupRole(manager, { companyWide: true }, 'member')).toBe('deputy');
    expect(effectiveGroupRole(manager, { companyWide: false }, 'member')).toBe('member');
    expect(effectiveGroupRole(plain, { companyWide: true }, 'member')).toBe('member');
    expect(effectiveGroupRole(admin, { companyWide: true }, 'owner')).toBe('owner');
  });

  it('người đã rời nhóm không được nâng vai trò', () => {
    const left = { role: 'member' as const, leftAt: '2026-01-01T00:00:00.000Z' };
    expect(effectiveMembership(manager, { companyWide: true }, left)).toBe(left);
    expect(effectiveMembership(manager, { companyWide: true }, null)).toBeNull();
    expect(effectiveMembership(manager, { companyWide: true }, { role: 'member' as const, leftAt: null })?.role).toBe('deputy');
  });

  it('đổi tên/ảnh nhóm chung: người có quyền hoặc trưởng nhóm', () => {
    expect(mayEditCompanyIdentity(plain, 'member')).toBe(false);
    expect(mayEditCompanyIdentity(plain, 'deputy')).toBe(false);
    expect(mayEditCompanyIdentity(plain, 'owner')).toBe(true);
    expect(mayEditCompanyIdentity(manager, 'member')).toBe(true);
  });
});
