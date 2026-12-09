import { canReadCalendar } from './desktop-calendar';

describe('canReadCalendar (cùng luật trang /calendar)', () => {
  it('quản trị tenant (vai trò hoặc tenant.manage) luôn xem được', () => {
    expect(canReadCalendar({ kind: 'tenant-user', roles: ['tenant-admin'], permissions: [] })).toBe(true);
    expect(canReadCalendar({ kind: 'tenant-user', roles: [], permissions: ['tenant.manage'] })).toBe(true);
  });

  it('người khác cần core.calendar.read; thiếu thì không xem được', () => {
    expect(canReadCalendar({ kind: 'tenant-user', roles: [], permissions: ['core.calendar.read'] })).toBe(true);
    expect(canReadCalendar({ kind: 'tenant-user', roles: [], permissions: ['hrm.self.read'] })).toBe(false);
    expect(canReadCalendar({ kind: 'tenant-user' })).toBe(false);
  });
});
