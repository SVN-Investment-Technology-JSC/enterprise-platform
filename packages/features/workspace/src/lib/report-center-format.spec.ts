import { alignOf, formatCellText, formatDateTime, formatDay, formatDecimal, formatInteger, formatMoneyCompact, formatReportValue } from './report-center-format';

describe('định dạng số liệu báo cáo (chuẩn Việt Nam)', () => {
  it('số nguyên, thập phân, tiền gọn', () => {
    expect(formatInteger(1234567)).toBe('1.234.567');
    expect(formatInteger(-45000.6)).toBe('-45.001');
    expect(formatDecimal(0.5)).toBe('0,5');
    expect(formatDecimal(-1234.56, 2)).toBe('-1.234,56');
    expect(formatMoneyCompact(21_100_000_000)).toBe('21,1 tỷ');
    expect(formatMoneyCompact(12_770_000_000)).toBe('12,77 tỷ');
    expect(formatMoneyCompact(8_330_000)).toBe('8,3 triệu');
    expect(formatMoneyCompact(999_999)).toBe('999.999');
  });

  it('ngày dd/MM/yyyy và theo định dạng cột', () => {
    expect(formatDay('2026-12-06')).toBe('06/12/2026');
    expect(formatDay('không phải ngày')).toBe('không phải ngày');
    expect(formatReportValue('2026-12-06', 'date')).toBe('06/12/2026');
    expect(formatReportValue(57.5, 'percent')).toBe('57,5%');
    expect(formatReportValue(12, 'days')).toBe('12 ngày');
    expect(formatReportValue(3.5, 'hours')).toBe('3,5 giờ');
    expect(formatReportValue(2400000000, 'money')).toBe('2.400.000.000');
    expect(formatReportValue(null, 'money')).toBe('');
    expect(formatReportValue('Đang làm')).toBe('Đang làm');
    expect(formatDateTime('xx')).toBe('xx');
  });

  it('ô có màu nghĩa hiển thị giá trị thật; căn lề: số phải, ngày giữa, chữ trái', () => {
    const money = { key: 'a', label: 'A', format: 'money' } as const;
    expect(formatCellText({ v: 1500, tone: 'bad' }, money)).toBe('1.500');
    expect(formatCellText(undefined, money)).toBe('');
    expect(alignOf(money)).toBe('right');
    expect(alignOf({ key: 'd', label: 'D', format: 'date' })).toBe('center');
    expect(alignOf({ key: 't', label: 'T' })).toBe('left');
    expect(alignOf({ key: 't', label: 'T', align: 'center' })).toBe('center');
  });
});
