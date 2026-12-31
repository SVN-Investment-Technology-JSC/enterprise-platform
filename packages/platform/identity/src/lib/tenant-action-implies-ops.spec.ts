import { expandTenantActions, tenantActionHeld } from '@enterprise-platform/contracts-identity';

describe('quyền Kho, Bảo trì, Tài chính: bao hàm quyền vào phân hệ và cấu hình duyệt tiền', () => {
  it('quyền ghi/duyệt của Kho kéo theo inventory.read (vai chỉ có quyền đó không còn bị 403 toàn bộ)', () => {
    for (const key of [
      'inventory.transaction.write',
      'inventory.stocktake.create',
      'inventory.stocktake.approve',
      'inventory.document.approve',
      'inventory.quality.write',
    ]) {
      expect(expandTenantActions([key])).toContain('inventory.read');
      expect(tenantActionHeld([key], 'inventory.read')).toBe(true);
    }
  });

  it('quyền ghi của Kho không kéo theo giá vốn, quản lý hay quyền duyệt khác', () => {
    expect(tenantActionHeld(['inventory.transaction.write'], 'inventory.cost.read')).toBe(false);
    expect(tenantActionHeld(['inventory.transaction.write'], 'inventory.manage')).toBe(false);
    expect(tenantActionHeld(['inventory.stocktake.create'], 'inventory.stocktake.approve')).toBe(false);
    expect(tenantActionHeld(['inventory.read'], 'inventory.cost.read')).toBe(false);
    // Quản lý kho vẫn gồm giá vốn (người đang giữ không mất gì).
    expect(tenantActionHeld(['inventory.manage'], 'inventory.cost.read')).toBe(true);
  });

  it('inventory.material.write: chỉ kéo theo quyền vào Kho; quản lý kho có sẵn', () => {
    expect(expandTenantActions(['inventory.material.write']).sort()).toEqual(['inventory.material.write', 'inventory.read']);
    expect(tenantActionHeld(['inventory.manage'], 'inventory.material.write')).toBe(true);
    expect(tenantActionHeld(['inventory.transaction.write', 'inventory.document.approve', 'inventory.cost.write'], 'inventory.material.write')).toBe(false);
  });

  it('inventory.asset.write: chỉ kéo theo quyền vào Kho; quản lý kho có sẵn; quyền Bảo trì không kéo theo', () => {
    expect(expandTenantActions(['inventory.asset.write']).sort()).toEqual(['inventory.asset.write', 'inventory.read']);
    expect(tenantActionHeld(['inventory.manage'], 'inventory.asset.write')).toBe(true);
    expect(tenantActionHeld(['maintenance.manage', 'inventory.material.write', 'inventory.transaction.write'], 'inventory.asset.write')).toBe(false);
  });

  it('inventory.cost.write: sửa giá nhập, giá vốn gồm xem giá vốn; quản lý kho có sẵn; xem giá vốn hay ghi phát sinh thì không kéo theo quyền sửa', () => {
    expect(tenantActionHeld(['inventory.cost.write'], 'inventory.cost.read')).toBe(true);
    expect(tenantActionHeld(['inventory.cost.write'], 'inventory.read')).toBe(true);
    expect(tenantActionHeld(['inventory.cost.write'], 'inventory.manage')).toBe(false);
    expect(tenantActionHeld(['inventory.cost.write'], 'inventory.transaction.write')).toBe(false);
    // Vai trò đang giữ quản lý kho không mất quyền.
    expect(tenantActionHeld(['inventory.manage'], 'inventory.cost.write')).toBe(true);
    expect(expandTenantActions(['inventory.manage'])).toEqual(expect.arrayContaining(['inventory.cost.read', 'inventory.cost.write']));
    expect(tenantActionHeld(['inventory.cost.read'], 'inventory.cost.write')).toBe(false);
    expect(tenantActionHeld(['inventory.transaction.write', 'inventory.stocktake.approve', 'inventory.document.approve'], 'inventory.cost.write')).toBe(false);
  });

  it('maintenance.occurrence.manage kéo theo maintenance.read; maintenance.manage vẫn gồm cả hai', () => {
    expect(expandTenantActions(['maintenance.occurrence.manage'])).toContain('maintenance.read');
    expect(expandTenantActions(['maintenance.manage'])).toEqual(
      expect.arrayContaining(['maintenance.read', 'maintenance.occurrence.manage']),
    );
  });

  it('cấu hình duyệt tiền: finance.settings.manage và finance.manage đã gồm finance.settings.approval; quyền riêng không kéo ngược', () => {
    expect(tenantActionHeld(['finance.settings.manage'], 'finance.settings.approval')).toBe(true);
    expect(tenantActionHeld(['finance.manage'], 'finance.settings.approval')).toBe(true);
    expect(tenantActionHeld(['finance.settings.approval'], 'finance.settings.manage')).toBe(false);
    expect(tenantActionHeld(['finance.books.lock'], 'finance.settings.approval')).toBe(false);
  });
});
