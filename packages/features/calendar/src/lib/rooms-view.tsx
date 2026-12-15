'use client';

import type { CalendarRoom, CalendarRoomBooking } from '@enterprise-platform/contracts-calendar';
import { ChevronDown, ChevronLeft, ChevronRight, DoorOpen, Plus } from 'lucide-react';
import { useMemo } from 'react';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import type { RoomsViewMode } from './calendar-prefs';
import { MonthView } from './month-view';
import { BUSY_LABEL } from './item-view';
import { sameDay, toYmd, WEEKDAY_SHORT, weekdayIndex, hhmmOfIso, formatDateOf, monthTitle } from './date-utils';
import { isChecked, toggleAmong } from './filter-model';
import { PopoverButton } from './popover';
import { bookingDisplayItems, bookingKey, bookingsOfCell } from './room-model';
import { safeColor } from './item-view';
import { weekDays } from './calendar-layout';
import styles from './rooms-view.module.css';
import ui from './calendar-ui.module.css';
import shell from './calendar-shell.module.css';

/** Bộ lọc "Tất cả phòng họp". Rỗng là tất cả. */
function RoomFilter({ rooms, selected, onChange }: { readonly rooms: readonly CalendarRoom[]; readonly selected: readonly string[]; readonly onChange: (next: string[]) => void }) {
  const ids = rooms.map((room) => room.id);
  const label = selected.length === 0 ? 'Tất cả phòng họp' : `${selected.length} phòng họp`;
  return (
    <PopoverButton
      label={
        <>
          <DoorOpen size={15} aria-hidden /> {label} <ChevronDown size={14} aria-hidden />
        </>
      }
      buttonClassName={ui.filterBtn}
      width={280}
      ariaLabel="Lọc theo phòng họp"
    >
      {() => (
        <div className={ui.popBody}>
          <div className={ui.popActions}>
            <button type="button" className={ui.linkBtn} onClick={() => onChange([])}>
              Tất cả phòng
            </button>
          </div>
          <div className={ui.popScroll}>
            {rooms.map((room) => (
              <label key={room.id} className={ui.popRow}>
                <input type="checkbox" checked={isChecked(selected, room.id)} onChange={() => onChange(toggleAmong(ids, selected, room.id))} />
                <span className={ui.personName}>{room.name}</span>
                <span className={ui.dot} style={{ background: safeColor(room.color) }} aria-hidden />
              </label>
            ))}
          </div>
        </div>
      )}
    </PopoverButton>
  );
}

/**
 * Tab "Phòng họp": mặc định lưới tháng như tab Lịch (mỗi lượt đặt là một dòng "phòng · cuộc họp"; bấm ngày hoặc "+ N lượt khác" mở
 * danh sách lượt đặt của ngày). Chế độ phụ là lưới tuần: hàng là phòng, cột là ngày, mỗi ô liệt kê các lượt đặt (giờ và tiêu đề;
 * lịch ẩn danh hiện "Bận"); bấm vào chỗ trống của ô để tạo lịch với phòng và giờ trống đầu tiên của ngày đó.
 */
export function RoomsView({
  rooms,
  bookings,
  anchor,
  today,
  roomIds,
  mode,
  narrow = false,
  canBook,
  loading,
  onModeChange,
  onOpenDay,
  onRoomIdsChange,
  onToday,
  onStep,
  onCreate,
  onCreateInCell,
  onCreateOnDay,
  onOpenBooking,
}: {
  readonly rooms: readonly CalendarRoom[];
  readonly bookings: readonly CalendarRoomBooking[];
  readonly anchor: Date;
  readonly today: Date;
  readonly roomIds: readonly string[];
  readonly mode: RoomsViewMode;
  readonly narrow?: boolean;
  readonly canBook: boolean;
  readonly loading: boolean;
  readonly onModeChange: (next: RoomsViewMode) => void;
  /** Mở danh sách lượt đặt của một ngày (lưới tháng). */
  readonly onOpenDay: (day: Date) => void;
  readonly onRoomIdsChange: (next: string[]) => void;
  readonly onToday: () => void;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onCreate: () => void;
  readonly onCreateInCell: (room: CalendarRoom, day: Date) => void;
  /** Đặt phòng vào một ngày (lưới tháng): chưa chọn phòng. */
  readonly onCreateOnDay: (day: Date) => void;
  readonly onOpenBooking: (booking: CalendarRoomBooking) => void;
}) {
  const days = useMemo(() => weekDays(anchor), [anchor]);
  const visible = useMemo(
    () => rooms.filter((room) => room.active && (roomIds.length === 0 || roomIds.includes(room.id))).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'vi')),
    [rooms, roomIds],
  );
  const byMonth = mode === 'month';
  const shownBookings = useMemo(() => (roomIds.length === 0 ? bookings : bookings.filter((booking) => roomIds.includes(booking.roomId))), [bookings, roomIds]);
  const monthItems = useMemo(() => bookingDisplayItems(shownBookings, rooms), [shownBookings, rooms]);
  const byKey = useMemo(() => new Map(shownBookings.map((booking) => [bookingKey(booking), booking])), [shownBookings]);
  return (
    <div className={styles.rooms}>
      <div className={shell.toolbar}>
        <div className={shell.toolbarGroup}>
          <button type="button" className={ui.btnGhost} onClick={onToday}>
            Hôm nay
          </button>
          <button type="button" className={ui.btnIcon} aria-label={byMonth ? 'Tháng trước' : 'Tuần trước'} onClick={() => onStep(-1)}>
            <ChevronLeft size={18} aria-hidden />
          </button>
          <button type="button" className={ui.btnIcon} aria-label={byMonth ? 'Tháng sau' : 'Tuần sau'} onClick={() => onStep(1)}>
            <ChevronRight size={18} aria-hidden />
          </button>
          <h2 className={shell.period}>{byMonth ? monthTitle(anchor) : `${formatDateOf(days[0])} - ${formatDateOf(days[6])}`}</h2>
        </div>
        <div className={shell.toolbarGroup}>
          <div className={shell.viewSelect}>
            <SearchableSelect
              options={[
                { value: 'month', label: 'Lưới tháng' },
                { value: 'week', label: 'Lưới tuần theo phòng' },
              ]}
              value={mode}
              height={36}
              searchInDropdown
              hideDropdownSearch
              dropdownMinWidth={200}
              onChange={(value) => value && onModeChange(value as RoomsViewMode)}
            />
          </div>
          <RoomFilter rooms={rooms.filter((room) => room.active)} selected={roomIds} onChange={onRoomIdsChange} />
          {canBook ? (
            <button type="button" className={ui.btnPrimary} onClick={onCreate}>
              <Plus size={16} aria-hidden /> Đặt phòng
            </button>
          ) : null}
        </div>
      </div>
      {byMonth && rooms.length > 0 ? (
        <div className={shell.viewArea} aria-busy={loading}>
          <MonthView
            items={monthItems}
            anchor={anchor}
            today={today}
            showSubject={false}
            narrow={narrow}
            canCreate={canBook}
            clickOpensDay
            moreLabel="lượt đặt"
            createLabel="Đặt phòng"
            onOpenItem={(item) => {
              const found = byKey.get(item.key);
              if (found) onOpenBooking(found);
            }}
            onCreateOnDay={(day) => canBook && onCreateOnDay(day)}
            onOpenDay={onOpenDay}
          />
        </div>
      ) : visible.length === 0 ? (
        <p className={styles.empty}>{rooms.length === 0 ? 'Chưa có phòng họp nào. Quản trị lịch có thể thêm phòng trong Cài đặt.' : 'Không có phòng họp nào khớp bộ lọc.'}</p>
      ) : (
        <div className={styles.scroll} aria-busy={loading}>
          <table className={styles.grid}>
            <thead>
              <tr>
                <th className={styles.roomHead} scope="col">
                  Phòng họp
                </th>
                {days.map((day) => (
                  <th key={toYmd(day)} scope="col" className={`${styles.dayHead} ${sameDay(day, today) ? styles.dayToday : ''}`}>
                    <span>{WEEKDAY_SHORT[weekdayIndex(day)]}</span>
                    <strong>{formatDateOf(day).slice(0, 5)}</strong>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((room) => (
                <tr key={room.id}>
                  <th scope="row" className={styles.roomCell} style={{ borderLeftColor: safeColor(room.color) }}>
                    <strong>{room.name}</strong>
                    <span className={styles.roomMeta}>{[room.location, room.capacity ? `${room.capacity} chỗ` : null].filter(Boolean).join(' - ')}</span>
                    {room.equipment.length > 0 ? <span className={styles.roomMeta}>{room.equipment.join(', ')}</span> : null}
                  </th>
                  {days.map((day) => {
                    const cell = bookingsOfCell(bookings, room.id, day);
                    return (
                      <td
                        key={toYmd(day)}
                        className={`${styles.cell} ${sameDay(day, today) ? styles.cellToday : ''}`}
                        onClick={(event) => event.target === event.currentTarget && canBook && onCreateInCell(room, day)}
                        aria-label={`${room.name}, ${formatDateOf(day)}${cell.length === 0 ? ', trống' : ''}`}
                      >
                        {cell.map((booking) => (
                          <button
                            key={`${booking.eventId}:${booking.occurrenceStart ?? ''}`}
                            type="button"
                            className={`${styles.booking} ${booking.masked ? styles.bookingMasked : ''}`}
                            style={{ borderLeftColor: safeColor(room.color) }}
                            title={`${hhmmOfIso(booking.startAt)} - ${hhmmOfIso(booking.endAt)} ${booking.masked ? BUSY_LABEL : booking.title}${booking.masked ? '' : ` (${booking.organizerName})`}`}
                            aria-disabled={booking.masked}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (!booking.masked) onOpenBooking(booking);
                            }}
                          >
                            <span className={styles.bookingTime}>
                              {hhmmOfIso(booking.startAt)} - {hhmmOfIso(booking.endAt)}
                            </span>
                            <span>{booking.masked ? BUSY_LABEL : booking.title}</span>
                          </button>
                        ))}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
