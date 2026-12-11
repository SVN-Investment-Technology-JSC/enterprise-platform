import { lateEarlyAllowedOf, parseLateEarlyAllowed } from './late-early-policy';

describe('hạn mức số lần đi muộn + về sớm mỗi tháng', () => {
  it('thiếu, rỗng, null hoặc sai kiểu là không giới hạn', () => {
    for (const config of [null, undefined, {}, { lateEarlyAllowedPerMonth: null }, { lateEarlyAllowedPerMonth: '' }, { lateEarlyAllowedPerMonth: -1 }, { lateEarlyAllowedPerMonth: 1.5 }, { lateEarlyAllowedPerMonth: 'abc' }])
      expect(lateEarlyAllowedOf(config as never)).toBeNull();
  });
  it('số nguyên 0 trở lên là hạn mức (0 nghĩa là không được trễ / sớm lần nào)', () => {
    expect(lateEarlyAllowedOf({ lateEarlyAllowedPerMonth: 0 })).toBe(0);
    expect(lateEarlyAllowedOf({ lateEarlyAllowedPerMonth: 3 })).toBe(3);
    expect(lateEarlyAllowedOf({ lateEarlyAllowedPerMonth: '5' })).toBe(5);
  });
  it('kiểm tra giá trị người dùng nhập', () => {
    expect(parseLateEarlyAllowed(null)).toEqual({ value: null });
    expect(parseLateEarlyAllowed('')).toEqual({ value: null });
    expect(parseLateEarlyAllowed(4)).toEqual({ value: 4 });
    expect(parseLateEarlyAllowed('2')).toEqual({ value: 2 });
    for (const bad of [-1, 1.5, 1001, 'abc']) expect(parseLateEarlyAllowed(bad)).toHaveProperty('error');
  });
});
