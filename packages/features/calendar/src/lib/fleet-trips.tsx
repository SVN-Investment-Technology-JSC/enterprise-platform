'use client';

import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import { Plus } from 'lucide-react';
import { useMemo } from 'react';
import { Dialog } from './dialog';
import { addDays, dayTitle, sameDay, startOfMonth } from './date-utils';
import { dispatchesOnDay, TRIP_PHASE_LABEL, tripDetailLines, tripPhase, tripTimeLabel } from './fleet-model';
import { safeColor } from './item-view';
import styles from './fleet-trips.module.css';
import ui from './calendar-ui.module.css';

/** Một chuyến điều xe: biển số, loại xe, trạng thái, giờ đi - về và các dòng tài xế, nơi đến, dự án, mục đích, người đặt. Bấm để xem hoặc sửa. */
export function FleetTripRow({
  item,
  day,
  now,
  vehicle,
  onOpen,
}: {
  readonly item: CalendarDispatch;
  /** Ngày đang xem: quyết định cách ghi giờ của chuyến nhiều ngày. */
  readonly day: Date;
  readonly now: Date;
  readonly vehicle?: CalendarVehicle | null;
  readonly onOpen: (item: CalendarDispatch) => void;
}) {
  const phase = tripPhase(item, now);
  const lines = tripDetailLines(item, vehicle);
  return (
    <button type="button" className={styles.trip} onClick={() => onOpen(item)}>
      <span className={styles.bar} style={{ background: safeColor(item.vehicleColor) }} aria-hidden />
      <span className={styles.tripMain}>
        <span className={styles.tripHead}>
          <strong className={styles.plate}>{item.plateNo}</strong>
          <span className={styles.vehicleName}>{item.vehicleName}</span>
          <span className={`${styles.phase} ${styles[`phase_${phase}`]}`}>{TRIP_PHASE_LABEL[phase]}</span>
        </span>
        <span className={styles.time}>{tripTimeLabel(item, day)}</span>
        {lines.length > 0 ? (
          <dl className={styles.details}>
            {lines.map((line) => (
              <div key={line.label} className={styles.detail}>
                <dt>{line.label}</dt>
                <dd>{line.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </span>
    </button>
  );
}

/**
 * Danh sách chuyến của một ngày (mở từ bấm ngày hoặc "+ N chuyến khác" trên lưới tháng): mỗi dòng là một xe đi đâu, giờ nào, ai
 * lái, dự án nào. Chỉ xem nên bấm ra ngoài là đóng; trên điện thoại hiện như ngăn kéo từ dưới lên.
 */
export function FleetDayDialog({
  day,
  dispatches,
  vehicles,
  now,
  canDispatch,
  onOpen,
  onCreate,
  onClose,
}: {
  readonly day: Date;
  /** Mọi chuyến đang tải (hộp thoại tự chọn các chuyến của `day`). */
  readonly dispatches: readonly CalendarDispatch[];
  readonly vehicles: readonly CalendarVehicle[];
  readonly now: Date;
  readonly canDispatch: boolean;
  readonly onOpen: (item: CalendarDispatch) => void;
  readonly onCreate: (day: Date) => void;
  readonly onClose: () => void;
}) {
  const trips = useMemo(() => dispatchesOnDay(dispatches, day), [dispatches, day]);
  const byVehicle = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);
  const carCount = new Set(trips.map((trip) => trip.vehicleId)).size;
  return (
    <Dialog
      title={dayTitle(day)}
      subtitle={trips.length > 0 ? `${trips.length} chuyến, ${carCount} xe` : 'Chưa có chuyến nào'}
      size="sm"
      sheet
      onClose={onClose}
      footer={
        <>
          <button type="button" className={ui.btnGhost} onClick={onClose}>
            Đóng
          </button>
          {canDispatch ? (
            <button type="button" className={ui.btnPrimary} onClick={() => onCreate(day)}>
              <Plus size={16} aria-hidden /> Điều xe
            </button>
          ) : null}
        </>
      }
    >
      {trips.length === 0 ? (
        <p className={styles.empty}>Không có xe nào đi trong ngày này.</p>
      ) : (
        <ul className={styles.list}>
          {trips.map((trip) => (
            <li key={trip.id}>
              <FleetTripRow item={trip} day={day} now={now} vehicle={byVehicle.get(trip.vehicleId)} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** Chế độ "Danh sách": các ngày trong tháng có chuyến, mỗi ngày một khối liệt kê chuyến như trong hộp thoại ngày. */
export function FleetList({
  dispatches,
  vehicles,
  anchor,
  today,
  now,
  onOpen,
}: {
  readonly dispatches: readonly CalendarDispatch[];
  readonly vehicles: readonly CalendarVehicle[];
  readonly anchor: Date;
  readonly today: Date;
  readonly now: Date;
  readonly onOpen: (item: CalendarDispatch) => void;
}) {
  const days = useMemo(() => {
    const first = startOfMonth(anchor);
    const count = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
    return Array.from({ length: count }, (_, index) => addDays(first, index));
  }, [anchor]);
  const byVehicle = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);
  const filled = useMemo(() => days.map((day) => ({ day, trips: dispatchesOnDay(dispatches, day) })).filter((entry) => entry.trips.length > 0), [days, dispatches]);
  if (filled.length === 0) return <p className={styles.empty}>Không có chuyến điều xe nào trong tháng này.</p>;
  return (
    <div className={styles.agenda}>
      {filled.map(({ day, trips }) => (
        <section key={day.toISOString()} aria-label={dayTitle(day)}>
          <h3 className={`${styles.dayTitle} ${sameDay(day, today) ? styles.dayToday : ''}`}>
            {dayTitle(day)} <span className={styles.dayCount}>{trips.length} chuyến</span>
          </h3>
          <ul className={styles.list}>
            {trips.map((trip) => (
              <li key={trip.id}>
                <FleetTripRow item={trip} day={day} now={now} vehicle={byVehicle.get(trip.vehicleId)} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
