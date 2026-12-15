import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { FLEET_ADMIN_NOTICE_PERMISSIONS, fleetAccess, isFleetAdmin } from './calendar-fleet-access.js';

const me = '66666666-6666-4666-8666-666666666666';
const other = '77777777-7777-4777-8777-777777777777';

const principal = (permissions: string[] = [], roles: string[] = ['employee']): TenantUserPrincipal =>
  ({ userId: me, tenantId: 't', roles, permissions, displayName: 'Tôi' }) as unknown as TenantUserPrincipal;

describe('quyền duyệt và điều chỉnh xe (fleetAccess)', () => {
  it('quản trị tenant (vai trò hoặc tenant.manage) luôn duyệt và điều chỉnh được, kể cả khi chưa có cấu hình', () => {
    for (const admin of [principal([], ['tenant-admin']), principal(['tenant.manage'])]) {
      expect(isFleetAdmin(admin)).toBe(true);
      expect(fleetAccess(admin, null)).toEqual({ approve: true, adjust: true });
      expect(fleetAccess(admin, { approverUserIds: [], adjusterUserIds: [] })).toEqual({ approve: true, adjust: true });
      expect(fleetAccess(admin, { approverUserIds: [other], adjusterUserIds: [other] })).toEqual({ approve: true, adjust: true });
    }
  });

  it('danh sách trống hoặc chưa có bảng cấu hình: người giữ quyền cũ dispatch hoặc settings KHÔNG duyệt, KHÔNG điều chỉnh được', () => {
    for (const keys of [['core.calendar.fleet.dispatch'], ['core.calendar.settings'], ['core.calendar.fleet.dispatch', 'core.calendar.settings', 'core.calendar.fleet.manage']]) {
      expect(fleetAccess(principal(keys), null)).toEqual({ approve: false, adjust: false });
      expect(fleetAccess(principal(keys), { approverUserIds: [], adjusterUserIds: [] })).toEqual({ approve: false, adjust: false });
    }
  });

  it('chỉ người có tên trong từng danh sách: duyệt và điều chỉnh tách biệt, không phân biệt hoa thường', () => {
    expect(fleetAccess(principal(), { approverUserIds: [me], adjusterUserIds: [other] })).toEqual({ approve: true, adjust: false });
    expect(fleetAccess(principal(), { approverUserIds: [other], adjusterUserIds: [me] })).toEqual({ approve: false, adjust: true });
    const upper = { ...principal(), userId: me.toUpperCase() } as TenantUserPrincipal;
    expect(fleetAccess(upper, { approverUserIds: [me], adjusterUserIds: [me] })).toEqual({ approve: true, adjust: true });
    // Giữ quyền cũ mà không có tên thì vẫn không được, dù danh sách của người khác đã có.
    expect(fleetAccess(principal(['core.calendar.fleet.dispatch', 'core.calendar.settings']), { approverUserIds: [other], adjusterUserIds: [other] })).toEqual({ approve: false, adjust: false });
  });

  it('thông báo khi chưa chọn người: chỉ nhắm quản trị tenant, không theo quyền cũ', () => {
    expect([...FLEET_ADMIN_NOTICE_PERMISSIONS]).toEqual(['tenant.manage']);
  });
});
