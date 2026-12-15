import type { CalendarRoom, CalendarRoomBooking } from '@enterprise-platform/contracts-calendar';
import type { DisplayItem } from './calendar-layout';
import { addDays, addMinutesToHhmm, formatDateOf, hhmmOfIso, parseHhmm, pad2, startOfDay, toYmd } from './date-utils';

/** Lưới phòng họp theo tuần và kiểm tra trùng giờ (hàm thuần). */

export function overlaps(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return new Date(aStart).getTime() < new Date(bEnd).getTime() && new Date(aEnd).getTime() > new Date(bStart).getTime();
}

/** Các lượt đặt cùng phòng trùng khoảng giờ [startAt, endAt); bỏ qua lượt của chính lịch đang sửa. */
export function findRoomConflicts(
  bookings: readonly CalendarRoomBooking[],
  roomId: string,
  startAt: string,
  endAt: string,
  ignoreEventId?: string | null,
): CalendarRoomBooking[] {
  if (!roomId || !startAt || !endAt) return [];
  return bookings.filter(
    (booking) => booking.roomId === roomId && booking.eventId !== ignoreEventId && overlaps(startAt, endAt, booking.startAt, booking.endAt),
  );
}

/** Lượt đặt chạm vào ngày `day` của phòng `roomId`, xếp theo giờ. */
export function bookingsOfCell(bookings: readonly CalendarRoomBooking[], roomId: string, day: Date): CalendarRoomBooking[] {
  const start = startOfDay(day).toISOString();
  const end = addDays(startOfDay(day), 1).toISOString();
  return bookings
    .filter((booking) => booking.roomId === roomId && overlaps(start, end, booking.startAt, booking.endAt))
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
}

/**
 * Giờ trống đầu tiên trong ngày cho ô phòng họp: khung `durationMin` phút, từ `dayStart`, không chạm lượt đặt nào và kết thúc
 * trước `dayEnd`. Kín cả ngày thì trả đúng giờ bắt đầu để người dùng tự chỉnh (và thấy cảnh báo trùng).
 */
export function firstFreeSlot(
  bookings: readonly CalendarRoomBooking[],
  roomId: string,
  day: Date,
  dayStart: string,
  dayEnd: string,
  durationMin = 60,
): { readonly startTime: string; readonly endTime: string } {
  const open = parseHhmm(dayStart) ?? 8 * 60;
  const close = parseHhmm(dayEnd) ?? 18 * 60;
  const fallback = { startTime: dayStart, endTime: addMinutesToHhmm(dayStart, durationMin) };
  const dayKey = toYmd(day);
  const busy = bookingsOfCell(bookings, roomId, day).map((booking) => ({
    from: toYmd(new Date(booking.startAt)) === dayKey ? (parseHhmm(hhmmOfIso(booking.startAt)) ?? 0) : 0,
    to: toYmd(new Date(booking.endAt)) === dayKey ? (parseHhmm(hhmmOfIso(booking.endAt)) ?? 24 * 60) : 24 * 60,
  }));
  for (let cursor = open; cursor + durationMin <= close; cursor += 30) {
    if (!busy.some((entry) => cursor < entry.to && cursor + durationMin > entry.from)) {
      const time = (minutes: number) => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
      return { startTime: time(cursor), endTime: time(cursor + durationMin) };
    }
  }
  return fallback;
}

export function roomOptionLabel(room: Pick<CalendarRoom, 'name' | 'capacity' | 'location'>): string {
  const extra = [room.location, room.capacity ? `${room.capacity} chỗ` : null].filter(Boolean).join(', ');
  return extra ? `${room.name} (${extra})` : room.name;
}

/** Thông báo tiếng Việt cho các lượt trùng, dùng trong form và khi máy chủ trả ROOM_CONFLICT. */
export function conflictSummary(conflicts: readonly { readonly title: string; readonly startAt: string; readonly endAt: string }[]): string {
  return conflicts
    .slice(0, 3)
    .map((entry) => `"${entry.title}" ${hhmmOfIso(entry.startAt)} - ${hhmmOfIso(entry.endAt)} ngày ${formatDateOf(new Date(entry.startAt))}`)
    .join('; ');
}

/** Khoá của một lượt đặt (lịch lặp có nhiều lượt cùng mã lịch). */
export const bookingKey = (booking: Pick<CalendarRoomBooking, 'eventId' | 'occurrenceStart' | 'roomId'>): string => `ROOM:${booking.eventId}:${booking.occurrenceStart ?? ''}:${booking.roomId}`;

/** Mọi lượt đặt chạm vào ngày `day` (mọi phòng), sớm trước. */
export function bookingsOnDay(bookings: readonly CalendarRoomBooking[], day: Date): CalendarRoomBooking[] {
  const start = startOfDay(day).toISOString();
  const end = addDays(startOfDay(day), 1).toISOString();
  return bookings.filter((booking) => overlaps(start, end, booking.startAt, booking.endAt)).sort((a, b) => a.startAt.localeCompare(b.startAt) || a.roomId.localeCompare(b.roomId));
}

/**
 * Lượt đặt phòng thành mục của lưới tháng (dùng chung lưới tháng của tab Lịch): tiêu đề là tên phòng kèm tên cuộc họp, màu theo phòng;
 * lịch ẩn danh chỉ hiện "Bận" (máy chủ đã che tiêu đề).
 */
export function bookingDisplayItems(bookings: readonly CalendarRoomBooking[], rooms: readonly Pick<CalendarRoom, 'id' | 'name' | 'color'>[]): DisplayItem[] {
  const byId = new Map(rooms.map((room) => [room.id, room]));
  return bookings.map((booking) => {
    const room = byId.get(booking.roomId);
    return {
      key: bookingKey(booking),
      source: 'EVENT',
      refId: booking.eventId,
      occurrenceStart: booking.occurrenceStart,
      title: `${room?.name ?? 'Phòng họp'} · ${booking.title}`,
      startAt: booking.startAt,
      endAt: booking.endAt,
      allDay: false,
      color: room?.color ?? '#64748b',
      subjectUserId: null,
      subjectName: booking.organizerName,
      masked: booking.masked,
      roomName: room?.name ?? null,
      typeName: null,
      link: null,
      subjects: [],
    };
  });
}
