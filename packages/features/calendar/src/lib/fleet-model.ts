import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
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
