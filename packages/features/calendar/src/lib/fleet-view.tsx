'use client';

import type { CalendarDispatch, CalendarDriver, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Car, ChevronDown, ClipboardList, ChevronLeft, ChevronRight, Plus, UserRound } from 'lucide-react';
import { useMemo } from 'react';
import { weekDays } from './calendar-layout';
import type { FleetViewMode } from './calendar-prefs';
import { MonthView } from './month-view';
import { formatDateOf, hhmmOfIso, monthTitle, sameDay, toYmd, WEEKDAY_SHORT, weekdayIndex } from './date-utils';
import { dispatchDisplayItems, dispatchesOfCell, dispatchSummary, filterDispatches, visibleVehicles } from './fleet-model';
import { FleetList } from './fleet-trips';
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

function DriverFilter({ drivers, selected, onChange }: { readonly drivers: readonly CalendarDriver[]; readonly selected: readonly string[]; readonly onChange: (next: string[]) => void }) {
  const ids = drivers.map((driver) => driver.id);
  const label = selected.length === 0 ? 'Tất cả tài xế' : selected.length === 1 ? (drivers.find((driver) => driver.id === selected[0])?.name ?? '1 tài xế') : `${selected.length} tài xế`;
  return (
    <PopoverButton
      label={
        <>
          <UserRound size={15} aria-hidden /> {label} <ChevronDown size={14} aria-hidden />
        </>
      }
      buttonClassName={ui.filterBtn}
      width={280}
      ariaLabel="Lọc theo tài xế"
    >
      {() => (
        <div className={ui.popBody}>
          <div className={ui.popActions}>
            <button type="button" className={ui.linkBtn} onClick={() => onChange([])}>
              Tất cả tài xế
            </button>
          </div>
          <div className={ui.popScroll}>
            {drivers.map((driver) => (
              <label key={driver.id} className={ui.popRow}>
                <input type="checkbox" checked={isChecked(selected, driver.id)} onChange={() => onChange(toggleAmong(ids, selected, driver.id))} />
                <span className={ui.personName}>{driver.name}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </PopoverButton>
  );
}

/**
 * Tab "Điều xe": mặc định lưới tháng như tab Lịch (mỗi chuyến là một thanh "biển số · nơi đến", chuyến nhiều ngày kéo dài); bấm ngày
 * hoặc "+ N chuyến khác" mở danh sách chuyến của ngày đó. Chế độ phụ: lưới tuần theo xe (hàng là xe, cột là ngày) và danh sách
 * chuyến trong tháng. Bấm một chuyến để xem hoặc sửa.
 */
export function FleetView({
  vehicles,
  drivers = [],
  dispatches,
  anchor,
  today,
  vehicleIds,
  driverIds = [],
  myDriverId = null,
  mode,
  narrow = false,
  canDispatch,
  canRequest = false,
  requestsLabel = null,
  loading,
  onModeChange,
  onVehicleIdsChange,
  onDriverIdsChange = () => undefined,
  onToday,
  onStep,
  onCreate,
  onCreateInCell,
  onOpenDispatch,
  onOpenDay,
  onRequest = () => undefined,
  onOpenRequests = () => undefined,
}: {
  readonly vehicles: readonly CalendarVehicle[];
  readonly drivers?: readonly CalendarDriver[];
  readonly dispatches: readonly CalendarDispatch[];
  readonly anchor: Date;
  readonly today: Date;
  readonly vehicleIds: readonly string[];
  readonly driverIds?: readonly string[];
  /** Hồ sơ tài xế của người đang xem (nếu họ là tài xế): hiện nút "Chuyến của tôi". */
  readonly myDriverId?: string | null;
  /** Lưới tháng (mặc định), lưới tuần theo xe hoặc danh sách chuyến trong tháng. */
  readonly mode: FleetViewMode;
  readonly narrow?: boolean;
  readonly canDispatch: boolean;
  /** Đăng ký xe được và luồng đang bật: hiện nút "Đăng ký xe". */
  readonly canRequest?: boolean;
  /** Nhãn nút mở danh sách đăng ký ("Chờ duyệt (3)" cho người duyệt, "Đăng ký của tôi" cho người đăng ký); null là không hiện. */
  readonly requestsLabel?: string | null;
  readonly loading: boolean;
  readonly onModeChange: (next: FleetViewMode) => void;
  readonly onVehicleIdsChange: (next: string[]) => void;
  readonly onDriverIdsChange?: (next: string[]) => void;
  readonly onToday: () => void;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onCreate: () => void;
  readonly onCreateInCell: (vehicle: CalendarVehicle | null, day: Date) => void;
  readonly onOpenDispatch: (dispatch: CalendarDispatch) => void;
  /** Mở danh sách chuyến của một ngày (bấm số ngày, ô ngày trống hoặc "+ N chuyến khác"). */
  readonly onOpenDay: (day: Date) => void;
  readonly onRequest?: () => void;
  readonly onOpenRequests?: () => void;
}) {
  const days = useMemo(() => weekDays(anchor), [anchor]);
  const visible = useMemo(() => visibleVehicles(vehicles, vehicleIds), [vehicles, vehicleIds]);
  // Chỉ hiện chuyến của xe và tài xế đang lọc.
  const shown = useMemo(() => filterDispatches(dispatches, vehicleIds, driverIds), [dispatches, vehicleIds, driverIds]);
  const monthItems = useMemo(() => dispatchDisplayItems(shown), [shown]);
  const byId = useMemo(() => new Map(shown.map((item) => [item.id, item])), [shown]);
  const byMonth = mode !== 'week';
  const period = byMonth ? monthTitle(anchor) : `${formatDateOf(days[0])} - ${formatDateOf(days[6])}`;
  const stepLabel = byMonth ? ['Tháng trước', 'Tháng sau'] : ['Tuần trước', 'Tuần sau'];
  const now = new Date();
  const mine = myDriverId !== null && driverIds.length === 1 && driverIds[0] === myDriverId;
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
                { value: 'month', label: 'Lưới tháng' },
                { value: 'week', label: 'Lưới tuần theo xe' },
                { value: 'list', label: 'Danh sách chuyến' },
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
          {drivers.length > 0 ? <DriverFilter drivers={drivers.filter((driver) => driver.active)} selected={driverIds} onChange={onDriverIdsChange} /> : null}
          {myDriverId ? (
            <button type="button" className={`${ui.btnGhost} ${mine ? ui.btnToggleOn : ''}`} aria-pressed={mine} onClick={() => onDriverIdsChange(mine ? [] : [myDriverId])}>
              Chuyến của tôi
            </button>
          ) : null}
          {requestsLabel ? (
            <button type="button" className={ui.btnGhost} onClick={onOpenRequests}>
              <ClipboardList size={15} aria-hidden /> {requestsLabel}
            </button>
          ) : null}
          {canRequest ? (
            <button type="button" className={canDispatch ? ui.btnGhost : ui.btnPrimary} onClick={onRequest}>
              <Plus size={16} aria-hidden /> Đăng ký xe
            </button>
          ) : null}
          {canDispatch ? (
            <button type="button" className={ui.btnPrimary} onClick={onCreate}>
              <Plus size={16} aria-hidden /> Điều xe
            </button>
          ) : null}
        </div>
      </div>
      {mode === 'month' || mode === 'list' ? (
        vehicles.length === 0 ? (
          <p className={styles.empty}>Chưa có xe nào. Quản trị lịch có thể thêm xe và tài xế trong Cài đặt.</p>
        ) : mode === 'month' ? (
          <div className={shell.viewArea} aria-busy={loading}>
            <MonthView
              items={monthItems}
              anchor={anchor}
              today={today}
              showSubject={false}
              narrow={narrow}
              canCreate={canDispatch}
              clickOpensDay
              moreLabel="chuyến"
              createLabel="Điều xe"
              onOpenItem={(item) => {
                const found = item.refId ? byId.get(item.refId) : undefined;
                if (found) onOpenDispatch(found);
              }}
              onCreateOnDay={(day) => canDispatch && onCreateInCell(null, day)}
              onOpenDay={onOpenDay}
            />
          </div>
        ) : (
          <div className={shell.viewArea} aria-busy={loading}>
            <FleetList dispatches={shown} vehicles={vehicles} anchor={anchor} today={today} now={now} onOpen={onOpenDispatch} />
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
                    const cell = dispatchesOfCell(shown, vehicle.id, day);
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
