import type { Material, StockDocument, StockMovementEntry, Warehouse } from '@enterprise-platform/contracts-inventory';
import {
  directionOfType,
  lowStockRows,
  materialDemandRows,
  rowFromDocument,
  rowFromEntry,
  warehouseSummaries,
} from '@enterprise-platform/feature-inventory';

const warehouse = (id: string, code: string): Warehouse => ({ id, code, name: `Kho ${code}`, type: 'MAIN', isActive: true }) as Warehouse;
const material = (id: string, code: string, minStock: number, extra: Partial<Material> = {}): Material =>
  ({ id, code, name: `Vật tư ${code}`, category: 'MATERIAL', unit: 'Cái', minStock, isActive: true, ...extra }) as Material;
const stockRow = (warehouseId: string, materialId: string, quantity: number, reserved = 0) => ({
  id: `${warehouseId}-${materialId}`,
  warehouseId,
  materialId,
  quantity,
  quantityReserved: reserved,
  quantityBlocked: 0,
  available: quantity - reserved,
  updatedAt: '2026-11-29T00:00:00Z',
});

describe('Tổng quan Kho: chiều của phiếu', () => {
  it('nhập, xuất, điều chuyển, điều chỉnh theo loại chứng từ và loại bút toán cũ', () => {
    expect(directionOfType('RECEIPT_PURCHASE')).toBe('in');
    expect(directionOfType('RECEIPT_SALES_RETURN')).toBe('in');
    expect(directionOfType('ISSUE_SALES')).toBe('out');
    expect(directionOfType('TRANSFER')).toBe('transfer');
    expect(directionOfType('ADJUSTMENT')).toBe('adjust');
    expect(directionOfType('IMPORT')).toBe('in');
    expect(directionOfType('EXPORT')).toBe('out');
    expect(directionOfType('BORROW')).toBe('out');
  });
});

describe('Tổng quan Kho: dòng phiếu chung', () => {
  it('chứng từ: cộng số lượng các dòng, lấy mặt hàng dòng đầu, nguồn trống là Thủ công', () => {
    const document = {
      id: 'd1', code: 'PX-1', docType: 'ISSUE_SALES', status: 'DRAFT', warehouseId: 'w1', warehouseCode: 'KHO-1',
      sourceType: 'crm_sales_order', documentDate: '2026-11-28', createdBy: 'u1', createdAt: '2026-11-28T03:00:00Z', updatedAt: '2026-11-28T03:00:00Z',
      lines: [
        { id: 'l1', lineNo: 1, materialId: 'm1', materialCode: 'CAP-1', materialName: 'Cáp 1', quantity: 3, direction: 'OUT', unitCost: 0 },
        { id: 'l2', lineNo: 2, materialId: 'm2', materialCode: 'CAP-2', materialName: 'Cáp 2', quantity: 2, direction: 'OUT', unitCost: 0 },
      ],
    } as unknown as StockDocument;
    expect(rowFromDocument(document)).toMatchObject({ kind: 'document', direction: 'out', quantityTotal: 5, lineCount: 2, materialCode: 'CAP-1', sourceLabel: 'Đơn bán', typeLabel: 'Xuất bán hàng' });
    expect(rowFromDocument({ ...document, sourceType: undefined }).sourceType).toBe('manual');
  });

  it('đơn vị tính: các dòng cùng đơn vị thì có `unit`, khác đơn vị thì đánh dấu nhiều ĐVT và không có `unit`', () => {
    const line = (id: string, unit: string) => ({ id, lineNo: 1, materialId: id, materialCode: id, materialName: id, quantity: 1, direction: 'OUT', unitCost: 0, unit });
    const base = { id: 'd', code: 'PX', docType: 'ISSUE_SALES', status: 'DRAFT', warehouseId: 'w', warehouseCode: 'K', documentDate: '2026-11-28', createdBy: 'u', createdAt: '', updatedAt: '' };
    expect(rowFromDocument({ ...base, lines: [line('a', 'Cái'), line('b', 'Cái')] } as unknown as StockDocument)).toMatchObject({ unit: 'Cái' });
    const mixed = rowFromDocument({ ...base, lines: [line('a', 'Cái'), line('b', 'Bộ')] } as unknown as StockDocument);
    expect(mixed.unitMixed).toBe(true);
    expect(mixed.unit).toBeUndefined();
  });

  it('dòng gộp từ server giữ kind, trạng thái và nhãn loại', () => {
    const entry = {
      kind: 'legacy', id: 't1', code: 'TXN-1', type: 'IMPORT', status: 'POSTED', warehouseCode: 'KHO-1', occurredAt: '2026-11-28T03:00:00Z',
      movementDate: '2026-11-28', sourceType: 'manual', lineCount: 1, quantityTotal: 10, createdBy: 'u1',
    } as StockMovementEntry;
    expect(rowFromEntry(entry)).toMatchObject({ kind: 'legacy', direction: 'in', status: 'POSTED', typeLabel: 'Nhập kho' });
  });
});

describe('Tổng quan Kho: dưới mức tối thiểu và tóm tắt kho', () => {
  const warehouses = [warehouse('w1', 'KHO-1'), warehouse('w2', 'KHO-2')];
  const materials = [material('m1', 'A', 10), material('m2', 'B', 10), material('m3', 'C', 0), material('m4', 'D', 10, { isActive: false })];
  const stock = [stockRow('w1', 'm1', 3), stockRow('w1', 'm2', 9), stockRow('w2', 'm1', 0), stockRow('w1', 'm3', 0), stockRow('w2', 'm4', 1), stockRow('w2', 'm2', 50, 45)];

  it('chỉ vật tư đang dùng có mức tối thiểu và khả dụng thấp hơn mức đó; hết hàng và thiếu nhiều xếp trước', () => {
    const rows = lowStockRows(stock, materials, warehouses);
    expect(rows.map((row) => `${row.warehouseCode}:${row.materialCode}`)).toEqual(['KHO-2:A', 'KHO-1:A', 'KHO-2:B', 'KHO-1:B']);
    expect(rows[0]).toMatchObject({ available: 0, minStock: 10, shortfall: 10 });
  });

  it('khả dụng đã trừ phần giữ chỗ: tồn 50 giữ 45 vẫn là dưới mức tối thiểu 10', () => {
    expect(lowStockRows(stock, materials, warehouses).some((row) => row.key === 'w2:m2')).toBe(true);
  });

  it('tóm tắt từng kho: tồn, khả dụng, giữ chỗ, số dòng và số dòng dưới mức tối thiểu', () => {
    const summaries = warehouseSummaries(warehouses, stock, materials);
    expect(summaries[0]).toMatchObject({ quantity: 12, available: 12, reserved: 0, items: 3, belowMin: 2 });
    expect(summaries[1]).toMatchObject({ quantity: 51, reserved: 45, available: 6, items: 3, belowMin: 2 });
  });
});

describe('Tổng quan Kho: nhu cầu vật tư', () => {
  const request = (id: string, status: string, lines: { materialId: string; quantity: number; direction?: string }[]) =>
    ({
      id,
      code: id,
      docType: 'ISSUE_SALES',
      status,
      lines: lines.map((line, index) => ({
        id: `${id}-${index}`,
        lineNo: index + 1,
        materialCode: `VT-${line.materialId}`,
        materialName: `Tên ${line.materialId}`,
        direction: 'OUT',
        ...line,
      })),
    }) as unknown as StockDocument;
  const materials = [material('a', 'VT-A', 0, { unit: 'Cái' }), material('b', 'VT-B', 0, { unit: 'Mét' })];
  const stock = [stockRow('w1', 'a', 100, 10), stockRow('w2', 'a', 20), stockRow('w1', 'b', 50)];

  it('cộng nhu cầu của mọi phiếu chờ theo vật tư, so với tồn khả dụng mọi kho', () => {
    const rows = materialDemandRows(
      [request('p1', 'DRAFT', [{ materialId: 'a', quantity: 70 }]), request('p2', 'PENDING', [{ materialId: 'a', quantity: 60 }, { materialId: 'b', quantity: 5 }])],
      stock,
      materials,
    );
    const a = rows.find((row) => row.materialId === 'a');
    expect(a).toMatchObject({ demand: 130, requestCount: 2, onHand: 120, available: 110, shortage: 20, unit: 'Cái' });
    expect(rows.find((row) => row.materialId === 'b')).toMatchObject({ demand: 5, available: 50, shortage: 0, unit: 'Mét' });
  });

  it('dòng thiếu hàng xếp trước dòng đủ, dù nhu cầu nhỏ hơn', () => {
    const rows = materialDemandRows(
      [request('p1', 'DRAFT', [{ materialId: 'a', quantity: 200 }, { materialId: 'b', quantity: 900 }])],
      [stockRow('w1', 'a', 100), stockRow('w1', 'b', 1000)],
      materials,
    );
    expect(rows.map((row) => row.materialId)).toEqual(['a', 'b']);
  });

  it('bỏ phiếu đã ghi sổ, đã huỷ, bị từ chối và dòng nhập; vật tư chưa có tồn thì thiếu toàn bộ', () => {
    const rows = materialDemandRows(
      [
        request('p1', 'POSTED', [{ materialId: 'a', quantity: 5 }]),
        request('p2', 'CANCELLED', [{ materialId: 'a', quantity: 5 }]),
        request('p3', 'REJECTED', [{ materialId: 'a', quantity: 5 }]),
        request('p4', 'DRAFT', [{ materialId: 'a', quantity: 3, direction: 'IN' }, { materialId: 'c', quantity: 4 }]),
      ],
      stock,
      materials,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ materialId: 'c', materialCode: 'VT-c', demand: 4, onHand: 0, available: 0, shortage: 4, unit: '' });
  });
});
