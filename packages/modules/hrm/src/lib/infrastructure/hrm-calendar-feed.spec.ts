import type { Pool } from 'pg';
import {
  birthdayDatesInRange,
  isHalfDayLeave,
  isHalfDayTrip,
  loadCalendarFeed,
  parseCalendarFeedQuery,
} from './hrm-calendar-feed';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

describe('parseCalendarFeedQuery', () => {
  it('đọc from, to, userIds; bỏ trùng và đổi về chữ thường', () => {
    const q = parseCalendarFeedQuery(
      '2026-12-01',
      '2026-12-31',
      ` ${U1.toUpperCase()}, ${U2},${U1}`,
    );
    expect(q).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      userIds: [U1, U2],
    });
  });

  it('nhận userIds lặp nhiều lần trên query string', () => {
    expect(
      parseCalendarFeedQuery('2026-12-01', '2026-12-02', [U1, U2]).userIds,
    ).toEqual([U1, U2]);
  });

  it.each([
    ['ngày sai định dạng', '2026-1-1', '2026-12-31', U1],
    ['ngày không có thật', '2026-02-30', '2026-03-31', U1],
    ['thiếu from', undefined, '2026-12-31', U1],
    ['from sau to', '2026-12-31', '2026-12-01', U1],
    ['khoảng quá 100 ngày', '2026-01-01', '2026-04-11', U1],
    ['thiếu userIds', '2026-12-01', '2026-12-31', undefined],
    ['userIds rỗng', '2026-12-01', '2026-12-31', ' , '],
    ['userIds không phải uuid', '2026-12-01', '2026-12-31', 'abc'],
  ])('400 khi %s', (_name, from, to, ids) => {
    expect(() =>
      parseCalendarFeedQuery(from, to, ids as string | undefined),
    ).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('đúng 100 ngày thì được, 101 ngày thì không', () => {
    expect(() =>
      parseCalendarFeedQuery('2026-01-01', '2026-04-10', U1),
    ).not.toThrow();
    expect(() =>
      parseCalendarFeedQuery('2026-01-01', '2026-04-11', U1),
    ).toThrow();
  });

  it('chặn quá 300 user', () => {
    const many = Array.from(
      { length: 301 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    expect(() =>
      parseCalendarFeedQuery('2026-12-01', '2026-12-02', many.join(',')),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'TOO_MANY_USER_IDS' }),
      }),
    );
    expect(() =>
      parseCalendarFeedQuery(
        '2026-12-01',
        '2026-12-02',
        many.slice(0, 300).join(','),
      ),
    ).not.toThrow();
  });

  it('thông báo lỗi bằng tiếng Việt có dấu', () => {
    try {
      parseCalendarFeedQuery('2026-12-31', '2026-12-01', U1);
      throw new Error('phải ném lỗi');
    } catch (error) {
      expect(
        (error as { response: { message: string } }).response.message,
      ).toMatch(/không được sau/);
    }
  });
});

describe('birthdayDatesInRange', () => {
  it('sinh nhật rơi trong khoảng, không lộ năm sinh', () => {
    expect(birthdayDatesInRange(12, 15, '2026-12-01', '2026-12-31')).toEqual([
      '2026-12-15',
    ]);
    expect(birthdayDatesInRange(12, 15, '2026-11-01', '2026-11-30')).toEqual(
      [],
    );
  });

  it('lấy cả hai đầu khoảng', () => {
    expect(birthdayDatesInRange(12, 1, '2026-12-01', '2026-12-31')).toEqual([
      '2026-12-01',
    ]);
    expect(birthdayDatesInRange(12, 31, '2026-12-01', '2026-12-31')).toEqual([
      '2026-12-31',
    ]);
  });

  it('khoảng qua hai năm: sinh nhật đầu tháng 1 thuộc năm sau', () => {
    expect(birthdayDatesInRange(1, 3, '2026-12-20', '2027-01-10')).toEqual([
      '2027-01-03',
    ]);
    expect(birthdayDatesInRange(12, 25, '2026-12-20', '2027-01-10')).toEqual([
      '2026-12-25',
    ]);
    expect(birthdayDatesInRange(6, 1, '2026-12-20', '2027-01-10')).toEqual([]);
  });

  it('29/02: năm nhuận giữ 29/02, năm thường tính 28/02', () => {
    expect(birthdayDatesInRange(2, 29, '2028-02-01', '2028-03-01')).toEqual([
      '2028-02-29',
    ]);
    expect(birthdayDatesInRange(2, 29, '2027-02-01', '2027-03-01')).toEqual([
      '2027-02-28',
    ]);
    expect(birthdayDatesInRange(2, 29, '2027-03-01', '2027-03-31')).toEqual([]);
    // 1900 không nhuận, 2000 nhuận
    expect(birthdayDatesInRange(2, 29, '2000-02-01', '2000-02-29')).toEqual([
      '2000-02-29',
    ]);
    expect(birthdayDatesInRange(2, 29, '2100-02-27', '2100-02-28')).toEqual([
      '2100-02-28',
    ]);
  });

  it('khoảng qua tháng 2 nhiều năm cho từng năm một lần', () => {
    expect(birthdayDatesInRange(2, 29, '2027-12-20', '2028-03-10')).toEqual([
      '2028-02-29',
    ]);
  });
});

describe('nửa ngày', () => {
  const base = {
    fromDate: '2026-12-05',
    toDate: '2026-12-05',
    dayQuantity: null,
    unit: 'DAYS',
    duration: null,
    intervalMinutes: null,
  };

  it('nghỉ nửa ngày theo số ngày của leave_request_days', () => {
    expect(isHalfDayLeave({ ...base, dayQuantity: 0.5 })).toBe(true);
    expect(isHalfDayLeave({ ...base, dayQuantity: 1 })).toBe(false);
  });

  it('nghỉ nhiều ngày không phải nửa ngày dù ngày đầu là 0,5', () => {
    expect(
      isHalfDayLeave({ ...base, toDate: '2026-12-06', dayQuantity: 1.5 }),
    ).toBe(false);
    expect(
      isHalfDayLeave({ ...base, toDate: '2026-12-06', dayQuantity: 0.5 }),
    ).toBe(false);
  });

  it('đơn cũ không có chi tiết ngày: theo duration của loại tính theo ngày, hoặc khoảng giờ', () => {
    expect(isHalfDayLeave({ ...base, duration: 0.5 })).toBe(true);
    expect(isHalfDayLeave({ ...base, duration: 1 })).toBe(false);
    expect(
      isHalfDayLeave({
        ...base,
        unit: 'HOURS',
        duration: 4,
        intervalMinutes: 240,
      }),
    ).toBe(true);
    expect(
      isHalfDayLeave({
        ...base,
        unit: 'HOURS',
        duration: 8,
        intervalMinutes: 480,
      }),
    ).toBe(false);
    expect(isHalfDayLeave({ ...base, unit: 'HOURS', duration: 8 })).toBe(false);
  });

  it('công tác nửa ngày: một ngày, không quá 4 giờ (ngưỡng của bảng công)', () => {
    const trip = {
      fromDate: '2026-12-05',
      toDate: '2026-12-05',
      intervalMinutes: null,
      daysCount: 1,
    };
    expect(isHalfDayTrip({ ...trip, intervalMinutes: 240 })).toBe(true);
    expect(isHalfDayTrip({ ...trip, intervalMinutes: 241 })).toBe(false);
    expect(isHalfDayTrip({ ...trip, intervalMinutes: 480 })).toBe(false);
    expect(isHalfDayTrip({ ...trip, daysCount: 0.5 })).toBe(true);
    expect(isHalfDayTrip({ ...trip, daysCount: 1 })).toBe(false);
    expect(
      isHalfDayTrip({
        ...trip,
        toDate: '2026-12-06',
        intervalMinutes: 120,
        daysCount: 0.5,
      }),
    ).toBe(false);
  });
});

describe('loadCalendarFeed', () => {
  function pool(handlers: Record<string, unknown[]>) {
    const query = jest.fn(async (sql: string) => {
      const hit = Object.keys(handlers).find((k) => sql.includes(k));
      return { rows: hit ? handlers[hit] : [] };
    });
    return { pool: { query } as unknown as Pool, query };
  }

  it('không có hồ sơ nhân viên thì không truy vấn đơn, chỉ trả ngày lễ', async () => {
    const { pool: db, query } = pool({
      'FROM hrm_schema.work_calendar': [
        { date: '2026-12-25', name: 'Giáng sinh', paid: false },
      ],
    });
    const feed = await loadCalendarFeed(db, 't1', {
      from: '2026-12-01',
      to: '2026-12-31',
      userIds: [U1],
    });
    expect(feed).toEqual({
      leaves: [],
      trips: [],
      birthdays: [],
      holidays: [{ date: '2026-12-25', name: 'Giáng sinh', paid: false }],
    });
    expect(
      query.mock.calls.some(([sql]) => String(sql).includes('leave_requests')),
    ).toBe(false);
  });

  it('chỉ đọc, chỉ lấy đơn APPROVED, không chọn lý do chi tiết hay dữ liệu lương', async () => {
    const { pool: db, query } = pool({
      'FROM hrm_schema.employee_directory': [
        { employee_id: 'e1', user_id: U1, birth_md: '12-15', working: true },
        { employee_id: 'e2', user_id: U2, birth_md: '12-20', working: false },
      ],
    });
    const feed = await loadCalendarFeed(db, 't1', {
      from: '2026-12-01',
      to: '2026-12-31',
      userIds: [U1, U2],
    });
    expect(feed.birthdays).toEqual([{ userId: U1, date: '2026-12-15' }]);
    const sqls = query.mock.calls.map(([sql]) => String(sql));
    for (const sql of sqls)
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
    const leaveSql = sqls.find((s) =>
      s.includes('hrm_schema.leave_requests'),
    ) as string;
    expect(leaveSql).toContain("r.status='APPROVED'");
    expect(leaveSql).not.toMatch(/r\.reason\b|salary|payroll/i);
    const tripSql = sqls.find((s) =>
      s.includes('hrm_schema.business_trip_requests'),
    ) as string;
    expect(tripSql).toContain("b.status='APPROVED'");
    expect(tripSql).not.toMatch(/b\.reason\b|salary|payroll/i);
  });
});
