import {
  formatOtHours,
  otNextDayRestLabel,
  otPeriodCompact,
  otRequestView,
} from './ot-request-view';

/** Giờ Việt Nam (UTC+7) thành mốc ISO. */
const vn = (date: string, time: string) =>
  new Date(`${date}T${time}:00+07:00`).toISOString();
const range = (
  id: string,
  from: [string, string],
  to: [string, string],
  plannedMinutes: number,
  nextDayRest?: 'NONE' | 'HALF' | 'FULL',
) => ({
  id,
  workDate: from[0],
  startTime: `${from[1]}:00`,
  endTime: `${to[1]}:00`,
  fromAt: vn(...from),
  toAt: vn(...to),
  plannedMinutes,
  status: 'PENDING' as const,
  ...(nextDayRest ? { nextDayRest } : {}),
});

/** Đơn trong ảnh: 5 khoảng 10 + 7 + 7 + 11 + 7 giờ = 42 giờ = 2520 phút. */
const FIVE = [
  range('a', ['2026-11-26', '17:00'], ['2026-11-27', '03:00'], 600, 'NONE'),
  range('b', ['2026-11-27', '17:00'], ['2026-11-28', '00:00'], 420, 'FULL'),
  range('c', ['2026-11-28', '16:00'], ['2026-11-28', '23:00'], 420, 'NONE'),
  range('d', ['2026-11-29', '17:00'], ['2026-11-30', '04:00'], 660, 'HALF'),
  range('e', ['2026-11-30', '17:00'], ['2026-12-01', '00:00'], 420),
];

describe('formatOtHours: phút thành giờ', () => {
  it.each([
    [2520, '42 giờ'],
    [90, '1,5 giờ'],
    [45, '0,75 giờ'],
    [600, '10 giờ'],
    [0, '0 giờ'],
    [20, '0,33 giờ'],
  ])('%i phút là %s', (minutes, text) =>
    expect(formatOtHours(minutes)).toBe(text),
  );

  it('thiếu hoặc không hợp lệ thì "—"', () => {
    expect(formatOtHours(undefined)).toBe('—');
    expect(formatOtHours(null)).toBe('—');
    expect(formatOtHours(Number.NaN)).toBe('—');
    expect(formatOtHours(-5)).toBe('—');
  });
});

describe('otRequestView: đơn nhiều khoảng', () => {
  const view = otRequestView({ id: 'main', groupRanges: FIVE });

  it('tổng giờ bằng tổng phút các khoảng (qua đêm 17:00-03:00 là 10 giờ, 17:00-00:00 là 7 giờ)', () => {
    expect(view.multi).toBe(true);
    expect(view.count).toBe(5);
    expect(view.totalMinutes).toBe(2520);
    expect(view.totalLabel).toBe('42 giờ');
    expect(view.ranges.map((g) => g.hoursLabel)).toEqual([
      '10 giờ',
      '7 giờ',
      '7 giờ',
      '11 giờ',
      '7 giờ',
    ]);
  });

  it('mỗi khoảng: thứ + ngày/tháng, giờ, "hôm sau" khi qua đêm (kể cả kết thúc đúng 00:00)', () => {
    expect(view.ranges.map((g) => g.dateLabel)).toEqual([
      'T5 26/11',
      'T6 27/11',
      'T7 28/11',
      'CN 29/11',
      'T2 30/11',
    ]);
    expect(view.ranges.map((g) => g.timeSpanText)).toEqual([
      '17:00 - 03:00 (hôm sau)',
      '17:00 - 00:00 (hôm sau)',
      '16:00 - 23:00',
      '17:00 - 04:00 (hôm sau)',
      '17:00 - 00:00 (hôm sau)',
    ]);
    expect(view.ranges.map((g) => g.crossesMidnight)).toEqual([
      true,
      true,
      false,
      true,
      true,
    ]);
    expect(view.anyCrossesMidnight).toBe(true);
  });

  it('sáng hôm sau: Làm việc bình thường / Nghỉ cả ngày / Nghỉ nửa ngày; đã lưu giá trị thì hiện cả khi không qua đêm; API cũ chưa trả là chưa khai báo', () => {
    expect(view.ranges.map((g) => g.nextDayRestLabel)).toEqual([
      'Làm việc bình thường',
      'Nghỉ cả ngày',
      'Làm việc bình thường',
      'Nghỉ nửa ngày',
      'Chưa khai báo (mặc định: làm việc bình thường)',
    ]);
  });
});

describe('otRequestView: đơn một khoảng', () => {
  it('đơn mới có fromAt/toAt', () => {
    const view = otRequestView({ ...FIVE[0], id: 'one' });
    expect(view.multi).toBe(false);
    expect(view.totalLabel).toBe('10 giờ');
    expect(view.ranges[0]?.periodText).toBe(
      '26/11/2026 17:00 -> 27/11/2026 03:00',
    );
  });

  it('đơn cũ chỉ có ngày và giờ: không qua đêm', () => {
    const view = otRequestView({
      id: 'old',
      workDate: '2026-10-12',
      startTime: '18:00:00',
      endTime: '20:30:00',
      plannedMinutes: 150,
    });
    const only = view.ranges[0];
    expect(only?.periodText).toBe('12/10/2026 (18:00 - 20:30)');
    expect(only?.crossesMidnight).toBe(false);
    expect(only?.nextDayRestLabel).toBe('—');
    expect(view.totalLabel).toBe('2,5 giờ');
  });

  it('đơn cũ có giờ kết thúc không sau giờ bắt đầu là qua đêm', () => {
    const only = otRequestView({
      id: 'old',
      workDate: '2026-10-12',
      startTime: '22:00',
      endTime: '04:00',
      plannedMinutes: 360,
    }).ranges[0];
    expect(only?.crossesMidnight).toBe(true);
    expect(only?.nextDayRestLabel).toBe('Chưa khai báo (mặc định: làm việc bình thường)');
  });

  it('một phần tử groupRanges vẫn là đơn một khoảng, lấy từ chính dòng đơn', () => {
    expect(otRequestView({ ...FIVE[0], groupRanges: [FIVE[0]] }).multi).toBe(
      false,
    );
  });
});

describe('otNextDayRestLabel', () => {
  it('khoảng không qua đêm vẫn hiện giá trị đã lưu, chưa có giá trị thì "—"', () => {
    expect(otNextDayRestLabel('FULL', false)).toBe('Nghỉ cả ngày');
    expect(otNextDayRestLabel(undefined, false)).toBe('—');
    expect(otNextDayRestLabel('HALF', true)).toBe('Nghỉ nửa ngày');
    expect(otNextDayRestLabel(undefined, true)).toBe(
      'Chưa khai báo (mặc định: làm việc bình thường)',
    );
    expect(otNextDayRestLabel('KHAC', true)).toBe(
      'Chưa khai báo (mặc định: làm việc bình thường)',
    );
  });
});

describe('otPeriodCompact: cột "Thời gian" của danh sách', () => {
  it('đơn nhiều khoảng: dòng đầu là khoảng đầu, dòng hai là "+4 khoảng · 42 giờ", tooltip liệt kê đủ', () => {
    const { lines, title } = otPeriodCompact({ id: 'main', groupRanges: FIVE });
    expect(lines).toEqual([
      '26/11/2026 17:00 -> 27/11/2026 03:00',
      '+4 khoảng · 42 giờ',
    ]);
    expect(title.split('\n')).toHaveLength(6);
    expect(title).toContain(
      'T6 27/11: 17:00 - 00:00 (hôm sau) · 7 giờ · Ngày hôm sau: Nghỉ cả ngày',
    );
    expect(title).toContain('T7 28/11: 16:00 - 23:00 · 7 giờ');
    expect(title.endsWith('Tổng: 42 giờ')).toBe(true);
  });

  it('đơn một khoảng qua đêm: thêm số giờ và sáng hôm sau', () => {
    expect(otPeriodCompact({ ...FIVE[1], id: 'one' }).lines).toEqual([
      '27/11/2026 17:00 -> 28/11/2026 00:00 · 7 giờ',
      'Ngày hôm sau: Nghỉ cả ngày',
    ]);
  });

  it('đơn một khoảng không qua đêm: thêm dòng ngày hôm sau theo giá trị đã lưu', () => {
    expect(otPeriodCompact({ ...FIVE[2], id: 'one' }).lines).toEqual([
      '28/11/2026 16:00 -> 28/11/2026 23:00 · 7 giờ',
      'Ngày hôm sau: Làm việc bình thường',
    ]);
  });
});
