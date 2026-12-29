import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';
import {
  addCustomTab,
  configFromTabs,
  matchesProjectTab,
  parseProjectTabConfig,
  resolveProjectTabs,
  validateCustomTab,
  type ProjectTabDef,
} from './project-list-tabs';
import {
  compactGroups,
  conditionCount,
  matchesCondition,
  matchesGroups,
  parseConditionGroups,
  validateConditionGroups,
} from './project-tab-conditions';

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
    createdAt: '2026-10-01T03:00:00.000Z',
    updatedAt: '2026-10-01T03:00:00.000Z',
    totalItems: 0,
    closedItems: 0,
    overdueItems: 0,
    ...patch,
  }) as ProjectSummary;

describe('điều kiện của tab tự tạo (như 1Office)', () => {
  it('chữ: chứa, không phân biệt hoa thường và dấu', () => {
    const p = project('a', { name: 'Thí nghiệm định kỳ TBA Song Nhi' });
    expect(matchesCondition(p, { field: 'name', text: 'thi nghiem' })).toBe(true);
    expect(matchesCondition(p, { field: 'name', text: 'lọc dầu' })).toBe(false);
    expect(matchesCondition(p, { field: 'code', text: 'a' })).toBe(true);
  });

  it('thuộc: trạng thái, nhóm, nhãn (một trong), khách hàng, người tạo', () => {
    const p = project('a', { status: 'on_hold', projectType: 'Thí nghiệm', tagIds: ['t1', 't2'], customerId: 'c1', createdBy: 'u9' });
    expect(matchesCondition(p, { field: 'status', values: ['active', 'on_hold'] })).toBe(true);
    expect(matchesCondition(p, { field: 'status', values: ['completed'] })).toBe(false);
    expect(matchesCondition(p, { field: 'projectType', values: ['Thí nghiệm'] })).toBe(true);
    expect(matchesCondition(p, { field: 'tag', values: ['t2', 't5'] })).toBe(true);
    expect(matchesCondition(p, { field: 'customer', values: ['c2'] })).toBe(false);
    expect(matchesCondition(p, { field: 'createdBy', values: ['u9'] })).toBe(true);
  });

  it('phòng ban phụ trách gồm cả đơn vị con khi nơi gọi đưa cách mở rộng', () => {
    const p = project('a', { orgUnitId: 'child' });
    expect(matchesCondition(p, { field: 'orgUnit', values: ['parent'] })).toBe(false);
    expect(matchesCondition(p, { field: 'orgUnit', values: ['parent'] }, { expandUnits: () => new Set(['parent', 'child']) })).toBe(true);
  });

  it('ngày và số: trong khoảng, gồm hai đầu; dự án thiếu dữ liệu thì không thoả', () => {
    const p = project('a', { startDate: '2026-11-05', progressPercent: 40, contractValue: 120_000_000 });
    expect(matchesCondition(p, { field: 'startDate', from: '2026-11-01', to: '2026-11-05' })).toBe(true);
    expect(matchesCondition(p, { field: 'startDate', from: '2026-11-06' })).toBe(false);
    expect(matchesCondition(p, { field: 'endDate', from: '2026-01-01' })).toBe(false);
    expect(matchesCondition(p, { field: 'progress', min: 40, max: 100 })).toBe(true);
    expect(matchesCondition(p, { field: 'contractValue', min: 200_000_000 })).toBe(false);
    expect(matchesCondition(project('b'), { field: 'contractValue', min: 0 })).toBe(false);
  });

  it('và trong nhóm, hoặc giữa các nhóm; điều kiện trống không lọc', () => {
    const a = project('a', { status: 'active', progressPercent: 90 });
    const b = project('b', { status: 'on_hold', progressPercent: 10 });
    const groups = [
      [{ field: 'status' as const, values: ['active'] }, { field: 'progress' as const, min: 80 }],
      [{ field: 'status' as const, values: ['on_hold'] }],
    ];
    expect(matchesGroups(a, groups)).toBe(true);
    expect(matchesGroups(b, groups)).toBe(true);
    expect(matchesGroups(project('c', { status: 'active', progressPercent: 10 }), groups)).toBe(false);
    expect(matchesGroups(a, [[{ field: 'name', text: '  ' }]])).toBe(true);
    expect(conditionCount(groups)).toBe(3);
    expect(compactGroups([[{ field: 'tag', values: [] }], []])).toEqual([]);
  });

  it('kiểm tra khoảng ngày, khoảng số ngược', () => {
    expect(validateConditionGroups([[{ field: 'startDate', from: '2026-12-01', to: '2026-11-01' }]])).toMatch(/Bắt đầu/);
    expect(validateConditionGroups([[{ field: 'progress', min: 50, max: 10 }]])).toMatch(/Tiến độ/);
    expect(validateConditionGroups([[{ field: 'progress', min: 10, max: 50 }]])).toBeUndefined();
  });

  it('đọc dữ liệu lưu: bỏ trường lạ, kiểu sai, điều kiện trống', () => {
    expect(
      parseConditionGroups([
        [{ field: 'status', values: ['active', 3] }, { field: 'lạ', text: 'x' }, { field: 'startDate', from: 'sai' }],
        'không phải mảng',
        [{ field: 'progress', min: 5, max: 'x' }],
      ]),
    ).toEqual([[{ field: 'status', values: ['active'] }], [{ field: 'progress', min: 5 }]]);
  });
});

describe('tab tự tạo có điều kiện', () => {
  const groups = [[{ field: 'projectType' as const, values: ['Thí nghiệm'] }]];

  it('tab "Mọi vai trò · Tất cả" chỉ hợp lệ khi có điều kiện', () => {
    const tabs = resolveProjectTabs(undefined);
    expect(validateCustomTab({ name: 'X', role: 'any', status: 'any' }, tabs)).toMatch(/điều kiện/);
    expect(validateCustomTab({ name: 'Thí nghiệm', role: 'any', status: 'any', groups }, tabs)).toBeUndefined();
  });

  it('lọc theo vai trò, trạng thái rồi điều kiện; lưu và đọc lại giữ nguyên điều kiện', () => {
    const tabs = addCustomTab(resolveProjectTabs(undefined), { name: 'Thí nghiệm đang chạy', role: 'any', status: 'active', groups }, 'custom-1');
    const def = tabs.find((entry) => entry.id === 'custom-1') as ProjectTabDef;
    expect(matchesProjectTab(project('a', { projectType: 'Thí nghiệm' }), def, {})).toBe(true);
    expect(matchesProjectTab(project('b', { projectType: 'Tư vấn' }), def, {})).toBe(false);
    expect(matchesProjectTab(project('c', { projectType: 'Thí nghiệm', status: 'completed' }), def, {})).toBe(false);

    const saved = JSON.parse(JSON.stringify(configFromTabs(tabs)));
    const reread = resolveProjectTabs(parseProjectTabConfig(saved)).find((entry) => entry.id === 'custom-1');
    expect(reread?.groups).toEqual(groups);
  });

  it('cấu hình cũ (chưa có điều kiện) đọc vẫn như trước', () => {
    const old = { order: ['active'], enabled: ['active'], known: [], custom: [{ id: 'custom-x', name: 'Cũ', role: 'manage', status: 'any' }] };
    const custom = resolveProjectTabs(parseProjectTabConfig(old)).find((entry) => entry.id === 'custom-x');
    expect(custom).toMatchObject({ role: 'manage', status: 'any' });
    expect(custom?.groups).toBeUndefined();
  });
});
