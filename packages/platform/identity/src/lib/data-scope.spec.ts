import {
  buildPermissionScopes,
  concreteDataScope,
  dataScopeFor,
  dataScopeOrgFromPayload,
  mergeDataScopeSpecs,
  parseDataScopeSpec,
  type DataScopeOrg,
  type PermissionScopes,
} from '@enterprise-platform/contracts-identity';

describe('mergeDataScopeSpecs', () => {
  it('chưa cấu hình thì theo quy tắc phân hệ, không bao giờ tự thành toàn công ty', () => {
    expect(mergeDataScopeSpecs([])).toEqual({ all: false, moduleDefault: true, sources: [] });
  });

  it('có một lần cấp toàn công ty thì toàn công ty', () => {
    const merged = mergeDataScopeSpecs([
      { mode: 'sources', sources: [{ kind: 'reports' }] },
      { mode: 'all' },
    ]);
    expect(merged).toEqual({ all: true, moduleDefault: false, sources: [] });
  });

  it('hợp các nguồn từ nhiều vai trò và gộp trùng', () => {
    const merged = mergeDataScopeSpecs([
      { mode: 'sources', sources: [{ kind: 'reports' }, { kind: 'units', unitIds: ['b', 'a'] }] },
      { mode: 'sources', sources: [{ kind: 'reports' }, { kind: 'units', unitIds: ['c', 'a'] }] },
    ]);
    expect(merged.all).toBe(false);
    expect(merged.moduleDefault).toBe(false);
    expect(merged.sources).toEqual([{ kind: 'reports' }, { kind: 'units', unitIds: ['a', 'b', 'c'] }]);
  });

  it('quy tắc phân hệ cộng với nguồn chỉ định, không nuốt nhau', () => {
    const merged = mergeDataScopeSpecs([{ mode: 'module_default' }, { mode: 'sources', sources: [{ kind: 'own_unit' }] }]);
    expect(merged).toEqual({ all: false, moduleDefault: true, sources: [{ kind: 'own_unit' }] });
  });
});

describe('dataScopeFor: quyền bao hàm giữ phạm vi của action nguồn', () => {
  // `inventory.transaction.write` kéo theo `inventory.read` (TENANT_ACTION_IMPLIES).
  const scopes: PermissionScopes = {
    'inventory.transaction.write': [{ mode: 'sources', sources: [{ kind: 'own_unit' }] }],
  };

  it('quyền hẹp suy ra từ quyền ghi chỉ có phạm vi của quyền ghi', () => {
    expect(dataScopeFor(scopes, 'inventory.read')).toEqual({
      all: false,
      moduleDefault: false,
      sources: [{ kind: 'own_unit' }],
    });
  });

  it('quyền đọc cấp riêng cộng thêm phạm vi của chính nó (hợp theo action)', () => {
    const merged = dataScopeFor(
      { ...scopes, 'inventory.read': [{ mode: 'sources', sources: [{ kind: 'self' }] }] },
      'inventory.read',
    );
    expect(merged.sources).toEqual([{ kind: 'self' }, { kind: 'own_unit' }]);
  });

  it('quyền đọc toàn công ty không làm quyền ghi rộng ra', () => {
    const wide: PermissionScopes = { ...scopes, 'inventory.read': [{ mode: 'all' }] };
    expect(dataScopeFor(wide, 'inventory.read').all).toBe(true);
    expect(dataScopeFor(wide, 'inventory.transaction.write')).toEqual({
      all: false,
      moduleDefault: false,
      sources: [{ kind: 'own_unit' }],
    });
  });

  it('không có dữ liệu phạm vi thì theo quy tắc phân hệ', () => {
    expect(dataScopeFor(undefined, 'inventory.read').moduleDefault).toBe(true);
  });
});

describe('parseDataScopeSpec', () => {
  it('nhận các dạng hợp lệ', () => {
    expect(parseDataScopeSpec({ mode: 'module_default' })).toEqual({ mode: 'module_default' });
    expect(parseDataScopeSpec({ mode: 'all' })).toEqual({ mode: 'all' });
    expect(
      parseDataScopeSpec({
        mode: 'sources',
        sources: [{ kind: 'units', unitIds: ['b', 'a', 'a'] }, { kind: 'reports_of', userId: 'u1' }, { kind: 'self' }],
      }),
    ).toEqual({
      mode: 'sources',
      sources: [{ kind: 'self' }, { kind: 'units', unitIds: ['a', 'b'] }, { kind: 'reports_of', userId: 'u1' }],
    });
  });

  it.each([
    null,
    'all',
    {},
    { mode: 'everything' },
    { mode: 'sources' },
    { mode: 'sources', sources: [] },
    { mode: 'sources', sources: [{ kind: 'nope' }] },
    { mode: 'sources', sources: [{ kind: 'units', unitIds: [] }] },
    { mode: 'sources', sources: [{ kind: 'units', unitIds: [1] }] },
    { mode: 'sources', sources: [{ kind: 'reports_of' }] },
  ])('từ chối dữ liệu hỏng %j', (value) => {
    expect(parseDataScopeSpec(value)).toBeNull();
  });
});

describe('concreteDataScope', () => {
  // Phòng A (a) có phòng con A1 (a1). Phòng B (b) tách riêng.
  // truongA đứng đầu A; nvA1 ở A1; nvA ở A nhưng báo cáo cho người phòng B; nvB ở B báo cáo cho truongA.
  const reports: Record<string, string[]> = { truongA: ['nvB', 'nvA1'], giamdoc: ['truongA', 'truongB'] };
  const org: DataScopeOrg = {
    units: [
      { id: 'a' },
      { id: 'a1', parentId: 'a' },
      { id: 'b' },
    ],
    members: [
      { userId: 'truongA', unitId: 'a', isHead: true },
      { userId: 'nvA', unitId: 'a' },
      { userId: 'nvA1', unitId: 'a1' },
      { userId: 'truongB', unitId: 'b', isHead: true },
      { userId: 'nvB', unitId: 'b' },
      { userId: 'tro-ly', unitId: 'b' },
    ],
    reportsOf: (userId) => new Set(reports[userId] ?? []),
  };

  const resolve = (actor: string, ...specs: Parameters<typeof mergeDataScopeSpecs>[0]) =>
    concreteDataScope(mergeDataScopeSpecs(specs), actor, org);

  it('toàn công ty không cần tập cụ thể', () => {
    const scope = resolve('tro-ly', { mode: 'all' });
    expect(scope.all).toBe(true);
    expect(scope.userIds.size).toBe(0);
  });

  it('cấp dưới theo "Báo cáo cho" và phòng là hai tập giao nhau, không chứa nhau', () => {
    const onlyReports = resolve('truongA', { mode: 'sources', sources: [{ kind: 'reports' }] });
    expect([...onlyReports.userIds].sort()).toEqual(['nvA1', 'nvB']);

    const onlyUnit = resolve('truongA', { mode: 'sources', sources: [{ kind: 'led_unit_tree' }] });
    expect([...onlyUnit.userIds].sort()).toEqual(['nvA', 'nvA1', 'truongA']);
    expect([...onlyUnit.unitIds].sort()).toEqual(['a', 'a1']);

    const both = resolve('truongA', {
      mode: 'sources',
      sources: [{ kind: 'reports' }, { kind: 'led_unit_tree' }],
    });
    // nvB (phòng B, báo cáo cho truongA) và nvA (phòng A, báo cáo cho người khác) đều được thấy.
    expect([...both.userIds].sort()).toEqual(['nvA', 'nvA1', 'nvB', 'truongA']);
  });

  it('phòng của mình không gồm phòng con, cây phòng thì gồm', () => {
    const own = resolve('nvA', { mode: 'sources', sources: [{ kind: 'own_unit' }] });
    expect([...own.userIds].sort()).toEqual(['nvA', 'truongA']);
    const tree = resolve('nvA', { mode: 'sources', sources: [{ kind: 'own_unit_tree' }] });
    expect([...tree.userIds].sort()).toEqual(['nvA', 'nvA1', 'truongA']);
  });

  it('nguồn "đơn vị làm trưởng" không cho gì khi người đó không là trưởng đơn vị nào', () => {
    const scope = resolve('nvA', { mode: 'sources', sources: [{ kind: 'led_unit_tree' }] });
    expect(scope.userIds.size).toBe(0);
    expect(scope.unitIds.size).toBe(0);
  });

  it('trợ lý xem theo cấp dưới của giám đốc, không gồm giám đốc', () => {
    const scope = resolve('tro-ly', { mode: 'sources', sources: [{ kind: 'reports_of', userId: 'giamdoc' }] });
    expect([...scope.userIds].sort()).toEqual(['truongA', 'truongB']);
  });

  it('đơn vị chỉ định gồm cả đơn vị con', () => {
    const scope = resolve('tro-ly', { mode: 'sources', sources: [{ kind: 'units', unitIds: ['a'] }] });
    expect([...scope.userIds].sort()).toEqual(['nvA', 'nvA1', 'truongA']);
  });

  it('chỉ mình', () => {
    const scope = resolve('nvA', { mode: 'sources', sources: [{ kind: 'self' }] });
    expect([...scope.userIds]).toEqual(['nvA']);
  });

  it('dữ liệu đơn vị có vòng lặp không treo', () => {
    const cyclic: DataScopeOrg = {
      ...org,
      units: [
        { id: 'x', parentId: 'y' },
        { id: 'y', parentId: 'x' },
      ],
      members: [{ userId: 'u', unitId: 'x', isHead: true }],
    };
    const scope = concreteDataScope(
      mergeDataScopeSpecs([{ mode: 'sources', sources: [{ kind: 'led_unit_tree' }] }]),
      'u',
      cyclic,
    );
    expect([...scope.unitIds].sort()).toEqual(['x', 'y']);
  });

  it('giữ cờ quy tắc phân hệ để phân hệ cộng phạm vi mặc định của nó', () => {
    const scope = resolve('nvA', { mode: 'module_default' }, { mode: 'sources', sources: [{ kind: 'self' }] });
    expect(scope.moduleDefault).toBe(true);
    expect([...scope.userIds]).toEqual(['nvA']);
  });
});

describe('buildPermissionScopes', () => {
  const scopable = new Set(['workspace.project.view_scope']);

  it('chỉ giữ action nhận phạm vi và gộp các lần cấp theo action', () => {
    const result = buildPermissionScopes(
      [
        { actionKey: 'workspace.project.view_scope', scope: { mode: 'all' } },
        { actionKey: 'workspace.project.view_scope', scope: { mode: 'sources', sources: [{ kind: 'reports' }] } },
        { actionKey: 'workspace.read', scope: { mode: 'all' } },
      ],
      scopable,
    );
    expect(Object.keys(result)).toEqual(['workspace.project.view_scope']);
    expect(result['workspace.project.view_scope']).toHaveLength(2);
  });

  it('dòng không có phạm vi hoặc phạm vi hỏng thành quy tắc phân hệ, không nới thành toàn công ty', () => {
    const result = buildPermissionScopes(
      [
        { actionKey: 'workspace.project.view_scope', scope: null },
        { actionKey: 'workspace.project.view_scope', scope: { mode: 'sources', sources: [{ kind: 'nope' }] } },
      ],
      scopable,
    );
    expect(result['workspace.project.view_scope']).toEqual([{ mode: 'module_default' }, { mode: 'module_default' }]);
    expect(dataScopeFor(result, 'workspace.project.view_scope')).toEqual({
      all: false,
      moduleDefault: true,
      sources: [],
    });
  });
});

describe('dataScopeOrgFromPayload', () => {
  const payload = {
    units: [
      { id: 'vp', name: 'VP', typeCategory: 'unit', parentId: 'cty' },
      { id: 'cty', name: 'Cty', typeCategory: 'unit' },
      { id: 'pos-head', typeCategory: 'position', parentId: 'vp', reportsToPositionId: 'pos-tgd' },
      { id: 'pos-staff', typeCategory: 'position', parentId: 'vp', reportsToPositionId: 'pos-head' },
      { id: 'pos-tgd', typeCategory: 'position', parentId: 'cty' },
    ],
    members: [
      { userId: 'tgd', unitId: 'pos-tgd', positionId: 'pos-tgd', isHead: true },
      { userId: 'head', unitId: 'pos-head', positionId: 'pos-head', isHead: true },
      { userId: 'staff', unitId: 'pos-staff', positionId: 'pos-staff' },
      { userId: 'assistant', unitId: 'pos-staff', positionId: 'pos-staff' },
    ],
  };

  it('đưa chức danh về đơn vị gần nhất và tính cấp dưới theo Báo cáo cho', () => {
    const org = dataScopeOrgFromPayload(payload);
    expect(org.members.find((m) => m.userId === 'staff')?.unitId).toBe('vp');
    expect([...org.reportsOf('head')].sort()).toEqual(['assistant', 'staff']);
    expect([...org.reportsOf('tgd')].sort()).toEqual(['assistant', 'head', 'staff']);
    expect(org.reportsOf('staff').size).toBe(0);
  });

  it('phòng ban của trưởng phòng gồm cả người không báo cáo trực tiếp', () => {
    const org = dataScopeOrgFromPayload(payload);
    const scope = concreteDataScope(
      { all: false, moduleDefault: false, sources: [{ kind: 'own_unit_tree' }] },
      'assistant',
      org,
    );
    expect([...scope.unitIds]).toEqual(['vp']);
    expect([...scope.userIds].sort()).toEqual(['assistant', 'head', 'staff']);
  });

  it('payload lạ thì rỗng, không vỡ', () => {
    const org = dataScopeOrgFromPayload('x');
    expect(org.units).toEqual([]);
    expect(org.reportsOf('a').size).toBe(0);
  });
});
