import type { CreateMaterialRequest, EnsureServicesRequest } from '@enterprise-platform/contracts-inventory';
import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

/** Bên gọi dịch vụ: không có quyền quản lý danh mục. */
const service: InventoryActor = {
  tenantId: 't1',
  userId: '00000000-0000-4000-8000-000000000002',
  displayName: 'Hệ thống',
  canManage: false,
  canWriteTransactions: false,
};

function setup(existing: string[] = []) {
  const codes = new Set(existing);
  const created: { input: CreateMaterialRequest; createdBy: string | undefined }[] = [];
  const material = {
    findAnyByCode: jest.fn(async (_tenant: string, code: string) => (codes.has(code) ? { code } : null)),
    create: jest.fn(async (_tenant: string, input: CreateMaterialRequest, createdBy?: string) => {
      codes.add(String(input.code));
      created.push({ input, createdBy });
      return input;
    }),
  };
  const store = { material, settings: { get: async () => null } } as unknown as InventoryStore;
  return { app: new InventoryApplication(store, {} as StockDocumentStore), material, created, codes };
}

const request = (...codes: string[]): EnsureServicesRequest => ({
  services: codes.map((code) => ({ code, name: `Đo ${code}`, unit: 'Cái', description: 'Từ Testinghub' })),
  createdBy: 'Testinghub',
});

describe('InventoryApplication.ensureServices', () => {
  it('tạo dịch vụ mã in hoa, người tạo là hệ gửi, không có định mức tồn', async () => {
    const { app, created } = setup();
    expect(await app.ensureServices(service, request(' test-01 '))).toEqual({ created: ['TEST-01'] });
    expect(created).toHaveLength(1);
    expect(created[0]?.createdBy).toBe('Testinghub');
    expect(created[0]?.input).toMatchObject({ code: 'TEST-01', name: 'Đo  test-01', unit: 'Cái', kind: 'SERVICE', description: 'Từ Testinghub', minStock: 0, maxStock: 0 });
  });

  it('mã đã có (kể cả ngừng dùng) giữ nguyên; trùng trong cùng lần gửi chỉ tạo một', async () => {
    const { app, created } = setup(['CU-01']);
    expect(await app.ensureServices(service, request('CU-01', 'MOI-01', 'moi-01'))).toEqual({ created: ['MOI-01'] });
    expect(created).toHaveLength(1);
  });

  it('lượt khác vừa tạo cùng mã thì coi như đã có; lỗi khác vẫn báo', async () => {
    const { app, material, codes } = setup();
    material.create.mockImplementationOnce(async () => {
      codes.add('MOI-01');
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    });
    expect(await app.ensureServices(service, request('MOI-01'))).toEqual({ created: [] });
    material.create.mockRejectedValueOnce(new Error('mất kết nối DB'));
    await expect(app.ensureServices(service, request('MOI-02'))).rejects.toThrow('mất kết nối DB');
  });

  it.each([
    ['không có dịch vụ', { services: [], createdBy: 'Testinghub' }],
    ['quá nhiều', request(...Array.from({ length: 201 }, (_, index) => `M-${index}`))],
    ['thiếu mã', request('  ')],
    ['thiếu tên hệ gửi', { ...request('A'), createdBy: ' ' }],
    ['thiếu tên', { services: [{ code: 'A', name: '', unit: 'Cái' }], createdBy: 'Testinghub' }],
    ['tên quá dài', { services: [{ code: 'A', name: 'x'.repeat(256), unit: 'Cái' }], createdBy: 'Testinghub' }],
    ['không phải danh sách', undefined as unknown as EnsureServicesRequest],
  ])('dữ liệu sai (%s): từ chối, không ghi gì', async (_name, body) => {
    const { app, created } = setup();
    await expect(app.ensureServices(service, body)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(created).toHaveLength(0);
  });
});
