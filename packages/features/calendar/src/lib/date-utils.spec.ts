import { addDays, addMinutesToHhmm, addMonths, dayDiff, formatVnDate, hhmmOfIso, parseHhmm, parseYmd, startOfWeek, toIso, toYmd, weekdayIndex, ymdOfIso } from './date-utils';

describe('date-utils', () => {
  it('parseYmd chỉ nhận ngày hợp lệ', () => {
    expect(toYmd(parseYmd('2026-12-01') as Date)).toBe('2026-12-01');
    expect(parseYmd('2026-02-30')).toBeNull();
    expect(parseYmd('01/12/2026')).toBeNull();
    expect(parseYmd('')).toBeNull();
  });

  it('tuần bắt đầu từ thứ Hai: Chủ nhật 06/12/2026 thuộc tuần bắt đầu 30/11', () => {
    expect(toYmd(startOfWeek(new Date(2026, 11, 6)))).toBe('2026-11-30');
    expect(toYmd(startOfWeek(new Date(2026, 11, 7)))).toBe('2026-12-07');
    expect(weekdayIndex(new Date(2026, 11, 6))).toBe(6);
    expect(weekdayIndex(new Date(2026, 11, 7))).toBe(0);
  });

  it('addMonths kẹp ngày cuối tháng', () => {
    expect(toYmd(addMonths(new Date(2026, 0, 31), 1))).toBe('2026-02-28');
    expect(toYmd(addMonths(new Date(2026, 11, 15), 1))).toBe('2027-01-15');
    expect(dayDiff(new Date(2026, 11, 1), addDays(new Date(2026, 11, 1), 9))).toBe(9);
  });

  it('toIso và ngược lại giữ nguyên ngày giờ địa phương', () => {
    const iso = toIso('2026-12-01', '09:30') as string;
    expect(ymdOfIso(iso)).toBe('2026-12-01');
    expect(hhmmOfIso(iso)).toBe('09:30');
    expect(toIso('2026-12-01', '25:00')).toBeNull();
    expect(toIso('', '09:00')).toBeNull();
  });

  it('định dạng dd/MM/yyyy và giờ', () => {
    expect(formatVnDate('2026-12-01')).toBe('01/12/2026');
    expect(formatVnDate('rác')).toBe('');
    expect(parseHhmm('08:30')).toBe(510);
    expect(parseHhmm('xx')).toBeNull();
    expect(addMinutesToHhmm('09:00', 60)).toBe('10:00');
    expect(addMinutesToHhmm('23:30', 120)).toBe('23:59');
  });
});
