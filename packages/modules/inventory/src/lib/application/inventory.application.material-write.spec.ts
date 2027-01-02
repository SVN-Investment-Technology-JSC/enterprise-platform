import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

const writer: InventoryActor = { tenantId: 't1', userId: 'u1', displayName: 'Người khai mã', canManage: false, canWriteMaterials: true, canWriteCost: false };
const existing = { code: 'M1', name: 'Vật tư', unit: 'Cái', kind: 'STOCK', minStock: 0, maxStock: 100, isActive: true };
const input = { code: 'M2', name: 'Vật tư mới', category: 'SPARE_PART' as const, unit: 'Cái' };

function setup(current: unknown = existing) {
  const material = {
    findAnyByCode: jest.fn().mockResolvedValue(current),
    create: jest.fn().mockResolvedValue({ ...existing, code: 'M2' }),
    update: jest.fn().mockResolvedValue(existing),
    delete: jest.fn(),
    codesMatching: jest.fn().mockResolvedValue([]),
  };
  const app = new InventoryApplication(
    { material, settings: { get: jest.fn().mockResolvedValue(undefined) } } as unknown as InventoryStore,
    {} as StockDocumentStore,
  );
  return { app, material };
}

describe('InventoryApplication: quyền tạo, sửa mã vật tư (inventory.material.write)', () => {
  it('tạo, nhập Excel và sửa mã được dù không có quyền quản lý kho', async () => {
    const fresh = setup(undefined);
    fresh.material.findAnyByCode.mockResolvedValue(undefined);
    await fresh.app.createMaterial(writer, input);
    const result = await fresh.app.importMaterials(writer, { rows: [{ line: 2, ...input, code: 'M3' }] } as never);
    expect(result).toMatchObject({ created: 1, failures: [] });
    const { app, material } = setup();
    await app.updateMaterial(writer, 'M1', { name: 'Tên mới', minStock: 5 });
    expect(material.update).toHaveBeenCalledTimes(1);
  });

  it('không có quyền thì cả ba thao tác bị chặn, không ghi gì', async () => {
    const { app, material } = setup();
    const keeper: InventoryActor = { ...writer, canWriteMaterials: false, canWriteTransactions: true };
    await expect(app.createMaterial(keeper, input)).rejects.toThrow('Bạn không có quyền tạo, sửa mã vật tư.');
    await expect(app.importMaterials(keeper, { rows: [{ line: 2, ...input }] } as never)).rejects.toThrow('Bạn không có quyền tạo, sửa mã vật tư.');
    await expect(app.updateMaterial(keeper, 'M1', { name: 'X' })).rejects.toThrow('Bạn không có quyền tạo, sửa mã vật tư.');
    expect(material.create).not.toHaveBeenCalled();
    expect(material.update).not.toHaveBeenCalled();
  });

  it('không ngừng dùng, dùng lại (kể cả qua đường sửa), xoá mã hay đổi giá nhập được', async () => {
    const { app, material } = setup();
    await expect(app.retireMaterial(writer, 'M1')).rejects.toThrow('Bạn không có quyền sửa danh mục kho.');
    await expect(app.deleteMaterial({ ...writer, canDeleteMaterial: true }, 'M1')).rejects.toThrow('Bạn không có quyền sửa danh mục kho.');
    await expect(app.updateMaterial(writer, 'M1', { isActive: false })).rejects.toMatchObject({ statusCode: 403 });
    await expect(app.updateMaterial(writer, 'M1', { purchasePrice: 5 })).rejects.toMatchObject({ statusCode: 403 });
    const retired = setup({ ...existing, isActive: false });
    await expect(retired.app.updateMaterial(writer, 'M1', { isActive: true })).rejects.toMatchObject({ statusCode: 403 });
    expect(material.update).not.toHaveBeenCalled();
    expect(retired.material.update).not.toHaveBeenCalled();
    // Gửi lại đúng trạng thái đang có không tính là đổi.
    await expect(app.updateMaterial(writer, 'M1', { name: 'A', isActive: true })).resolves.toBeDefined();
  });

  it('xem được mã dự kiến khi tạo mặt hàng; không có quyền thì bị chặn', async () => {
    const { app } = setup(undefined);
    await expect(app.previewMaterialCode({ ...writer, canWriteMaterials: false }, 'GOODS')).rejects.toThrow('Bạn không có quyền tạo, sửa mã vật tư.');
    await expect(app.previewMaterialCode(writer, 'GOODS')).resolves.toEqual({ code: expect.any(String) });
  });

  it('cờ bỏ trống thì suy theo canManage như trước', async () => {
    const { app, material } = setup();
    await app.updateMaterial({ ...writer, canManage: true, canWriteMaterials: undefined }, 'M1', { isActive: false });
    expect(material.update).toHaveBeenCalledTimes(1);
  });
});
