import type { CalendarRoomBooking } from '@enterprise-platform/contracts-calendar';
import { at } from '../test-support/fixtures';
import { bookingsOfCell, conflictSummary, findRoomConflicts, firstFreeSlot, overlaps, roomOptionLabel } from './room-model';

const booking = (id: string, from: [number, number], to: [number, number], roomId = 'r-1'): CalendarRoomBooking => ({
  eventId: id,
  occurrenceStart: null,
  roomId,
  title: `Họp ${id}`,
  startAt: at(2026, 12, 1, ...from),
  endAt: at(2026, 12, 1, ...to),
  organizerName: 'An',
  masked: false,
});

describe('phòng họp', () => {
  const bookings = [booking('a', [9, 0], [10, 0]), booking('b', [10, 0], [11, 0]), booking('c', [9, 0], [10, 0], 'r-2')];

  it('overlaps: kề nhau không tính là trùng', () => {
    expect(overlaps(at(2026, 12, 1, 9), at(2026, 12, 1, 10), at(2026, 12, 1, 10), at(2026, 12, 1, 11))).toBe(false);
    expect(overlaps(at(2026, 12, 1, 9), at(2026, 12, 1, 10, 30), at(2026, 12, 1, 10), at(2026, 12, 1, 11))).toBe(true);
  });

  it('phát hiện trùng cùng phòng, bỏ qua phòng khác và lịch đang sửa', () => {
    expect(findRoomConflicts(bookings, 'r-1', at(2026, 12, 1, 9, 30), at(2026, 12, 1, 10, 30)).map((x) => x.eventId)).toEqual(['a', 'b']);
    expect(findRoomConflicts(bookings, 'r-1', at(2026, 12, 1, 9, 30), at(2026, 12, 1, 10, 30), 'a').map((x) => x.eventId)).toEqual(['b']);
    expect(findRoomConflicts(bookings, 'r-3', at(2026, 12, 1, 9), at(2026, 12, 1, 10))).toEqual([]);
    expect(findRoomConflicts(bookings, '', at(2026, 12, 1, 9), at(2026, 12, 1, 10))).toEqual([]);
  });

  it('lượt đặt của một ô, xếp theo giờ', () => {
    expect(bookingsOfCell([...bookings].reverse(), 'r-1', new Date(2026, 11, 1)).map((x) => x.eventId)).toEqual(['a', 'b']);
    expect(bookingsOfCell(bookings, 'r-1', new Date(2026, 11, 2))).toEqual([]);
  });

  it('giờ trống đầu tiên trong ngày', () => {
    expect(firstFreeSlot(bookings, 'r-1', new Date(2026, 11, 1), '08:00', '18:00')).toEqual({ startTime: '08:00', endTime: '09:00' });
    const morning = [booking('x', [8, 0], [9, 30]), booking('y', [9, 30], [12, 0])];
    expect(firstFreeSlot(morning, 'r-1', new Date(2026, 11, 1), '08:00', '18:00')).toEqual({ startTime: '12:00', endTime: '13:00' });
    const full = [booking('z', [8, 0], [18, 0])];
    expect(firstFreeSlot(full, 'r-1', new Date(2026, 11, 1), '08:00', '18:00')).toEqual({ startTime: '08:00', endTime: '09:00' });
  });

  it('nhãn phòng và tóm tắt trùng', () => {
    expect(roomOptionLabel({ name: 'Phòng A', location: 'Tầng 2', capacity: 10 })).toBe('Phòng A (Tầng 2, 10 chỗ)');
    expect(roomOptionLabel({ name: 'Phòng B', location: null, capacity: null })).toBe('Phòng B');
    expect(conflictSummary([{ title: 'Giao ban', startAt: at(2026, 12, 1, 9), endAt: at(2026, 12, 1, 10) }])).toBe('"Giao ban" 09:00 - 10:00 ngày 01/12/2026');
  });
});
