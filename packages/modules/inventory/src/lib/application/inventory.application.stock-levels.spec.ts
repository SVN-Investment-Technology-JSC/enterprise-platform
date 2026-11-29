import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

const manager: InventoryActor = { tenantId: 't1', userId: 'u1', displayName: 'Quản lý kho', canManage: true };
const existing = { code: 'M1', name: 'Vật tư', unit: 'Cái', kind: 'STOCK', minStock: 5, maxStock: 100, isActive: true };

function build(updated: Record<string, unknown> = existing) {
  const levels = { onLevelsChanged: jest.fn().mockResolvedValue(undefined) };
  const material = {
    findAnyByCode: jest.fn().mockResolvedValue(existing),
    update: jest.fn().mockResolvedValue(updated),
  };
  const app = new InventoryApplication(
    { material } as unknown as InventoryStore,
    {} as StockDocumentStore,
    undefined,
    undefined,
    levels,
  );
  return { app, levels, material };
}

describe('đổi định mức tồn kiểm lại cảnh báo sắp hết', () => {
  it('đổi tối thiểu: kiểm lại một lần sau khi lưu', async () => {
    const { app, levels } = build({ ...existing, minStock: 20 });
    await app.updateMaterial(manager, 'M1', { minStock: 20 });
    expect(levels.onLevelsChanged).toHaveBeenCalledWith('t1', 'M1');
  });

  it('đổi tối đa cũng kiểm lại (service tự chống phát trùng)', async () => {
    const { app, levels } = build();
    await app.updateMaterial(manager, 'M1', { maxStock: 200 });
    expect(levels.onLevelsChanged).toHaveBeenCalledTimes(1);
  });

  it('sửa trường khác không kiểm lại', async () => {
    const { app, levels } = build();
    await app.updateMaterial(manager, 'M1', { name: 'Tên mới' });
    expect(levels.onLevelsChanged).not.toHaveBeenCalled();
  });

  it('tối thiểu lớn hơn tối đa bị từ chối trước khi lưu và không kiểm lại', async () => {
    const { app, levels, material } = build();
    await expect(app.updateMaterial(manager, 'M1', { minStock: 500 })).rejects.toBeDefined();
    expect(material.update).not.toHaveBeenCalled();
    expect(levels.onLevelsChanged).not.toHaveBeenCalled();
  });

  it('không có bộ kiểm lại (đường dựng cũ) vẫn lưu bình thường', async () => {
    const material = { findAnyByCode: jest.fn().mockResolvedValue(existing), update: jest.fn().mockResolvedValue(existing) };
    const app = new InventoryApplication({ material } as unknown as InventoryStore, {} as StockDocumentStore);
    await expect(app.updateMaterial(manager, 'M1', { minStock: 6 })).resolves.toBeDefined();
  });
});
