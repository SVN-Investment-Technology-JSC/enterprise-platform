import type { CalendarRecurrence } from '@enterprise-platform/contracts-calendar';
import {
  allOccurrences,
  expandRecurrence,
  isOccurrenceStart,
  localDateString,
  localDayStart,
  parseLocalDate,
  recurrenceHorizon,
  seriesEnd,
} from './calendar-recurrence.js';

/** Giờ địa phương (UTC+7) -> chuỗi ISO UTC. */
function local(date: string, time = '09:00'): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, d, hh - 7, mm)).toISOString();
}

const FAR_FROM = new Date('2000-01-01T00:00:00Z');
const FAR_TO = new Date('2100-01-01T00:00:00Z');

function days(source: Parameters<typeof expandRecurrence>[0], from = FAR_FROM, to = FAR_TO): string[] {
  return expandRecurrence(source, from, to).map((o) => localDateString(o.start));
}

const base = (recurrence: CalendarRecurrence | undefined, startDay = '2026-12-01', extra: object = {}) => ({
  startAt: local(startDay, '09:00'),
  endAt: local(startDay, '10:30'),
  recurrence,
  ...extra,
});

describe('expandRecurrence', () => {
  it('lịch một lần trả đúng một lần diễn ra khi giao với khoảng', () => {
    const source = base({ frequency: 'NONE', interval: 1 });
    expect(days(source)).toEqual(['2026-12-01']);
    expect(days(source, new Date(local('2026-12-01', '10:00')), new Date(local('2026-12-01', '11:00')))).toEqual(['2026-12-01']);
    // Khoảng bắt đầu đúng lúc kết thúc: không giao.
    expect(days(source, new Date(local('2026-12-01', '10:30')), new Date(local('2026-12-02', '00:00')))).toEqual([]);
    // Khoảng kết thúc đúng lúc bắt đầu: không giao.
    expect(days(source, new Date(local('2026-11-30', '00:00')), new Date(local('2026-12-01', '09:00')))).toEqual([]);
  });

  it('không có recurrence thì coi là một lần', () => {
    expect(days(base(undefined))).toEqual(['2026-12-01']);
  });

  it('lịch dài qua nửa đêm vẫn giao với ngày sau', () => {
    const source = { startAt: local('2026-12-01', '22:00'), endAt: local('2026-12-02', '02:00'), recurrence: undefined };
    expect(days(source, new Date(local('2026-12-02', '00:00')), new Date(local('2026-12-03', '00:00')))).toEqual(['2026-12-01']);
  });

  describe('DAILY', () => {
    it('lặp mỗi ngày và theo khoảng cách', () => {
      expect(days(base({ frequency: 'DAILY', interval: 1, count: 4 }))).toEqual([
        '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04',
      ]);
      expect(days(base({ frequency: 'DAILY', interval: 3, count: 3 }))).toEqual(['2026-12-01', '2026-12-04', '2026-12-07']);
    });

    it('giữ giờ địa phương và độ dài qua mọi lần lặp', () => {
      const occurrences = expandRecurrence(base({ frequency: 'DAILY', interval: 1, count: 3 }), FAR_FROM, FAR_TO);
      expect(occurrences.map((o) => o.start.toISOString())).toEqual([
        '2026-12-01T02:00:00.000Z', '2026-12-02T02:00:00.000Z', '2026-12-03T02:00:00.000Z',
      ]);
      expect(occurrences.every((o) => o.end.getTime() - o.start.getTime() === 90 * 60_000)).toBe(true);
    });

    it('until tính cả ngày cuối (theo giờ địa phương)', () => {
      expect(days(base({ frequency: 'DAILY', interval: 1, until: '2026-12-03' }))).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    });

    it('lần 00:30 địa phương (còn là ngày hôm trước theo UTC) vẫn tính đúng ngày', () => {
      const source = {
        startAt: local('2026-12-01', '00:30'),
        endAt: local('2026-12-01', '01:00'),
        recurrence: { frequency: 'DAILY', interval: 1, until: '2026-12-02' } as CalendarRecurrence,
      };
      expect(days(source)).toEqual(['2026-12-01', '2026-12-02']);
    });

    it('count thắng khi count nhỏ hơn until, until thắng khi nhỏ hơn count', () => {
      expect(days(base({ frequency: 'DAILY', interval: 1, count: 2, until: '2026-12-31' }))).toHaveLength(2);
      expect(days(base({ frequency: 'DAILY', interval: 1, count: 10, until: '2026-12-03' }))).toHaveLength(3);
    });

    it('để trống until và count thì lặp tối đa 2 năm', () => {
      const all = days(base({ frequency: 'DAILY', interval: 1 }));
      // 2026-12-01 .. 2028-12-01 gồm cả hai đầu, 2028 nhuận: 731 ngày + 1.
      expect(all[0]).toBe('2026-12-01');
      expect(all[all.length - 1]).toBe('2028-12-01');
      expect(all).toHaveLength(732);
    });

    it('until xa hơn 2 năm vẫn bị cắt ở 2 năm', () => {
      const all = days(base({ frequency: 'DAILY', interval: 7, until: '2035-01-01' }));
      expect(all[all.length - 1] <= '2028-12-01').toBe(true);
      expect(all.length).toBeGreaterThan(100);
    });

    it('chỉ trả các lần trong cửa sổ', () => {
      const source = base({ frequency: 'DAILY', interval: 1 });
      expect(days(source, new Date(local('2027-03-10', '00:00')), new Date(local('2027-03-13', '00:00')))).toEqual([
        '2027-03-10', '2027-03-11', '2027-03-12',
      ]);
    });
  });

  describe('WEEKLY', () => {
    it('mặc định lặp theo thứ của lần đầu', () => {
      // 2026-12-01 là thứ Ba.
      expect(days(base({ frequency: 'WEEKLY', interval: 1, count: 3 }))).toEqual(['2026-12-01', '2026-12-08', '2026-12-15']);
    });

    it('byWeekday nhiều thứ, bỏ qua các thứ trước lần đầu trong tuần đầu', () => {
      // Bắt đầu thứ Ba 01/12; lặp Hai(1), Tư(3), Sáu(5): tuần đầu chỉ lấy Tư 02/12? Không: thứ Hai 30/11 đã qua.
      expect(days(base({ frequency: 'WEEKLY', interval: 1, byWeekday: [5, 1, 3], count: 5 }))).toEqual([
        '2026-12-02', // thứ Tư (thứ Ba 01/12 không nằm trong byWeekday nên không tính)
        '2026-12-04',
        '2026-12-07',
        '2026-12-09',
        '2026-12-11',
      ]);
    });

    it('khoảng cách 2 tuần', () => {
      expect(days(base({ frequency: 'WEEKLY', interval: 2, byWeekday: [2], count: 3 }))).toEqual(['2026-12-01', '2026-12-15', '2026-12-29']);
    });

    it('Chủ nhật (0) xếp cuối tuần bắt đầu từ thứ Hai', () => {
      // 2026-12-06 là Chủ nhật; bắt đầu thứ Hai 30/11, lặp Chủ nhật hàng tuần.
      expect(days(base({ frequency: 'WEEKLY', interval: 1, byWeekday: [0], count: 3 }, '2026-11-30'))).toEqual([
        '2026-12-06', '2026-12-13', '2026-12-20',
      ]);
    });

    it('byWeekday rỗng hoặc không hợp lệ rơi về thứ của lần đầu', () => {
      expect(days(base({ frequency: 'WEEKLY', interval: 1, byWeekday: [], count: 2 }))).toEqual(['2026-12-01', '2026-12-08']);
      expect(days(base({ frequency: 'WEEKLY', interval: 1, byWeekday: [9, -1], count: 2 }))).toEqual(['2026-12-01', '2026-12-08']);
    });

    it('count tính theo số lần thật, không theo số tuần', () => {
      expect(days(base({ frequency: 'WEEKLY', interval: 1, byWeekday: [1, 3, 5], count: 4 }, '2026-11-30'))).toEqual([
        '2026-11-30', '2026-12-02', '2026-12-04', '2026-12-07',
      ]);
    });

    it('until cắt giữa tuần', () => {
      expect(days(base({ frequency: 'WEEKLY', interval: 1, byWeekday: [1, 3, 5], until: '2026-12-03' }, '2026-11-30'))).toEqual([
        '2026-11-30', '2026-12-02',
      ]);
    });

    it('2 năm: không quá mốc 2 năm', () => {
      const all = days(base({ frequency: 'WEEKLY', interval: 1 }));
      expect(all[all.length - 1]).toBe('2028-11-28');
      expect(all).toHaveLength(105);
    });
  });

  describe('MONTHLY', () => {
    it('giữ ngày trong tháng', () => {
      expect(days(base({ frequency: 'MONTHLY', interval: 1, count: 4 }, '2026-12-15'))).toEqual([
        '2026-12-15', '2027-01-15', '2027-02-15', '2027-03-15',
      ]);
    });

    it('ngày 31 lùi về ngày cuối của tháng ngắn rồi trở lại 31', () => {
      expect(days(base({ frequency: 'MONTHLY', interval: 1, count: 5 }, '2026-12-31'))).toEqual([
        '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30',
      ]);
    });

    it('ngày 29/2 năm nhuận', () => {
      expect(days(base({ frequency: 'MONTHLY', interval: 1, count: 3 }, '2028-01-29'))).toEqual(['2028-01-29', '2028-02-29', '2028-03-29']);
    });

    it('khoảng cách 3 tháng, qua năm', () => {
      expect(days(base({ frequency: 'MONTHLY', interval: 3, count: 3 }, '2026-12-10'))).toEqual(['2026-12-10', '2027-03-10', '2027-06-10']);
    });

    it('2 năm: 25 lần (cả hai đầu)', () => {
      expect(days(base({ frequency: 'MONTHLY', interval: 1 }, '2026-12-10'))).toHaveLength(25);
    });
  });

  describe('YEARLY', () => {
    it('lặp hằng năm nhưng chỉ trong 2 năm', () => {
      expect(days(base({ frequency: 'YEARLY', interval: 1 }, '2026-12-25'))).toEqual(['2026-12-25', '2027-12-25', '2028-12-25']);
    });

    it('29/2 lùi về 28/2 năm không nhuận', () => {
      expect(days(base({ frequency: 'YEARLY', interval: 1, count: 3 }, '2028-02-29'))).toEqual(['2028-02-29', '2029-02-28', '2030-02-28']);
    });

    it('count giới hạn', () => {
      expect(days(base({ frequency: 'YEARLY', interval: 1, count: 2 }, '2026-12-25'))).toEqual(['2026-12-25', '2027-12-25']);
    });
  });

  describe('exdates (xoá một lần lặp)', () => {
    it('bỏ đúng lần bị xoá, các lần còn lại giữ nguyên', () => {
      const exdate = local('2026-12-03', '09:00');
      expect(
        days(base({ frequency: 'DAILY', interval: 1, count: 4 }, '2026-12-01', { exdates: [exdate] })),
      ).toEqual(['2026-12-01', '2026-12-02', '2026-12-04']);
    });

    it('exdate vẫn chiếm số đếm của count', () => {
      const exdate = local('2026-12-01', '09:00');
      expect(days(base({ frequency: 'DAILY', interval: 1, count: 3 }, '2026-12-01', { exdates: [exdate] }))).toEqual(['2026-12-02', '2026-12-03']);
    });

    it('exdate không khớp lần nào thì bỏ qua', () => {
      expect(days(base({ frequency: 'DAILY', interval: 1, count: 2 }, '2026-12-01', { exdates: [local('2026-12-01', '10:00')] }))).toHaveLength(2);
    });

    it('nhận exdates là Date', () => {
      expect(
        days(base({ frequency: 'DAILY', interval: 1, count: 2 }, '2026-12-01', { exdates: [new Date(local('2026-12-02', '09:00'))] })),
      ).toEqual(['2026-12-01']);
    });
  });

  it('thứ tự trả về tăng dần và index đúng', () => {
    const list = expandRecurrence(base({ frequency: 'WEEKLY', interval: 1, byWeekday: [5, 1], count: 6 }, '2026-11-30'), FAR_FROM, FAR_TO);
    const times = list.map((o) => o.start.getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(list.map((o) => o.index)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('interval không hợp lệ được hiểu là 1', () => {
    expect(days(base({ frequency: 'DAILY', interval: 0, count: 2 }))).toEqual(['2026-12-01', '2026-12-02']);
    expect(days(base({ frequency: 'DAILY', interval: Number.NaN, count: 2 }))).toEqual(['2026-12-01', '2026-12-02']);
  });
});

describe('tiện ích lịch lặp', () => {
  it('seriesEnd: lịch một lần là giờ kết thúc, lịch lặp là kết thúc lần cuối', () => {
    expect(seriesEnd(base({ frequency: 'NONE', interval: 1 })).toISOString()).toBe(new Date(local('2026-12-01', '10:30')).toISOString());
    expect(seriesEnd(base({ frequency: 'DAILY', interval: 1, count: 3 })).toISOString()).toBe(new Date(local('2026-12-03', '10:30')).toISOString());
    expect(seriesEnd(base({ frequency: 'DAILY', interval: 1 })).toISOString()).toBe(new Date(local('2028-12-01', '10:30')).toISOString());
  });

  it('isOccurrenceStart khớp đúng thời điểm bắt đầu của một lần lặp (kể cả lần đã xoá)', () => {
    const source = base({ frequency: 'DAILY', interval: 1, count: 3 }, '2026-12-01', { exdates: [local('2026-12-02', '09:00')] });
    expect(isOccurrenceStart(source, new Date(local('2026-12-02', '09:00')))).toBe(true);
    expect(isOccurrenceStart(source, new Date(local('2026-12-02', '09:01')))).toBe(false);
    expect(isOccurrenceStart(source, new Date(local('2026-12-09', '09:00')))).toBe(false);
  });

  it('allOccurrences liệt kê cả lần đã xoá', () => {
    const source = base({ frequency: 'DAILY', interval: 1, count: 3 }, '2026-12-01', { exdates: [local('2026-12-02', '09:00')] });
    expect(allOccurrences(source)).toHaveLength(3);
  });

  it('recurrenceHorizon là đúng 2 năm sau lần đầu', () => {
    expect(recurrenceHorizon(new Date(local('2026-12-01', '09:00'))).toISOString()).toBe(new Date(local('2028-12-01', '09:00')).toISOString());
  });

  it('parseLocalDate / localDayStart / localDateString', () => {
    expect(parseLocalDate('2026-02-29')).toBeNull();
    expect(parseLocalDate('2028-02-29')).toEqual({ year: 2028, month: 1, day: 29 });
    expect(parseLocalDate('2026-13-01')).toBeNull();
    expect(parseLocalDate('abc')).toBeNull();
    expect(localDayStart('2026-12-01')?.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(localDateString(new Date('2026-11-30T17:00:00.000Z'))).toBe('2026-12-01');
    expect(localDateString(new Date('2026-11-30T16:59:59.999Z'))).toBe('2026-11-30');
  });
});
