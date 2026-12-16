import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import { CrmOrganizationUnavailableError } from '../domain/crm.error.js';
import type { ReportingLineSnapshot } from '../domain/reporting-line.js';
import type { CrmActor } from './crm-actor.js';
import { branchOnlyOwner, CrmDataScopeService, everythingScopes, scopeIncludes, type CrmBranchScopeReader } from './data-scope.js';
import type { ReportingLineReader } from './organization-scope.port.js';

const SNAPSHOT: ReportingLineSnapshot = {
  positions: [
    { id: 'TP', reportsToPositionId: null },
    { id: 'NV', reportsToPositionId: 'TP' },
  ],
  assignments: [
    { userId: 'truong-nhom', positionId: 'TP' },
    { userId: 'nv-b', positionId: 'NV' },
    { userId: 'nv-a', positionId: 'NV' },
  ],
};

function actor(userId: string, over: Partial<CrmActor> = {}): CrmActor {
  return { ...CRM_NO_CAPABILITIES, tenantId: 't1', userId, displayName: userId, ...over };
}

function reader(result: ReportingLineSnapshot | Error) {
  const snapshot = jest.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { reader: { snapshot } satisfies ReportingLineReader, snapshot };
}

describe('CrmDataScopeService', () => {
  it.each([
    ['crm.read.all', { canReadAll: true }],
    ['crm.manage', { canManage: true }],
    ['quản trị tenant', { isTenantAdmin: true }],
  ])('%s thì thấy toàn bộ, không hỏi Tenant Core', async (_label, flags) => {
    const { reader: port, snapshot } = reader(new Error('không được gọi'));
    await expect(new CrmDataScopeService(port).resolve(actor('u', flags))).resolves.toEqual({ kind: 'all' });
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('người có cấp dưới thấy mình và nhóm', async () => {
    const { reader: port, snapshot } = reader(SNAPSHOT);
    await expect(new CrmDataScopeService(port).resolve(actor('truong-nhom'))).resolves.toEqual({
      kind: 'users',
      userIds: ['truong-nhom', 'nv-a', 'nv-b'],
      selfUserId: 'truong-nhom',
    });
    expect(snapshot).toHaveBeenCalledWith('t1');
  });

  it('người không có cấp dưới chỉ thấy của mình', async () => {
    const { reader: port } = reader(SNAPSHOT);
    await expect(new CrmDataScopeService(port).resolve(actor('nv-a'))).resolves.toEqual({
      kind: 'users',
      userIds: ['nv-a'],
      selfUserId: 'nv-a',
    });
  });

  it('Tenant Core lỗi thì 503, không mở rộng phạm vi', async () => {
    const { reader: port } = reader(new CrmOrganizationUnavailableError());
    await expect(new CrmDataScopeService(port).resolve(actor('nv-a'))).rejects.toMatchObject({
      statusCode: 503,
      code: 'ORGANIZATION_UNAVAILABLE',
    });
  });
});

describe('scopeIncludes', () => {
  it('toàn bộ thì gồm cả bản ghi chưa có người phụ trách', () => {
    expect(scopeIncludes({ kind: 'all' }, null)).toBe(true);
  });

  it('danh sách người thì chỉ gồm người trong danh sách', () => {
    const scope = { kind: 'users', userIds: ['a', 'b'] } as const;
    expect(scopeIncludes(scope, 'a')).toBe(true);
    expect(scopeIncludes(scope, 'c')).toBe(false);
    expect(scopeIncludes(scope, null)).toBe(false);
  });
});

describe('phạm vi xem theo nhánh (đọc tách khỏi ghi)', () => {
  function branchReader(ids: readonly string[] | null) {
    const branchUserIds = jest.fn(async () => ids);
    return { reader: { branchUserIds } satisfies CrmBranchScopeReader, branchUserIds };
  }

  it('đọc = ghi ∪ nhánh; ghi giữ nguyên quy tắc "Báo cáo cho"', async () => {
    const { reader: port } = reader(SNAPSHOT);
    const { reader: branches, branchUserIds } = branchReader(['nv-x', 'nv-a', 'nv-y']);
    const service = new CrmDataScopeService(port, branches);
    const access = await service.access(actor('nv-a'), 'crm.customer');
    expect(access.write).toEqual({ kind: 'users', userIds: ['nv-a'], selfUserId: 'nv-a' });
    expect(access.read).toEqual({ kind: 'users', userIds: ['nv-a', 'nv-x', 'nv-y'], selfUserId: 'nv-a' });
    expect(access.widened).toBe(true);
    expect(branchUserIds).toHaveBeenCalledWith('t1', 'nv-a', 'crm.customer');
    await expect(service.resolve(actor('nv-a'))).resolves.toEqual(access.write);
    expect(branchOnlyOwner(access, 'nv-x')).toBe(true);
    expect(branchOnlyOwner(access, 'nv-a')).toBe(false);
  });

  it('không có phạm vi nhánh, hay nhánh không thêm ai: đọc = ghi, không mở rộng', async () => {
    const { reader: port } = reader(SNAPSHOT);
    for (const ids of [null, [], ['nv-a', 'nv-b']]) {
      const access = await new CrmDataScopeService(port, branchReader(ids).reader).access(actor('truong-nhom'), 'crm.order');
      expect(access.widened).toBe(false);
      expect(access.read).toBe(access.write);
    }
  });

  it('thấy toàn bộ thì không hỏi phạm vi nhánh', async () => {
    const { reader: port } = reader(SNAPSHOT);
    const { reader: branches, branchUserIds } = branchReader(['nv-x']);
    const access = await new CrmDataScopeService(port, branches).access(actor('u', { canReadAll: true }), 'crm.opportunity');
    expect(access).toEqual({ read: { kind: 'all' }, write: { kind: 'all' }, widened: false });
    expect(branchUserIds).not.toHaveBeenCalled();
  });

  it('danh sách chỉ mở theo nhánh khi màn duyệt xin (includeBranch); ô chọn giữ phạm vi ghi', async () => {
    const { reader: port } = reader(SNAPSHOT);
    const { reader: branches, branchUserIds } = branchReader(['nv-x']);
    const service = new CrmDataScopeService(port, branches);
    expect((await service.listAccess(actor('nv-a'), 'crm.customer', undefined)).read).toEqual({ kind: 'users', userIds: ['nv-a'], selfUserId: 'nv-a' });
    expect((await service.listAccess(actor('nv-a'), 'crm.customer', 'false')).widened).toBe(false);
    expect(branchUserIds).not.toHaveBeenCalled();
    expect((await service.listAccess(actor('nv-a'), 'crm.customer', 'true')).read).toMatchObject({ userIds: ['nv-a', 'nv-x'] });
    expect((await service.listAccess(actor('nv-a'), 'crm.customer', true)).widened).toBe(true);
  });

  it('lối ghi: bản ghi chỉ thấy nhờ nhánh thì 403, không thấy thì để 404', async () => {
    const { reader: port } = reader(SNAPSHOT);
    const service = new CrmDataScopeService(port, branchReader(['nv-x']).reader);
    await expect(service.assertNotBranchOnly(actor('nv-a'), 'crm.customer', async () => ({ id: 'x' }))).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    await expect(service.assertNotBranchOnly(actor('nv-a'), 'crm.customer', async () => undefined)).resolves.toBeUndefined();
    // Không có phạm vi nhánh: không hỏi lại, giữ 404 như cũ.
    const probe = jest.fn(async () => ({ id: 'x' }));
    await new CrmDataScopeService(port).assertNotBranchOnly(actor('nv-a'), 'crm.customer', probe);
    expect(probe).not.toHaveBeenCalled();
  });

  it('phạm vi hệ thống thấy hết, không chặn', async () => {
    const scopes = everythingScopes();
    await expect(scopes.access(actor('u'), 'crm.order')).resolves.toMatchObject({ widened: false, read: { kind: 'all' } });
    await expect(scopes.assertNotBranchOnly(actor('u'), 'crm.order', async () => true)).resolves.toBeUndefined();
  });
});
