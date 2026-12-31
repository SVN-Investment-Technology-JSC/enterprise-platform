import type { CrmCatalogMaterial } from '@enterprise-platform/contracts-crm';
import { buildOrderLines, describeOrderPickErrors, pickOrderMaterials, setOrderPickField, suggestedPrice } from './order-line-picker.model';

const material = (code: string, salePrice: number | null | undefined, vatRate: number | null | undefined = undefined): CrmCatalogMaterial =>
  ({ vatRate, id: `m-${code}`, code, name: code, unit: 'Cái', kind: 'STOCK', category: null, salePrice, avgCost: null, totalAvailable: 5, availableByWarehouse: null }) as CrmCatalogMaterial;

describe('order-line-picker.model', () => {
  it('chọn mặt hàng điền sẵn giá bán đề xuất của Kho; chưa có giá thì ô giá trống', () => {
    const picked = pickOrderMaterials(new Map(), [material('A', 3500000), material('B', null), material('C', undefined)], true);
    expect(picked.get('m-A')).toMatchObject({ quantity: '1', price: '3500000' });
    expect(picked.get('m-B')?.price).toBe('');
    expect(picked.get('m-C')?.price).toBe('');
    expect(suggestedPrice(material('A', 0))).toBe('0');
  });

  it('bỏ chọn xoá mặt hàng; chọn lại không ghi đè dữ liệu đã nhập', () => {
    let picked = pickOrderMaterials(new Map(), [material('A', 100)], true);
    picked = setOrderPickField(picked, 'm-A', 'price', '120');
    expect(pickOrderMaterials(picked, [material('A', 100)], true).get('m-A')?.price).toBe('120');
    expect(pickOrderMaterials(picked, [material('A', 100)], false).size).toBe(0);
  });

  it('giữ nguyên giá đề xuất thì không ghi đè, sửa giá thì ghi đè', () => {
    let picked = pickOrderMaterials(new Map(), [material('A', 100), material('B', 200)], true);
    picked = setOrderPickField(picked, 'm-B', 'price', '250');
    picked = setOrderPickField(picked, 'm-B', 'vat', '8');
    expect(buildOrderLines(picked, true)).toEqual({
      ok: true,
      lines: [
        { materialId: 'm-A', quantity: 1, overrideUnitPrice: null, overrideVatRate: null },
        { materialId: 'm-B', quantity: 1, overrideUnitPrice: 250, overrideVatRate: 8 },
      ],
    });
  });

  it('mặt hàng chưa có giá: để trống là lỗi, nhập giá thì gửi giá ghi đè', () => {
    let picked = pickOrderMaterials(new Map(), [material('B', null)], true);
    const failed = buildOrderLines(picked, true);
    expect(failed).toEqual({ ok: false, errors: [{ materialId: 'm-B', field: 'price', message: 'Chưa nhập đơn giá.' }] });
    picked = setOrderPickField(picked, 'm-B', 'price', '12500');
    expect(buildOrderLines(picked, true)).toEqual({ ok: true, lines: [{ materialId: 'm-B', quantity: 1, overrideUnitPrice: 12500, overrideVatRate: null }] });
  });

  it('gom lỗi mọi dòng một lượt và nêu mã mặt hàng', () => {
    let picked = pickOrderMaterials(new Map(), [material('A', 100), material('B', null), material('C', null)], true);
    picked = setOrderPickField(picked, 'm-A', 'quantity', '0');
    const result = buildOrderLines(picked, true);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((error) => `${error.materialId}:${error.field}`)).toEqual(['m-A:quantity', 'm-B:price', 'm-C:price']);
    expect(describeOrderPickErrors(result.errors, picked)).toEqual([
      'Dòng 1 (A): Số lượng phải lớn hơn 0.',
      'Dòng 2 (B): Chưa nhập đơn giá.',
      'Dòng 3 (C): Chưa nhập đơn giá.',
    ]);
  });

  it('đơn lập từ báo giá (không có cột giá): chỉ cần số lượng, không đòi giá', () => {
    const picked = pickOrderMaterials(new Map(), [material('B', null)], true);
    expect(buildOrderLines(picked, false)).toEqual({ ok: true, lines: [{ materialId: 'm-B', quantity: 1, overrideUnitPrice: null, overrideVatRate: null }] });
  });

  it('thuế suất điền sẵn theo Kho (trống là 10%); giữ nguyên thì không ghi đè, sửa thì ghi đè', () => {
    let picked = pickOrderMaterials(new Map(), [material('A', 1, 8), material('B', 1, null), material('C', 1, undefined)], true);
    expect([...picked.values()].map((entry) => entry.vat)).toEqual(['8', '10', '']);
    picked = setOrderPickField(picked, 'm-B', 'vat', '5');
    expect(buildOrderLines(picked, true)).toEqual({
      ok: true,
      lines: [
        { materialId: 'm-A', quantity: 1, overrideUnitPrice: null, overrideVatRate: null },
        { materialId: 'm-B', quantity: 1, overrideUnitPrice: null, overrideVatRate: 5 },
        { materialId: 'm-C', quantity: 1, overrideUnitPrice: null, overrideVatRate: null },
      ],
    });
  });
});
