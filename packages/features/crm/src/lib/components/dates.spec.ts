import { todayLocalIso } from './dates';

describe('todayLocalIso', () => {
  it('ngày theo giờ máy, đủ hai chữ số tháng và ngày', () => {
    expect(todayLocalIso(new Date(2026, 0, 5, 9, 30))).toBe('2026-01-05');
    expect(todayLocalIso(new Date(2026, 10, 28, 23, 59))).toBe('2026-11-28');
  });

  it('không lệch ngày theo UTC: đầu ngày và cuối ngày giờ máy vẫn là cùng một ngày', () => {
    const start = new Date(2026, 10, 28, 0, 5);
    const end = new Date(2026, 10, 28, 23, 55);
    expect(todayLocalIso(start)).toBe('2026-11-28');
    expect(todayLocalIso(end)).toBe('2026-11-28');
  });

  it('mặc định là hôm nay', () => {
    const now = new Date();
    expect(todayLocalIso()).toBe(todayLocalIso(now));
  });
});
