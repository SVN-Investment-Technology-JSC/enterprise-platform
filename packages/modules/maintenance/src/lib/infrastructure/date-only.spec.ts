import { dateOnly } from './date-only.js';

describe('dateOnly', () => {
  it('cột date do driver trả về là Date: ra đúng YYYY-MM-DD, không phải chuỗi "Sat Nov 28"', () => {
    expect(dateOnly(new Date(2026, 10, 28))).toBe('2026-11-28');
    expect(dateOnly(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('giá trị đã là chuỗi ngày hoặc ngày giờ ISO thì lấy phần ngày', () => {
    expect(dateOnly('2026-11-28')).toBe('2026-11-28');
    expect(dateOnly('2026-11-28T00:00:00.000Z')).toBe('2026-11-28');
  });
});
