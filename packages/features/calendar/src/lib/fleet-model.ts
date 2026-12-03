import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import type { DisplayItem } from './calendar-layout';
import { addDays, startOfDay } from './date-utils';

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
