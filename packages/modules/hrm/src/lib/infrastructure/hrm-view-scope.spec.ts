import { HrmApprovalPolicyService, type HrmOrgScopePort } from './hrm-approval-policy.js';

const snapshot = {
  units: [
    { id: 'mn', typeCategory: 'unit' },
    { id: 'tn', typeCategory: 'unit' },
    { id: 'pos-boss', typeCategory: 'position', parentId: 'mn' },
    { id: 'pos-staff', typeCategory: 'position', parentId: 'mn', reportsToPositionId: 'pos-boss' },
    { id: 'pos-tn', typeCategory: 'position', parentId: 'tn' },
  ],
  members: [
    { userId: 'boss', unitId: 'pos-boss', positionId: 'pos-boss', isHead: true },
    { userId: 'staff', unitId: 'pos-staff', positionId: 'pos-staff' },
    { userId: 'assistant', unitId: 'pos-staff', positionId: 'pos-staff' },
    { userId: 'tn-staff', unitId: 'pos-tn', positionId: 'pos-tn' },
  ],
};

const service = (read?: HrmOrgScopePort['orgSnapshot']) =>
  new HrmApprovalPolicyService({
    subordinateUserIds: async () => new Set<string>(),
    orgSnapshot: read as HrmOrgScopePort['orgSnapshot'],
  });

const ctx = (scopes?: object) =>
  ({
    pool: {} as never,
    tenantId: 't1',
    principal: { userId: 'assistant', permissionScopes: scopes as never },
  });

describe('HrmApprovalPolicyService.viewScopeFilter', () => {
  it('theo đơn vị đích danh: gồm người của đơn vị đó và chính mình', async () => {
    const filter = await service(async () => snapshot as never).viewScopeFilter(
      ctx({ 'hrm.request.view_scope': [{ mode: 'sources', sources: [{ kind: 'units', unitIds: ['tn'] }] }] }),
      'lr',
      4,
    );
    expect(filter.sql).toContain('lr.employee_id IN');
    expect(filter.sql).toContain('$4::uuid[]');
    expect([...(filter.params[0] as string[])].sort()).toEqual(['assistant', 'tn-staff']);
  });

  it('theo cấp dưới của sếp: trợ lý xem theo sếp', async () => {
    const filter = await service(async () => snapshot as never).viewScopeFilter(
      ctx({ 'hrm.request.view_scope': [{ mode: 'sources', sources: [{ kind: 'reports_of', userId: 'boss' }] }] }),
      'ot_requests',
      6,
    );
    expect([...(filter.params[0] as string[])].sort()).toEqual(['assistant', 'staff']);
  });

  it('toàn công ty thì không lọc; chưa cấu hình phạm vi thì chỉ đơn của mình', async () => {
    const all = await service(async () => snapshot as never).viewScopeFilter(
      ctx({ 'hrm.request.view_scope': [{ mode: 'all' }] }),
      'lr',
      4,
    );
    expect(all.sql).toBe('TRUE');
    const none = await service(async () => snapshot as never).viewScopeFilter(ctx(), 'lr', 4);
    expect(none.params[0]).toEqual(['assistant']);
  });

  it('không đọc được sơ đồ tổ chức thì không nới, chỉ đơn của mình', async () => {
    const filter = await service(async () => {
      throw new Error('down');
    }).viewScopeFilter(
      ctx({ 'hrm.request.view_scope': [{ mode: 'sources', sources: [{ kind: 'units', unitIds: ['tn'] }] }] }),
      'lr',
      4,
    );
    expect(filter.params[0]).toEqual(['assistant']);
  });
});
