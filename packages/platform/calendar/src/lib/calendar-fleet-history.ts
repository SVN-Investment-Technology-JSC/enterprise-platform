import type {
  CalendarDispatch,
  CalendarDispatchHistory,
  CalendarDispatchHistoryAction,
  CalendarDispatchHistoryChange,
  CalendarDispatchHistoryEntry,
} from '@enterprise-platform/contracts-calendar';
import { formatLocalDateTime } from './calendar-input.js';

/** Lý do điều chỉnh: 3 đến 500 ký tự. */
export const MIN_REASON = 3;
export const MAX_REASON = 500;

const vehicleText = (dispatch: CalendarDispatch): string => [dispatch.plateNo, dispatch.vehicleName ? `(${dispatch.vehicleName})` : ''].filter(Boolean).join(' ');
const projectsText = (dispatch: CalendarDispatch): string => dispatch.projects.map((project) => project.code || project.name).filter(Boolean).join(', ');

/** Giá trị đọc được của từng trường theo dõi (tên xe, tài xế, giờ theo giờ Việt Nam), rỗng là null. */
function readable(dispatch: CalendarDispatch): Record<string, [label: string, value: string | null]> {
  const clean = (value: string | null | undefined): string | null => (value && value.trim() ? value.trim() : null);
  return {
    vehicle: ['Xe', clean(vehicleText(dispatch))],
    driver: ['Tài xế', clean(dispatch.driverName)],
    startAt: ['Giờ đi', formatLocalDateTime(new Date(dispatch.startAt))],
    endAt: ['Giờ về', formatLocalDateTime(new Date(dispatch.endAt))],
    destination: ['Nơi đến', clean(dispatch.destination)],
    purpose: ['Mục đích', clean(dispatch.purpose)],
    passengers: ['Số người đi', dispatch.passengers === null ? null : String(dispatch.passengers)],
    requester: ['Người dùng xe', clean(dispatch.requesterName)],
    projects: ['Dự án', clean(projectsText(dispatch))],
    note: ['Ghi chú', clean(dispatch.note)],
  };
}

/** Những trường đã đổi giữa hai bản của một chuyến, cũ sang mới (so theo mã xe, tài xế, giờ, dự án chứ không theo chuỗi hiển thị). */
export function dispatchHistoryChanges(before: CalendarDispatch, after: CalendarDispatch): CalendarDispatchHistoryChange[] {
  const was = readable(before);
  const now = readable(after);
  const changed = (field: string): boolean => {
    switch (field) {
      case 'vehicle':
        return before.vehicleId !== after.vehicleId;
      case 'driver':
        return (before.driverId ?? '') !== (after.driverId ?? '');
      case 'startAt':
        return before.startAt !== after.startAt;
      case 'endAt':
        return before.endAt !== after.endAt;
      case 'requester':
        return (before.requesterUserId ?? '') !== (after.requesterUserId ?? '');
      case 'projects':
        return before.projects.map((project) => project.id).sort().join(',') !== after.projects.map((project) => project.id).sort().join(',');
      default:
        return (was[field]?.[1] ?? '') !== (now[field]?.[1] ?? '');
    }
  };
  return Object.keys(was)
    .filter(changed)
    .map((field) => ({ field, label: (was[field] as [string, string | null])[0], from: (was[field] as [string, string | null])[1], to: (now[field] as [string, string | null])[1] }));
}

export interface HistoryRow {
  readonly id: string;
  readonly action: CalendarDispatchHistoryAction;
  readonly created_at: Date;
  readonly actor_name: string | null;
  readonly reason: string | null;
  readonly request_id: string | null;
  readonly changes: unknown;
}

function changesOf(value: unknown): CalendarDispatchHistoryChange[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).flatMap((item) => {
    const entry = item as Partial<CalendarDispatchHistoryChange> | null;
    return entry && typeof entry.field === 'string' ? [{ field: entry.field, label: String(entry.label ?? entry.field), from: entry.from ?? null, to: entry.to ?? null }] : [];
  });
}

/** Dòng lịch sử cho người xem: mức đầy đủ (người làm, lý do) hoặc cơ bản của tài xế (đổi gì, lúc nào). */
export function toHistoryEntry(row: HistoryRow, level: CalendarDispatchHistory['level']): CalendarDispatchHistoryEntry {
  return {
    id: row.id,
    action: row.action,
    createdAt: row.created_at.toISOString(),
    actorName: level === 'full' ? row.actor_name : null,
    reason: level === 'full' ? row.reason : null,
    requestId: level === 'full' ? row.request_id : null,
    changes: changesOf(row.changes),
  };
}
