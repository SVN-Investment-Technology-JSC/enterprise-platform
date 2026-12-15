'use client';

import type { CalendarRoom, CalendarRoomBooking } from '@enterprise-platform/contracts-calendar';
import { Plus } from 'lucide-react';
import { useMemo } from 'react';
import { Dialog } from './dialog';
import { dayTitle, formatDateOf, hhmmOfIso, sameDay } from './date-utils';
import { BUSY_LABEL, safeColor } from './item-view';
import { bookingKey, bookingsOnDay } from './room-model';
import styles from './fleet-trips.module.css';
import ui from './calendar-ui.module.css';

/** "08:00 - 09:30" trong ngày; lượt qua nhiều ngày ghi thêm ngày của đầu không thuộc ngày đang xem. */
function timeLabel(booking: CalendarRoomBooking, day: Date): string {
  const start = new Date(booking.startAt);
  const end = new Date(booking.endAt);
  if (sameDay(start, day) && sameDay(end, day)) return `${hhmmOfIso(booking.startAt)} - ${hhmmOfIso(booking.endAt)}`;
  if (sameDay(start, day)) return `${hhmmOfIso(booking.startAt)} - ${hhmmOfIso(booking.endAt)} ${formatDateOf(end).slice(0, 5)}`;
  if (sameDay(end, day)) return `${formatDateOf(start).slice(0, 5)} ${hhmmOfIso(booking.startAt)} - ${hhmmOfIso(booking.endAt)}`;
  return 'Cả ngày';
}

/** Danh sách lượt đặt phòng họp của một ngày: phòng nào, giờ nào, cuộc họp gì, ai đặt. Lịch ẩn danh hiện "Bận" và không mở được. */
export function RoomDayDialog({
  day,
  bookings,
  rooms,
  canBook,
  onOpen,
  onCreate,
  onClose,
}: {
  readonly day: Date;
  readonly bookings: readonly CalendarRoomBooking[];
  readonly rooms: readonly CalendarRoom[];
  readonly canBook: boolean;
  readonly onOpen: (booking: CalendarRoomBooking) => void;
  readonly onCreate: (day: Date) => void;
  readonly onClose: () => void;
}) {
  const list = useMemo(() => bookingsOnDay(bookings, day), [bookings, day]);
  const byRoom = useMemo(() => new Map(rooms.map((room) => [room.id, room])), [rooms]);
  return (
    <Dialog
      title={dayTitle(day)}
      subtitle={list.length > 0 ? `${list.length} lượt đặt phòng` : 'Chưa có lượt đặt nào'}
      size="sm"
      sheet
      onClose={onClose}
      footer={
        <>
          <button type="button" className={ui.btnGhost} onClick={onClose}>
            Đóng
          </button>
          {canBook ? (
            <button type="button" className={ui.btnPrimary} onClick={() => onCreate(day)}>
              <Plus size={16} aria-hidden /> Đặt phòng
            </button>
          ) : null}
        </>
      }
    >
      {list.length === 0 ? (
        <p className={styles.empty}>Chưa có phòng nào được đặt trong ngày này.</p>
      ) : (
        <ul className={styles.list}>
          {list.map((booking) => {
            const room = byRoom.get(booking.roomId);
            return (
              <li key={bookingKey(booking)}>
                <button type="button" className={styles.trip} aria-disabled={booking.masked} onClick={() => !booking.masked && onOpen(booking)}>
                  <span className={styles.bar} style={{ background: safeColor(room?.color) }} aria-hidden />
                  <span className={styles.tripMain}>
                    <span className={styles.tripHead}>
                      <strong className={styles.plate}>{room?.name ?? 'Phòng họp'}</strong>
                    </span>
                    <span className={styles.time}>{timeLabel(booking, day)}</span>
                    <dl className={styles.details}>
                      <div className={styles.detail}>
                        <dt>Cuộc họp</dt>
                        <dd>{booking.masked ? BUSY_LABEL : booking.title}</dd>
                      </div>
                      {booking.masked ? null : (
                        <div className={styles.detail}>
                          <dt>Người đặt</dt>
                          <dd>{booking.organizerName}</dd>
                        </div>
                      )}
                    </dl>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
