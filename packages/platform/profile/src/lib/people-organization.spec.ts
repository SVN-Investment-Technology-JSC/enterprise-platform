import { placePeople, type OrgAssignmentRow, type OrgNodeRow } from './people-organization.js';

const nodes: OrgNodeRow[] = [
  { id: 'u-root', parentId: null, category: 'unit', name: 'Công ty' },
  { id: 'u-ketoan', parentId: 'u-root', category: 'unit', name: 'Phòng Kế toán' },
  { id: 'p-ktt', parentId: 'u-ketoan', category: 'position', name: 'Kế toán trưởng' },
  { id: 'p-gd', parentId: 'u-root', category: 'position', name: 'Giám đốc' },
  { id: 'p-mo-coi', parentId: 'khong-co', category: 'position', name: 'Vị trí mồ côi' },
];

describe('placePeople', () => {
  it('đơn vị gần nhất đi lên từ vị trí, chức danh là tên vị trí', () => {
    const assignments: OrgAssignmentRow[] = [
      { userId: 'a', nodeId: 'p-ktt', isPrimary: true },
      { userId: 'b', nodeId: 'p-gd', isPrimary: true },
    ];
    expect(placePeople(['a', 'b'], nodes, assignments)).toEqual([
      { userId: 'a', unitId: 'u-ketoan', positionName: 'Kế toán trưởng' },
      { userId: 'b', unitId: 'u-root', positionName: 'Giám đốc' },
    ]);
  });

  it('phân công chính đứng trước; người được gán thẳng vào đơn vị không có chức danh', () => {
    const assignments: OrgAssignmentRow[] = [
      { userId: 'a', nodeId: 'p-gd', isPrimary: false },
      { userId: 'a', nodeId: 'p-ktt', isPrimary: true },
      { userId: 'c', nodeId: 'u-ketoan', isPrimary: true },
    ];
    const result = placePeople(['a', 'c'], nodes, assignments);
    expect(result[0]).toEqual({ userId: 'a', unitId: 'u-ketoan', positionName: 'Kế toán trưởng' });
    expect(result[1]).toEqual({ userId: 'c', unitId: 'u-ketoan', positionName: null });
  });

  it('người chưa được phân công hoặc node mồ côi thì không có đơn vị; không treo khi dữ liệu có vòng', () => {
    const loop: OrgNodeRow[] = [
      { id: 'x', parentId: 'y', category: 'position', name: 'X' },
      { id: 'y', parentId: 'x', category: 'position', name: 'Y' },
    ];
    expect(placePeople(['z'], nodes, [])).toEqual([{ userId: 'z', unitId: null, positionName: null }]);
    expect(placePeople(['m'], nodes, [{ userId: 'm', nodeId: 'p-mo-coi', isPrimary: true }])).toEqual([
      { userId: 'm', unitId: null, positionName: 'Vị trí mồ côi' },
    ]);
    expect(placePeople(['l'], loop, [{ userId: 'l', nodeId: 'x', isPrimary: true }])).toEqual([{ userId: 'l', unitId: null, positionName: 'X' }]);
  });
});
