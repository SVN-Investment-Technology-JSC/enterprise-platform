import { nextPeriod, overlappingPair, overlaps, periodIso, splitAroundBusy, type Period } from './dispatch-periods';

const at = (month: number, day: number, hour = 0) => new Date(2026, month - 1, day, hour, 0).toISOString();
const busy = (startDay: number, startHour: number, endDay: number, endHour: number) => ({ startAt: at(12, startDay, startHour), endAt: at(12, endDay, endHour) });
const period = (from: number, to: number, startTime = '07:00', endTime = '19:00'): Period => ({ startDate: `2026-12-${String(from).padStart(2, '0')}`, startTime, endDate: `2026-12-${String(to).padStart(2, '0')}`, endTime });

describe('periodIso', () => {
  it('đổi ra ISO; thiếu giờ hoặc giờ về không sau giờ đi thì null', () => {
    expect(periodIso(period(1, 5))).toEqual({ startAt: at(12, 1, 7), endAt: at(12, 5, 19) });
    expect(periodIso({ ...period(1, 1), endTime: '07:00' })).toBeNull();
    expect(periodIso({ ...period(1, 1), startTime: '' })).toBeNull();
  });
});

describe('nextPeriod', () => {
  it('ngày liền sau khoảng cuối, giữ độ dài và giờ', () => {
    expect(nextPeriod(period(1, 3))).toEqual(period(4, 6));
    expect(nextPeriod(period(10, 10, '08:00', '17:00'))).toEqual(period(11, 11, '08:00', '17:00'));
  });
});

describe('overlappingPair', () => {
  it('phát hiện hai khoảng chồng nhau; liền kề thì không', () => {
    expect(overlappingPair([period(1, 3), period(3, 5)])).toEqual([0, 1]);
    expect(overlappingPair([period(1, 2), period(4, 5)])).toBeNull();
    expect(overlappingPair([{ ...period(3, 3), endTime: '12:00' }, { ...period(3, 3), startTime: '12:00' }])).toBeNull();
  });
});

describe('splitAroundBusy', () => {
  it('bận ngày 3 thì chia 01-05 thành 01-02 và 04-05, giữ giờ đi/về của khoảng gốc', () => {
    expect(splitAroundBusy(period(1, 5), [busy(3, 7, 3, 19)])).toEqual([period(1, 2), period(4, 5)]);
  });

  it('bận ngày đầu hoặc ngày cuối thì còn một khoảng', () => {
    expect(splitAroundBusy(period(1, 5), [busy(1, 8, 1, 9)])).toEqual([period(2, 5)]);
    expect(splitAroundBusy(period(1, 5), [busy(5, 8, 5, 9)])).toEqual([period(1, 4)]);
  });

  it('nhiều ngày bận rời nhau cho nhiều khoảng', () => {
    expect(splitAroundBusy(period(1, 9), [busy(3, 8, 3, 9), busy(6, 8, 7, 9)])).toEqual([period(1, 2), period(4, 5), period(8, 9)]);
  });

  it('lịch bận qua đêm làm bận cả hai ngày', () => {
    expect(splitAroundBusy(period(1, 5), [busy(2, 22, 3, 2)])).toEqual([period(1, 1), period(4, 5)].filter((p) => periodIso(p)));
  });

  it('không còn ngày rảnh thì rỗng; không bận thì giữ nguyên một khoảng', () => {
    expect(splitAroundBusy(period(3, 3), [busy(3, 8, 3, 9)])).toEqual([]);
    expect(splitAroundBusy(period(1, 3), [])).toEqual([period(1, 3)]);
  });

  it('khoảng còn lại một ngày mà giờ về không sau giờ đi thì bỏ', () => {
    expect(splitAroundBusy(period(1, 3, '22:00', '06:00'), [busy(2, 8, 2, 9)])).toEqual([]);
  });
});

describe('overlaps', () => {
  it('giao nhau theo khoảng nửa mở', () => {
    expect(overlaps(busy(3, 7, 3, 19), { startAt: at(12, 3, 19), endAt: at(12, 3, 22) })).toBe(false);
    expect(overlaps(busy(3, 7, 3, 19), { startAt: at(12, 3, 18), endAt: at(12, 3, 22) })).toBe(true);
  });
});
