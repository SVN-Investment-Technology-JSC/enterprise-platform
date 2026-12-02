/**
 * Cây đơn vị (sơ đồ tổ chức) và người để chọn người (hàm thuần), dùng chung cho Lịch biểu và Chat. Tích một đơn vị là chọn mọi người trong đơn vị đó và các đơn
 * vị con; trạng thái đơn vị suy ra từ những người đang chọn.
 */

/** Dữ liệu đầu vào: đơn vị (có cha và thứ tự) và người (kèm đơn vị trực thuộc, nếu có). */
export interface OrgPeopleTreeInput {
  readonly units: readonly { readonly id: string; readonly name: string; readonly parentId: string | null; readonly sortOrder: number }[];
  readonly people: readonly {
    readonly userId: string;
    readonly name: string;
    readonly positionName: string | null;
    readonly unitId: string | null;
  }[];
}

export interface TreeUnit {
  readonly id: string;
  readonly name: string;
  readonly children: readonly TreeUnit[];
  /** Người thuộc trực tiếp đơn vị này. */
  readonly people: readonly TreePerson[];
  /** Số người trong đơn vị và mọi đơn vị con. */
  readonly total: number;
}

export interface TreePerson {
  readonly userId: string;
  readonly name: string;
  readonly positionName: string | null;
}

export interface PeopleIndex {
  readonly roots: readonly TreeUnit[];
  /** Người chưa gán đơn vị (hoặc đơn vị không còn trong cây). */
  readonly unassigned: readonly TreePerson[];
  readonly byId: ReadonlyMap<string, TreePerson>;
  readonly unitById: ReadonlyMap<string, TreeUnit>;
}

const byName = (a: { readonly name: string }, b: { readonly name: string }) => a.name.localeCompare(b.name, 'vi');

export function buildPeopleIndex(tree: OrgPeopleTreeInput): PeopleIndex {
  const byId = new Map<string, TreePerson>();
  const direct = new Map<string, TreePerson[]>();
  const unitIds = new Set(tree.units.map((unit) => unit.id));
  const unassigned: TreePerson[] = [];
  for (const person of tree.people) {
    const entry: TreePerson = { userId: person.userId, name: person.name, positionName: person.positionName };
    byId.set(entry.userId, entry);
    if (person.unitId && unitIds.has(person.unitId)) {
      const list = direct.get(person.unitId) ?? [];
      list.push(entry);
      direct.set(person.unitId, list);
    } else unassigned.push(entry);
  }
  const childrenOf = new Map<string | null, typeof tree.units[number][]>();
  for (const unit of tree.units) {
    const parent = unit.parentId && unitIds.has(unit.parentId) && unit.parentId !== unit.id ? unit.parentId : null;
    const list = childrenOf.get(parent) ?? [];
    list.push(unit);
    childrenOf.set(parent, list);
  }
  const unitById = new Map<string, TreeUnit>();
  const seen = new Set<string>();
  const build = (unit: typeof tree.units[number]): TreeUnit => {
    seen.add(unit.id);
    const children = (childrenOf.get(unit.id) ?? [])
      .filter((child) => !seen.has(child.id))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'vi'))
      .map(build);
    const people = [...(direct.get(unit.id) ?? [])].sort(byName);
    const node: TreeUnit = {
      id: unit.id,
      name: unit.name,
      children,
      people,
      total: people.length + children.reduce((sum, child) => sum + child.total, 0),
    };
    unitById.set(unit.id, node);
    return node;
  };
  const roots = (childrenOf.get(null) ?? []).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'vi')).map(build);
  return { roots, unassigned: unassigned.sort(byName), byId, unitById };
}

const NONE: ReadonlySet<string> = new Set();

/** Mọi người trong đơn vị và các đơn vị con (không trùng), bỏ những người trong `locked` (đã giữ vai trò khác). */
export function unitUserIds(unit: TreeUnit, locked: ReadonlySet<string> = NONE): string[] {
  const ids: string[] = unit.people.map((person) => person.userId).filter((id) => !locked.has(id));
  for (const child of unit.children) ids.push(...unitUserIds(child, locked));
  return [...new Set(ids)];
}

export type UnitCheckState = 'none' | 'some' | 'all';

export function unitCheckState(unit: TreeUnit, selected: ReadonlySet<string>, locked: ReadonlySet<string> = NONE): UnitCheckState {
  const ids = unitUserIds(unit, locked);
  if (ids.length === 0) return 'none';
  const count = ids.filter((id) => selected.has(id)).length;
  return count === 0 ? 'none' : count === ids.length ? 'all' : 'some';
}

/** Tích đơn vị: chưa chọn đủ thì chọn hết mọi người trong đơn vị; đã chọn đủ thì bỏ hết. */
export function toggleUnit(unit: TreeUnit, selected: readonly string[], locked: ReadonlySet<string> = NONE): string[] {
  const ids = unitUserIds(unit, locked);
  const set = new Set(selected);
  if (unitCheckState(unit, set, locked) === 'all') return selected.filter((id) => !ids.includes(id));
  return [...selected, ...ids.filter((id) => !set.has(id))];
}

export function togglePerson(userId: string, selected: readonly string[]): string[] {
  return selected.includes(userId) ? selected.filter((id) => id !== userId) : [...selected, userId];
}

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

export function matchesPerson(person: TreePerson, needle: string): boolean {
  return fold(`${person.name} ${person.positionName ?? ''}`).includes(needle);
}

/**
 * Lọc cây theo chữ tìm (không dấu, không phân biệt hoa thường): giữ người khớp và các đơn vị tổ tiên của họ; đơn vị có tên
 * khớp thì giữ nguyên toàn bộ người bên trong. `total` được tính lại theo phần giữ.
 */
export function filterUnits(units: readonly TreeUnit[], term: string): TreeUnit[] {
  const needle = fold(term.trim());
  if (!needle) return [...units];
  const visit = (unit: TreeUnit): TreeUnit | null => {
    if (fold(unit.name).includes(needle)) return unit;
    const children = unit.children.map(visit).filter((child): child is TreeUnit => child !== null);
    const people = unit.people.filter((person) => matchesPerson(person, needle));
    if (children.length === 0 && people.length === 0) return null;
    return { ...unit, children, people, total: people.length + children.reduce((sum, child) => sum + child.total, 0) };
  };
  return units.map(visit).filter((unit): unit is TreeUnit => unit !== null);
}

export function filterPeople(people: readonly TreePerson[], term: string): TreePerson[] {
  const needle = fold(term.trim());
  return needle ? people.filter((person) => matchesPerson(person, needle)) : [...people];
}

/** Id các đơn vị có người đang chọn hoặc khớp tìm kiếm, để mở sẵn nhánh. */
export function expandedForSelection(index: PeopleIndex, selected: ReadonlySet<string>): Set<string> {
  const open = new Set<string>();
  const visit = (unit: TreeUnit): boolean => {
    let has = unit.people.some((person) => selected.has(person.userId));
    for (const child of unit.children) if (visit(child)) has = true;
    if (has) open.add(unit.id);
    return has;
  };
  index.roots.forEach(visit);
  return open;
}

export function allUnitIds(units: readonly TreeUnit[]): string[] {
  return units.flatMap((unit) => [unit.id, ...allUnitIds(unit.children)]);
}

/**
 * Chỉ giữ những người có id trong `ids` và các đơn vị tổ tiên của họ (dùng để xem thành viên một nhóm theo phòng ban).
 * `total` tính lại theo phần giữ; đơn vị không còn ai bị bỏ.
 */
export function pruneUnitsToIds(units: readonly TreeUnit[], ids: ReadonlySet<string>): TreeUnit[] {
  const visit = (unit: TreeUnit): TreeUnit | null => {
    const children = unit.children.map(visit).filter((child): child is TreeUnit => child !== null);
    const people = unit.people.filter((person) => ids.has(person.userId));
    if (children.length === 0 && people.length === 0) return null;
    return { ...unit, children, people, total: people.length + children.reduce((sum, child) => sum + child.total, 0) };
  };
  return units.map(visit).filter((unit): unit is TreeUnit => unit !== null);
}
