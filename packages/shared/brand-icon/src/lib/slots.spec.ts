import { BUILT_IN_SLOT_GROUPS, ICON_SLOTS, SLOT_GROUP_LABELS, getIconSlotMeta, moduleSlotId } from './slots';

describe('vị trí icon thương hiệu', () => {
  it('mã vị trí không trùng nhau', () => {
    const ids = ICON_SLOTS.map((slot) => slot.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('thẻ Phiếu tài chính cần xử lý của Bảng điều khiển có vị trí riêng, cùng khuôn các thẻ dashboard khác', () => {
    const slot = ICON_SLOTS.find((item) => item.id === 'dashboard.finance-tasks');
    expect(slot).toMatchObject({ group: 'dashboard', colorMode: 'mono', recommendedSize: 18, label: 'Thẻ Phiếu tài chính cần xử lý' });
    // Chỉ so với các thẻ khối của Bảng điều khiển; ô thao tác nhanh (20px) và biểu tượng bảng vận hành (16px) có cỡ riêng.
    for (const sibling of ICON_SLOTS.filter((item) => item.group === 'dashboard' && !/^dashboard\.(quick|ops)\./.test(item.id)))
      expect({ colorMode: sibling.colorMode, recommendedSize: sibling.recommendedSize }).toEqual({ colorMode: 'mono', recommendedSize: 18 });
  });

  it('ứng dụng lõi (Lịch biểu, Báo cáo, Mail, Khách hàng) có ô icon riêng nhóm phân hệ để superadmin gán, ánh xạ từ khoá ứng dụng', () => {
    for (const [key, slot, label] of [
      ['calendar', 'module.calendar', 'Lịch biểu'],
      ['report', 'module.report', 'Báo cáo'],
      ['mail', 'module.mail', 'Mail'],
      ['connect', 'module.connect', 'Khách hàng (ERP Connect)'],
    ] as const) {
      expect(moduleSlotId(key)).toBe(slot);
      expect(getIconSlotMeta(slot)).toMatchObject({ group: 'module', label, colorMode: 'brand' });
    }
  });

  it('ERP Connect: nhóm "ERP Connect" có đủ vị trí dùng chung web/mobile/trợ lý (mã đúng mẫu, icon đơn sắc)', () => {
    const ids = ICON_SLOTS.filter((slot) => slot.group === 'connect').map((slot) => slot.id);
    for (const id of ['connect.inbox.mine', 'connect.inbox.waiting', 'connect.inbox.all', 'connect.inbox.done', 'connect.action.invite', 'connect.action.done', 'connect.action.handover', 'connect.action.transfer', 'connect.action.create-group', 'connect.action.relink', 'connect.action.qr-download', 'connect.action.copy-link', 'connect.action.company-qr', 'connect.profile.erp', 'connect.profile.call-history', 'connect.group.company', 'connect.member.menu', 'connect.portal.tab.chat', 'connect.portal.tab.orders', 'connect.portal.tab.contacts', 'connect.portal.tab.settings', 'connect.portal.space.work', 'connect.portal.space.personal', 'connect.portal.call', 'connect.portal.video', 'connect.card.order', 'connect.card.contract', 'connect.card.payment-term', 'connect.card.warranty', 'connect.card.promotion', 'connect.card.receivable', 'connect.card.project', 'connect.card.task', 'connect.card.incident', ...['profile', 'security', 'privacy', 'calls', 'notify', 'storage', 'language', 'terms', 'methods', 'delete', 'claim', 'companies'].map((key) => `connect.portal.settings.${key}`)]) {
      expect(ids).toContain(id);
      expect(getIconSlotMeta(id)).toMatchObject({ colorMode: 'mono' });
    }
    expect(SLOT_GROUP_LABELS['connect']).toBe('ERP Connect');
    expect(BUILT_IN_SLOT_GROUPS.map((group) => group.key)).toContain('connect');
  });

  it('thông báo hệ thống có vị trí riêng: mục menu Super admin (đơn sắc) và ô icon trong chuông thông báo', () => {
    expect(getIconSlotMeta('nav.system-announcements')).toMatchObject({ group: 'nav', label: 'Thông báo hệ thống', colorMode: 'mono', recommendedSize: 18 });
    expect(getIconSlotMeta('notification.system')).toMatchObject({ group: 'notification', label: 'Thông báo: Hệ thống', colorMode: 'brand', recommendedSize: 36 });
  });

  it('email cá nhân và quên mật khẩu có vị trí icon riêng (đơn sắc, cùng mã cho web và mobile)', () => {
    expect(getIconSlotMeta('profile.recovery-email')).toMatchObject({ group: 'account', label: 'Hồ sơ · Email cá nhân', colorMode: 'mono', recommendedSize: 16 });
    expect(getIconSlotMeta('auth.forgot-password')).toMatchObject({ group: 'account', label: 'Đăng nhập · Quên mật khẩu', colorMode: 'mono' });
  });
});

