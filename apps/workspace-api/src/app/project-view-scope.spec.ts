import { OrganizationScopeReader, projectViewScopeResolver } from './project-view-scope.js';

const payload = {
  units: [
    { id: 'vp', typeCategory: 'unit' },
    { id: 'pos-head', typeCategory: 'position', parentId: 'vp' },
    { id: 'pos-staff', typeCategory: 'position', parentId: 'vp', reportsToPositionId: 'pos-head' },
  ],
  members: [
    { userId: 'head', unitId: 'pos-head', positionId: 'pos-head', isHead: true },
    { userId: 'staff', unitId: 'pos-staff', positionId: 'pos-staff' },
  ],
};

const reader = (ok = true) =>
  new OrganizationScopeReader('http://org', 'token', (async () =>
    ok ? ({ ok: true, json: async () => payload } as Response) : ({ ok: false } as Response)) as typeof fetch);

describe('projectViewScopeResolver', () => {
  const scopes = { 'workspace.project.view_scope': [{ mode: 'sources' as const, sources: [{ kind: 'reports' as const }] }] };

  it('không được cấp action thì không có phạm vi', () => {
    expect(projectViewScopeResolver(reader(), 't', 'head', ['workspace.read'], scopes)).toBeUndefined();
  });

  it('chưa cấu hình phạm vi (theo quy tắc hiện tại) thì không nới thêm', () => {
    expect(projectViewScopeResolver(reader(), 't', 'head', ['workspace.project.view_scope'], undefined)).toBeUndefined();
  });

  it('theo cấp dưới: trả người báo cáo cho mình', async () => {
    const resolve = projectViewScopeResolver(reader(), 't', 'head', ['workspace.project.view_scope'], scopes);
    const scope = await resolve?.();
    expect([...(scope?.userIds ?? [])]).toEqual(['staff']);
  });

  it('không đọc được sơ đồ tổ chức thì rỗng, không nới', async () => {
    const resolve = projectViewScopeResolver(reader(false), 't', 'head', ['workspace.project.view_scope'], scopes);
    const scope = await resolve?.();
    expect(scope?.userIds.size).toBe(0);
    expect(scope?.unitIds.size).toBe(0);
  });
});
