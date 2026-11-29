/**
 * Dữ liệu mẫu cho Định mức tồn (`GET /stock-levels`), dựng từ cùng kho
 * dữ liệu mẫu của `inventory-demo.ts`. Công thức dùng lại đúng hàm của contracts nên xem mẫu khớp với máy chủ thật.
 */
import {
  STOCK_LEVEL_SORT_KEYS,
  stockLevelStatus,
  stockShortage,
  suggestedOrderQuantity,
  type StockLevelPage,
  type StockLevelRow,
  type StockLevelSortKey,
  type StockLevelStatus,
  type StockLevelSummary,
} from '@enterprise-platform/contracts-inventory';
import type { DemoStore } from './inventory-demo';

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const STATUS_RANK: Readonly<Record<StockLevelStatus, number>> = { OUT: 0, BELOW_MIN: 1, NEAR_MIN: 2, OK: 3, NO_NORM: 4 };

function totalsOf(st: DemoStore, materialId: string) {
  let onHand = 0;
  let reserved = 0;
  let blocked = 0;
  for (const row of st.stock) {
    if (row.materialId !== materialId) continue;
    onHand += row.quantity;
    reserved += row.quantityReserved;
    blocked += row.quantityBlocked ?? 0;
  }
  return { onHand: round3(onHand), reserved: round3(reserved), blocked: round3(blocked), available: round3(onHand - reserved - blocked) };
}

function sortValue(row: StockLevelRow, key: StockLevelSortKey): string | number {
  switch (key) {
    case 'code':
      return row.code.toLowerCase();
    case 'name':
      return row.name.toLowerCase();
    case 'unit':
      return row.unit.toLowerCase();
    case 'category':
      return (row.category ?? '').toLowerCase();
    case 'status':
      return STATUS_RANK[row.status];
    default:
      return row[key];
  }
}

export function demoStockLevels(st: DemoStore, q: URLSearchParams): StockLevelPage {
  const search = q.get('search')?.trim().toLowerCase();
  const category = q.get('category');
  const warehouse = q.get('warehouseCode');
  const warehouseId = warehouse ? st.whByCode.get(warehouse)?.id : undefined;
  const wantedStatus = q.get('status') as StockLevelStatus | null;
  const needOrder = q.get('needOrder') === 'true';
  const requested = q.get('sort') as StockLevelSortKey | null;
  const sort = requested && (STOCK_LEVEL_SORT_KEYS as readonly string[]).includes(requested) ? requested : 'status';
  const direction = q.get('direction') === 'desc' ? -1 : 1;
  const limit = Math.min(Math.max(Math.trunc(Number(q.get('limit'))) || 50, 1), 5000);
  const offset = Math.max(Math.trunc(Number(q.get('offset'))) || 0, 0);

  const rows: StockLevelRow[] = st.materials
    .filter((material) => material.kind === 'STOCK' && material.isActive)
    .filter((material) => !search || [material.code, material.name, material.barcode].some((text) => text?.toLowerCase().includes(search)))
    .filter((material) => !category || material.tradeCategory === category)
    .filter((material) => !warehouse || (warehouseId && st.stock.some((row) => row.materialId === material.id && row.warehouseId === warehouseId)))
    .map((material) => {
      const totals = totalsOf(st, material.id);
      const warehouseOnHand = warehouseId ? st.stock.filter((row) => row.materialId === material.id && row.warehouseId === warehouseId).reduce((sum, row) => sum + row.quantity, 0) : undefined;
      return {
        materialId: material.id,
        code: material.code,
        name: material.name,
        unit: material.unit,
        category: material.tradeCategory,
        ...totals,
        minStock: material.minStock,
        maxStock: material.maxStock,
        shortage: stockShortage(totals.available, material.minStock),
        suggestedOrder: suggestedOrderQuantity(totals.available, material.minStock, material.maxStock),
        status: stockLevelStatus(totals.available, material.minStock),
        warehouseOnHand,
      };
    });

  const summary: Record<StockLevelStatus, number> = { OK: 0, NEAR_MIN: 0, BELOW_MIN: 0, OUT: 0, NO_NORM: 0 };
  for (const row of rows) summary[row.status] += 1;
  const matching = rows.filter((row) => (wantedStatus ? row.status === wantedStatus : needOrder ? row.status === 'OUT' || row.status === 'BELOW_MIN' || row.status === 'NEAR_MIN' : true));
  matching.sort((left, right) => {
    const a = sortValue(left, sort);
    const b = sortValue(right, sort);
    const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'vi');
    return (order || left.code.localeCompare(right.code)) * (order ? direction : 1);
  });
  return { rows: matching.slice(offset, offset + limit), total: matching.length, summary: summary as StockLevelSummary, limit, offset, asOf: st.now.toISOString() };
}
