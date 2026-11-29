import { CrmError } from '../domain/crm.error.js';
import { flagMissingMaterials, MaterialPresence } from './material-presence.js';
import type { CatalogMaterial } from './pricing-store.port.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const material = (id: string, code: string): CatalogMaterial => ({ id, code, name: code, unit: 'Cái', category: null });

describe('MaterialPresence', () => {
  it('hỏi Kho một lần cho cả lô; id không có thì báo mất, kèm việc mã còn không', async () => {
    const materials = jest.fn(async () => new Map([[A, material(A, 'OK')]]));
    const materialsByCode = jest.fn(async () => new Map([['BO DO', material('new', 'BO DO')]]));
    const presence = new MaterialPresence({ materials, materialsByCode });
    const missing = await presence.missing('t1', [
      { materialId: A, materialCode: 'OK' },
      { materialId: B, materialCode: 'BO DO' },
      { materialId: B, materialCode: 'BO DO' },
    ]);
    expect([...missing.entries()]).toEqual([[B, { codeInKho: true }]]);
    expect(materials).toHaveBeenCalledTimes(1);
    expect(materials).toHaveBeenCalledWith('t1', [A, B]);
  });

  it('mã cũng không còn: codeInKho false; không có hàm tra mã thì cũng false', async () => {
    const withLookup = new MaterialPresence({ materials: async () => new Map(), materialsByCode: async () => new Map() });
    expect((await withLookup.missing('t1', [{ materialId: A, materialCode: '22222' }])).get(A)).toEqual({ codeInKho: false });
    const without = new MaterialPresence({ materials: async () => new Map() });
    expect((await without.missing('t1', [{ materialId: A, materialCode: '22222' }])).get(A)).toEqual({ codeInKho: false });
  });

  it('cache theo tenant và id; hết hạn thì hỏi lại', async () => {
    let now = 1_000_000;
    const materials = jest.fn(async () => new Map<string, CatalogMaterial>());
    const presence = new MaterialPresence({ materials }, () => now, 30_000);
    await presence.missing('t1', [{ materialId: A, materialCode: 'X' }]);
    await presence.missing('t1', [{ materialId: A, materialCode: 'X' }]);
    expect(materials).toHaveBeenCalledTimes(1);
    await presence.missing('t2', [{ materialId: A, materialCode: 'X' }]);
    expect(materials).toHaveBeenCalledTimes(2);
    now += 31_000;
    await presence.missing('t1', [{ materialId: A, materialCode: 'X' }]);
    expect(materials).toHaveBeenCalledTimes(3);
  });

  it('Kho lỗi: không đánh dấu gì và tạm không hỏi lại; hết thời gian chờ thì hỏi lại', async () => {
    let now = 1_000_000;
    const materials = jest.fn().mockRejectedValue(new CrmError('INVENTORY_UNAVAILABLE', 'x', 503));
    const presence = new MaterialPresence({ materials }, () => now);
    expect((await presence.missing('t1', [{ materialId: A, materialCode: 'X' }])).size).toBe(0);
    expect((await presence.missing('t1', [{ materialId: A, materialCode: 'X' }])).size).toBe(0);
    expect(materials).toHaveBeenCalledTimes(1);
    now += 11_000;
    materials.mockResolvedValue(new Map());
    expect((await presence.missing('t1', [{ materialId: A, materialCode: 'X' }])).size).toBe(1);
    expect(materials).toHaveBeenCalledTimes(2);
  });

  it('Kho trả lời quá chậm: coi là không biết', async () => {
    const materials = jest.fn(() => new Promise<Map<string, CatalogMaterial>>(() => undefined));
    const presence = new MaterialPresence({ materials }, () => Date.now(), 30_000, 20);
    expect((await presence.missing('t1', [{ materialId: A, materialCode: 'X' }])).size).toBe(0);
  });

  it('flagMissingMaterials chỉ gắn cờ dòng mất; dòng còn giữ nguyên đối tượng', () => {
    const lines = [{ materialId: A }, { materialId: B }];
    const flagged = flagMissingMaterials(lines, new Map([[B, { codeInKho: true }]]));
    expect(flagged[0]).toBe(lines[0]);
    expect(flagged[1]).toEqual({ materialId: B, materialMissing: true, materialCodeInKho: true });
  });
});
