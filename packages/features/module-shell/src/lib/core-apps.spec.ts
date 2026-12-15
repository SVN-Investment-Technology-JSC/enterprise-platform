import { CORE_APPS, isCoreApp, withCoreApps } from './core-apps';

describe('ứng dụng lõi', () => {
  it('Lịch biểu là ứng dụng lõi mở /calendar, luôn active, mã LB', () => {
    expect(CORE_APPS).toHaveLength(2);
    expect(CORE_APPS[0]).toMatchObject({ key: 'calendar', name: 'Lịch biểu', launchUrl: '/calendar', icon: 'LB', entitlementStatus: 'active', requiredAction: 'core.calendar.read' });
    expect(isCoreApp('calendar')).toBe(true);
    expect(isCoreApp('hrm')).toBe(false);
  });

  it('Báo cáo là ứng dụng lõi mở /reports, cần quyền report.access, mã BC', () => {
    expect(CORE_APPS[1]).toMatchObject({ key: 'report', name: 'Báo cáo', launchUrl: '/reports', icon: 'BC', requiredAction: 'report.access' });
    expect(isCoreApp('report')).toBe(true);
  });

  it('nối vào cuối danh mục, không nhân đôi, và lọc theo quyền', () => {
    const modules = [{ key: 'hrm' }, { key: 'calendar' }, { key: 'crm' }];
    expect(withCoreApps(modules).map((entry) => entry.key)).toEqual(['hrm', 'crm', 'calendar', 'report']);
    expect(withCoreApps(modules, () => false).map((entry) => entry.key)).toEqual(['hrm', 'crm']);
    expect(withCoreApps([]).map((entry) => entry.key)).toEqual(['calendar', 'report']);
  });
});
