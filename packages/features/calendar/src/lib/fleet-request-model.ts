import {
  FLEET_REQUEST_PRIORITY_LABEL,
  FLEET_REQUEST_STATUS_LABEL,
  type ApproveCalendarFleetRequestsBatch,
  type CalendarDispatchProject,
  type CalendarFleetRequest,
  type CalendarFleetRequestBusy,
  type FleetRequestPriority,
  type FleetRequestStatus,
  type SaveCalendarFleetRequest,
} from '@enterprise-platform/contracts-calendar';
import { formatDateOf, hhmmOfIso, sameDay, toIso, ymdOfIso } from './date-utils';

/** Đi cả ngày, nửa ngày hay giờ cụ thể (chọn nhanh giờ đi, giờ về theo giờ làm việc của Lịch biểu). */
export type DayPart = 'day' | 'morning' | 'afternoon' | 'custom';

export const DAY_PART_LABEL: Readonly<Record<DayPart, string>> = { day: 'Cả ngày', morning: 'Buổi sáng', afternoon: 'Buổi chiều', custom: 'Chọn giờ' };

export interface RequestForm {
  readonly startDate: string;
  readonly startTime: string;
  readonly endDate: string;
  readonly endTime: string;
  readonly part: DayPart;
  readonly origin: string;
  readonly destination: string;
  readonly purpose: string;
  readonly passengers: string;
  readonly passengerUserIds: readonly string[];
  readonly priority: FleetRequestPriority;
  readonly projects: readonly CalendarDispatchProject[];
  readonly preferredVehicleId: string;
  readonly notifyBoss: boolean;
  readonly notifyUserIds: readonly string[];
  readonly note: string;
}

export interface RequestDefaults {
  readonly startDate: string;
  readonly dayStart: string;
  readonly dayEnd: string;
}

/** Giờ đi, giờ về của một lựa chọn nhanh; `custom` không có giờ cố định (null). */
export function dayPartTimes(part: DayPart, dayStart: string, dayEnd: string): { readonly startTime: string; readonly endTime: string } | null {
  if (part === 'day') return { startTime: dayStart, endTime: dayEnd };
  if (part === 'morning') return { startTime: dayStart, endTime: '12:00' };
  if (part === 'afternoon') return { startTime: '13:00', endTime: dayEnd };
  return null;
}

/** Nhận ra lựa chọn nhanh từ giờ đã có (sửa đăng ký cũ): trùng khớp một lựa chọn thì chọn lại, không thì giờ cụ thể. */
export function detectDayPart(form: Pick<RequestForm, 'startDate' | 'endDate' | 'startTime' | 'endTime'>, dayStart: string, dayEnd: string): DayPart {
  if (form.startDate !== form.endDate) return 'custom';
  for (const part of ['day', 'morning', 'afternoon'] as const) {
    const times = dayPartTimes(part, dayStart, dayEnd);
    if (times && times.startTime === form.startTime && times.endTime === form.endTime) return part;
  }
  return 'custom';
}

export function initialRequestForm(request: CalendarFleetRequest | null, defaults: RequestDefaults): RequestForm {
  if (request) {
    const base = {
      startDate: ymdOfIso(request.startAt),
      startTime: hhmmOfIso(request.startAt),
      endDate: ymdOfIso(request.endAt),
      endTime: hhmmOfIso(request.endAt),
    };
    return {
      ...base,
      part: detectDayPart(base, defaults.dayStart, defaults.dayEnd),
      origin: request.origin ?? '',
      destination: request.destination ?? '',
      purpose: request.purpose ?? '',
      passengers: request.passengers === null ? '' : String(request.passengers),
      passengerUserIds: request.passengerUsers.map((person) => person.userId),
      priority: request.priority,
      projects: request.projects,
      preferredVehicleId: request.preferredVehicleId ?? '',
      notifyBoss: request.notifyBoss,
      notifyUserIds: request.notifyUsers.map((person) => person.userId),
      note: request.note ?? '',
    };
  }
  return {
    startDate: defaults.startDate,
    startTime: defaults.dayStart,
    endDate: defaults.startDate,
    endTime: defaults.dayEnd,
    part: 'day',
    origin: '',
    destination: '',
    purpose: '',
    passengers: '',
    passengerUserIds: [],
    priority: 'NORMAL',
    projects: [],
    preferredVehicleId: '',
    notifyBoss: false,
    notifyUserIds: [],
    note: '',
  };
}

/** Form -> yêu cầu gửi máy chủ, hoặc lỗi tiếng Việt đầu tiên. */
export function buildRequest(form: RequestForm): { readonly request: SaveCalendarFleetRequest } | { readonly error: string } {
  const startAt = toIso(form.startDate, form.startTime);
  const endAt = toIso(form.endDate, form.endTime);
  if (!form.startDate || !form.startTime || !startAt) return { error: 'Chọn ngày và giờ đi.' };
  if (!form.endDate || !form.endTime || !endAt) return { error: 'Chọn ngày và giờ về.' };
  if (new Date(endAt).getTime() <= new Date(startAt).getTime()) return { error: 'Giờ về phải sau giờ đi.' };
  if (!form.destination.trim()) return { error: 'Nhập điểm đến.' };
  if (!form.purpose.trim()) return { error: 'Nhập mục đích, nội dung chuyến đi.' };
  return {
    request: {
      startAt,
      endAt,
      origin: form.origin.trim() || null,
      destination: form.destination.trim(),
      purpose: form.purpose.trim(),
      passengers: form.passengers === '' ? null : Number(form.passengers),
      passengerUserIds: [...form.passengerUserIds],
      priority: form.priority,
      projects: form.projects.map((project) => ({ id: project.id, code: project.code, name: project.name })),
      preferredVehicleId: form.preferredVehicleId || null,
      notifyBoss: form.notifyBoss,
      notifyUserIds: [...form.notifyUserIds],
      note: form.note.trim() || null,
    },
  };
}

export const priorityLabel = (priority: FleetRequestPriority): string => FLEET_REQUEST_PRIORITY_LABEL[priority];
export const statusLabel = (status: FleetRequestStatus): string => FLEET_REQUEST_STATUS_LABEL[status];

/** Nhãn trạng thái của đăng ký, tính cả chuyến đã bị huỷ sau khi duyệt. */
export function displayStatus(request: Pick<CalendarFleetRequest, 'status' | 'dispatch'>): string {
  if (request.status === 'APPROVED' && request.dispatch?.status === 'CANCELLED') return 'Đã duyệt, chuyến đã huỷ';
  return statusLabel(request.status);
}

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export function statusTone(request: Pick<CalendarFleetRequest, 'status' | 'dispatch'>): Tone {
  if (request.status === 'APPROVED') return request.dispatch?.status === 'CANCELLED' ? 'neutral' : 'success';
  if (request.status === 'PENDING') return 'info';
  if (request.status === 'RETURNED') return 'warning';
  if (request.status === 'REJECTED') return 'danger';
  return 'neutral';
}

export function priorityTone(priority: FleetRequestPriority): Tone {
  return priority === 'URGENT' ? 'danger' : priority === 'HIGH' ? 'warning' : 'neutral';
}

/** "21/12/2026 08:00 - 17:00" cùng ngày; khác ngày ghi đủ hai đầu. */
export function whenLabel(request: Pick<CalendarFleetRequest, 'startAt' | 'endAt'>): string {
  const start = new Date(request.startAt);
  const end = new Date(request.endAt);
  if (sameDay(start, end)) return `${formatDateOf(start)} ${hhmmOfIso(request.startAt)} - ${hhmmOfIso(request.endAt)}`;
  return `${formatDateOf(start)} ${hhmmOfIso(request.startAt)} - ${formatDateOf(end)} ${hhmmOfIso(request.endAt)}`;
}

export const projectCodes = (projects: readonly CalendarDispatchProject[]): string => projects.map((project) => project.code || project.name).filter(Boolean).join(', ');

/** Đăng ký còn sửa, huỷ được bởi chính người đăng ký. */
export const isEditableRequest = (request: Pick<CalendarFleetRequest, 'status'>): boolean => request.status === 'PENDING' || request.status === 'RETURNED';

/** Số đăng ký chờ duyệt có "vướng": trùng giờ với đăng ký khác hoặc với chuyến đã xếp. */
export function conflictCount(request: Pick<CalendarFleetRequest, 'rivals' | 'busy'>): number {
  return (request.rivals?.length ?? 0) + (request.busy?.length ?? 0);
}

/** Xe bận (có chuyến khác giao giờ) và tài xế bận, để đánh dấu trong danh sách chọn khi duyệt. */
export function busyOf(request: Pick<CalendarFleetRequest, 'busy'>): { readonly vehicleIds: ReadonlySet<string>; readonly driverIds: ReadonlySet<string> } {
  const busy: readonly CalendarFleetRequestBusy[] = request.busy ?? [];
  return { vehicleIds: new Set(busy.map((item) => item.vehicleId)), driverIds: new Set(busy.flatMap((item) => (item.driverId ? [item.driverId] : []))) };
}

export interface BatchPick {
  readonly vehicleId: string;
  readonly driverId: string;
}

/**
 * Duyệt nhiều đăng ký một lượt từ bảng: mỗi dòng được tick phải có xe. Hai dòng cùng xe mà giờ giao nhau bị chặn sớm (máy chủ vẫn kiểm lại).
 * Trả lỗi tiếng Việt đầu tiên hoặc yêu cầu gửi lên.
 */
export function buildBatch(
  selected: readonly CalendarFleetRequest[],
  picks: Readonly<Record<string, BatchPick | undefined>>,
): { readonly request: ApproveCalendarFleetRequestsBatch } | { readonly error: string } {
  if (selected.length === 0) return { error: 'Chọn ít nhất một đăng ký để duyệt.' };
  const items: { requestId: string; vehicleId: string; driverId: string | null }[] = [];
  for (const row of selected) {
    const pick = picks[row.id];
    if (!pick?.vehicleId) return { error: `Chọn xe cho đăng ký của ${row.requesterName} (${whenLabel(row)}).` };
    items.push({ requestId: row.id, vehicleId: pick.vehicleId, driverId: pick.driverId || null });
  }
  for (let i = 0; i < selected.length; i += 1) {
    for (let j = i + 1; j < selected.length; j += 1) {
      const a = selected[i] as CalendarFleetRequest;
      const b = selected[j] as CalendarFleetRequest;
      const overlap = a.startAt < b.endAt && a.endAt > b.startAt;
      if (!overlap) continue;
      const pa = items[i] as { vehicleId: string; driverId: string | null };
      const pb = items[j] as { vehicleId: string; driverId: string | null };
      if (pa.vehicleId === pb.vehicleId) return { error: `Hai đăng ký ${a.requesterName} và ${b.requesterName} trùng giờ nhưng cùng một xe. Chọn xe khác cho một trong hai.` };
      if (pa.driverId && pa.driverId === pb.driverId) return { error: `Hai đăng ký ${a.requesterName} và ${b.requesterName} trùng giờ nhưng cùng một tài xế.` };
    }
  }
  return { request: { items } };
}
