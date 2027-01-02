import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

const writer: InventoryActor = { tenantId: 't1', userId: 'u1', displayName: 'Quản lý bảo trì', canManage: false, canWriteAssets: true, canWriteCost: false };
const existing = { id: 'a1', code: 'TB-001', name: 'Inverter 1', status: 'OPERATING' };
const input = { code: 'TB-002', name: 'Inverter 2', type: 'EQUIPMENT' as const };

function setup(current: unknown = existing) {
  const asset = {
    findAnyByCode: jest.fn().mockResolvedValue(current),
    create: jest.fn().mockResolvedValue({ ...existing, code: 'TB-002' }),
    update: jest.fn().mockResolvedValue(existing),
    countChildren: jest.fn().mockResolvedValue(0),
  };
  const bom = { add: jest.fn().mockResolvedValue({ id: 'b1' }), remove: jest.fn().mockResolvedValue(true) };
  const custody = { find: jest.fn().mockResolvedValue(null) };
  const app = new InventoryApplication({ asset, bom, custody } as unknown as InventoryStore, {} as StockDocumentStore);
  return { app, asset, bom };
}

describe('InventoryApplication: quyền khai, sửa thiết bị (inventory.asset.write)', () => {
  it('khai, sửa thiết bị và phụ tùng được dù không có quyền quản lý kho', async () => {
    const fresh = setup(null);
    await fresh.app.createAsset(writer, input);
    expect(fresh.asset.create).toHaveBeenCalledTimes(1);
    const { app, asset, bom } = setup();
    await app.updateAsset(writer, 'TB-001', { name: 'Tên mới', status: 'MAINTENANCE' });
    await app.addAssetBom(writer, 'TB-001', { materialCode: 'VT-1', standardQuantity: 2 });
    await app.removeAssetBom(writer, 'TB-001', 'b1');
    expect(asset.update).toHaveBeenCalledTimes(1);
    expect(bom.add).toHaveBeenCalledTimes(1);
    expect(bom.remove).toHaveBeenCalledTimes(1);
  });

  it('không có quyền thì không khai thiết bị, phụ tùng được', async () => {
    const { app, asset, bom } = setup(null);
    const keeper: InventoryActor = { ...writer, canWriteAssets: false, canWriteMaterials: true, canWriteTransactions: true };
    await expect(app.createAsset(keeper, input)).rejects.toThrow('Bạn không có quyền khai, sửa thiết bị.');
    await expect(app.addAssetBom(keeper, 'TB-001', { materialCode: 'VT-1', standardQuantity: 1 })).rejects.toThrow('Bạn không có quyền khai, sửa thiết bị.');
    await expect(app.removeAssetBom(keeper, 'TB-001', 'b1')).rejects.toThrow('Bạn không có quyền khai, sửa thiết bị.');
    expect(asset.create).not.toHaveBeenCalled();
    expect(bom.add).not.toHaveBeenCalled();
    expect(bom.remove).not.toHaveBeenCalled();
  });

  it('không thanh lý, dùng lại (kể cả qua đường sửa) hay đặt giá nhập được', async () => {
    const { app, asset } = setup();
    await expect(app.retireAsset(writer, 'TB-001')).rejects.toThrow('Bạn không có quyền sửa danh mục kho.');
    await expect(app.updateAsset(writer, 'TB-001', { status: 'DISPOSED' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(app.updateAsset(writer, 'TB-001', { purchasePrice: 5 })).rejects.toMatchObject({ statusCode: 403 });
    const disposed = setup({ ...existing, status: 'DISPOSED' });
    await expect(disposed.app.updateAsset(writer, 'TB-001', { status: 'OPERATING' })).rejects.toMatchObject({ statusCode: 403 });
    expect(asset.update).not.toHaveBeenCalled();
    expect(disposed.asset.update).not.toHaveBeenCalled();
    // Gửi lại đúng trạng thái đang có không tính là đổi.
    await expect(disposed.app.updateAsset(writer, 'TB-001', { name: 'A', status: 'DISPOSED' })).resolves.toBeDefined();
  });

  it('cờ bỏ trống thì suy theo canManage; quản lý kho vẫn thanh lý được', async () => {
    const { app, asset } = setup();
    const manager: InventoryActor = { ...writer, canManage: true, canWriteAssets: undefined };
    await app.updateAsset(manager, 'TB-001', { status: 'DISPOSED' });
    await app.addAssetBom(manager, 'TB-001', { materialCode: 'VT-1', standardQuantity: 1 });
    expect(asset.update).toHaveBeenCalledTimes(1);
  });
});
