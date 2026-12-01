import { canOpenEvent, findRoomConflicts, isParticipant, itemVisibility, type EventAudience } from './calendar-rules.js';

const local = (date: string, time: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, d, hh - 7, mm)).toISOString();
};

const audience = (partial: Partial<EventAudience> = {}): EventAudience => ({
  createdBy: 'creator',
  isPrivate: false,
  isAnonymous: false,
  participantIds: new Set(['creator', 'guest']),
  ...partial,
});

describe('itemVisibility', () => {
  it('lịch thường: ai cũng thấy đủ', () => {
    expect(itemVisibility(audience(), 'manager', false)).toBe('FULL');
  });

  it('riêng tư: chỉ người tạo thấy, kể cả người tham gia và quản trị lịch chỉ thấy "Bận"', () => {
    const event = audience({ isPrivate: true, participantIds: new Set(['creator']) });
    expect(itemVisibility(event, 'creator', false)).toBe('FULL');
    expect(itemVisibility(event, 'manager', false)).toBe('MASKED');
    expect(itemVisibility(event, 'admin', true)).toBe('MASKED');
  });

  it('ẩn danh: người tạo và người tham gia thấy đủ, người khác chỉ thấy "Bận"', () => {
    const event = audience({ isAnonymous: true });
    expect(itemVisibility(event, 'creator', false)).toBe('FULL');
    expect(itemVisibility(event, 'guest', false)).toBe('FULL');
    expect(itemVisibility(event, 'boss', false)).toBe('MASKED');
    expect(itemVisibility(event, 'admin', true)).toBe('FULL');
  });

  it('so sánh id không phân biệt hoa thường', () => {
    expect(isParticipant(audience({ participantIds: new Set(['ABC']) }), 'abc')).toBe(true);
    expect(itemVisibility(audience({ isPrivate: true, createdBy: 'ABC' }), 'abc', false)).toBe('FULL');
  });
});

describe('canOpenEvent', () => {
  const none = { canManage: false, canViewAll: false, scopeUserIds: new Set<string>() };

  it('riêng tư: chỉ người tạo mở được', () => {
    const event = audience({ isPrivate: true });
    expect(canOpenEvent(event, 'creator', none)).toBe(true);
    expect(canOpenEvent(event, 'guest', none)).toBe(false);
    expect(canOpenEvent(event, 'admin', { ...none, canManage: true, canViewAll: true })).toBe(false);
  });

  it('người tham gia luôn mở được', () => {
    expect(canOpenEvent(audience({ isAnonymous: true }), 'guest', none)).toBe(true);
  });

  it('ẩn danh: người ngoài không mở được, kể cả người có phạm vi xem; quản trị lịch mở được', () => {
    const event = audience({ isAnonymous: true });
    expect(canOpenEvent(event, 'boss', { ...none, canViewAll: true, scopeUserIds: new Set(['guest']) })).toBe(false);
    expect(canOpenEvent(event, 'admin', { ...none, canManage: true })).toBe(true);
  });

  it('lịch thường: mở được khi có người tham gia nằm trong phạm vi xem', () => {
    const event = audience();
    expect(canOpenEvent(event, 'stranger', none)).toBe(false);
    expect(canOpenEvent(event, 'boss', { ...none, scopeUserIds: new Set(['guest']) })).toBe(true);
    expect(canOpenEvent(event, 'boss', { ...none, scopeUserIds: new Set(['creator']) })).toBe(true);
    expect(canOpenEvent(event, 'viewer', { ...none, canViewAll: true })).toBe(true);
    expect(canOpenEvent(event, 'admin', { ...none, canManage: true })).toBe(true);
  });
});

describe('findRoomConflicts', () => {
  const booking = (id: string, start: string, end: string, extra: object = {}) => ({
    id,
    title: `Họp ${id}`,
    startAt: start,
    endAt: end,
    ...extra,
  });

  it('không trùng khi chỉ chạm đầu mút', () => {
    const existing = [booking('a', local('2026-12-01', '09:00'), local('2026-12-01', '10:00'))];
    expect(findRoomConflicts({ startAt: local('2026-12-01', '10:00'), endAt: local('2026-12-01', '11:00') }, existing)).toEqual([]);
    expect(findRoomConflicts({ startAt: local('2026-12-01', '08:00'), endAt: local('2026-12-01', '09:00') }, existing)).toEqual([]);
  });

  it('trùng một phần và trùng hoàn toàn', () => {
    const existing = [booking('a', local('2026-12-01', '09:00'), local('2026-12-01', '10:00'))];
    const partial = findRoomConflicts({ startAt: local('2026-12-01', '09:30'), endAt: local('2026-12-01', '10:30') }, existing);
    expect(partial).toEqual([
      { eventId: 'a', title: 'Họp a', startAt: new Date(local('2026-12-01', '09:00')).toISOString(), endAt: new Date(local('2026-12-01', '10:00')).toISOString() },
    ]);
    expect(findRoomConflicts({ startAt: local('2026-12-01', '09:00'), endAt: local('2026-12-01', '10:00') }, existing)).toHaveLength(1);
  });

  it('bỏ qua chính lịch đang sửa', () => {
    const existing = [booking('a', local('2026-12-01', '09:00'), local('2026-12-01', '10:00'))];
    expect(findRoomConflicts({ startAt: local('2026-12-01', '09:00'), endAt: local('2026-12-01', '10:00') }, existing, 'a')).toEqual([]);
  });

  it('lịch mới là lịch lặp: phát hiện trùng ở lần lặp sau cùng (trong 2 năm)', () => {
    const existing = [booking('a', local('2028-06-05', '09:00'), local('2028-06-05', '10:00'))]; // thứ Hai, 18 tháng sau
    const conflicts = findRoomConflicts(
      {
        startAt: local('2026-12-07', '09:30'),
        endAt: local('2026-12-07', '10:30'),
        recurrence: { frequency: 'WEEKLY', interval: 1 },
      },
      existing,
    );
    expect(conflicts.map((c) => c.eventId)).toEqual(['a']);
    expect(conflicts[0]?.startAt).toBe(new Date(local('2028-06-05', '09:00')).toISOString());
  });

  it('lịch đã đặt là lịch lặp: lần bị xoá (exdate) không còn chiếm phòng', () => {
    const base = {
      id: 'daily',
      title: 'Giao ban',
      startAt: local('2026-12-01', '08:00'),
      endAt: local('2026-12-01', '08:30'),
      recurrence: { frequency: 'DAILY' as const, interval: 1, count: 5 },
    };
    const want = { startAt: local('2026-12-03', '08:10'), endAt: local('2026-12-03', '08:20') };
    expect(findRoomConflicts(want, [base]).map((c) => c.startAt)).toEqual([new Date(local('2026-12-03', '08:00')).toISOString()]);
    expect(findRoomConflicts(want, [{ ...base, exdates: [local('2026-12-03', '08:00')] }])).toEqual([]);
  });

  it('lần lặp của lịch mới đã bị xoá thì không tính xung đột', () => {
    const existing = [booking('a', local('2026-12-02', '09:00'), local('2026-12-02', '10:00'))];
    const candidate = {
      startAt: local('2026-12-01', '09:00'),
      endAt: local('2026-12-01', '10:00'),
      recurrence: { frequency: 'DAILY' as const, interval: 1, count: 3 },
      exdates: [local('2026-12-02', '09:00')],
    };
    expect(findRoomConflicts(candidate, existing)).toEqual([]);
  });

  it('kết quả tối đa 20 mục, sắp theo thời gian', () => {
    const existing = [booking('daily', local('2026-12-01', '09:00'), local('2026-12-01', '10:00'), { recurrence: { frequency: 'DAILY', interval: 1, count: 60 } })];
    const conflicts = findRoomConflicts(
      { startAt: local('2026-12-01', '09:30'), endAt: local('2026-12-01', '09:45'), recurrence: { frequency: 'DAILY', interval: 1, count: 60 } },
      existing,
    );
    expect(conflicts).toHaveLength(20);
    expect([...conflicts].sort((a, b) => a.startAt.localeCompare(b.startAt))).toEqual(conflicts);
  });
});
