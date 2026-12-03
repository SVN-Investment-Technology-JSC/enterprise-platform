'use client';

import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Car, ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useMemo } from 'react';
import { weekDays } from './calendar-layout';
import type { FleetViewMode } from './calendar-prefs';
import { MonthView } from './month-view';
import { formatDateOf, hhmmOfIso, monthTitle, sameDay, toYmd, WEEKDAY_SHORT, weekdayIndex } from './date-utils';
import { dispatchDisplayItems, dispatchesOfCell, dispatchSummary, visibleVehicles } from './fleet-model';
import { isChecked, toggleAmong } from './filter-model';
import { safeColor } from './item-view';
import { PopoverButton } from './popover';
import styles from './rooms-view.module.css';
import ui from './calendar-ui.module.css';
import shell from './calendar-shell.module.css';

function VehicleFilter({ vehicles, selected, onChange }: { readonly vehicles: readonly CalendarVehicle[]; readonly selected: readonly string[]; readonly onChange: (next: string[]) => void }) {
  const ids = vehicles.map((vehicle) => vehicle.id);
  const label = selected.length === 0 ? 'Tất cả xe' : `${selected.length} xe`;
  return (
    <PopoverButton
      label={
        <>
          <Car size={15} aria-hidden /> {label} <ChevronDown size={14} aria-hidden />
        </>
      }
      buttonClassName={ui.filterBtn}
      width={280}
      ariaLabel="Lọc theo xe"
    >
      {() => (
        <div className={ui.popBody}>
          <div className={ui.popActions}>
            <button type="button" className={ui.linkBtn} onClick={() => onChange([])}>
              Tất cả xe
            </button>
          </div>
          <div className={ui.popScroll}>
            {vehicles.map((vehicle) => (
              <label key={vehicle.id} className={ui.popRow}>
                <input type="checkbox" checked={isChecked(selected, vehicle.id)} onChange={() => onChange(toggleAmong(ids, selected, vehicle.id))} />
                <span className={ui.personName}>
                  {vehicle.plateNo} - {vehicle.name}
                </span>
                <span className={ui.dot} style={{ background: safeColor(vehicle.color) }} aria-hidden />
              </label>
            ))}
          </div>
        </div>
      )}
    </PopoverButton>
  );
}

/**
 * Tab "Điều xe": lưới tuần, hàng là xe, cột là ngày. Mỗi ô liệt kê các lịch điều xe (giờ đi - giờ về, nơi đến, tài xế).
 * Bấm vào chỗ trống của ô để xếp xe cho ngày đó; bấm một lịch để xem hoặc sửa.
 */
export function FleetView({
  vehicles,
  dispatches,
  anchor,
  today,
  vehicleIds,
  mode,
  narrow = false,
  canDispatch,
  loading,
  onModeChange,
  onVehicleIdsChange,
  onToday,
  onStep,
  onCreate,
  onCreateInCell,
  onOpenDispatch,
  onJumpToWeek,
}: {
  readonly vehicles: readonly CalendarVehicle[];
  readonly dispatches: readonly CalendarDispatch[];
  readonly anchor: Date;
  readonly today: Date;
  readonly vehicleIds: readonly string[];
  /** Lưới tháng (mặc định) hoặc lưới tuần theo xe. */
  readonly mode: FleetViewMode;
  readonly narrow?: boolean;
  readonly canDispatch: boolean;
  readonly loading: boolean;
  readonly onModeChange: (next: FleetViewMode) => void;
  readonly onVehicleIdsChange: (next: string[]) => void;
  readonly onToday: () => void;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onCreate: () => void;
  readonly onCreateInCell: (vehicle: CalendarVehicle | null, day: Date) => void;
  readonly onOpenDispatch: (dispatch: CalendarDispatch) => void;
  /** Chuyển sang lưới tuần theo xe của tuần chứa ngày này. */
  readonly onJumpToWeek: (day: Date) => void;
}) {
  const days = useMemo(() => weekDays(anchor), [anchor]);
  const visible = useMemo(() => visibleVehicles(vehicles, vehicleIds), [vehicles, vehicleIds]);
  // Lưới tháng chỉ hiện lịch của các xe đang lọc.
  const shownIds = useMemo(() => new Set(visible.map((vehicle) => vehicle.id)), [visible]);
  const monthItems = useMemo(() => dispatchDisplayItems(dispatches.filter((item) => shownIds.has(item.vehicleId))), [dispatches, shownIds]);
  const byId = useMemo(() => new Map(dispatches.map((item) => [item.id, item])), [dispatches]);
  const period = mode === 'month' ? monthTitle(anchor) : `${formatDateOf(days[0])} - ${formatDateOf(days[6])}`;
  const stepLabel = mode === 'month' ? ['Tháng trước', 'Tháng sau'] : ['Tuần trước', 'Tuần sau'];
  return (
    <div className={styles.rooms}>
      <div className={shell.toolbar}>
        <div className={shell.toolbarGroup}>
          <button type="button" className={ui.btnGhost} onClick={onToday}>
            Hôm nay
          </button>
          <button type="button" className={ui.btnIcon} aria-label={stepLabel[0]} onClick={() => onStep(-1)}>
            <ChevronLeft size={18} aria-hidden />
          </button>
          <button type="button" className={ui.btnIcon} aria-label={stepLabel[1]} onClick={() => onStep(1)}>
            <ChevronRight size={18} aria-hidden />
          </button>
          <h2 className={shell.period}>{period}</h2>
        </div>
        <div className={shell.toolbarGroup}>
          <div className={shell.viewSelect}>
            <SearchableSelect
              options={[
                { value: 'month', label: 'Xem theo tháng' },
                { value: 'week', label: 'Xem theo xe (tuần)' },
              ]}
              value={mode}
              height={36}
              searchInDropdown
              hideDropdownSearch
              dropdownMinWidth={200}
              onChange={(value) => value && onModeChange(value as FleetViewMode)}
            />
          </div>
          <VehicleFilter vehicles={vehicles.filter((vehicle) => vehicle.active)} selected={vehicleIds} onChange={onVehicleIdsChange} />
          {canDispatch ? (
            <button type="button" className={ui.btnPrimary} onClick={onCreate}>
              <Plus size={16} aria-hidden /> Điều xe
            </button>
          ) : null}
        </div>
      </div>
      {mode === 'month' ? (
        vehicles.length === 0 ? (
          <p className={styles.empty}>Chưa có xe nào. Quản trị lịch có thể thêm xe và tài xế trong Cài đặt.</p>
        ) : (
          <div aria-busy={loading}>
            <MonthView
              items={monthItems}
              anchor={anchor}
              today={today}
              showSubject={false}
              narrow={narrow}
              canCreate={canDispatch}
              onOpenItem={(item) => {
                const found = item.refId ? byId.get(item.refId) : undefined;
                if (found) onOpenDispatch(found);
              }}
              onCreateOnDay={(day) => canDispatch && onCreateInCell(null, day)}
              onOpenDay={(day) => {
                // Ngày nhiều lịch: chuyển sang lưới tuần theo xe của tuần đó để thấy đủ.
                onJumpToWeek(day);
              }}
            />
          </div>
        )
      ) : visible.length === 0 ? (
        <p className={styles.empty}>{vehicles.length === 0 ? 'Chưa có xe nào. Quản trị lịch có thể thêm xe và tài xế trong Cài đặt.' : 'Không có xe nào khớp bộ lọc.'}</p>
      ) : (
        <div className={styles.scroll} aria-busy={loading}>
          <table className={styles.grid}>
            <thead>
              <tr>
                <th className={styles.roomHead} scope="col">
                  Xe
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
              {visible.map((vehicle) => (
                <tr key={vehicle.id}>
                  <th scope="row" className={styles.roomCell} style={{ borderLeftColor: safeColor(vehicle.color) }}>
                    <strong>{vehicle.plateNo}</strong>
                    <span className={styles.roomMeta}>{[vehicle.name, `${vehicle.seats} chỗ`].join(' - ')}</span>
                  </th>
                  {days.map((day) => {
                    const cell = dispatchesOfCell(dispatches, vehicle.id, day);
                    return (
                      <td
                        key={toYmd(day)}
                        className={`${styles.cell} ${sameDay(day, today) ? styles.cellToday : ''}`}
                        onClick={(event) => event.target === event.currentTarget && canDispatch && onCreateInCell(vehicle, day)}
                        aria-label={`${vehicle.plateNo}, ${formatDateOf(day)}${cell.length === 0 ? ', trống' : ''}`}
                      >
                        {cell.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className={styles.booking}
                            style={{ borderLeftColor: safeColor(vehicle.color) }}
                            title={`${hhmmOfIso(item.startAt)} - ${hhmmOfIso(item.endAt)} ${dispatchSummary(item)}${item.requesterName ? ` (${item.requesterName})` : ''}${item.projects.length > 0 ? `\nDự án: ${item.projects.map((project) => project.code || project.name).join(', ')}` : ''}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpenDispatch(item);
                            }}
                          >
                            <span className={styles.bookingTime}>
                              {hhmmOfIso(item.startAt)} - {hhmmOfIso(item.endAt)}
                            </span>
                            <span>{dispatchSummary(item)}</span>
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
