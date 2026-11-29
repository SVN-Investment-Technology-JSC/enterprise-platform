import type { Material, StockDocument, StockMovementEntry, Warehouse } from '@enterprise-platform/contracts-inventory';
import {
  directionOfType,
  lowStockRows,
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
