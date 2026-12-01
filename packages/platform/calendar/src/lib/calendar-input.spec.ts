import { alignFirstOccurrence, csv, formatLocalDateTime, instant, parseEventRequest, planAttendees, range, recurrence, reminders } from './calendar-input.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

const fails = (fn: () => unknown, message?: RegExp) => {
  let error = null as { getStatus?: () => number; message?: string } | null;
  try {
    fn();
  } catch (e) {
    error = e as typeof error;
  }
  expect(error?.getStatus?.()).toBe(400);
  if (message) expect(error?.message).toMatch(message);
};

describe('instant / range', () => {
  it('ISO có múi giờ, không múi giờ (hiểu là giờ địa phương) và chỉ ngày', () => {
    expect(instant('2026-12-01T02:00:00Z', 'x').toISOString()).toBe('2026-12-01T02:00:00.000Z');
    expect(instant('2026-12-01T09:00:00+07:00', 'x').toISOString()).toBe('2026-12-01T02:00:00.000Z');
    expect(instant('2026-12-01T09:00', 'x').toISOString()).toBe('2026-12-01T02:00:00.000Z');
    expect(instant('2026-12-01T09:00:00', 'x').toISOString()).toBe('2026-12-01T02:00:00.000Z');
    expect(instant('2026-12-01', 'x').toISOString()).toBe('2026-11-30T17:00:00.000Z');
  });

  it('từ chối giá trị không phải thời điểm', () => {
    for (const bad of ['', 'abc', '2026-13-40', '2026-12-01T25:00:00Z', 5, null, undefined]) fails(() => instant(bad, 'Giờ'), /Giờ/);
  });

  it('range: bắt buộc, from < to, tối đa 400 ngày', () => {
    expect(range('2026-12-01', '2026-12-31').to.getTime()).toBeGreaterThan(range('2026-12-01', '2026-12-31').from.getTime());
    fails(() => range(undefined, '2026-12-31'));
    fails(() => range('2026-12-31', '2026-12-01'));
    fails(() => range('2025-01-01', '2026-12-31'), /tối đa 400 ngày/);
  });
});

describe('csv', () => {
  it('tách theo dấu phẩy, bỏ khoảng trắng và mục rỗng', () => {
    expect(csv('a, b,,c ')).toEqual(['a', 'b', 'c']);
    expect(csv(['x', ' y '])).toEqual(['x', 'y']);
    expect(csv(undefined)).toEqual([]);
    expect(csv('')).toEqual([]);
  });
});

describe('recurrence / reminders', () => {
  const start = new Date('2026-12-01T02:00:00Z');

  it('chuẩn hoá lịch lặp', () => {
    expect(recurrence(undefined, start)).toEqual({ frequency: 'NONE', interval: 1 });
    expect(recurrence({ frequency: 'NONE', interval: 5 }, start)).toEqual({ frequency: 'NONE', interval: 1 });
    expect(recurrence({ frequency: 'WEEKLY', interval: 2, byWeekday: [5, 1, 5], until: '2027-01-01', count: 3 }, start)).toEqual({
      frequency: 'WEEKLY', interval: 2, byWeekday: [1, 5], until: '2027-01-01', count: 3,
    });
    expect(recurrence({ frequency: 'DAILY', interval: 1, byWeekday: [1] }, start)).toEqual({ frequency: 'DAILY', interval: 1 });
    expect(recurrence({ frequency: 'DAILY' } as never, start).interval).toBe(1);
  });

  it('từ chối giá trị sai', () => {
    fails(() => recurrence({ frequency: 'HOURLY' } as never, start), /Kiểu lặp/);
    fails(() => recurrence({ frequency: 'DAILY', interval: 100 }, start));
    fails(() => recurrence({ frequency: 'DAILY', interval: 1.5 }, start));
    fails(() => recurrence({ frequency: 'DAILY', interval: 1, until: '01/01/2027' }, start), /yyyy-mm-dd/);
    fails(() => recurrence({ frequency: 'DAILY', interval: 1, until: '2026-11-30' }, start), /từ ngày bắt đầu/);
    fails(() => recurrence({ frequency: 'DAILY', interval: 1, count: 0 }, start));
    fails(() => recurrence({ frequency: 'DAILY', interval: 1, count: 5000 }, start));
    fails(() => recurrence('daily' as never, start));
  });

  it('nhắc trước: loại trùng, sắp giảm dần, tối đa 5 mốc', () => {
    expect(reminders(undefined)).toBeUndefined();
    expect(reminders([5, 60, 5, 15])).toEqual([60, 15, 5]);
    expect(reminders([])).toEqual([]);
    fails(() => reminders([1, 2, 3, 4, 5, 6]));
    fails(() => reminders([-1]));
    fails(() => reminders([99999999]));
    fails(() => reminders('15' as never));
  });
});

describe('planAttendees', () => {
  it('mặc định người tạo là chủ trì; vai cao nhất thắng', () => {
    expect(planAttendees({ creatorUserId: A, isPrivate: false, hostUserIds: [], supportUserIds: [B], attendeeUserIds: [B, C] })).toEqual([
      { userId: A, role: 'HOST' },
      { userId: B, role: 'SUPPORT' },
      { userId: C, role: 'ATTENDEE' },
    ]);
  });

  it('chủ trì khác người tạo thì người tạo làm người tham gia; luôn có mặt', () => {
    expect(planAttendees({ creatorUserId: A, isPrivate: false, hostUserIds: [B], supportUserIds: [], attendeeUserIds: [] })).toEqual([
      { userId: B, role: 'HOST' },
      { userId: A, role: 'ATTENDEE' },
    ]);
    expect(planAttendees({ creatorUserId: A, isPrivate: false, hostUserIds: [B], supportUserIds: [], attendeeUserIds: [A] })).toContainEqual({ userId: A, role: 'ATTENDEE' });
  });

  it('lịch riêng tư chỉ có người tạo', () => {
    expect(planAttendees({ creatorUserId: A.toUpperCase(), isPrivate: true, hostUserIds: [B], supportUserIds: [C], attendeeUserIds: [B] })).toEqual([
      { userId: A, role: 'HOST' },
    ]);
  });
});

describe('alignFirstOccurrence', () => {
  it('dời lần đầu tới thứ được chọn gần nhất', () => {
    const start = new Date('2026-12-07T02:00:00Z'); // thứ Hai 09:00 địa phương
    const end = new Date('2026-12-07T03:00:00Z');
    const moved = alignFirstOccurrence(start, end, { frequency: 'WEEKLY', interval: 1, byWeekday: [3, 5] });
    expect(moved.startAt.toISOString()).toBe('2026-12-09T02:00:00.000Z');
    expect(moved.endAt.toISOString()).toBe('2026-12-09T03:00:00.000Z');
    expect(alignFirstOccurrence(start, end, { frequency: 'WEEKLY', interval: 1, byWeekday: [1] }).startAt).toEqual(start);
    expect(alignFirstOccurrence(start, end, { frequency: 'DAILY', interval: 1 }).startAt).toEqual(start);
  });
});

describe('parseEventRequest', () => {
  const base = { title: '  Họp  ', startAt: '2026-12-01T02:00:00Z', endAt: '2026-12-01T03:00:00Z' };

  it('chuẩn hoá giá trị mặc định', () => {
    const parsed = parseEventRequest(base);
    expect(parsed).toMatchObject({
      title: 'Họp', allDay: false, mode: 'OFFLINE', onlineUrl: null, isPrivate: false, isAnonymous: false, roomId: null, typeId: null,
      toolIds: [], hostUserIds: [], recurrence: { frequency: 'NONE', interval: 1 }, reminderMinutes: undefined, notify: true,
    });
  });

  it('lịch cả ngày cho phép bắt đầu bằng kết thúc; lịch thường thì không', () => {
    expect(parseEventRequest({ ...base, allDay: true, endAt: base.startAt }).allDay).toBe(true);
    fails(() => parseEventRequest({ ...base, endAt: base.startAt }), /sau giờ bắt đầu/);
  });

  it('giới hạn độ dài và định dạng', () => {
    fails(() => parseEventRequest({ ...base, title: 'x'.repeat(201) }), /tối đa 200/);
    fails(() => parseEventRequest({ ...base, endAt: '2028-12-01T03:00:00Z' }), /tối đa 366 ngày/);
    fails(() => parseEventRequest({ ...base, expectedAttendees: -1 }));
    fails(() => parseEventRequest({ ...base, roomId: 'not-uuid' }), /Phòng họp/);
    fails(() => parseEventRequest({ ...base, attendeeUserIds: ['x'] }), /Người tham gia/);
    fails(() => parseEventRequest({ ...base, isPrivate: 'yes' as never }));
    fails(() => parseEventRequest(null));
  });
});

describe('formatLocalDateTime', () => {
  it('giờ địa phương dạng "HH:mm ngày dd/MM/yyyy"', () => {
    expect(formatLocalDateTime(new Date('2026-12-01T02:05:00Z'))).toBe('09:05 ngày 01/12/2026');
    expect(formatLocalDateTime(new Date('2026-12-31T20:00:00Z'))).toBe('03:00 ngày 01/01/2027');
  });
});
