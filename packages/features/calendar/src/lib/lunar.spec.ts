import { lunarLabel, lunarTitle, solarToLunar } from './lunar';

describe('solarToLunar', () => {
  it('mùng 1 Tết các năm', () => {
    expect(solarToLunar(29, 1, 2025)).toMatchObject({ day: 1, month: 1, year: 2025, leap: false });
    expect(solarToLunar(17, 2, 2026)).toMatchObject({ day: 1, month: 1, year: 2026, leap: false });
    expect(solarToLunar(10, 2, 2024)).toMatchObject({ day: 1, month: 1, year: 2024, leap: false });
    expect(solarToLunar(22, 1, 2023)).toMatchObject({ day: 1, month: 1, year: 2023, leap: false });
  });

  it('giao thừa và cuối năm dương thuộc năm âm trước', () => {
    expect(solarToLunar(16, 2, 2026)).toMatchObject({ day: 29, month: 12, year: 2025 });
    expect(solarToLunar(1, 1, 2026)).toMatchObject({ month: 11, year: 2025 });
  });

  it('tháng nhuận 6 năm 2025', () => {
    // Năm Ất Tỵ 2025 nhuận tháng 6: mùng 1 tháng nhuận là 25/7/2025.
    expect(solarToLunar(25, 7, 2025)).toMatchObject({ day: 1, month: 6, year: 2025, leap: true });
    expect(solarToLunar(24, 7, 2025)).toMatchObject({ month: 6, leap: false });
  });

  it('Trung thu 2026 là 15/8 âm (25/9/2026)', () => {
    expect(solarToLunar(25, 9, 2026)).toMatchObject({ day: 15, month: 8, year: 2026 });
  });

  it('nhãn hiển thị', () => {
    expect(lunarLabel(new Date(2026, 1, 17))).toBe('1/1');
    expect(lunarLabel(new Date(2026, 1, 18))).toBe('2');
    expect(lunarLabel(new Date(2025, 6, 25))).toBe('1/6N');
    expect(lunarTitle(new Date(2026, 1, 17))).toBe('Âm lịch 1/1 năm 2026');
  });
});
