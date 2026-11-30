import { TENANT_PERMISSION_ACTIONS } from '@enterprise-platform/contracts-identity';
import {
  diffSelection,
  filterModules,
  groupActions,
  moduleState,
  splitGroup,
  toggleKey,
  toggleMany,
  unknownActions,
  UNKNOWN_GROUP,
  UNKNOWN_NOTE,
} from './action-picker-model';

const sample = [
  { key: 'a.read', label: 'Xem đơn', group: 'Nhân sự & Công · Cá nhân' },
  { key: 'a.write', label: 'Sửa đơn', group: 'Nhân sự & Công · Phép và đơn' },
  { key: 'b.read', label: 'Xem kho', group: 'Kho & Tài sản' },
  { key: 'a.admin', label: 'Quản trị', group: 'Nhân sự & Công · Cá nhân' },
];

describe('splitGroup', () => {
  it('tách phân hệ và nhóm con, nhóm không có dấu tách thì nhóm con rỗng', () => {
    expect(splitGroup('Nhân sự & Công · Cá nhân')).toEqual({
      module: 'Nhân sự & Công',
      subGroup: 'Cá nhân',
    });
    expect(splitGroup('Kho & Tài sản')).toEqual({
      module: 'Kho & Tài sản',
      subGroup: '',
    });
  });
});

describe('groupActions', () => {
  it('giữ thứ tự xuất hiện của phân hệ, nhóm con và action', () => {
    const modules = groupActions(sample);
    expect(modules.map((m) => m.name)).toEqual(['Nhân sự & Công', 'Kho & Tài sản']);
    expect(modules[0].subGroups.map((s) => s.name)).toEqual(['Cá nhân', 'Phép và đơn']);
    expect(modules[0].subGroups[0].actions.map((a) => a.key)).toEqual(['a.read', 'a.admin']);
    expect(modules[0].actions.map((a) => a.key)).toEqual(['a.read', 'a.write', 'a.admin']);
    expect(modules[1].subGroups).toEqual([{ name: '', actions: [sample[2]] }]);
  });

  it('không mất và không trùng action nào của TENANT_PERMISSION_ACTIONS', () => {
    const modules = groupActions(TENANT_PERMISSION_ACTIONS);
    const total = modules.reduce((sum, m) => sum + m.actions.length, 0);
    expect(total).toBe(TENANT_PERMISSION_ACTIONS.length);
    const subTotal = modules.reduce(
      (sum, m) => sum + m.subGroups.reduce((s, g) => s + g.actions.length, 0),
      0,
    );
    expect(subTotal).toBe(TENANT_PERMISSION_ACTIONS.length);
    const keys = modules.flatMap((m) => m.actions.map((a) => a.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(keys)).toEqual(new Set(TENANT_PERMISSION_ACTIONS.map((a) => a.key)));
    const subKeys = modules.flatMap((m) =>
      m.subGroups.flatMap((g) => g.actions.map((a) => a.key)),
    );
    expect(new Set(subKeys).size).toBe(subKeys.length);
    expect(new Set(subKeys)).toEqual(new Set(keys));
  });
});

describe('filterModules', () => {
  const modules = groupActions(sample);

  it('không lọc thì trả đủ', () => {
    expect(filterModules(modules, '  ', false, [])).toHaveLength(2);
  });

  it('tìm không phân biệt dấu theo nhãn, khoá và nhóm', () => {
    expect(filterModules(modules, 'xem kho', false, []).map((m) => m.name)).toEqual([
      'Kho & Tài sản',
    ]);
    expect(
      filterModules(modules, 'quan tri', false, [])[0].actions.map((a) => a.key),
    ).toEqual(['a.admin']);
    expect(filterModules(modules, 'b.read', false, [])[0].actions).toHaveLength(1);
    expect(
      filterModules(modules, 'phep va don', false, [])[0].actions.map((a) => a.key),
    ).toEqual(['a.write']);
    expect(filterModules(modules, 'khong co', false, [])).toEqual([]);
  });

  it('chỉ hiện mục đã chọn và bỏ phân hệ rỗng', () => {
    const result = filterModules(modules, '', true, ['b.read']);
    expect(result.map((m) => m.name)).toEqual(['Kho & Tài sản']);
    const both = filterModules(modules, 'xem', true, ['a.read', 'b.read']);
    expect(both.flatMap((m) => m.actions.map((a) => a.key))).toEqual(['a.read', 'b.read']);
  });
});

describe('toggleKey và toggleMany', () => {
  it('toggleKey thêm cuối, bỏ đúng khoá, không trùng', () => {
    expect(toggleKey(['x'], 'y', true)).toEqual(['x', 'y']);
    expect(toggleKey(['x', 'y'], 'x', false)).toEqual(['y']);
    expect(toggleKey(['x'], 'x', true)).toEqual(['x']);
    expect(toggleKey(['x'], 'z', false)).toEqual(['x']);
  });

  it('toggleMany giữ thứ tự và không trùng', () => {
    expect(toggleMany(['b', 'a'], ['a', 'c', 'c', 'd'], true)).toEqual(['b', 'a', 'c', 'd']);
    expect(toggleMany(['b', 'a', 'c'], ['a', 'x'], false)).toEqual(['b', 'c']);
    expect(toggleMany([], [], true)).toEqual([]);
  });
});

describe('moduleState', () => {
  const [hr] = groupActions(sample);
  it('trả none, some, all kèm số đếm', () => {
    expect(moduleState(hr, [])).toEqual({ state: 'none', selected: 0, total: 3 });
    expect(moduleState(hr, ['a.read', 'zzz'])).toEqual({
      state: 'some',
      selected: 1,
      total: 3,
    });
    expect(moduleState(hr, ['a.read', 'a.write', 'a.admin'])).toEqual({
      state: 'all',
      selected: 3,
      total: 3,
    });
  });
});

describe('diffSelection', () => {
  it('tách phần thêm và phần bỏ', () => {
    expect(diffSelection(['a', 'b'], ['b', 'c'])).toEqual({ added: ['c'], removed: ['a'] });
    expect(diffSelection(['a'], ['a'])).toEqual({ added: [], removed: [] });
  });
});

describe('unknownActions', () => {
  it('chỉ lấy khoá không có trong danh mục, không trùng, nhãn là chính khoá', () => {
    const result = unknownActions(sample, ['a.read', 'old.one', 'old.one', 'old.two']);
    expect(result).toEqual([
      { key: 'old.one', label: 'old.one', group: UNKNOWN_GROUP, note: UNKNOWN_NOTE },
      { key: 'old.two', label: 'old.two', group: UNKNOWN_GROUP, note: UNKNOWN_NOTE },
    ]);
    expect(unknownActions(sample, ['a.read'])).toEqual([]);
  });

  it('gom thành một phân hệ riêng ở cuối và tìm được theo khoá', () => {
    const modules = groupActions([...sample, ...unknownActions(sample, ['hrm.device.manage'])]);
    expect(modules[modules.length - 1].name).toBe('Không còn trong danh mục');
    const found = filterModules(modules, 'device.manage', false, []);
    expect(found.map((m) => m.name)).toEqual(['Không còn trong danh mục']);
  });
});
