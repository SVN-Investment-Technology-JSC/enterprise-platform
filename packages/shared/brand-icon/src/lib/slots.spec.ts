import { ICON_SLOTS, getIconSlotMeta, moduleSlotId } from './slots';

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
      ['connect', 'module.connect', 'Khách hàng (SVN Connect)'],
    ] as const) {
      expect(moduleSlotId(key)).toBe(slot);
      expect(getIconSlotMeta(slot)).toMatchObject({ group: 'module', label, colorMode: 'brand' });
    }
  });
});
