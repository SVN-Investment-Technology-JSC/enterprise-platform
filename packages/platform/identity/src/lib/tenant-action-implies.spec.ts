import {
  TENANT_ACTION_IMPLIES,
  TENANT_PERMISSION_ACTIONS,
  expandTenantActions,
  tenantActionHeld,
  tenantModulePermissions,
} from '@enterprise-platform/contracts-identity';

describe('luật manage bao hàm quyền hẹp', () => {
  const catalog = new Set<string>(TENANT_PERMISSION_ACTIONS.map((a) => a.key));

  it('mọi action trong bảng bao hàm đều có trong catalog', () => {
    for (const [manager, implied] of Object.entries(TENANT_ACTION_IMPLIES)) {
      expect(catalog.has(manager)).toBe(true);
      for (const key of implied) expect(catalog.has(key)).toBe(true);
    }
  });

  it('expandTenantActions và tenantActionHeld cho cùng kết quả', () => {
    for (const [manager, implied] of Object.entries(TENANT_ACTION_IMPLIES)) {
      const effective = expandTenantActions([manager]);
      for (const key of implied) {
        expect(effective).toContain(key);
        expect(tenantActionHeld([manager], key)).toBe(true);
      }
    }
  });

  it('workspace.manage không kéo theo quyền xóa tài liệu', () => {
    expect(expandTenantActions(['workspace.manage'])).not.toContain(
      'workspace.document.delete',
    );
    expect(tenantActionHeld(['workspace.manage'], 'workspace.document.delete')).toBe(
      false,
    );
    expect(
      tenantActionHeld(['workspace.document.delete'], 'workspace.document.delete'),
    ).toBe(true);
  });

  it('workspace.project.admin chỉ kéo theo xem và ghi công việc', () => {
    const effective = expandTenantActions(['workspace.project.admin']);
    expect(effective).toEqual(
      expect.arrayContaining(['workspace.read', 'workspace.task.write']),
    );
    for (const key of [
      'workspace.manage',
      'workspace.document.write',
      'workspace.document.delete',
      'workspace.project.create',
    ]) {
      expect(effective).not.toContain(key);
      expect(tenantActionHeld(['workspace.project.admin'], key)).toBe(false);
    }
  });

  it.each([
    ['crm.manage', 'crm.order.credit.approve'],
    ['crm.read.all', 'crm.receivable.adjustment.approve'],
    ['finance.manage', 'finance.receipt.reverse'],
    ['finance.manage', 'finance.payment.reverse'],
    ['finance.manage', 'finance.transfer.reverse'],
    ['finance.payment.approve', 'finance.payment.reverse'],
    ['shared.manage', 'shared.trash.purge'],
    ['shared.document.write', 'shared.nas.delete'],
    ['correspondence.manage', 'correspondence.letter.delete'],
  ])('%s không cấp %s', (existing, sensitive) => {
    expect(catalog.has(sensitive)).toBe(true);
    expect(expandTenantActions([existing])).not.toContain(sensitive);
    expect(tenantActionHeld([existing], sensitive)).toBe(false);
  });

  it('quyền hẹp không kéo ngược lên manage', () => {
    expect(tenantActionHeld(['inventory.read'], 'inventory.manage')).toBe(false);
    expect(
      tenantActionHeld(['inventory.transaction.write'], 'inventory.read'),
    ).toBe(false);
  });
});

describe('tenantModulePermissions', () => {
  it('lấy action theo tiền tố của module, gồm cả action mới thêm', () => {
    expect(tenantModulePermissions('inventory')).toEqual(
      expect.arrayContaining([
        'inventory.read',
        'inventory.stocktake.create',
        'inventory.stocktake.approve',
      ]),
    );
    expect(tenantModulePermissions('inventory')).not.toContain('module.access');
  });

  it('module có cổng vào thì nhận module.access', () => {
    for (const module of ['assistant', 'hrm', 'procedure-engine', 'social', 'workspace'])
      expect(tenantModulePermissions(module)).toContain('module.access');
    expect(tenantModulePermissions('assistant')).toEqual(['module.access']);
  });

  it('module lạ không có quyền nào', () => {
    expect(tenantModulePermissions('unknown')).toEqual([]);
  });
});
