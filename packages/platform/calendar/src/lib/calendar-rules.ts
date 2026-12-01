import type { CalendarRoomConflict } from '@enterprise-platform/contracts-calendar';
import { allOccurrences, expandRecurrence, type RecurrenceSource } from './calendar-recurrence.js';

/**
 * Luật che mặt và xung đột phòng họp: hàm thuần, không đọc DB.
 */

export interface EventAudience {
  readonly createdBy: string;
  readonly isPrivate: boolean;
  readonly isAnonymous: boolean;
  /** Mọi người trong danh sách tham gia (gồm cả người tạo nếu có trong danh sách). */
  readonly participantIds: ReadonlySet<string>;
}

export type ItemVisibility = 'FULL' | 'MASKED';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function isParticipant(event: EventAudience, userId: string): boolean {
  if (same(event.createdBy, userId)) return true;
  for (const id of event.participantIds) if (same(id, userId)) return true;
  return false;
}

/**
 * Người xem thấy đầy đủ hay chỉ thấy khung giờ "Bận".
 * - Riêng tư: chỉ người tạo thấy đủ; không ai khác, kể cả quản lý hay người được xem lịch của người tạo.
 * - Ẩn danh: người tạo, người tham gia và người có `core.calendar.event.manage` thấy đủ; người khác chỉ thấy "Bận".
 */
export function itemVisibility(event: EventAudience, viewerUserId: string, canManage: boolean): ItemVisibility {
  if (event.isPrivate) return same(event.createdBy, viewerUserId) ? 'FULL' : 'MASKED';
  if (event.isAnonymous) return isParticipant(event, viewerUserId) || canManage ? 'FULL' : 'MASKED';
  return 'FULL';
}

/**
 * Người xem có mở được chi tiết một lịch không.
 * - Riêng tư: chỉ người tạo.
 * - Người tạo, người tham gia: luôn mở được.
 * - Ẩn danh: chỉ quản trị lịch (ngoài những người trên).
 * - Còn lại: quản trị lịch, hoặc có người tham gia nằm trong phạm vi xem lịch của người xem.
 */
export function canOpenEvent(
  event: EventAudience,
  viewerUserId: string,
  access: { readonly canManage: boolean; readonly canViewAll: boolean; readonly scopeUserIds: ReadonlySet<string> },
): boolean {
  if (event.isPrivate) return same(event.createdBy, viewerUserId);
  if (isParticipant(event, viewerUserId)) return true;
  if (event.isAnonymous) return access.canManage;
  if (access.canManage || access.canViewAll) return true;
  if (access.scopeUserIds.has(event.createdBy)) return true;
  for (const id of event.participantIds) if (access.scopeUserIds.has(id)) return true;
  return false;
}

export interface RoomBookingSource extends RecurrenceSource {
  readonly id: string;
  readonly title: string;
}

const MAX_CONFLICTS = 20;

/**
 * Các lần đặt phòng trùng giờ giữa lịch mới (`candidate`, gồm mọi lần lặp trong 2 năm) và các lịch đã đặt cùng
 * phòng (`existing`). Hai khoảng trùng khi chồng lên nhau thật sự (chạm đầu mút không tính). Lịch có
 * `id = excludeEventId` (chính lịch đang sửa) bị bỏ qua.
 */
export function findRoomConflicts(
  candidate: RecurrenceSource,
  existing: readonly RoomBookingSource[],
  excludeEventId?: string,
): CalendarRoomConflict['conflicts'] {
  const wanted = allOccurrences(candidate).filter(
    (occurrence) => !(candidate.exdates ?? []).some((ex) => new Date(ex).getTime() === occurrence.start.getTime()),
  );
  if (wanted.length === 0) return [];
  const conflicts: { eventId: string; title: string; startAt: string; endAt: string }[] = [];
  const windowStart = wanted[0].start;
  const windowEnd = wanted[wanted.length - 1].end;
  for (const booking of existing) {
    if (excludeEventId && same(booking.id, excludeEventId)) continue;
    const taken = expandRecurrence(booking, windowStart, windowEnd);
    for (const occupied of taken) {
      const clash = wanted.some(
        (occurrence) =>
          occurrence.start.getTime() < occupied.end.getTime() && occupied.start.getTime() < occurrence.end.getTime(),
      );
      if (clash) {
        conflicts.push({
          eventId: booking.id,
          title: booking.title,
          startAt: occupied.start.toISOString(),
          endAt: occupied.end.toISOString(),
        });
        if (conflicts.length >= MAX_CONFLICTS) return conflicts;
      }
    }
  }
  return conflicts.sort((a, b) => a.startAt.localeCompare(b.startAt));
}
