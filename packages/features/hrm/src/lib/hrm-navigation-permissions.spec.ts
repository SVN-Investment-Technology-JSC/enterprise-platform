import { expandTenantActions, HRM_ROLE_TEMPLATES } from '@enterprise-platform/contracts-identity';
import { filterHrmNavigation, hrmNavigation, hrmNavigationSections } from './hrm-navigation';
import { HRM_HUBS, type HrmHubPath } from './hrm-hub-tabs';
import { hrmPagePermissions } from './hrm-permissions';

const actionsOf = (...keys: string[]) =>
  expandTenantActions(keys.flatMap((k) => HRM_ROLE_TEMPLATES.find((t) => t.key === k)?.actions ?? []));

function visibleSections(actions: readonly string[]) {
  const any = (required: readonly string[]) => required.some((p) => actions.includes(p));
  return filterHrmNavigation(hrmNavigationSections, hrmPagePermissions, any);
}
const visibleLabels = (actions: readonly string[]) =>
  visibleSections(actions).flatMap((s) => s.items).map((i) => i.label);
const visibleHrefs = (actions: readonly string[]) =>
  visibleSections(actions).flatMap((s) => s.items).map((i) => i.href);
const groupTitles = (actions: readonly string[]) => visibleSections(actions).map((s) => s.title);
/** Tab của một trang gộp mà người dùng thấy (trang không hiện trên menu thì không có tab nào). */
const visibleTabs = (actions: readonly string[], path: HrmHubPath) =>
  visibleHrefs(actions).includes(path)
    ? HRM_HUBS[path].filter((tab) => tab.permissions.some((p) => actions.includes(p))).map((tab) => tab.id as string)
    : [];

describe('HRM sidebar visibility per sample role', () => {
  it('a plain employee only sees OVERVIEW and PERSONAL groups', () => {
    const actions = actionsOf('employee');
    expect(groupTitles(actions)).toEqual(['TỔNG QUAN', 'CÁ NHÂN']);
    expect(visibleHrefs(actions)).toEqual(['/', '/my-work', '/requests', '/profile']);
    expect(visibleLabels(actions)).not.toContain('Giám sát chấm công');
    expect(visibleTabs(actions, '/my-work' as HrmHubPath)).toEqual(['timesheet', 'leave']);
    expect(visibleTabs(actions, '/profile')).toEqual(['profile', 'salary', 'payslips', 'career']);
  });

  it('a department head adds the approval inbox and the team personnel decisions', () => {
    const actions = actionsOf('department-head');
    const labels = visibleLabels(actions);
    expect(labels).toContain('Đơn từ cần xử lý');
    // Trưởng bộ phận theo dõi chấm công của cấp dưới (phạm vi do server giới hạn theo sơ đồ tổ chức).
    expect(labels).toContain('Giám sát chấm công');
    // Quyền xem quyết định nhân sự theo đơn vị mở mục Nhân sự nhưng chỉ có tab Quyết định nhân sự (không có hồ sơ cả công ty).
    expect(labels).toContain('Nhân sự');
    expect(visibleTabs(actions, '/employees')).toEqual(['decisions']);
    for (const hidden of ['Bảng công', 'Phép năm', 'Tiền lương', 'Báo cáo', 'Cấu hình']) expect(labels).not.toContain(hidden);
    expect(groupTitles(actions)).toEqual(['TỔNG QUAN', 'CÁ NHÂN', 'QUẢN LÝ']);
  });

  it('a timekeeper sees timesheets and attendance data, with schedules and shifts under settings', () => {
    const actions = actionsOf('timekeeper');
    expect(visibleTabs(actions, '/timekeeping')).toEqual(['timesheets', 'data']);
    expect(visibleLabels(actions)).toContain('Giám sát chấm công');
    expect(visibleTabs(actions, '/settings')).toEqual(expect.arrayContaining(['time', 'schedules', 'shifts']));
    expect(visibleTabs(actions, '/leave')).toContain('balances');
    expect(visibleTabs(actions, '/settings')).toContain('time');
    expect(visibleHrefs(actions)).not.toContain('/payroll');
    expect(visibleTabs(actions, '/settings')).not.toContain('permissions');
    expect(visibleTabs(actions, '/employees')).not.toContain('employees');
  });

  it('C&B có mọi thứ về lương ở mục Tiền lương (trừ tạm ứng), không còn phải vào Cấu hình', () => {
    const actions = actionsOf('comp-ben');
    expect(visibleTabs(actions, '/employees')).toEqual(expect.arrayContaining(['employees', 'salaries']));
    expect(visibleTabs(actions, '/payroll')).toEqual(['runs', 'policies', 'setup']);
    expect(visibleHrefs(actions)).not.toContain('/settings');
    expect(visibleTabs(actions, '/timekeeping')).not.toContain('data');
  });

  it('HR profile staff see the HR tabs but neither payroll nor the approval inbox (profile corrections are hidden)', () => {
    const actions = actionsOf('hr-profile');
    expect(visibleTabs(actions, '/employees')).toEqual(expect.arrayContaining(['employees', 'decisions']));
    expect(visibleLabels(actions)).not.toContain('Đơn từ cần xử lý');
    expect(visibleHrefs(actions)).not.toContain('/payroll');
    expect(visibleTabs(actions, '/settings')).not.toContain('schedules');
    expect(visibleTabs(actions, '/settings')).not.toContain('permissions');
  });

  it('quản lý chỉ có quyền xem quyết định theo đơn vị thấy tab Quyết định nhân sự (không thấy hồ sơ cả công ty); nhân viên nào cũng thấy Lộ trình thăng tiến', () => {
    const head = actionsOf('department-head');
    expect(visibleTabs(head, '/employees')).toEqual(['decisions']);
    expect(visibleHrefs(head)).toContain('/employees');
    expect(visibleTabs(head, '/profile')).toContain('career');
    const employee = actionsOf('employee');
    expect(visibleTabs(employee, '/profile')).toContain('career');
    expect(visibleTabs(employee, '/employees')).toEqual([]);
  });

  it('vai trò lương thấy đúng tab của Tiền lương theo quyền', () => {
    const approver = actionsOf('payroll-approver');
    expect(visibleTabs(approver, '/payroll')).toEqual(['runs']);
    expect(visibleTabs(approver, '/timekeeping')).toContain('timesheets');
    expect(visibleTabs(actionsOf('payroll-accountant'), '/payroll')).toEqual(['runs', 'advances']);
    // Trưởng phòng nhân sự xem mức lương (không sửa) ở mục Nhân sự, không thấy bảng lương và Thiết lập.
    expect(visibleTabs(actionsOf('hr-head'), '/payroll')).toEqual([]);
    expect(visibleTabs(actionsOf('hr-head'), '/employees')).toContain('salaries');
    const salaryOnly = expandTenantActions(['hrm.salary.read']);
    // Quyền xem lương chỉ thấy Mức lương (ở Nhân sự); Thiết lập cần quyền cấu hình lương.
    expect(visibleTabs(salaryOnly, '/employees')).toEqual(['salaries']);
    expect(visibleTabs(salaryOnly, '/payroll')).toEqual([]);
    expect(visibleHrefs(salaryOnly)).not.toContain('/settings');
    expect(visibleHrefs(salaryOnly)).not.toContain('/timekeeping');
    // Quyền xem lương theo đơn vị (cấp thêm cho trưởng bộ phận) mở tab Mức lương.
    expect(visibleTabs(expandTenantActions([...actionsOf('department-head'), 'hrm.salary.read.unit']), '/employees')).toContain('salaries');
    // Quản lý lương: chỉ Mức lương; Thiết lập chỉ cho người cấu hình lương.
    expect(visibleTabs(expandTenantActions(['hrm.salary.manage']), '/employees')).toEqual(['salaries']);
    // Quyền chính sách lương mở mục Tiền lương, chỉ tab Chính sách lương (không thấy bảng lương hay mức lương).
    const policyOnly = expandTenantActions(['hrm.payroll.policy.read']);
    expect(visibleHrefs(policyOnly)).toContain('/payroll');
    expect(visibleTabs(policyOnly, '/payroll')).toEqual(['policies']);
    expect(visibleTabs(expandTenantActions(['hrm.payroll.policy.manage']), '/payroll')).toEqual(['policies']);
    // Cấu hình lương kéo theo xem chính sách (quyền bao hàm có sẵn).
    expect(visibleTabs(expandTenantActions(['hrm.payroll.configure']), '/payroll')).toEqual(['policies', 'setup']);
  });

  it('Tiền lương gồm các tab theo thứ tự đã chốt', () => {
    expect(HRM_HUBS['/payroll'].map((t) => [t.id, t.label])).toEqual([
      ['runs', 'Bảng lương'],
      ['policies', 'Chính sách lương'],
      ['advances', 'Tạm ứng'],
      ['setup', 'Thiết lập'],
    ]);
    expect(HRM_HUBS['/profile'].find((t) => t.id === 'salary')).toMatchObject({ label: 'Mức lương', permissions: ['hrm.self.salary'] });
  });

  it('Mức lương nằm trong mục Nhân sự, sau Quyết định nhân sự', () => {
    expect(HRM_HUBS['/employees'].map((t) => [t.id, t.label])).toEqual([
      ['employees', 'Nhân viên'],
      ['decisions', 'Quyết định nhân sự'],
      ['salaries', 'Mức lương'],
    ]);
  });

  it('the HRM administrator sees every menu item and every tab', () => {
    const admin = actionsOf('hrm-admin');
    expect(visibleHrefs(admin)).toEqual(hrmNavigation.map((i) => i.href));
    expect(groupTitles(admin)).toEqual(hrmNavigationSections.map((s) => s.title));
    for (const path of Object.keys(HRM_HUBS) as HrmHubPath[])
      expect(visibleTabs(admin, path)).toEqual(HRM_HUBS[path].map((t) => t.id));
  });

  it('permission and role administration is hidden from everyone except hrm.manage', () => {
    for (const key of ['employee', 'department-head', 'hr-profile', 'hr-head', 'timekeeper', 'comp-ben', 'payroll-approver', 'payroll-accountant'])
      expect(visibleTabs(actionsOf(key), '/settings')).not.toContain('permissions');
    expect(visibleTabs(expandTenantActions(['hrm.read']), '/settings')).not.toContain('permissions');
    expect(visibleTabs(expandTenantActions(['hrm.manage']), '/settings')).toContain('permissions');
  });

  it('the approval inbox opens for any approve or request-processing permission', () => {
    for (const key of [
      'hrm.request.approve',
      'hrm.request.approve.all',
      'hrm.request.approve',
      'hrm.request.approve',
      'hrm.request.approve',
      'hrm.request.approve',
      'hrm.request.approve',
      'hrm.request.read',
      'hrm.request.manage',
      'hrm.advance.read',
    ])
      expect(visibleHrefs(expandTenantActions([key]))).toContain('/approvals');
    expect(visibleHrefs(expandTenantActions(['hrm.self.read']))).not.toContain('/approvals');
  });

  it('the annual leave menu: balances need leave.read, settings leave needs leave.manage', () => {
    expect(visibleHrefs(expandTenantActions(['hrm.request.approve']))).not.toContain('/leave');
    expect(visibleTabs(expandTenantActions(['hrm.leave.read']), '/leave')).toEqual(['balances', 'adjustments']);
    const manage = expandTenantActions(['hrm.leave.manage']);
    expect(visibleTabs(manage, '/leave')).toEqual(['balances', 'adjustments']);
    expect(visibleHrefs(manage)).toContain('/leave');
    // Thứ tự tab: quỹ phép năm, quỹ nghỉ bù, lịch sử; lịch sử cũng mở được với riêng quyền xem quỹ nghỉ bù.
    expect(visibleTabs(expandTenantActions(['hrm.leave.read', 'hrm.comp_off.view']), '/leave')).toEqual(['balances', 'comp-off', 'adjustments']);
    expect(visibleTabs(expandTenantActions(['hrm.comp_off.view']), '/leave')).toEqual(['comp-off', 'adjustments']);
    for (const path of ['/employees'] as HrmHubPath[])
      for (const tab of HRM_HUBS[path]) expect(tab.id).not.toBe('leave');
  });
});

describe('Phép của tôi (tab trong Công của tôi)', () => {
  const myWorkTabs = (actions: readonly string[]) => visibleTabs(actions, '/my-work' as HrmHubPath);

  it('chỉ hiện khi có hrm.self.leave; quyền xem toàn tenant không thay cho quyền của chính mình', () => {
    const tab = HRM_HUBS['/my-work'].find((t) => t.id === 'leave');
    expect(tab).toMatchObject({ label: 'Phép của tôi', permissions: ['hrm.self.leave'] });
    expect(myWorkTabs(expandTenantActions(['hrm.self.leave']))).toEqual(['timesheet', 'leave']);
    // Vai trò cũ (chưa tích quyền mới) không thấy tab, dù có quyền xem quỹ phép và quỹ nghỉ bù toàn tenant.
    const legacy = expandTenantActions(['hrm.self.read', 'hrm.leave.read', 'hrm.comp_off.view']);
    expect(myWorkTabs(legacy)).toEqual(['timesheet']);
    expect(myWorkTabs(expandTenantActions(['hrm.self.read']))).toEqual(['timesheet']);
  });

  it('mọi vai trò mẫu HRM đều thấy tab; trang Công của tôi mở được chỉ với quyền mới', () => {
    for (const key of ['employee', 'department-head', 'hr-profile', 'timekeeper', 'comp-ben', 'hrm-admin'])
      expect(myWorkTabs(actionsOf(key))).toContain('leave');
    expect(visibleHrefs(expandTenantActions(['hrm.self.leave']))).toContain('/my-work');
    expect(new Set(hrmPagePermissions['/my-work'])).toEqual(new Set(['hrm.self.read', 'hrm.self.leave']));
  });
});

describe('request reasons and approval configuration tabs', () => {
  const settingsTabs = (actions: readonly string[]) => visibleTabs(actions, '/settings');

  it('keeps the settings tabs in the agreed order with the new labels', () => {
    expect(HRM_HUBS['/settings'].map((t) => [t.id, t.label])).toEqual([
      ['leave', 'Chính sách phép năm'],
      ['overtime-comp', 'Làm thêm và nghỉ bù'],
      ['time', 'Chấm công'],
      ['schedules', 'Phân ca'],
      ['shifts', 'Danh mục ca'],
      ['standard-work', 'Công chuẩn'],
      ['auto-attendance', 'Chấm công tự động'],
      ['request-reasons', 'Loại đơn và lý do'],
      ['request-quota', 'Hạn mức đơn'],
      ['request-time-rules', 'Quy tắc thời gian đơn'],
      ['request-proxy', 'Tạo đơn hộ'],
      ['approval', 'Duyệt đơn'],
      ['operations', 'Vận hành và tích hợp'],
      ['permissions', 'Quyền và vai trò'],
    ]);
  });

  it('comp-off fund: the tab needs comp_off.view; the overtime settings need policy.view or policy.manage', () => {
    expect(visibleTabs(expandTenantActions(['hrm.leave.read']), '/leave')).not.toContain('comp-off');
    for (const key of ['hrm.comp_off.view', 'hrm.comp_off.convert', 'hrm.comp_off.adjust', 'hrm.overtime.classify'])
      expect(visibleTabs(expandTenantActions([key]), '/leave')).toEqual(['comp-off', 'adjustments']);
    expect(visibleTabs(expandTenantActions(['hrm.leave.manage']), '/settings')).not.toContain('overtime-comp');
    expect(visibleTabs(expandTenantActions(['hrm.policy.view']), '/settings')).toEqual(['overtime-comp']);
    expect(visibleTabs(expandTenantActions(['hrm.policy.manage']), '/settings')).toEqual(['overtime-comp']);
    // Chấm công viên xử lý phép nên thấy quỹ nghỉ bù nhưng không được sửa chính sách.
    const timekeeper = actionsOf('timekeeper');
    expect(visibleTabs(timekeeper, '/leave')).toContain('comp-off');
    expect(visibleTabs(timekeeper, '/settings')).not.toContain('overtime-comp');
  });

  it('has no leftover request catalog tab from the previous design', () => {
    const ids = HRM_HUBS['/settings'].map((t) => t.id as string);
    expect(ids).not.toContain('request-catalog');
  });

  it('shows Loại đơn và lý do to hrm.leave.manage and hrm.manage only', () => {
    const tab = HRM_HUBS['/settings'].find((t) => t.id === 'request-reasons');
    expect(tab?.permissions).toEqual(['hrm.leave.manage']);
    expect(settingsTabs(expandTenantActions(['hrm.leave.manage']))).toContain('request-reasons');
    expect(settingsTabs(expandTenantActions(['hrm.manage']))).toContain('request-reasons');
    expect(settingsTabs(actionsOf('timekeeper'))).toContain('request-reasons');
    for (const key of ['hrm.leave.read', 'hrm.request.approve', 'hrm.automation.manage', 'hrm.salary.manage'])
      expect(settingsTabs(expandTenantActions([key]))).not.toContain('request-reasons');
    expect(settingsTabs(actionsOf('employee'))).not.toContain('request-reasons');
  });

  it('shows Duyệt đơn to hrm.automation.manage and hrm.manage only', () => {
    const tab = HRM_HUBS['/settings'].find((t) => t.id === 'approval');
    expect(tab?.permissions).toEqual(['hrm.automation.manage']);
    expect(settingsTabs(expandTenantActions(['hrm.automation.manage']))).toContain('approval');
    expect(settingsTabs(expandTenantActions(['hrm.manage']))).toContain('approval');
    expect(settingsTabs(actionsOf('hrm-admin'))).toContain('approval');
    for (const key of ['hrm.leave.manage', 'hrm.integration.manage', 'hrm.audit.read', 'hrm.request.manage'])
      expect(settingsTabs(expandTenantActions([key]))).not.toContain('approval');
    for (const key of ['employee', 'department-head', 'hr-profile', 'hr-head', 'timekeeper', 'comp-ben'])
      expect(settingsTabs(actionsOf(key))).not.toContain('approval');
  });

  it('automation.manage alone opens the settings page with the approval tab and operations tab', () => {
    const actions = expandTenantActions(['hrm.automation.manage']);
    expect(visibleHrefs(actions)).toContain('/settings');
    expect(settingsTabs(actions)).toEqual(['approval', 'operations']);
  });
});

describe('hub pages', () => {
  it('page permission is exactly the union of its tab permissions', () => {
    for (const path of Object.keys(HRM_HUBS) as HrmHubPath[]) {
      const union = new Set<string>(HRM_HUBS[path].flatMap((t) => [...t.permissions]));
      expect(new Set(hrmPagePermissions[path])).toEqual(union);
    }
  });

  it('uses unique tab ids within a page', () => {
    for (const tabs of Object.values(HRM_HUBS)) {
      const ids: string[] = tabs.map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('work schedule tab', () => {
  it('requires hrm.schedule.read and is implied by manage and bulk', () => {
    const tab = HRM_HUBS['/settings'].find((t) => t.id === 'schedules');
    expect(tab?.permissions).toEqual(['hrm.schedule.read']);
    for (const key of ['hrm.schedule.read', 'hrm.schedule.manage', 'hrm.schedule.bulk'])
      expect(visibleTabs(expandTenantActions([key]), '/settings')).toContain('schedules');
    expect(visibleTabs(actionsOf('employee'), '/settings')).toEqual([]);
    expect(visibleTabs(expandTenantActions(['hrm.shift.read']), '/settings')).toEqual(['shifts']);
  });
});
