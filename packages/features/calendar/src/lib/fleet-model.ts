import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import type { DisplayItem } from './calendar-layout';
import { addDays, formatDateOf, hhmmOfIso, sameDay, startOfDay } from './date-utils';

/** Các lịch điều xe của một xe trong một ngày (lịch qua đêm hiện ở mọi ngày nó đi qua), sớm trước. */
export function dispatchesOfCell(dispatches: readonly CalendarDispatch[], vehicleId: string, day: Date): CalendarDispatch[] {
  const from = startOfDay(day).getTime();
  const to = addDays(startOfDay(day), 1).getTime();
  return dispatches
    .filter((item) => item.vehicleId === vehicleId && new Date(item.startAt).getTime() < to && new Date(item.endAt).getTime() > from)
    .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id));
}

/** Xe đang dùng, theo thứ tự cấu hình rồi theo tên; `vehicleIds` rỗng là tất cả. */
export function visibleVehicles(vehicles: readonly CalendarVehicle[], vehicleIds: readonly string[]): CalendarVehicle[] {
  return vehicles
    .filter((vehicle) => vehicle.active && (vehicleIds.length === 0 || vehicleIds.includes(vehicle.id)))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'vi'));
}

export function vehicleLabel(vehicle: Pick<CalendarVehicle, 'plateNo' | 'name' | 'seats'>): string {
  return `${vehicle.plateNo} - ${vehicle.name} (${vehicle.seats} chỗ)`;
}

/** Tóm tắt một lịch điều xe cho chip trong lưới: nơi đến hoặc mục đích, kèm tài xế. */
export function dispatchSummary(item: Pick<CalendarDispatch, 'destination' | 'purpose' | 'driverName'> & { readonly projects?: readonly { readonly code: string; readonly name: string }[] }): string {
  const what = item.destination || item.purpose || 'Điều xe';
  const parts = [what, item.driverName, item.projects && item.projects.length > 0 ? item.projects.map((project) => project.code || project.name).join(', ') : null];
  return parts.filter(Boolean).join(' · ');
}

/**
 * Lịch điều xe thành mục của lưới tháng: tiêu đề là biển số kèm nơi đến, tài xế, mã dự án; màu theo xe để phân biệt các xe.
 * Dùng chung lưới tháng của tab Lịch (lịch nhiều ngày thành thanh ngang, quá 3 mục trong ngày thì "+ N lịch khác").
 */
export function dispatchDisplayItems(dispatches: readonly CalendarDispatch[]): DisplayItem[] {
  return dispatches.map((dispatch) => ({
    key: `DISPATCH:${dispatch.id}`,
    source: 'DISPATCH',
    refId: dispatch.id,
    occurrenceStart: null,
    title: `${dispatch.plateNo} · ${dispatchSummary(dispatch)}`,
    startAt: dispatch.startAt,
    endAt: dispatch.endAt,
    allDay: false,
    color: dispatch.vehicleColor,
    subjectUserId: dispatch.requesterUserId,
    subjectName: dispatch.requesterName,
    masked: false,
    roomName: null,
    typeName: dispatch.projects.length > 0 ? `Dự án: ${dispatch.projects.map((project) => project.code || project.name).join(', ')}` : null,
    link: null,
    subjects: [],
  }));
}

/** Lịch điều xe trùng giờ với khoảng đang chọn, theo xe và theo tài xế (bỏ lịch `exceptId` khi đang sửa chính nó). */
export interface DispatchConflicts {
  readonly vehicle: readonly CalendarDispatch[];
  readonly driver: readonly CalendarDispatch[];
  /** Mọi xe đang có lịch trong khoảng này (để đánh dấu "đang bận" trong danh sách chọn). */
  readonly busyVehicleIds: ReadonlySet<string>;
  readonly busyDriverIds: ReadonlySet<string>;
}

/**
 * `inWindow`: lịch điều xe còn hiệu lực giao với khoảng [start, end) đang chọn (máy chủ đã lọc theo giờ). Hàm này tách theo xe và
 * tài xế đang chọn. Máy chủ vẫn là nơi quyết định cuối cùng khi lưu; đây chỉ để báo sớm.
 */
export function dispatchConflicts(inWindow: readonly CalendarDispatch[], vehicleId: string, driverId: string, exceptId: string | null): DispatchConflicts {
  const others = inWindow.filter((item) => item.status === 'ACTIVE' && item.id !== exceptId);
  return {
    vehicle: vehicleId ? others.filter((item) => item.vehicleId === vehicleId) : [],
    driver: driverId ? others.filter((item) => item.driverId === driverId) : [],
    busyVehicleIds: new Set(others.map((item) => item.vehicleId)),
    busyDriverIds: new Set(others.flatMap((item) => (item.driverId ? [item.driverId] : []))),
  };
}

/** "07:00 03/12 - 19:00 03/12" cho dòng cảnh báo trùng lịch. */
export function conflictLabel(item: Pick<CalendarDispatch, 'startAt' | 'endAt' | 'destination' | 'requesterName' | 'driverName' | 'projects'>): string {
  const day = (iso: string) => `${String(new Date(iso).getDate()).padStart(2, '0')}/${String(new Date(iso).getMonth() + 1).padStart(2, '0')}`;
  const time = (iso: string) => `${String(new Date(iso).getHours()).padStart(2, '0')}:${String(new Date(iso).getMinutes()).padStart(2, '0')}`;
  const what = [item.destination, item.requesterName, item.projects.map((project) => project.code || project.name).join(', ') || null].filter(Boolean).join(' · ');
  return `${time(item.startAt)} ${day(item.startAt)} - ${time(item.endAt)} ${day(item.endAt)}${what ? ` (${what})` : ''}`;
}

/** Lọc lịch điều xe theo xe và tài xế đang chọn; danh sách chọn rỗng là không lọc. */
export function filterDispatches(dispatches: readonly CalendarDispatch[], vehicleIds: readonly string[], driverIds: readonly string[]): CalendarDispatch[] {
  return dispatches.filter((item) => (vehicleIds.length === 0 || vehicleIds.includes(item.vehicleId)) && (driverIds.length === 0 || (item.driverId !== null && driverIds.includes(item.driverId))));
}

/** Mọi chuyến đi qua ngày `day` (mọi xe, kể cả chuyến qua đêm), sớm trước, cùng giờ thì theo biển số. */
export function dispatchesOnDay(dispatches: readonly CalendarDispatch[], day: Date): CalendarDispatch[] {
  const from = startOfDay(day).getTime();
  const to = addDays(startOfDay(day), 1).getTime();
  return dispatches
    .filter((item) => new Date(item.startAt).getTime() < to && new Date(item.endAt).getTime() > from)
    .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.plateNo.localeCompare(b.plateNo) || a.id.localeCompare(b.id));
}

/** Chuyến chưa đi, đang đi hoặc đã về, tính theo giờ `now`. */
export type TripPhase = 'upcoming' | 'ongoing' | 'done';

export const TRIP_PHASE_LABEL: Readonly<Record<TripPhase, string>> = { upcoming: 'Sắp đi', ongoing: 'Đang đi', done: 'Đã về' };

export function tripPhase(item: Pick<CalendarDispatch, 'startAt' | 'endAt'>, now: Date): TripPhase {
  if (now.getTime() < new Date(item.startAt).getTime()) return 'upcoming';
  return now.getTime() < new Date(item.endAt).getTime() ? 'ongoing' : 'done';
}

/**
 * Giờ đi - giờ về của chuyến, nhìn từ ngày `day`: trong ngày thì "08:00 - 17:00"; chuyến nhiều ngày thì ghi thêm ngày ở đầu
 * không thuộc ngày đang xem ("08:00 - 17:00 03/12"), hoặc "Cả ngày" cho ngày ở giữa chuyến.
 */
export function tripTimeLabel(item: Pick<CalendarDispatch, 'startAt' | 'endAt'>, day: Date): string {
  const start = new Date(item.startAt);
  const end = new Date(item.endAt);
  const startsToday = sameDay(start, day);
  const endsToday = sameDay(end, day) || (end.getHours() === 0 && end.getMinutes() === 0 && sameDay(addDays(end, -1), day));
  if (startsToday && endsToday) return `${hhmmOfIso(item.startAt)} - ${hhmmOfIso(item.endAt)}`;
  if (startsToday) return `${hhmmOfIso(item.startAt)} - ${hhmmOfIso(item.endAt)} ${formatDateOf(end).slice(0, 5)}`;
  if (endsToday) return `${formatDateOf(start).slice(0, 5)} ${hhmmOfIso(item.startAt)} - ${hhmmOfIso(item.endAt)}`;
  return 'Cả ngày';
}

/** Các dòng chi tiết của một chuyến để hiện dưới biển số: nhãn và giá trị, bỏ dòng không có dữ liệu. */
export function tripDetailLines(item: CalendarDispatch, vehicle?: Pick<CalendarVehicle, 'name' | 'seats'> | null): { readonly label: string; readonly value: string }[] {
  const lines: { label: string; value: string }[] = [
    { label: 'Tài xế', value: item.driverName ?? '' },
    { label: 'Đến', value: item.destination ?? '' },
    { label: 'Dự án', value: item.projects.map((project) => [project.code, project.name].filter(Boolean).join(' · ')).join('; ') },
    { label: 'Mục đích', value: item.purpose ?? '' },
    { label: 'Người đặt', value: item.requesterName ?? '' },
    { label: 'Số người', value: item.passengers === null ? '' : vehicle ? `${item.passengers}/${vehicle.seats}` : String(item.passengers) },
  ];
  return lines.filter((line) => line.value.trim() !== '');
}
