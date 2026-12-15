import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

const manager: InventoryActor = {
  tenantId: 't1',
  userId: 'u1',
  displayName: 'Quản lý kho',
  canManage: true,
  canWriteTransactions: true,
};

const existing = { code: 'M1', name: 'Vật tư', unit: 'Cái', minStock: 0, maxStock: 100 };

function appWith(material: Partial<InventoryStore['material']>) {
  return new InventoryApplication({ material } as unknown as InventoryStore, {} as StockDocumentStore);
}

describe('InventoryApplication đơn giá vật tư', () => {
  it('cập nhật đơn giá hợp lệ, kể cả 0, được chuyển xuống store', async () => {
    const update = jest.fn().mockResolvedValue({ ...existing, purchasePrice: 0 });
    const app = appWith({ findAnyByCode: jest.fn().mockResolvedValue(existing), update });

    await app.updateMaterial(manager, 'M1', { purchasePrice: 0 });
    await app.updateMaterial(manager, 'M1', { purchasePrice: 125000.5 });

    expect(update).toHaveBeenNthCalledWith(1, 't1', 'M1', { purchasePrice: 0 });
    expect(update).toHaveBeenNthCalledWith(2, 't1', 'M1', { purchasePrice: 125000.5 });
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'đơn giá %p bị từ chối trước khi chạm DB',
    async (price) => {
      const update = jest.fn();
      const findAnyByCode = jest.fn();
      const app = appWith({ findAnyByCode, update });

      await expect(app.updateMaterial(manager, 'M1', { purchasePrice: price })).rejects.toThrow(
        'Đơn giá phải là số không âm.',
      );
      expect(findAnyByCode).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
  );

  it('tạo vật tư với đơn giá âm bị từ chối', async () => {
    const create = jest.fn();
    const app = appWith({ findAnyByCode: jest.fn(), create });

    await expect(
      app.createMaterial(manager, {
        code: 'M2',
        name: 'Vật tư mới',
        category: 'SPARE_PART',
        unit: 'Cái',
        purchasePrice: -5,
      }),
    ).rejects.toThrow('Đơn giá phải là số không âm.');
    expect(create).not.toHaveBeenCalled();
  });

  it('bỏ trống đơn giá thì không kiểm và giữ nguyên giá cũ', async () => {
    const update = jest.fn().mockResolvedValue(existing);
    const app = appWith({ findAnyByCode: jest.fn().mockResolvedValue(existing), update });

    await app.updateMaterial(manager, 'M1', { name: 'Tên mới' });

    expect(update).toHaveBeenCalledWith('t1', 'M1', { name: 'Tên mới' });
  });
});

describe('InventoryApplication: quyền sửa giá nhập, giá vốn (inventory.cost.write)', () => {
  const editor: InventoryActor = { ...manager, canManage: true, canWriteCost: false, canReadCost: true };
  const withPrice = { ...existing, purchasePrice: 1000 };
  const newMaterial = { code: 'M2', name: 'Vật tư mới', category: 'SPARE_PART' as const, unit: 'Cái' };

  it('người sửa được danh mục nhưng không có quyền sửa giá nhập: sửa trường khác được, đổi giá nhập thì bị chặn rõ ràng và không ghi', async () => {
    const update = jest.fn().mockResolvedValue(withPrice);
    const app = appWith({ findAnyByCode: jest.fn().mockResolvedValue(withPrice), update });
    await app.updateMaterial(editor, 'M1', { name: 'Tên mới' });
    expect(update).toHaveBeenCalledWith('t1', 'M1', { name: 'Tên mới' });
    update.mockClear();
    await expect(app.updateMaterial(editor, 'M1', { purchasePrice: 2000 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      statusCode: 403,
      message: expect.stringContaining('Sửa giá nhập và giá vốn'),
    });
    await expect(app.updateMaterial(editor, 'M1', { purchasePrice: 0 })).rejects.toMatchObject({ statusCode: 403 });
    expect(update).not.toHaveBeenCalled();
  });

  it('gửi lại đúng giá đang lưu hoặc không gửi giá thì không tính là đổi (màn sửa của người chỉ xem được giá không vỡ)', async () => {
    const update = jest.fn().mockResolvedValue(withPrice);
    const app = appWith({ findAnyByCode: jest.fn().mockResolvedValue(withPrice), update });
    await expect(app.updateMaterial(editor, 'M1', { name: 'A', purchasePrice: 1000 })).resolves.toBeDefined();
    await expect(app.updateMaterial({ ...editor, canReadCost: false }, 'M1', { name: 'B' })).resolves.toBeDefined();
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('tạo vật tư: có giá nhập thì cần quyền; không khai giá thì tạo được', async () => {
    const create = jest.fn().mockResolvedValue({ ...existing, code: 'M2' });
    const app = appWith({ findAnyByCode: jest.fn().mockResolvedValue(undefined), create });
    await expect(app.createMaterial(editor, { ...newMaterial, purchasePrice: 5 })).rejects.toMatchObject({ statusCode: 403 });
    expect(create).not.toHaveBeenCalled();
    await expect(app.createMaterial(editor, newMaterial)).resolves.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('có quyền (cờ canWriteCost, hoặc cờ vắng thì theo canManage như trước) đổi được giá nhập', async () => {
    const update = jest.fn().mockResolvedValue(withPrice);
    const app = appWith({ findAnyByCode: jest.fn().mockResolvedValue(withPrice), update });
    await app.updateMaterial({ ...editor, canWriteCost: true }, 'M1', { purchasePrice: 3000 });
    await app.updateMaterial(manager, 'M1', { purchasePrice: 4000 });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('nhập hàng loạt: dòng có giá nhập của người không có quyền bị báo lỗi theo dòng, dòng không giá vẫn tạo được', async () => {
    const create = jest.fn().mockResolvedValue({ ...existing, code: 'M3' });
    const app = appWith({ findAnyByCode: jest.fn().mockResolvedValue(undefined), create, listSuppliers: jest.fn().mockResolvedValue([]) } as never);
    (app as unknown as { store: { settings: unknown } }).store.settings = { get: jest.fn().mockResolvedValue(undefined) };
    const result = await app.importMaterials(editor, {
      rows: [
        { line: 2, ...newMaterial, code: 'A1', purchasePrice: 9 },
        { line: 3, ...newMaterial, code: 'A2' },
      ],
    } as never);
    expect(result.failures.map((failure) => failure.line)).toEqual([2]);
    expect(result.failures[0]?.message).toContain('Sửa giá nhập và giá vốn');
    expect(result.created).toBe(1);
  });
});

