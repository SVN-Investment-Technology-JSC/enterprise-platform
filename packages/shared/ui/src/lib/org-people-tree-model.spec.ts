import {
  allUnitIds,
  buildPeopleIndex,
  expandedForSelection,
  filterPeople,
  filterUnits,
  toggleUnit,
  togglePerson,
  unitCheckState,
  unitUserIds,
  type OrgPeopleTreeInput,
  pruneUnitsToIds,
} from './org-people-tree-model';

const PEOPLE_TREE: OrgPeopleTreeInput = {
  units: [
    { id: 'unit-root', name: 'Công ty', parentId: null, sortOrder: 1 },
    { id: 'unit-a', name: 'Phòng A', parentId: 'unit-root', sortOrder: 1 },
    { id: 'unit-a1', name: 'Tổ A1', parentId: 'unit-a', sortOrder: 1 },
    { id: 'unit-b', name: 'Phòng B', parentId: 'unit-root', sortOrder: 2 },
  ],
  people: [
    { userId: 'u-me', name: 'Hồ Thọ', positionName: 'Trưởng phòng', unitId: 'unit-a' },
    { userId: 'u-an', name: 'Nguyễn Văn An', positionName: 'Nhân viên', unitId: 'unit-a1' },
    { userId: 'u-binh', name: 'Trần Thị Bình', positionName: 'Kế toán', unitId: 'unit-b' },
    { userId: 'u-cuong', name: 'Lê Cường', positionName: null, unitId: null },
  ],
};

const index = buildPeopleIndex(PEOPLE_TREE);
const unit = (id: string) => index.unitById.get(id) as NonNullable<ReturnType<typeof index.unitById.get>>;

describe('cây đơn vị và người', () => {
  it('dựng cây, đếm người gồm đơn vị con, gom người chưa có đơn vị', () => {
    expect(index.roots.map((root) => root.name)).toEqual(['Công ty']);
    expect(unit('unit-root').total).toBe(3);
    expect(unit('unit-a').total).toBe(2);
    expect(unit('unit-a1').total).toBe(1);
    expect(index.unassigned.map((person) => person.name)).toEqual(['Lê Cường']);
  });

  it('không treo khi dữ liệu có vòng lặp hoặc cha không tồn tại', () => {
    const odd = buildPeopleIndex({
      units: [
        { id: 'x', name: 'X', parentId: 'y', sortOrder: 1 },
        { id: 'y', name: 'Y', parentId: 'x', sortOrder: 1 },
        { id: 'z', name: 'Z', parentId: 'không-có', sortOrder: 1 },
      ],
      people: [{ userId: 'p', name: 'P', positionName: null, unitId: 'z' }],
    });
    expect(odd.roots.map((root) => root.id)).toEqual(['z']);
    expect(odd.unitById.get('z')?.total).toBe(1);
  });

  it('chọn đơn vị là chọn mọi người trong đơn vị và đơn vị con', () => {
    expect(unitUserIds(unit('unit-a')).sort()).toEqual(['u-an', 'u-me']);
    const picked = toggleUnit(unit('unit-root'), []);
    expect(picked.sort()).toEqual(['u-an', 'u-binh', 'u-me']);
  });

  it('trạng thái đơn vị: không, một phần, đủ; tích lại khi đủ thì bỏ hết', () => {
    expect(unitCheckState(unit('unit-a'), new Set())).toBe('none');
    expect(unitCheckState(unit('unit-a'), new Set(['u-me']))).toBe('some');
    expect(unitCheckState(unit('unit-a'), new Set(['u-me', 'u-an']))).toBe('all');
    expect(toggleUnit(unit('unit-a'), ['u-me', 'u-an', 'u-binh'])).toEqual(['u-binh']);
  });

  it('tích đơn vị khi đã chọn một phần thì chọn nốt phần còn lại, không trùng', () => {
    const next = toggleUnit(unit('unit-a'), ['u-me']);
    expect(next.sort()).toEqual(['u-an', 'u-me']);
  });

  it('người đã giữ vai trò khác (locked) không được tính khi tích đơn vị', () => {
    const locked = new Set(['u-me']);
    expect(unitUserIds(unit('unit-a'), locked)).toEqual(['u-an']);
    expect(unitCheckState(unit('unit-a'), new Set(['u-an']), locked)).toBe('all');
    expect(toggleUnit(unit('unit-a'), [], locked)).toEqual(['u-an']);
    expect(toggleUnit(unit('unit-a'), ['u-an'], locked)).toEqual([]);
  });

  it('chọn từng người', () => {
    expect(togglePerson('u-me', [])).toEqual(['u-me']);
    expect(togglePerson('u-me', ['u-me', 'u-an'])).toEqual(['u-an']);
  });

  it('tìm kiếm không dấu, giữ đơn vị tổ tiên của người khớp', () => {
    const found = filterUnits(index.roots, 'nguyen van');
    expect(allUnitIds(found).sort()).toEqual(['unit-a', 'unit-a1', 'unit-root']);
    expect(found[0].total).toBe(1);
    expect(filterUnits(index.roots, 'ke toan')[0].children.map((child) => child.id)).toEqual(['unit-b']);
  });

  it('tên đơn vị khớp thì giữ nguyên mọi người bên trong', () => {
    const found = filterUnits(index.roots, 'phong a');
    expect(found[0].children.find((child) => child.id === 'unit-a')?.total).toBe(2);
  });

  it('lọc người chưa có đơn vị và mở sẵn nhánh có người đã chọn', () => {
    expect(filterPeople(index.unassigned, 'cuong')).toHaveLength(1);
    expect(filterPeople(index.unassigned, 'zzz')).toHaveLength(0);
    expect([...expandedForSelection(index, new Set(['u-an']))].sort()).toEqual(['unit-a', 'unit-a1', 'unit-root']);
  });

  it('pruneUnitsToIds: chỉ giữ người trong tập và các đơn vị tổ tiên, tính lại tổng', () => {
    const kept = pruneUnitsToIds(index.roots, new Set(['u-an', 'u-binh']));
    expect(kept.map((unit) => unit.id)).toEqual(['unit-root']);
    const root = kept[0];
    expect(root.total).toBe(2);
    expect(root.children.map((child) => child.id)).toEqual(['unit-a', 'unit-b']);
    expect(root.children[0].people).toHaveLength(0);
    expect(root.children[0].children[0].people.map((person) => person.userId)).toEqual(['u-an']);
    expect(pruneUnitsToIds(index.roots, new Set(['u-cuong']))).toEqual([]);
  });
});
