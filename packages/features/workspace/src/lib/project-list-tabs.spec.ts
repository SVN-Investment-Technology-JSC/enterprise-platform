import type { DirectoryOrgNode, ProjectSummary } from '@enterprise-platform/contracts-workspace';
import {
  MAX_CUSTOM_PROJECT_TABS,
  PROJECT_TAB_PRESETS,
  PROJECT_TAB_ROLES,
  PROJECT_TAB_STATUSES,
  addCustomTab,
  configFromTabs,
  countProjectTabs,
  defaultProjectTabConfig,
  filterByProjectTab,
  matchesProjectTab,
  moveTabTo,
  newCustomTabId,
  parseProjectTabConfig,
  projectRoleKind,
  projectTabLabel,
  removeCustomTab,
  resolveProjectTabs,
  sameTabs,
  shiftTab,
  suggestTabName,
  toggleTab,
  updateCustomTab,
  validateCustomTab,
  viewerUnitIds,
  workLoadByProject,
  type ProjectTabContext,
  type ProjectTabDef,
  type ProjectTabConfig,
} from './project-list-tabs';

const STATUS_LABELS = {
  planning: 'Lập kế hoạch',
  active: 'Đang chạy',
  on_hold: 'Tạm dừng',
  completed: 'Hoàn thành',
  cancelled: 'Đã huỷ',
};

const project = (id: string, patch: Partial<ProjectSummary> = {}): ProjectSummary =>
  ({
    id,
    code: id.toUpperCase(),
    name: `Dự án ${id}`,
    status: 'active',
    ownerUserId: 'boss',
    createdBy: 'boss',
    progressPercent: 0,
    progressMethod: 'avg_tasks',
    metadata: {},
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    totalItems: 0,
    closedItems: 0,
    overdueItems: 0,
    ...patch,
  }) as ProjectSummary;

const tab = (id: string): ProjectTabDef => {
  const found = PROJECT_TAB_PRESETS.find((entry) => entry.id === id);
  if (!found) throw new Error(`Không có tab ${id}`);
  return found;
};

const ids = (list: readonly { id: string }[]) => list.map((entry) => entry.id);

describe('bộ tab có sẵn', () => {
  it('id duy nhất, đúng vai trò và trạng thái hợp lệ', () => {
    const all = PROJECT_TAB_PRESETS.map((entry) => entry.id);
    expect(new Set(all).size).toBe(all.length);
    for (const entry of PROJECT_TAB_PRESETS) {
      expect(PROJECT_TAB_ROLES).toContain(entry.role);
      expect(PROJECT_TAB_STATUSES).toContain(entry.status);
      expect(entry.builtin).toBe(true);
    }
  });

  it('giữ nguyên id cũ của ba tab trước đây và "Tất cả" cố định', () => {
    expect(tab('active')).toMatchObject({ role: 'any', status: 'open', label: 'Đang làm', grouped: true });
    expect(tab('archived')).toMatchObject({ role: 'any', status: 'archived', label: 'Lưu trữ', grouped: true });
    expect(tab('all')).toMatchObject({ role: 'any', status: 'any', locked: true });
    expect(PROJECT_TAB_PRESETS.filter((entry) => entry.locked).map((entry) => entry.id)).toEqual(['all']);
  });

  it('trạng thái "Đang chạy" không đụng id cũ "active" (Đang làm)', () => {
    expect(tab('status.active')).toMatchObject({ role: 'any', status: 'active' });
    expect(tab('active').status).toBe('open');
  });

  it('có tab theo trạng thái, theo vai trò và tổ hợp vai trò x trạng thái', () => {
    expect(PROJECT_TAB_PRESETS.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(['status.planning', 'status.cancelled', 'manage', 'pending', 'manage.active', 'do.completed', 'dept.cancelled']),
    );
    // "Chờ bạn" không đi kèm trạng thái dự án.
    expect(PROJECT_TAB_PRESETS.some((entry) => entry.role === 'pending' && entry.status !== 'any')).toBe(false);
  });

  it('tên: tên cố định, rồi vai trò, trạng thái (theo nhãn của tenant), hoặc "vai trò - trạng thái"', () => {
    const label = (id: string) => projectTabLabel(tab(id), STATUS_LABELS);
    expect(label('active')).toBe('Đang làm');
    expect(label('status.active')).toBe('Đang chạy');
    expect(label('status.planning')).toBe('Lập kế hoạch');
    expect(label('manage')).toBe('Bạn quản trị');
    expect(label('pending')).toBe('Chờ bạn thực hiện');
    expect(label('do.active')).toBe('Bạn thực hiện - Đang chạy');
    expect(projectTabLabel(tab('status.cancelled'), { ...STATUS_LABELS, cancelled: 'Đã hủy bỏ' })).toBe('Đã hủy bỏ');
    expect(suggestTabName('follow', 'open', STATUS_LABELS)).toBe('Bạn theo dõi - Đang làm');
    expect(suggestTabName('any', 'any', STATUS_LABELS)).toBe('Tất cả');
  });
});

describe('phân vai trò của người xem', () => {
  const kind = (patch: Partial<ProjectSummary>, userId?: string) => projectRoleKind(project('x', patch), userId);

  it('chủ nhiệm (ownerUserId) và vai owner / manager là quản trị', () => {
    expect(kind({ ownerUserId: 'me' }, 'me')).toBe('manage');
    expect(kind({ myRole: 'owner' })).toBe('manage');
    expect(kind({ myRole: 'manager' })).toBe('manage');
  });

  it('member là thực hiện, viewer là theo dõi', () => {
    expect(kind({ myRole: 'member' })).toBe('do');
    expect(kind({ myRole: 'viewer' })).toBe('follow');
  });

  it('vai tenant tự thêm phân theo quyền', () => {
    expect(kind({ myRole: 'ke-toan', myPermissions: ['project.view_all', 'project.manage_members'] })).toBe('manage');
    expect(kind({ myRole: 'ke-toan', myPermissions: ['project.update_all'] })).toBe('manage');
    expect(kind({ myRole: 'ky-su', myPermissions: ['project.update_related', 'project.view_related'] })).toBe('do');
    expect(kind({ myRole: 'khach', myPermissions: ['project.view_all'] })).toBe('follow');
    expect(kind({ myRole: 'khach' })).toBe('follow');
  });

  it('không có vai trong dự án (quản trị tenant không phải thành viên) thì không thuộc vai nào', () => {
    expect(kind({}, 'me')).toBeUndefined();
  });
});

describe('khớp dự án với tab', () => {
  const me = 'me';
  const projects = [
    project('a', { status: 'active', myRole: 'manager', orgUnitId: 'u-ky-thuat' }),
    project('b', { status: 'planning', myRole: 'member' }),
    project('c', { status: 'on_hold', myRole: 'viewer', orgUnitId: 'u-ky-thuat-con' }),
    project('d', { status: 'completed', archivedAt: '2026-10-05T00:00:00.000Z', myRole: 'member' }),
    project('e', { status: 'cancelled', ownerUserId: me }),
    project('f', { status: 'active' }),
  ];
  const context: ProjectTabContext = {
    userId: me,
    unitIds: new Set(['u-ky-thuat', 'u-ky-thuat-con']),
    load: workLoadByProject([
      { projectId: 'f', open: 2, notStarted: 1, overdue: 0 },
      { projectId: 'a', open: 1, notStarted: 0, overdue: 1 },
    ]),
  };
  const matched = (id: string) => ids(filterByProjectTab(projects, tab(id), context));

  it('theo trạng thái: "Đang làm" là mọi dự án chưa lưu trữ như trước đây (kể cả đã huỷ)', () => {
    expect(matched('active')).toEqual(['a', 'b', 'c', 'e', 'f']);
    expect(matched('archived')).toEqual(['d']);
    expect(matched('all')).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(matched('status.active')).toEqual(['a', 'f']);
    expect(matched('status.planning')).toEqual(['b']);
    expect(matched('status.on_hold')).toEqual(['c']);
    expect(matched('status.completed')).toEqual(['d']);
    expect(matched('status.cancelled')).toEqual(['e']);
  });

  it('"Tất cả" trả đúng mảng đầu vào, không tạo mảng mới', () => {
    expect(filterByProjectTab(projects, tab('all'), context)).toBe(projects);
  });

  it('theo vai trò', () => {
    // a: manager; e: chủ nhiệm theo ownerUserId.
    expect(matched('manage')).toEqual(['a', 'e']);
    // b, d: thành viên; f: có việc được giao dù không có vai; a: có việc mở nhưng đã là quản trị vẫn tính là thực hiện.
    expect(matched('do')).toEqual(['a', 'b', 'd', 'f']);
    expect(matched('follow')).toEqual(['c']);
    expect(matched('dept')).toEqual(['a', 'c']);
    // Chỉ dự án có việc chưa bắt đầu.
    expect(matched('pending')).toEqual(['f']);
  });

  it('vai trò x trạng thái', () => {
    expect(matched('manage.active')).toEqual(['a']);
    expect(matched('manage.cancelled')).toEqual(['e']);
    expect(matched('do.planning')).toEqual(['b']);
    expect(matched('do.completed')).toEqual(['d']);
    expect(matched('do.active')).toEqual(['a', 'f']);
    expect(matched('dept.on_hold')).toEqual(['c']);
    expect(matched('follow.active')).toEqual([]);
  });

  it('phòng ban: chỉ dự án có phòng phụ trách nằm trong đơn vị của tôi (kể cả đơn vị con)', () => {
    expect(matchesProjectTab(project('z', { orgUnitId: 'u-khac' }), tab('dept'), context)).toBe(false);
    expect(matchesProjectTab(project('z'), tab('dept'), context)).toBe(false);
  });

  it('chưa tải việc được giao: "Bạn thực hiện" vẫn dùng vai, "Chờ bạn" chưa tính được', () => {
    const early: ProjectTabContext = { userId: me };
    expect(ids(filterByProjectTab(projects, tab('do'), early))).toEqual(['b', 'd']);
    const counts = countProjectTabs(PROJECT_TAB_PRESETS, projects, early);
    expect(counts.get('do')).toBe(2);
    expect(counts.has('pending')).toBe(false);
    expect(counts.has('dept')).toBe(false);
    expect(counts.get('all')).toBe(6);
  });
});

describe('đếm theo tab', () => {
  const projects = [
    project('a', { status: 'active', myRole: 'manager' }),
    project('b', { status: 'active', myRole: 'member' }),
    project('c', { status: 'completed', archivedAt: '2026-10-05T00:00:00.000Z', myRole: 'member' }),
    project('d', { status: 'cancelled' }),
  ];
  const context: ProjectTabContext = { userId: 'me', unitIds: new Set(), load: new Map() };

  it('số đếm bằng đúng số dòng của bộ lọc tương ứng, với mọi tab', () => {
    const counts = countProjectTabs(PROJECT_TAB_PRESETS, projects, context);
    for (const entry of PROJECT_TAB_PRESETS) {
      expect(counts.get(entry.id)).toBe(filterByProjectTab(projects, entry, context).length);
    }
    expect(counts.get('all')).toBe(4);
    expect(counts.get('active')).toBe(3);
    expect(counts.get('archived')).toBe(1);
    expect(counts.get('manage')).toBe(1);
    expect(counts.get('do')).toBe(2);
    expect(counts.get('dept')).toBe(0);
  });

  it('tab tự tạo có điều kiện: số đếm và bộ lọc cùng xét điều kiện (kể cả tab "mọi vai trò, mọi trạng thái")', () => {
    const custom = resolveProjectTabs({
      order: [],
      enabled: [],
      known: [],
      custom: [
        { id: 'c-ten', name: 'Tên có b', role: 'any', status: 'any', groups: [[{ field: 'name', text: 'án b' }]] },
        { id: 'c-tv', name: 'Thực hiện, đang chạy', role: 'do', status: 'open', groups: [[{ field: 'status', values: ['active'] }]] },
      ],
    }).filter((entry) => !entry.builtin);
    const counts = countProjectTabs(custom, projects, context);
    expect(ids(filterByProjectTab(projects, custom[0] as ProjectTabDef, context))).toEqual(['b']);
    expect(counts.get('c-ten')).toBe(1);
    expect(ids(filterByProjectTab(projects, custom[1] as ProjectTabDef, context))).toEqual(['b']);
    expect(counts.get('c-tv')).toBe(1);
  });

  it('điều kiện phòng ban: gồm đơn vị con, cây cơ cấu chỉ duyệt một lần cho mỗi bộ đã chọn', () => {
    const units = [project('p1', { orgUnitId: 'u-con' }), project('p2', { orgUnitId: 'u-khac' }), project('p3', { orgUnitId: 'u-cha' })];
    const expandUnits = jest.fn((selected: readonly string[]) => new Set([...selected, 'u-con']));
    const def = resolveProjectTabs({
      order: [],
      enabled: [],
      known: [],
      custom: [{ id: 'c-pb', name: 'Phòng cha', role: 'any', status: 'any', groups: [[{ field: 'orgUnit', values: ['u-cha'] }]] }],
    }).find((entry) => entry.id === 'c-pb') as ProjectTabDef;
    expect(ids(filterByProjectTab(units, def, { ...context, expandUnits }))).toEqual(['p1', 'p3']);
    expect(countProjectTabs([def], units, { ...context, expandUnits }).get('c-pb')).toBe(2);
    expect(expandUnits).toHaveBeenCalledTimes(2);
  });

  it('danh sách rỗng: mọi tab đếm được đều là 0', () => {
    const counts = countProjectTabs(PROJECT_TAB_PRESETS, [], context);
    expect([...counts.values()].every((value) => value === 0)).toBe(true);
  });
});

describe('đơn vị của người xem', () => {
  const nodes: DirectoryOrgNode[] = [
    { id: 'cty', name: 'Công ty', kind: 'unit' },
    { id: 'kt', name: 'Kỹ thuật', kind: 'unit', parentId: 'cty' },
    { id: 'kt-1', name: 'Tổ 1', kind: 'unit', parentId: 'kt' },
    { id: 'tp-kt', name: 'Trưởng phòng KT', kind: 'position', parentId: 'kt' },
    { id: 'kd', name: 'Kinh doanh', kind: 'unit', parentId: 'cty' },
  ];

  it('chưa có danh bạ thì chưa biết (undefined)', () => {
    expect(viewerUnitIds([], undefined, false)).toBeUndefined();
  });

  it('lấy đơn vị và đơn vị cha của chức danh, kèm các đơn vị con, không lấy đơn vị anh em', () => {
    const units = viewerUnitIds(nodes, ['tp-kt'], true);
    expect([...(units ?? [])].sort()).toEqual(['kt', 'kt-1']);
    expect([...(viewerUnitIds(nodes, ['kt', 'tp-kt'], true) ?? [])].sort()).toEqual(['kt', 'kt-1']);
  });

  it('đã tải danh bạ mà người xem không thuộc đơn vị nào thì tập rỗng, không phải undefined', () => {
    expect(viewerUnitIds(nodes, undefined, true)?.size).toBe(0);
    expect(viewerUnitIds(nodes, ['khong-co'], true)?.size).toBe(0);
  });
});

describe('ghép cấu hình người dùng với bộ tab có sẵn', () => {
  it('chưa tuỳ chỉnh: bộ tab gọn mặc định theo thứ tự có sẵn', () => {
    const tabs = resolveProjectTabs(undefined);
    expect(ids(tabs.filter((entry) => entry.enabled))).toEqual(['active', 'archived', 'all', 'manage', 'do']);
    expect(tabs.length).toBe(PROJECT_TAB_PRESETS.length);
    expect(ids(tabs)).toEqual(ids(PROJECT_TAB_PRESETS));
  });

  it('mặc định được lưu rồi đọc lại cho đúng kết quả như chưa lưu', () => {
    const saved = configFromTabs(resolveProjectTabs(undefined));
    expect(resolveProjectTabs(saved)).toEqual(resolveProjectTabs(undefined));
    expect(saved).toEqual(defaultProjectTabConfig());
  });

  it('giữ thứ tự và lựa chọn bật tắt của người dùng', () => {
    const config: ProjectTabConfig = {
      order: ['all', 'manage', 'active', 'status.cancelled'],
      enabled: ['all', 'manage', 'status.cancelled'],
      known: PROJECT_TAB_PRESETS.map((entry) => entry.id),
      custom: [],
    };
    const tabs = resolveProjectTabs(config);
    expect(ids(tabs).slice(0, 4)).toEqual(['all', 'manage', 'active', 'status.cancelled']);
    expect(ids(tabs.filter((entry) => entry.enabled))).toEqual(['all', 'manage', 'status.cancelled']);
    // Mọi tab còn lại vẫn có mặt (đang tắt), không mất tab nào.
    expect(tabs.length).toBe(PROJECT_TAB_PRESETS.length);
  });

  it('tab cố định luôn bật dù cấu hình tắt nó hay quên nó', () => {
    const base = { order: ['active'], known: PROJECT_TAB_PRESETS.map((entry) => entry.id), custom: [] };
    expect(resolveProjectTabs({ ...base, enabled: [] }).find((entry) => entry.id === 'all')?.enabled).toBe(true);
    expect(resolveProjectTabs({ ...base, enabled: ['active'] }).find((entry) => entry.id === 'all')?.enabled).toBe(true);
  });

  it('bỏ id lạ (tab có sẵn đã bị gỡ khỏi mã) và id trùng', () => {
    const tabs = resolveProjectTabs({
      order: ['active', 'khong-ton-tai', 'active', 'all'],
      enabled: ['active', 'khong-ton-tai', 'all'],
      known: ['active', 'khong-ton-tai', 'all'],
      custom: [],
    });
    expect(ids(tabs).filter((id) => id === 'active')).toHaveLength(1);
    expect(ids(tabs)).not.toContain('khong-ton-tai');
  });

  it('tab có sẵn mới thêm vào mã sau khi người dùng lưu: nối cuối, bật theo mặc định của nó, không đụng lựa chọn cũ', () => {
    // Người dùng lưu khi hệ thống chưa có "Bạn quản trị" và "Bạn thực hiện" (mặc định bật) và "Bạn theo dõi" (mặc định tắt).
    const knownThen = PROJECT_TAB_PRESETS.map((entry) => entry.id).filter((id) => !['manage', 'do', 'follow'].includes(id));
    const tabs = resolveProjectTabs({
      order: ['all', 'active'],
      enabled: ['all'],
      known: knownThen,
      custom: [],
    });
    const enabled = ids(tabs.filter((entry) => entry.enabled));
    // "Đang làm" người dùng đã chủ động tắt (có trong known) thì vẫn tắt; hai tab mới mặc định bật thì bật.
    expect(enabled).toEqual(expect.arrayContaining(['all', 'manage', 'do']));
    expect(enabled).not.toContain('active');
    expect(enabled).not.toContain('follow');
    expect(ids(tabs).indexOf('manage')).toBeGreaterThan(ids(tabs).indexOf('active'));
  });

  it('tab có sẵn mà người dùng đã tắt (có trong known) không tự bật lại dù mặc định là bật', () => {
    const config: ProjectTabConfig = {
      order: ids(PROJECT_TAB_PRESETS),
      enabled: ['all'],
      known: ids(PROJECT_TAB_PRESETS),
      custom: [],
    };
    expect(ids(resolveProjectTabs(config).filter((entry) => entry.enabled))).toEqual(['all']);
  });

  it('tab tự tạo hợp lệ có mặt đúng chỗ; tab hỏng hoặc trùng id có sẵn bị bỏ', () => {
    const tabs = resolveProjectTabs({
      order: ['custom-1', 'all'],
      enabled: ['custom-1', 'all'],
      known: ids(PROJECT_TAB_PRESETS),
      custom: [
        { id: 'custom-1', name: 'Trễ hạn của tôi', role: 'manage', status: 'active' },
        { id: 'manage', name: 'Giả mạo tab có sẵn', role: 'any', status: 'any' },
        { id: 'custom-2', name: '   ', role: 'any', status: 'active' },
        { id: 'custom-3', name: 'Sai vai', role: 'khong-co' as never, status: 'active' },
      ],
    });
    expect(ids(tabs)[0]).toBe('custom-1');
    expect(tabs.find((entry) => entry.id === 'custom-1')).toMatchObject({
      label: 'Trễ hạn của tôi',
      builtin: false,
      enabled: true,
      role: 'manage',
      status: 'active',
    });
    expect(ids(tabs)).not.toContain('custom-2');
    expect(ids(tabs)).not.toContain('custom-3');
    expect(tabs.find((entry) => entry.id === 'manage')?.builtin).toBe(true);
  });
});

describe('sửa danh sách tab', () => {
  const start = () => resolveProjectTabs(undefined);

  it('bật / tắt: tab cố định không đổi', () => {
    const off = toggleTab(start(), 'manage');
    expect(off.find((entry) => entry.id === 'manage')?.enabled).toBe(false);
    expect(toggleTab(off, 'manage').find((entry) => entry.id === 'manage')?.enabled).toBe(true);
    expect(toggleTab(start(), 'all').find((entry) => entry.id === 'all')?.enabled).toBe(true);
  });

  it('kéo thả: kéo xuống thì nằm sau tab đích, kéo lên thì nằm trước', () => {
    const tabs = start();
    expect(ids(moveTabTo(tabs, 'active', 'all')).slice(0, 3)).toEqual(['archived', 'all', 'active']);
    expect(ids(moveTabTo(tabs, 'all', 'active')).slice(0, 3)).toEqual(['all', 'active', 'archived']);
    expect(ids(moveTabTo(tabs, 'all', 'all'))).toEqual(ids(tabs));
    expect(ids(moveTabTo(tabs, 'all', 'khong-co'))).toEqual(ids(tabs));
  });

  it('nút lên / xuống đổi chỗ một bậc; ở mép thì giữ nguyên', () => {
    const tabs = start();
    expect(ids(shiftTab(tabs, 'archived', -1)).slice(0, 2)).toEqual(['archived', 'active']);
    expect(ids(shiftTab(tabs, 'archived', 1)).slice(0, 3)).toEqual(['active', 'all', 'archived']);
    expect(ids(shiftTab(tabs, 'active', -1))).toEqual(ids(tabs));
    const last = tabs.at(-1)?.id ?? '';
    expect(ids(shiftTab(tabs, last, 1))).toEqual(ids(tabs));
  });

  it('thêm, sửa, xoá tab tự tạo; tab có sẵn không xoá, không sửa được', () => {
    const tabs = start();
    const id = newCustomTabId(tabs, 1000);
    const added = addCustomTab(tabs, { name: '  Dự án tôi trễ  ', role: 'manage', status: 'active' }, id);
    expect(added.find((entry) => entry.id === id)).toMatchObject({ label: 'Dự án tôi trễ', builtin: false, enabled: true });
    const edited = updateCustomTab(added, id, { name: 'Việc gấp', role: 'do', status: 'planning' });
    expect(edited.find((entry) => entry.id === id)).toMatchObject({ label: 'Việc gấp', role: 'do', status: 'planning' });
    // Sửa giữ nguyên chỗ và trạng thái ghim.
    expect(ids(edited)).toEqual(ids(added));
    expect(updateCustomTab(edited, 'manage', { name: 'x', role: 'any', status: 'active' })).toEqual(edited);
    expect(removeCustomTab(edited, id)).toHaveLength(tabs.length);
    expect(removeCustomTab(tabs, 'manage')).toHaveLength(tabs.length);
  });

  it('thêm tab là ghim luôn: bật, nằm ngay sau tab đang bật cuối cùng (không rơi xuống cuối danh sách dài)', () => {
    const tabs = start();
    const added = addCustomTab(tabs, { name: 'Tab mới', role: 'manage', status: 'active' }, 'custom-new');
    // Bộ mặc định bật Đang làm, Lưu trữ, Tất cả, Bạn quản trị, Bạn thực hiện: tab mới đứng ngay sau "Bạn thực hiện".
    expect(added.findIndex((entry) => entry.id === 'custom-new')).toBe(ids(tabs).indexOf('do') + 1);
    expect(added.findIndex((entry) => entry.id === 'custom-new')).toBeLessThan(added.length - 1);
    // Trên thanh tab (chỉ tab đang bật) nó là tab cuối của phần ghim.
    expect(ids(added.filter((entry) => entry.enabled))).toEqual(['active', 'archived', 'all', 'manage', 'do', 'custom-new']);
    // Thêm tab thứ hai thì nằm sau tab vừa thêm.
    const twice = addCustomTab(added, { name: 'Tab hai', role: 'do', status: 'any' }, 'custom-two');
    expect(ids(twice.filter((entry) => entry.enabled)).slice(-2)).toEqual(['custom-new', 'custom-two']);
    // Lưu rồi đọc lại vẫn đúng chỗ, đúng trạng thái bật.
    const roundTrip = resolveProjectTabs(parseProjectTabConfig(JSON.parse(JSON.stringify(configFromTabs(twice)))));
    expect(ids(roundTrip.filter((entry) => entry.enabled))).toEqual(ids(twice.filter((entry) => entry.enabled)));
  });

  it('thêm tab khi chưa tab nào bật (trừ tab cố định) vẫn nằm sau tab cố định', () => {
    let tabs = start();
    for (const id of ['active', 'archived', 'manage', 'do']) tabs = toggleTab(tabs, id);
    const added = addCustomTab(tabs, { name: 'X', role: 'do', status: 'any' }, 'custom-x');
    expect(ids(added.filter((entry) => entry.enabled))).toEqual(['all', 'custom-x']);
  });

  it('id mới không trùng id đang có', () => {
    const firstId = newCustomTabId(start(), 5);
    const first = addCustomTab(start(), { name: 'A', role: 'manage', status: 'any' }, firstId);
    const second = newCustomTabId(first, 5);
    expect(second).not.toBe(firstId);
    expect(ids(addCustomTab(first, { name: 'B', role: 'do', status: 'any' }, second)).filter((id) => id === second)).toHaveLength(1);
  });

  it('kiểm tra tab tự tạo', () => {
    const tabs = start();
    expect(validateCustomTab({ name: ' ', role: 'manage', status: 'any' }, tabs)).toMatch(/tên/);
    expect(validateCustomTab({ name: 'x'.repeat(41), role: 'manage', status: 'any' }, tabs)).toMatch(/40/);
    expect(validateCustomTab({ name: 'Tất cả nữa', role: 'any', status: 'any' }, tabs)).toMatch(/Tất cả/);
    expect(validateCustomTab({ name: 'Ổn', role: 'any', status: 'completed' }, tabs)).toBeUndefined();
    let many = tabs;
    for (let index = 0; index < MAX_CUSTOM_PROJECT_TABS; index += 1) {
      many = addCustomTab(many, { name: `Tab ${index}`, role: 'manage', status: 'any' }, `custom-${index}`);
    }
    expect(validateCustomTab({ name: 'Thêm', role: 'manage', status: 'any' }, many)).toMatch(/Tối đa/);
    // Đang sửa một tab đã có thì không bị tính vào hạn mức.
    expect(validateCustomTab({ name: 'Sửa', role: 'manage', status: 'any' }, many, 'custom-0')).toBeUndefined();
  });

  it('so sánh để biết đã sửa dở chưa', () => {
    const tabs = start();
    expect(sameTabs(tabs, start())).toBe(true);
    expect(sameTabs(tabs, toggleTab(tabs, 'manage'))).toBe(false);
    expect(sameTabs(tabs, moveTabTo(tabs, 'all', 'active'))).toBe(false);
    expect(sameTabs(tabs, tabs.slice(1))).toBe(false);
  });

  it('lưu rồi ghép lại ra đúng danh sách vừa sửa (kể cả tab tự tạo)', () => {
    let tabs = start();
    tabs = toggleTab(tabs, 'status.cancelled');
    tabs = moveTabTo(tabs, 'status.cancelled', 'active');
    tabs = addCustomTab(tabs, { name: 'Phòng tôi - đang chạy', role: 'dept', status: 'active' }, 'custom-9');
    const roundTrip = resolveProjectTabs(parseProjectTabConfig(JSON.parse(JSON.stringify(configFromTabs(tabs)))));
    expect(roundTrip).toEqual(tabs);
  });
});

describe('đọc cấu hình đã lưu', () => {
  it('dữ liệu hỏng hoặc lạ thì bỏ (dùng mặc định)', () => {
    expect(parseProjectTabConfig(null)).toBeUndefined();
    expect(parseProjectTabConfig('chuỗi')).toBeUndefined();
    expect(parseProjectTabConfig({})).toBeUndefined();
    expect(parseProjectTabConfig({ order: 'x', enabled: [] })).toBeUndefined();
  });

  it('lọc phần tử sai kiểu và cắt tên quá dài', () => {
    const parsed = parseProjectTabConfig({
      order: ['a', 1, null, 'b'],
      enabled: ['a', {}],
      known: 'sai',
      custom: [
        { id: 'c1', name: 'x'.repeat(100), role: 'manage', status: 'any' },
        { id: 'c2', name: 'Sai vai', role: 'nope', status: 'any' },
        'rác',
        null,
      ],
    });
    expect(parsed?.order).toEqual(['a', 'b']);
    expect(parsed?.enabled).toEqual(['a']);
    expect(parsed?.known).toEqual([]);
    expect(parsed?.custom).toHaveLength(1);
    expect(parsed?.custom[0]?.name).toHaveLength(40);
  });
});
