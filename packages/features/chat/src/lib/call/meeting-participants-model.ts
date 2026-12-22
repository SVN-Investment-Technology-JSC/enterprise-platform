import { unitUserIds, type PeopleIndex, type TreePerson, type TreeUnit } from '@enterprise-platform/shared-ui';

/**
 * Chọn người tham gia họp HÀNG LOẠT (hàm thuần): theo phòng ban (kèm phòng ban con), theo chức danh, chọn tất cả kết quả lọc; và gom người đã chọn
 * thành chip nhóm gọn cho form ("Phòng Kỹ thuật · 12 người"). Danh sách gửi máy chủ luôn là từng người (`participantUserIds`).
 */

/** Một chức danh và mọi người (đang hoạt động, có trong danh bạ) giữ chức danh đó, ở mọi phòng ban. */
export interface PositionGroup {
  readonly name: string;
  readonly ids: readonly string[];
}

const byName = (a: { readonly name: string }, b: { readonly name: string }) => a.name.localeCompare(b.name, 'vi');

export function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

/** Chức danh có người giữ, theo tên; người trong mỗi chức danh theo tên. */
export function positionGroups(index: PeopleIndex): PositionGroup[] {
  const groups = new Map<string, TreePerson[]>();
  for (const person of index.byId.values()) {
    const name = person.positionName?.trim();
    if (!name) continue;
    const list = groups.get(name) ?? [];
    list.push(person);
    groups.set(name, list);
  }
  return [...groups.entries()].map(([name, people]) => ({ name, ids: [...people].sort(byName).map((person) => person.userId) })).sort(byName);
}

/** Người (theo tên) khớp chữ tìm không dấu ở tên hoặc chức danh. */
export function filterPeopleList(people: readonly TreePerson[], term: string): TreePerson[] {
  const needle = fold(term.trim());
  const list = needle ? people.filter((person) => fold(`${person.name} ${person.positionName ?? ''}`).includes(needle)) : [...people];
  return list.sort(byName);
}

export function filterPositions(groups: readonly PositionGroup[], term: string): PositionGroup[] {
  const needle = fold(term.trim());
  return needle ? groups.filter((group) => fold(group.name).includes(needle)) : [...groups];
}

/** Thêm cả nhóm vào lựa chọn (bỏ trùng, giữ thứ tự). */
export function addAll(selected: readonly string[], ids: readonly string[]): string[] {
  const set = new Set(selected);
  return [...selected, ...ids.filter((id) => !set.has(id))];
}

export function removeAll(selected: readonly string[], ids: readonly string[]): string[] {
  const drop = new Set(ids);
  return selected.filter((id) => !drop.has(id));
}

export type GroupCheck = 'none' | 'some' | 'all';

export function groupCheck(ids: readonly string[], selected: ReadonlySet<string>): GroupCheck {
  if (ids.length === 0) return 'none';
  const count = ids.filter((id) => selected.has(id)).length;
  return count === 0 ? 'none' : count === ids.length ? 'all' : 'some';
}

/** Tích nhóm: chưa đủ thì chọn hết, đã đủ thì bỏ hết. */
export function toggleGroup(selected: readonly string[], ids: readonly string[]): string[] {
  return groupCheck(ids, new Set(selected)) === 'all' ? removeAll(selected, ids) : addAll(selected, ids);
}

/**
 * Người thực sự được mời: bỏ trùng (không phân biệt hoa thường), bỏ chính mình, chỉ người đang hoạt động (`active`, danh bạ chỉ có người đang hoạt
 * động; vắng thì không lọc). Máy chủ cũng kiểm lại.
 */
export function inviteeIds(selected: readonly string[], me: string, active?: ReadonlySet<string>): string[] {
  const mine = me.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of selected) {
    const id = raw.toLowerCase();
    if (id === mine || seen.has(id) || (active && !active.has(id))) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Một chip trên form: cả phòng ban, cả chức danh, một phần phòng ban (≥ 2 người), hoặc một người. */
export interface SelectionChip {
  readonly key: string;
  readonly kind: 'unit' | 'position' | 'unit-part' | 'person';
  readonly label: string;
  readonly ids: readonly string[];
}

/**
 * Gom người đã chọn thành chip gọn: (1) phòng ban được chọn ĐỦ (kể cả phòng con, lấy nhánh lớn nhất), (2) chức danh được chọn đủ, (3) phần còn lại
 * theo phòng ban trực tiếp nếu từ 2 người, (4) còn lại từng người. Mỗi người nằm đúng một chip. Không có sơ đồ tổ chức thì từng người.
 */
export function groupSelection(index: PeopleIndex | null, selected: readonly string[], nameOf: (id: string) => string): SelectionChip[] {
  const remaining = new Set(selected);
  const chips: SelectionChip[] = [];
  if (index) {
    const visit = (unit: TreeUnit) => {
      const ids = unitUserIds(unit);
      if (ids.length >= 2 && ids.every((id) => remaining.has(id))) {
        chips.push({ key: `unit:${unit.id}`, kind: 'unit', label: unit.name, ids });
        ids.forEach((id) => remaining.delete(id));
        return;
      }
      unit.children.forEach(visit);
    };
    index.roots.forEach(visit);
    for (const group of positionGroups(index)) {
      if (group.ids.length >= 2 && group.ids.every((id) => remaining.has(id))) {
        chips.push({ key: `position:${group.name}`, kind: 'position', label: group.name, ids: group.ids });
        group.ids.forEach((id) => remaining.delete(id));
      }
    }
    // Phần còn lại theo phòng ban trực tiếp.
    const unitOf = new Map<string, TreeUnit>();
    for (const unit of index.unitById.values()) for (const person of unit.people) unitOf.set(person.userId, unit);
    const partial = new Map<string, string[]>();
    for (const id of selected) {
      if (!remaining.has(id)) continue;
      const unit = unitOf.get(id);
      if (!unit) continue;
      const list = partial.get(unit.id) ?? [];
      list.push(id);
      partial.set(unit.id, list);
    }
    for (const [unitId, ids] of partial) {
      if (ids.length < 2) continue;
      const unit = index.unitById.get(unitId) as TreeUnit;
      chips.push({ key: `part:${unitId}`, kind: 'unit-part', label: unit.name, ids: [...ids].sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'vi')) });
      ids.forEach((id) => remaining.delete(id));
    }
  }
  for (const id of selected) if (remaining.has(id)) chips.push({ key: `person:${id}`, kind: 'person', label: nameOf(id), ids: [id] });
  return chips;
}
