import { ICON_SLOTS } from './slots';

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
});
