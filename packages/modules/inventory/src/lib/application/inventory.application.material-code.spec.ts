import type { Material } from '@enterprise-platform/contracts-inventory';
import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

const manager: InventoryActor = {
  tenantId: 't1',
  userId: 'u1',
  displayName: 'Hải',
  canManage: true,
  canWriteTransactions: true,
};

/** Kho giả: `existing` là các mã đang có; `rules` là quy tắc đánh mã đã lưu (rỗng: dùng mặc định). */
function setup(existing: string[] = [], rules?: unknown) {
  const codes = [...existing];
  const material = {
    findAnyByCode: jest.fn(async (_t: string, code: string) =>
      codes.includes(code) ? ({ code } as unknown as Material) : null,
    ),
    codesMatching: jest.fn(async (_t: string, prefix: string, suffix: string) =>
      codes.filter((code) => code.startsWith(prefix) && code.endsWith(suffix)),
    ),
    create: jest.fn(async (_t: string, input: { code: string }) => {
      codes.push(input.code);
      return { ...input } as unknown as Material;
    }),
  };
  const settings = {
    get: jest.fn(async () => (rules ? { key: 'numbering.material', value: rules, version: 1, updatedAt: '' } : null)),
  };
  const store = { material, settings } as unknown as InventoryStore;
  return { app: new InventoryApplication(store, {} as StockDocumentStore), material };
}

const goods = { name: 'Cáp', category: 'CONSUMABLE', unit: 'Mét' } as const;
const service = { name: 'Lắp đặt', category: 'CONSUMABLE', unit: 'Gói', kind: 'SERVICE' } as const;

describe('InventoryApplication đánh mã tự động', () => {
  it('để trống mã: hàng hóa nhận HH_0001, dịch vụ nhận DV_001 theo quy tắc mặc định', async () => {
    const { app, material } = setup();
    await app.createMaterial(manager, goods);
    await app.createMaterial(manager, service);
    expect(material.create).toHaveBeenNthCalledWith(1, 't1', expect.objectContaining({ code: 'HH_0001' }), 'Hải', undefined);
    expect(material.create).toHaveBeenNthCalledWith(2, 't1', expect.objectContaining({ code: 'DV_001' }), 'Hải', undefined);
  });

  it('cấp số kế tiếp sau mã lớn nhất đã có, kể cả mã gõ tay khớp mẫu; mã không khớp mẫu bị bỏ qua', async () => {
    const { app, material } = setup(['DV_007', 'DV_368X', 'DV-999', 'VC_TOPER']);
    await app.createMaterial(manager, service);
    expect(material.create).toHaveBeenCalledWith('t1', expect.objectContaining({ code: 'DV_008' }), 'Hải', undefined);
  });

  it('gõ tay mã thì dùng đúng mã gõ (in hoa), không đụng bộ đếm; mã gõ tay trùng thì báo lỗi', async () => {
    const { app, material } = setup(['VC_TOPER']);
    await app.createMaterial(manager, { ...goods, code: ' tay-1 ' });
    expect(material.create).toHaveBeenCalledWith('t1', expect.objectContaining({ code: 'TAY-1' }), 'Hải', undefined);
    await expect(app.createMaterial(manager, { ...goods, code: 'vc_toper' })).rejects.toThrow('VC_TOPER');
  });

  it('theo quy tắc của tenant, kể cả token năm, và mã trống toàn khoảng trắng cũng là tự sinh', async () => {
    const { app, material } = setup([], {
      goods: { template: 'vt-{nam2}{so:5}' },
      service: { template: 'sai {SO:1}' },
    });
    await app.createMaterial(manager, { ...goods, code: '   ' });
    const year = String(new Date().getFullYear() % 100).padStart(2, '0');
    expect(material.create).toHaveBeenCalledWith('t1', expect.objectContaining({ code: `VT-${year}00001` }), 'Hải', undefined);
    // Quy tắc dịch vụ hỏng rơi về mặc định, không chặn việc tạo.
    await app.createMaterial(manager, service);
    expect(material.create).toHaveBeenLastCalledWith('t1', expect.objectContaining({ code: 'DV_001' }), 'Hải', undefined);
  });

  it('nhập hàng loạt: dòng không mã nhận số liên tiếp, đọc danh sách mã một lần', async () => {
    const { app, material } = setup(['DV_010']);
    const result = await app.importMaterials(manager, {
      rows: [
        { ...service, line: 2 },
        { ...service, line: 3, code: 'DV_020' },
        { ...service, line: 4 },
        { ...service, line: 5 },
      ],
    });
    expect(result.created).toBe(4);
    expect(material.create.mock.calls.map((call) => call[1].code)).toEqual(['DV_011', 'DV_020', 'DV_012', 'DV_013']);
    expect(material.codesMatching).toHaveBeenCalledTimes(1);
  });

  it('xem trước mã không tạo gì và không đổi bộ đếm', async () => {
    const { app, material } = setup(['HH_0005']);
    await expect(app.previewMaterialCode(manager, 'GOODS')).resolves.toEqual({ code: 'HH_0006' });
    await expect(app.previewMaterialCode(manager, 'SERVICE')).resolves.toEqual({ code: 'DV_001' });
    expect(material.create).not.toHaveBeenCalled();
  });

  it('gặp UNIQUE (người khác vừa lấy số) thì đọc lại và xin số mới', async () => {
    const { app, material } = setup();
    material.create.mockImplementationOnce(async () => {
      throw Object.assign(new Error('duplicate'), { code: '23505' });
    });
    await app.createMaterial(manager, goods);
    expect(material.create).toHaveBeenCalledTimes(2);
    expect(material.codesMatching).toHaveBeenCalledTimes(2);
  });
});
