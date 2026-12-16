import { coreAppGlyph } from './core-app-icons';
import { CORE_APPS, isCoreApp, withCoreApps } from './core-apps';
import { MODULE_SLOT_MAP } from './module-slots';

describe('ứng dụng lõi', () => {
  it('Lịch biểu là ứng dụng lõi mở /calendar, luôn active, mã LB', () => {
    expect(CORE_APPS).toHaveLength(4);
    expect(CORE_APPS[0]).toMatchObject({ key: 'calendar', name: 'Lịch biểu', launchUrl: '/calendar', icon: 'LB', entitlementStatus: 'active', requiredAction: 'core.calendar.read' });
    expect(isCoreApp('calendar')).toBe(true);
    expect(isCoreApp('hrm')).toBe(false);
  });

  it('Báo cáo là ứng dụng lõi mở /reports, cần quyền report.access, mã BC', () => {
    expect(CORE_APPS[1]).toMatchObject({ key: 'report', name: 'Báo cáo', launchUrl: '/reports', icon: 'BC', requiredAction: 'report.access' });
    expect(isCoreApp('report')).toBe(true);
  });

  it('Mail là ứng dụng lõi mở /mail, cần quyền mail.use, mã ML', () => {
    expect(CORE_APPS[2]).toMatchObject({ key: 'mail', name: 'Mail', launchUrl: '/mail', icon: 'ML', requiredAction: 'mail.use' });
    expect(isCoreApp('mail')).toBe(true);
    expect(MODULE_SLOT_MAP.mail).toBe('module.mail');
  });

  it('Khách hàng (SVN Connect) là ứng dụng lõi mở /customers, cần quyền connect.inbox.view, mã KH', () => {
    expect(CORE_APPS[3]).toMatchObject({ key: 'connect', name: 'Khách hàng', launchUrl: '/customers', icon: 'KH', requiredAction: 'connect.inbox.view' });
    expect(isCoreApp('connect')).toBe(true);
    expect(MODULE_SLOT_MAP.connect).toBe('module.connect');
  });

  it('nối vào cuối danh mục, không nhân đôi, và lọc theo quyền', () => {
    const modules = [{ key: 'hrm' }, { key: 'calendar' }, { key: 'crm' }];
    expect(withCoreApps(modules).map((entry) => entry.key)).toEqual(['hrm', 'crm', 'calendar', 'report', 'mail', 'connect']);
    expect(withCoreApps(modules, () => false).map((entry) => entry.key)).toEqual(['hrm', 'crm']);
    expect(withCoreApps([]).map((entry) => entry.key)).toEqual(['calendar', 'report', 'mail', 'connect']);
  });

  it('mỗi ứng dụng lõi có ô icon thương hiệu (để superadmin gán) và hình mặc định khi chưa gán', () => {
    expect(MODULE_SLOT_MAP.calendar).toBe('module.calendar');
    expect(MODULE_SLOT_MAP.report).toBe('module.report');
    for (const app of CORE_APPS) {
      expect(MODULE_SLOT_MAP[app.key]).toBeDefined();
      expect(coreAppGlyph(app.key)).toBeTruthy();
    }
    expect(coreAppGlyph('hrm')).toBeUndefined();
  });
});
