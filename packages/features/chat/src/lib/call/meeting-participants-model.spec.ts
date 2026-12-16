import { buildPeopleIndex } from '@enterprise-platform/shared-ui';
import { addAll, filterPeopleList, groupSelection, inviteeIds, positionGroups, removeAll, toggleGroup } from './meeting-participants-model';

// Hành chính (Bình, Chi) có phòng con Văn thư (Dung); Kỹ thuật (Em, Giang); Hà chưa có đơn vị.
const index = buildPeopleIndex({
  units: [
    { id: 'hc', name: 'Hành chính', parentId: null, sortOrder: 0 },
    { id: 'vt', name: 'Văn thư', parentId: 'hc', sortOrder: 0 },
    { id: 'kt', name: 'Kỹ thuật', parentId: null, sortOrder: 1 },
  ],
  people: [
    { userId: 'binh', name: 'Bình', positionName: 'Trưởng phòng', unitId: 'hc' },
    { userId: 'chi', name: 'Chi', positionName: 'Chuyên viên', unitId: 'hc' },
    { userId: 'dung', name: 'Dung', positionName: 'Chuyên viên', unitId: 'vt' },
    { userId: 'em', name: 'Em', positionName: 'Kỹ sư', unitId: 'kt' },
    { userId: 'giang', name: 'Giang', positionName: 'Kỹ sư', unitId: 'kt' },
    { userId: 'ha', name: 'Hà', positionName: null, unitId: null },
  ],
});
const nameOf = (id: string) => index.byId.get(id)?.name ?? id;
const shape = (ids: string[]) => groupSelection(index, ids, nameOf).map((chip) => [chip.kind, chip.label, chip.ids.length]);

describe('chọn người tham gia hàng loạt', () => {
  it('chức danh gom mọi người giữ chức danh ở mọi phòng', () => {
    expect(positionGroups(index)).toEqual([
      { name: 'Chuyên viên', ids: ['chi', 'dung'] },
      { name: 'Kỹ sư', ids: ['em', 'giang'] },
      { name: 'Trưởng phòng', ids: ['binh'] },
    ]);
  });

  it('tích/bỏ cả nhóm; chọn tất cả kết quả lọc không trùng', () => {
    let selected = toggleGroup(['chi'], ['chi', 'dung']);
    expect(selected).toEqual(['chi', 'dung']);
    selected = toggleGroup(selected, ['chi', 'dung']);
    expect(selected).toEqual([]);
    const filtered = filterPeopleList([...index.byId.values()], 'ky su').map((person) => person.userId);
    expect(filtered).toEqual(['em', 'giang']);
    expect(addAll(['em'], filtered)).toEqual(['em', 'giang']);
    expect(removeAll(['em', 'giang', 'ha'], filtered)).toEqual(['ha']);
  });

  it('người được mời: bỏ trùng (không phân biệt hoa thường), bỏ chính mình, bỏ người không còn hoạt động', () => {
    expect(inviteeIds(['A', 'a', 'me', 'b', 'nghi'], 'ME', new Set(['a', 'b', 'me']))).toEqual(['a', 'b']);
    expect(inviteeIds(['a', 'b'], 'me')).toEqual(['a', 'b']);
  });

  it('chip: phòng ban đủ (kể cả phòng con) thành một chip; chức danh đủ thành chip; phần còn lại theo phòng; lẻ thì từng người', () => {
    expect(shape(['binh', 'chi', 'dung', 'em', 'giang', 'ha'])).toEqual([
      ['unit', 'Hành chính', 3],
      ['unit', 'Kỹ thuật', 2],
      ['person', 'Hà', 1],
    ]);
    // Bỏ Dung khỏi Hành chính: không còn đủ cả phòng → "một phần phòng ban" 2 người.
    expect(shape(['binh', 'chi'])).toEqual([['unit-part', 'Hành chính', 2]]);
    // Đủ cả chức danh Chuyên viên (Chi ở Hành chính, Dung ở Văn thư) nhưng không đủ phòng nào: chip chức danh.
    expect(shape(['chi', 'dung'])).toEqual([['position', 'Chuyên viên', 2]]);
    // Không có sơ đồ tổ chức: từng người.
    expect(groupSelection(null, ['x', 'y'], (id) => id.toUpperCase()).map((chip) => chip.label)).toEqual(['X', 'Y']);
  });
});
