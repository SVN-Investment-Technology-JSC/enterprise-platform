import {
  holidayInstanceRange,
  isLeapYear,
  missingSeriesYears,
  REPEATABLE_HOLIDAY_KINDS,
  spanDaysOf,
  splitIsoDate,
} from './holiday-series';

describe('ngày lễ lặp lại hằng năm theo dương lịch', () => {
  it('lấy cùng ngày và tháng mỗi năm', () => {
    expect(holidayInstanceRange(1, 1, 1, 2027)).toEqual({ fromDate: '2027-01-01', toDate: '2027-01-01' });
    expect(holidayInstanceRange(4, 30, 2, 2028)).toEqual({ fromDate: '2028-04-30', toDate: '2028-05-01' });
    expect(holidayInstanceRange(9, 2, 2, 2026)).toEqual({ fromDate: '2026-09-02', toDate: '2026-09-03' });
  });

  it('29/02 lấy 28/02 ở năm không nhuận và giữ 29/02 ở năm nhuận', () => {
    expect(isLeapYear(2028)).toBe(true);
    expect(isLeapYear(2100)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(holidayInstanceRange(2, 29, 1, 2027)).toEqual({ fromDate: '2027-02-28', toDate: '2027-02-28' });
    expect(holidayInstanceRange(2, 29, 1, 2028)).toEqual({ fromDate: '2028-02-29', toDate: '2028-02-29' });
    expect(holidayInstanceRange(2, 29, 2, 2027)).toEqual({ fromDate: '2027-02-28', toDate: '2027-03-01' });
    expect(holidayInstanceRange(2, 29, 2, 2028)).toEqual({ fromDate: '2028-02-29', toDate: '2028-03-01' });
    expect(holidayInstanceRange(2, 29, 1, 2100)).toEqual({ fromDate: '2100-02-28', toDate: '2100-02-28' });
  });

  it('khoảng lễ vắt qua giao năm sang năm kế tiếp', () => {
    expect(holidayInstanceRange(12, 30, 4, 2026)).toEqual({ fromDate: '2026-12-30', toDate: '2027-01-02' });
    expect(holidayInstanceRange(12, 31, 1, 2026)).toEqual({ fromDate: '2026-12-31', toDate: '2026-12-31' });
  });

  it('span_days là số ngày liên tiếp tính cả hai đầu, kể cả khi vắt qua năm và năm nhuận', () => {
    expect(spanDaysOf('2026-04-30', '2026-05-01')).toBe(2);
    expect(spanDaysOf('2026-12-30', '2027-01-02')).toBe(4);
    expect(spanDaysOf('2028-02-28', '2028-03-01')).toBe(3);
    expect(spanDaysOf('2027-02-28', '2027-03-01')).toBe(2);
    expect(() => spanDaysOf('2026-05-02', '2026-05-01')).toThrow(RangeError);
  });

  it('từ chối ngày không có thật', () => {
    expect(() => splitIsoDate('2027-02-29')).toThrow(RangeError);
    expect(() => holidayInstanceRange(2, 30, 1, 2028)).toThrow(RangeError);
    expect(() => holidayInstanceRange(4, 31, 1, 2028)).toThrow(RangeError);
    expect(() => holidayInstanceRange(13, 1, 1, 2028)).toThrow(RangeError);
    expect(() => holidayInstanceRange(1, 1, 0, 2028)).toThrow(RangeError);
  });

  it('tính các năm còn thiếu, bỏ năm đã có dòng (kể cả đã huỷ)', () => {
    expect(missingSeriesYears(2026, 2029, [])).toEqual([2026, 2027, 2028, 2029]);
    expect(missingSeriesYears(2026, 2029, [2026, 2028])).toEqual([2027, 2029]);
    expect(missingSeriesYears(2026, 2029, [2026, 2027, 2028, 2029])).toEqual([]);
    expect(missingSeriesYears(2027, 2026, [])).toEqual([]);
  });

  it('chỉ ngày lễ thường và ngày đặc biệt được lặp', () => {
    expect(REPEATABLE_HOLIDAY_KINDS).toEqual(['HOLIDAY', 'SPECIAL']);
  });
});
