import { CALENDAR_SOURCES, type CalendarPerson, type CalendarSource } from '@enterprise-platform/contracts-calendar';

/** Logic thuần cho các bộ lọc của toolbar (người, nguồn, loại lịch, phòng). */

/** Quy ước: danh sách rỗng nghĩa là "tất cả" cho loại lịch và phòng; chọn đủ mọi mục cũng quy về rỗng. */
export function toggleAmong(all: readonly string[], selected: readonly string[], id: string): string[] {
  const effective = selected.length === 0 ? [...all] : [...selected];
  const next = effective.includes(id) ? effective.filter((entry) => entry !== id) : [...effective, id];
  return next.length === all.length ? [] : next;
}

export function isChecked(selected: readonly string[], id: string): boolean {
  return selected.length === 0 || selected.includes(id);
}

export function toggleSource(visible: readonly CalendarSource[], source: CalendarSource, available: readonly CalendarSource[] = CALENDAR_SOURCES): CalendarSource[] {
  const next = visible.includes(source) ? visible.filter((entry) => entry !== source) : [...visible, source];
  // Luôn giữ ít nhất một nguồn: bỏ hết thì lịch trống, người dùng dễ tưởng lỗi.
  return next.length === 0 ? [...available] : next;
}

/**
 * Người đang xem: chưa chọn ai thì xem mọi người trong phạm vi được xem (nhân viên thường chỉ có mình, quản lý có thêm cấp dưới);
 * đã chọn thì giữ những id còn trong phạm vi, không còn ai thì chỉ mình.
 */
export function effectiveUserIds(selected: readonly string[], people: readonly CalendarPerson[], selfId: string): string[] {
  if (selected.length === 0) return people.length > 0 ? people.map((person) => person.userId) : [selfId];
  const allowed = new Set(people.map((person) => person.userId));
  const kept = selected.filter((id) => allowed.has(id));
  return kept.length > 0 ? kept : [selfId];
}

export function peopleFilterLabel(selected: readonly string[], people: readonly CalendarPerson[], selfId: string): string {
  if (selected.length === 1 && selected[0] === selfId) return 'Lịch của tôi';
  if (people.length > 1 && selected.length >= people.length) return 'Tất cả lịch';
  if (selected.length === 1) return people.find((person) => person.userId === selected[0])?.name ?? '1 người';
  return `${selected.length} người`;
}

export interface PeopleGroup {
  readonly id: 'SELF' | 'SUBORDINATE' | 'OTHER';
  readonly label: string;
  readonly people: readonly CalendarPerson[];
}

const GROUP_LABEL: Readonly<Record<PeopleGroup['id'], string>> = { SELF: 'Tôi', SUBORDINATE: 'Cấp dưới', OTHER: 'Người khác' };

/** Nhóm người theo quan hệ (Tôi, Cấp dưới, Người khác), bỏ nhóm rỗng, mỗi nhóm xếp theo tên. */
export function groupPeople(people: readonly CalendarPerson[]): PeopleGroup[] {
  return (['SELF', 'SUBORDINATE', 'OTHER'] as const)
    .map((id) => ({
      id,
      label: GROUP_LABEL[id],
      people: people.filter((person) => person.relation === id).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
    }))
    .filter((group) => group.people.length > 0);
}

export function toggleMany(selected: readonly string[], ids: readonly string[]): string[] {
  const allIn = ids.every((id) => selected.includes(id));
  return allIn ? selected.filter((id) => !ids.includes(id)) : [...selected, ...ids.filter((id) => !selected.includes(id))];
}
