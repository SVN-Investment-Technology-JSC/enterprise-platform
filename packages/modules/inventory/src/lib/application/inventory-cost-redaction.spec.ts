import { redactInventoryCost } from './inventory-cost-redaction.js';

describe('che giá vốn của API Kho', () => {
  it('bỏ giá vốn, giá nhập, giá trị tồn ở mọi tầng; giữ nguyên số lượng và trường khác', () => {
    const body = {
      rows: [{ materialCode: 'A', onHand: 5, avgCost: 10, stockValue: 50, salePrice: 99 }],
      totals: { onHand: 5, stockValue: 50 },
      lines: [{ id: 1, unitCost: 3, costAmount: 6, quantity: 2 }],
      material: { code: 'A', purchasePrice: 7, name: 'Vật tư' },
      stocktake: { totalVarianceValue: 1, items: [{ differenceValue: 2, difference: 1 }] },
      movement: { valueIn: 1, valueOut: 2, quantityIn: 5 },
      total: { totalCostAmount: 5, count: 1 },
    };
    expect(redactInventoryCost(body)).toEqual({
      rows: [{ materialCode: 'A', onHand: 5, salePrice: 99 }],
      totals: { onHand: 5 },
      lines: [{ id: 1, quantity: 2 }],
      material: { code: 'A', name: 'Vật tư' },
      stocktake: { items: [{ difference: 1 }] },
      movement: { quantityIn: 5 },
      total: { count: 1 },
    });
  });

  it('`value` chỉ bị che ở dòng có unitCost (thành tiền theo giá vốn); nơi khác giữ nguyên', () => {
    expect(redactInventoryCost({ unitCost: 2, value: 10, quantity: 5 })).toEqual({ quantity: 5 });
    expect(redactInventoryCost({ key: 'status', value: 'ACTIVE' })).toEqual({ key: 'status', value: 'ACTIVE' });
  });

  it('không đổi dữ liệu gốc, không đụng Buffer, Date hay giá trị đơn', () => {
    const source = { avgCost: 1, nested: [{ unitCost: 2 }] };
    const when = new Date('2026-12-10T00:00:00Z');
    const buffer = Buffer.from('xyz');
    expect(redactInventoryCost(source)).toEqual({ nested: [{}] });
    expect(source).toEqual({ avgCost: 1, nested: [{ unitCost: 2 }] });
    expect(redactInventoryCost(when)).toBe(when);
    expect(redactInventoryCost(buffer)).toBe(buffer);
    const stream = new (class Streamish { avgCost = 1; })();
    expect(redactInventoryCost(stream)).toBe(stream);
    expect(redactInventoryCost(null)).toBeNull();
    expect(redactInventoryCost('avgCost')).toBe('avgCost');
  });
});
