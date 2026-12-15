import {
  buildScopePeople,
  descendantNodeIds,
  headedUnitIds,
  headedUnitMemberIds,
  managedUserIds,
  placements,
  subordinateUserIds,
  type OrgAssignment,
  type OrgNode,
  type OrgSnapshot,
} from './calendar-scope.js';

/*
 * Công ty
 *  ├─ Khối Kinh doanh (unit, head = TP Kinh doanh)
 *  │    ├─ TP Kinh doanh (position)        reports to GĐ
 *  │    ├─ NV Kinh doanh (position)        reports to TP Kinh doanh
 *  │    └─ Phòng Bán lẻ (unit, chưa chọn head)
 *  │         └─ NV Bán lẻ (position)       reports to TP Kinh doanh
 *  ├─ Khối Kỹ thuật (unit, head = TP Kỹ thuật)
 *  │    ├─ TP Kỹ thuật (position)          reports to GĐ
 *  │    └─ NV Kỹ thuật (position)          reports to TP Kỹ thuật
 *  └─ Giám đốc (position)
 */
const node = (partial: Partial<OrgNode> & Pick<OrgNode, 'id' | 'category' | 'name'>): OrgNode => ({
  parentId: null,
  reportsToPositionId: null,
  headPositionId: null,
  ...partial,
});

const nodes: OrgNode[] = [
  node({ id: 'company', category: 'unit', name: 'Công ty' }),
  node({ id: 'gd', category: 'position', name: 'Giám đốc', parentId: 'company' }),
  node({ id: 'kd', category: 'unit', name: 'Khối Kinh doanh', parentId: 'company', headPositionId: 'tp-kd' }),
  node({ id: 'tp-kd', category: 'position', name: 'Trưởng phòng Kinh doanh', parentId: 'kd', reportsToPositionId: 'gd' }),
  node({ id: 'nv-kd', category: 'position', name: 'Nhân viên Kinh doanh', parentId: 'kd', reportsToPositionId: 'tp-kd' }),
  node({ id: 'banle', category: 'unit', name: 'Phòng Bán lẻ', parentId: 'kd' }),
  node({ id: 'nv-bl', category: 'position', name: 'Nhân viên Bán lẻ', parentId: 'banle', reportsToPositionId: 'tp-kd' }),
  node({ id: 'kt', category: 'unit', name: 'Khối Kỹ thuật', parentId: 'company', headPositionId: 'tp-kt' }),
  node({ id: 'tp-kt', category: 'position', name: 'Trưởng phòng Kỹ thuật', parentId: 'kt', reportsToPositionId: 'gd' }),
  node({ id: 'nv-kt', category: 'position', name: 'Nhân viên Kỹ thuật', parentId: 'kt', reportsToPositionId: 'tp-kt' }),
];

const assign = (userId: string, nodeId: string, extra: Partial<OrgAssignment> = {}): OrgAssignment => ({
  userId,
  nodeId,
  isPrimary: true,
  reportsToPositionOverrideId: null,
  ...extra,
});

const org = (assignments: OrgAssignment[], overrideNodes: OrgNode[] = nodes): OrgSnapshot => ({ nodes: overrideNodes, assignments });

const snapshot = org([
  assign('giamdoc', 'gd'),
  assign('tp-kd-user', 'tp-kd'),
  assign('nv-kd-user', 'nv-kd'),
  assign('nv-bl-user', 'nv-bl'),
  assign('tp-kt-user', 'tp-kt'),
  assign('nv-kt-user', 'nv-kt'),
  assign('lone', 'company'),
]);

const sorted = (set: Set<string> | string[]) => [...set].sort();

describe('subordinateUserIds', () => {
  it('lấy cả cấp dưới trực tiếp lẫn gián tiếp theo chuỗi báo cáo', () => {
    expect(sorted(subordinateUserIds(snapshot, 'giamdoc'))).toEqual(
      ['nv-bl-user', 'nv-kd-user', 'nv-kt-user', 'tp-kd-user', 'tp-kt-user'],
    );
  });

  it('trưởng phòng chỉ thấy cấp dưới của mình, không thấy phòng khác', () => {
    expect(sorted(subordinateUserIds(snapshot, 'tp-kd-user'))).toEqual(['nv-bl-user', 'nv-kd-user']);
    expect(sorted(subordinateUserIds(snapshot, 'tp-kt-user'))).toEqual(['nv-kt-user']);
  });

  it('nhân viên không có cấp dưới', () => {
    expect(subordinateUserIds(snapshot, 'nv-kd-user').size).toBe(0);
  });

  it('người không được bổ nhiệm chức danh nào thì không có cấp dưới', () => {
    expect(subordinateUserIds(snapshot, 'nobody').size).toBe(0);
  });

  it('ô ghi đè của phân công thắng "báo cáo cho" của chức danh', () => {
    const overridden = org([
      assign('giamdoc', 'gd'),
      assign('tp-kd-user', 'tp-kd'),
      assign('tp-kt-user', 'tp-kt'),
      // NV kinh doanh này được ghi đè báo cáo cho TP Kỹ thuật.
      assign('nv-kd-user', 'nv-kd', { reportsToPositionOverrideId: 'tp-kt' }),
    ]);
    expect(sorted(subordinateUserIds(overridden, 'tp-kt-user'))).toEqual(['nv-kd-user']);
    expect(sorted(subordinateUserIds(overridden, 'tp-kd-user'))).toEqual([]);
    // Vẫn là cấp dưới gián tiếp của giám đốc qua TP Kỹ thuật.
    expect(subordinateUserIds(overridden, 'giamdoc').has('nv-kd-user')).toBe(true);
  });

  it('người kiêm nhiều chức danh: cấp trên của chức danh nào cũng thấy', () => {
    const multi = org([
      assign('tp-kd-user', 'tp-kd'),
      assign('tp-kt-user', 'tp-kt'),
      assign('kiem-nhiem', 'nv-kd', { isPrimary: true }),
      assign('kiem-nhiem', 'nv-kt', { isPrimary: false }),
    ]);
    expect(subordinateUserIds(multi, 'tp-kd-user').has('kiem-nhiem')).toBe(true);
    expect(subordinateUserIds(multi, 'tp-kt-user').has('kiem-nhiem')).toBe(true);
  });

  it('một chức danh có nhiều người giữ thì ai giữ cũng là cấp trên', () => {
    const shared = org([assign('a', 'tp-kd'), assign('b', 'tp-kd', { isPrimary: false }), assign('nv', 'nv-kd')]);
    expect(subordinateUserIds(shared, 'a').has('nv')).toBe(true);
    expect(subordinateUserIds(shared, 'b').has('nv')).toBe(true);
  });

  it('không treo khi dữ liệu có vòng báo cáo', () => {
    const loop = nodes.map((n) => (n.id === 'gd' ? { ...n, reportsToPositionId: 'nv-kd' } : n));
    const result = subordinateUserIds(org(snapshot.assignments as OrgAssignment[], loop), 'giamdoc');
    expect(result.has('giamdoc')).toBe(false);
    expect(result.has('nv-kd-user')).toBe(true);
  });

  it('chức danh trỏ tới node không tồn tại thì dừng chuỗi', () => {
    const broken = nodes.map((n) => (n.id === 'tp-kd' ? { ...n, reportsToPositionId: 'ghost' } : n));
    expect(sorted(subordinateUserIds(org(snapshot.assignments as OrgAssignment[], broken), 'giamdoc'))).toEqual(['tp-kt-user', 'nv-kt-user'].sort());
  });
});

describe('trưởng đơn vị', () => {
  it('người giữ chức danh quản lý chính là trưởng đơn vị', () => {
    expect(headedUnitIds(snapshot, 'tp-kd-user')).toEqual(['kd']);
    expect(headedUnitIds(snapshot, 'nv-kd-user')).toEqual([]);
  });

  it('thành viên đơn vị gồm cả đơn vị con (Phòng Bán lẻ nằm trong Khối Kinh doanh)', () => {
    expect(sorted(headedUnitMemberIds(snapshot, 'tp-kd-user'))).toEqual(['nv-bl-user', 'nv-kd-user']);
  });

  it('đơn vị chưa chọn chức danh quản lý thì chỉ tính người được bổ nhiệm thẳng vào đơn vị với cờ chính', () => {
    const direct = org([assign('chu-nhiem', 'banle'), assign('nv-bl-user', 'nv-bl'), assign('x', 'nv-kd')]);
    expect(headedUnitIds(direct, 'chu-nhiem')).toEqual(['banle']);
    expect(sorted(headedUnitMemberIds(direct, 'chu-nhiem'))).toEqual(['nv-bl-user']);
    // Nhân viên có phân công chính ở chức danh con KHÔNG phải trưởng đơn vị của mình.
    expect(headedUnitIds(direct, 'nv-bl-user')).toEqual([]);
  });

  it('thành viên đơn vị không phụ thuộc quan hệ báo cáo', () => {
    // Trưởng phòng KT được chỉ định trưởng Khối Kinh doanh nhưng không báo cáo cho ai ở đó.
    const custom = nodes.map((n) => (n.id === 'kd' ? { ...n, headPositionId: 'tp-kt' } : n));
    const result = org(snapshot.assignments as OrgAssignment[], custom);
    expect(sorted(headedUnitMemberIds(result, 'tp-kt-user'))).toEqual(['nv-bl-user', 'nv-kd-user', 'nv-kt-user', 'tp-kd-user']);
  });

  it('descendantNodeIds gồm chính gốc và mọi cháu chắt', () => {
    expect(sorted(descendantNodeIds(nodes, ['kd']))).toEqual(['banle', 'kd', 'nv-bl', 'nv-kd', 'tp-kd']);
    expect(sorted(descendantNodeIds(nodes, ['nv-kd']))).toEqual(['nv-kd']);
  });
});

describe('managedUserIds', () => {
  it('hợp của cấp dưới theo chuỗi và thành viên đơn vị, không gồm chính mình', () => {
    const managed = managedUserIds(snapshot, 'tp-kd-user');
    expect(sorted(managed)).toEqual(['nv-bl-user', 'nv-kd-user']);
    expect(managed.has('tp-kd-user')).toBe(false);
  });

  it('trưởng đơn vị thấy người của đơn vị dù chức danh họ không báo cáo cho mình', () => {
    const noReports = nodes.map((n) => ({ ...n, reportsToPositionId: null }));
    const result = org(snapshot.assignments as OrgAssignment[], noReports);
    expect(sorted(managedUserIds(result, 'tp-kd-user'))).toEqual(['nv-bl-user', 'nv-kd-user']);
  });
});

describe('placements', () => {
  it('chức danh và đơn vị gần nhất đi lên', () => {
    const map = placements(snapshot);
    expect(map.get('nv-bl-user')).toEqual({ positionName: 'Nhân viên Bán lẻ', unitId: 'banle', unitName: 'Phòng Bán lẻ' });
    expect(map.get('tp-kd-user')).toEqual({ positionName: 'Trưởng phòng Kinh doanh', unitId: 'kd', unitName: 'Khối Kinh doanh' });
  });

  it('bổ nhiệm thẳng vào đơn vị: không có chức danh', () => {
    expect(placements(snapshot).get('lone')).toEqual({ positionName: null, unitId: 'company', unitName: 'Công ty' });
  });

  it('phân công chính được ưu tiên', () => {
    const multi = org([assign('u', 'nv-kt', { isPrimary: false }), assign('u', 'nv-kd', { isPrimary: true })]);
    expect(placements(multi).get('u')?.positionName).toBe('Nhân viên Kinh doanh');
  });
});

describe('buildScopePeople', () => {
  const users = [
    { userId: 'giamdoc', name: 'Giám Đốc' },
    { userId: 'tp-kd-user', name: 'Trần Kinh Doanh' },
    { userId: 'nv-kd-user', name: 'An Kinh Doanh' },
    { userId: 'nv-bl-user', name: 'Bình Bán Lẻ' },
    { userId: 'tp-kt-user', name: 'Cao Kỹ Thuật' },
    { userId: 'nv-kt-user', name: 'Dũng Kỹ Thuật' },
    { userId: 'lone', name: 'Lê Lẻ Loi' },
  ];

  it('nhân viên thường chỉ có chính mình', () => {
    const people = buildScopePeople({ viewerUserId: 'nv-kt-user', canViewAll: false, users, org: snapshot });
    expect(people.map((p) => p.userId)).toEqual(['nv-kt-user']);
    expect(people[0]).toMatchObject({ relation: 'SELF', positionName: 'Nhân viên Kỹ thuật', unitName: 'Khối Kỹ thuật' });
  });

  it('quản lý: mình đứng đầu, rồi cấp dưới theo tên, quan hệ SUBORDINATE', () => {
    const people = buildScopePeople({ viewerUserId: 'tp-kd-user', canViewAll: false, users, org: snapshot });
    expect(people.map((p) => p.userId)).toEqual(['tp-kd-user', 'nv-kd-user', 'nv-bl-user']);
    expect(people.map((p) => p.relation)).toEqual(['SELF', 'SUBORDINATE', 'SUBORDINATE']);
  });

  it('không có view_team thì quản lý cũng chỉ thấy chính mình; view_all vẫn thấy mọi người', () => {
    const noTeam = buildScopePeople({ viewerUserId: 'tp-kd-user', canViewAll: false, canViewTeam: false, users, org: snapshot });
    expect(noTeam.map((p) => p.userId)).toEqual(['tp-kd-user']);
    const all = buildScopePeople({ viewerUserId: 'tp-kd-user', canViewAll: true, canViewTeam: false, users, org: snapshot });
    expect(all).toHaveLength(users.length);
  });

  it('phạm vi theo nhánh (cấp ở Phân quyền): thấy người trong nhánh dù không có view_team, quan hệ OTHER', () => {
    const people = buildScopePeople({
      viewerUserId: 'nv-kt-user',
      canViewAll: false,
      canViewTeam: false,
      branchUserIds: new Set(['nv-bl-user']),
      users,
      org: snapshot,
    });
    expect(people.map((p) => p.userId)).toEqual(['nv-kt-user', 'nv-bl-user']);
    expect(people[1]?.relation).toBe('OTHER');
  });

  it('view_all: mọi người; quan hệ OTHER cho người không thuộc quản lý', () => {
    const people = buildScopePeople({ viewerUserId: 'tp-kd-user', canViewAll: true, users, org: snapshot });
    expect(people).toHaveLength(users.length);
    expect(people[0]?.userId).toBe('tp-kd-user');
    const relations = Object.fromEntries(people.map((p) => [p.userId, p.relation]));
    expect(relations['nv-kd-user']).toBe('SUBORDINATE');
    expect(relations['nv-kt-user']).toBe('OTHER');
    expect(relations['giamdoc']).toBe('OTHER');
  });

  it('người ngoài danh sách người dùng đang hoạt động không xuất hiện', () => {
    const people = buildScopePeople({
      viewerUserId: 'giamdoc',
      canViewAll: false,
      users: users.filter((u) => u.userId !== 'nv-kd-user'),
      org: snapshot,
    });
    expect(people.map((p) => p.userId)).not.toContain('nv-kd-user');
  });

  it('người không có phân công vẫn là chính mình, không có chức danh', () => {
    const people = buildScopePeople({
      viewerUserId: 'newbie',
      canViewAll: false,
      users: [{ userId: 'newbie', name: 'Mới Vào' }],
      org: snapshot,
    });
    expect(people).toEqual([
      { userId: 'newbie', name: 'Mới Vào', positionName: null, unitId: null, unitName: null, relation: 'SELF' },
    ]);
  });
});
