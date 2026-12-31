import { SETTINGS_GROUPS, settingsTab } from './crm-settings';
import { settingsTabAllowed } from './settings.model';

describe('Nhóm mục của trang Cấu hình', () => {
  it('chia 4 nhóm, đủ các mục, mỗi mục một lần', () => {
    expect(SETTINGS_GROUPS.map((group) => group.label)).toEqual(['Chung', 'Giá và khuyến mãi', 'Báo giá', 'Phê duyệt']);
    const ids = SETTINGS_GROUPS.flatMap((group) => group.tabs.map((tab) => tab.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(
      ['approval-flows', 'discount-policies', 'document-types', 'general', 'pipelines', 'price-lists', 'promotions', 'quote-forms', 'quote-preview', 'sales-organizations', 'sales-process'].sort(),
    );
  });

  it('đường dẫn cũ vẫn mở đúng mục; lạ thì về mục chung', () => {
    expect(settingsTab('approval')).toBe('approval-flows');
    expect(settingsTab('quote-forms')).toBe('quote-forms');
    expect(settingsTab('promotions')).toBe('promotions');
    expect(settingsTab('khong-co')).toBe('general');
    expect(settingsTab(undefined)).toBe('general');
  });
});

describe('Quyền vào các mục Cấu hình', () => {
  const base = { isTenantAdmin: false, canManage: false };

  it('Quản trị bán hàng không tự có Quy trình duyệt (quyền riêng); người chỉ có quyền xem Quy trình duyệt chỉ thấy mục đó', () => {
    expect(settingsTabAllowed('approval-flows', { ...base, canManage: true })).toBe(false);
    expect(settingsTabAllowed('general', { ...base, canManage: true })).toBe(true);
    expect(settingsTabAllowed('approval-flows', { ...base, canReadApprovalFlow: true })).toBe(true);
    expect(settingsTabAllowed('general', { ...base, canReadApprovalFlow: true })).toBe(false);
    expect(settingsTabAllowed('approval-flows', { isTenantAdmin: true, canManage: false })).toBe(true);
    expect(settingsTabAllowed('price-lists', { isTenantAdmin: true, canManage: false })).toBe(true);
  });
});
