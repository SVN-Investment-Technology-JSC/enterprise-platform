import type {
  Material,
  StockDocument,
  StockDocumentStatus,
  StockMovementEntry,
  Warehouse,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryWorkspace } from './inventory-api';
import { movementTypeLabel } from './stock-movement.model';
import { STOCK_DOCUMENT_TYPE_LABEL, sourceTypeLabel } from './stock-document.model';

/**
 * Logic thuần của trang Tổng quan Kho: chuyển chứng từ và bút toán về một dạng dòng chung để hiện cùng một bảng, tính
 * danh sách vật tư dưới mức tối thiểu và tóm tắt từng kho. Không gọi API, không đụng React, để test độc lập.
 */

// ---------------------------------------------------------------- Dòng phiếu chung

export type OverviewTab = 'pending' | 'requests' | 'demand' | 'recent';

/** Các tab là danh sách phiếu; `demand` là bảng riêng theo vật tư. */
export type OverviewListTab = Exclude<OverviewTab, 'demand'>;

export const OVERVIEW_TABS: readonly { readonly id: OverviewTab; readonly label: string }[] = [
  { id: 'pending', label: 'Cần xử lý' },
  { id: 'requests', label: 'Yêu cầu xuất từ đơn bán' },
  { id: 'demand', label: 'Nhu cầu vật tư' },
  { id: 'recent', label: 'Gần đây' },
];

/** Chiều biến động tồn của một dòng, để tô màu số lượng. */
export type MovementDirection = 'in' | 'out' | 'transfer' | 'adjust';

export interface OverviewRow {
  readonly id: string;
  readonly code: string;
  /** `document`: chứng từ có chi tiết để xem nhanh; `legacy`: bút toán cũ chưa có chứng từ. */
  readonly kind: 'document' | 'legacy';
  readonly type: string;
  readonly typeLabel: string;
  readonly direction: MovementDirection;
  readonly status: StockDocumentStatus;
  readonly warehouseCode: string;
  readonly targetWarehouseCode?: string;
  /** Ngày chứng từ, `YYYY-MM-DD`. */
  readonly date: string;
  /** Thời điểm ghi sổ, chứng từ chưa ghi sổ thì thời điểm lập. */
  readonly occurredAt: string;
  readonly sourceType: string;
  readonly sourceLabel: string;
  readonly lineCount: number;
  readonly quantityTotal: number;
  /** Đơn vị tính chung của các dòng (chứng từ có dòng); rỗng khi chưa biết. */
  readonly unit?: string;
  /** Các dòng có đơn vị khác nhau: số lượng tổng không có nghĩa, không hiện ĐVT. */
  readonly unitMixed?: boolean;
  readonly materialCode?: string;
  readonly materialName?: string;
  readonly createdBy: string;
  readonly note?: string;
}

const IN_TYPES = new Set(['IMPORT', 'TRANSFER_IN', 'RETURN']);
const OUT_TYPES = new Set(['EXPORT', 'TRANSFER_OUT', 'BORROW']);

/** Chiều của loại chứng từ hoặc loại bút toán. */
export function directionOfType(type: string): MovementDirection {
  if (type.startsWith('RECEIPT') || IN_TYPES.has(type)) return 'in';
  if (type.startsWith('ISSUE') || OUT_TYPES.has(type)) return 'out';
  if (type === 'TRANSFER') return 'transfer';
  return 'adjust';
}

export function rowFromEntry(entry: StockMovementEntry): OverviewRow {
  return {
    id: entry.id,
    code: entry.code,
    kind: entry.kind,
    type: entry.type,
    typeLabel: movementTypeLabel(entry),
    direction: directionOfType(entry.type),
    status: entry.status,
    warehouseCode: entry.warehouseCode,
    targetWarehouseCode: entry.targetWarehouseCode,
    date: entry.movementDate,
    occurredAt: entry.occurredAt,
    sourceType: entry.sourceType,
    sourceLabel: sourceTypeLabel(entry.sourceType),
    lineCount: entry.lineCount,
    quantityTotal: entry.quantityTotal,
    materialCode: entry.materialCode,
    materialName: entry.materialName,
    createdBy: entry.createdBy,
    note: entry.note,
  };
}

/** Đơn vị chung của các dòng; khác nhau thì đánh dấu `unitMixed` (không cộng gộp khác đơn vị thành một con số có nghĩa). */
function unitOfLines(lines: readonly { readonly unit?: string }[]): { unit?: string; unitMixed?: boolean } {
  const units = [...new Set(lines.map((line) => line.unit?.trim()).filter((unit): unit is string => Boolean(unit)))];
  if (units.length === 1) return { unit: units[0] };
  return units.length > 1 ? { unitMixed: true } : {};
}

export function rowFromDocument(document: StockDocument): OverviewRow {
  const first = document.lines[0];
  return {
    id: document.id,
    code: document.code,
    kind: 'document',
    type: document.docType,
    typeLabel: STOCK_DOCUMENT_TYPE_LABEL[document.docType],
    direction: directionOfType(document.docType),
    status: document.status,
    warehouseCode: document.warehouseCode,
    targetWarehouseCode: document.targetWarehouseCode,
    date: document.documentDate,
    occurredAt: document.postedAt ?? document.createdAt,
    sourceType: document.sourceType?.trim() || 'manual',
    sourceLabel: sourceTypeLabel(document.sourceType),
    lineCount: document.lines.length,
    quantityTotal: document.lines.reduce((sum, line) => sum + line.quantity, 0),
    ...unitOfLines(document.lines),
    materialCode: first?.materialCode,
    materialName: first?.materialName,
    createdBy: document.createdBy,
    note: document.note,
  };
}

// ---------------------------------------------------------------- Vật tư dưới mức tối thiểu

export interface LowStockRow {
  readonly key: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly warehouseCode: string;
  readonly available: number;
  readonly minStock: number;
  /** Số còn thiếu so với mức tối thiểu (luôn dương). */
  readonly shortfall: number;
}

type StockRow = InventoryWorkspace['stock'][number];

/**
 * Dòng tồn thấp hơn mức tối thiểu đã khai báo của vật tư đang dùng. Xếp theo tỷ lệ còn lại so với mức tối thiểu
 * (hết hàng trước), rồi theo số thiếu nhiều hơn.
 */
export function lowStockRows(
  stock: readonly StockRow[],
  materials: readonly Material[],
  warehouses: readonly Warehouse[],
): LowStockRow[] {
  const byId = new Map(materials.map((material) => [material.id, material]));
  const warehouseCodeById = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse.code]));
  const rows: LowStockRow[] = [];
  for (const row of stock) {
    const material = byId.get(row.materialId);
    if (!material || material.isActive === false || !(material.minStock > 0)) continue;
    if (!(row.available < material.minStock)) continue;
    rows.push({
      key: `${row.warehouseId}:${row.materialId}`,
      materialCode: material.code,
      materialName: material.name,
      unit: material.unit,
      warehouseCode: row.warehouseCode ?? warehouseCodeById.get(row.warehouseId) ?? '',
      available: row.available,
      minStock: material.minStock,
      shortfall: material.minStock - row.available,
    });
  }
  return rows.sort((left, right) => left.available / left.minStock - right.available / right.minStock || right.shortfall - left.shortfall);
}

// ---------------------------------------------------------------- Tóm tắt từng kho

export interface WarehouseSummary {
  readonly warehouse: Warehouse;
  readonly quantity: number;
  readonly available: number;
  readonly reserved: number;
  /** Số dòng tồn của kho (số danh mục có tồn). */
  readonly items: number;
  readonly belowMin: number;
}

export function warehouseSummaries(
  warehouses: readonly Warehouse[],
  stock: readonly StockRow[],
  materials: readonly Material[],
): WarehouseSummary[] {
  const low = lowStockRows(stock, materials, warehouses);
  return warehouses.map((warehouse) => {
    const rows = stock.filter((row) => row.warehouseId === warehouse.id);
    return {
      warehouse,
      quantity: rows.reduce((sum, row) => sum + row.quantity, 0),
      available: rows.reduce((sum, row) => sum + row.available, 0),
      reserved: rows.reduce((sum, row) => sum + row.quantityReserved, 0),
      items: rows.length,
      belowMin: low.filter((entry) => entry.warehouseCode === warehouse.code).length,
    };
  });
}

// ---------------------------------------------------------------- Nhu cầu vật tư

/** Một vật tư: tổng nhu cầu của mọi yêu cầu xuất đang chờ so với tồn hiện có. Mỗi dòng một đơn vị nên cộng được. */
export interface MaterialDemandRow {
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  /** Tổng số cần của các phiếu yêu cầu xuất chưa ghi sổ. */
  readonly demand: number;
  /** Số phiếu yêu cầu có vật tư này. */
  readonly requestCount: number;
  /** Tồn thực tế mọi kho. */
  readonly onHand: number;
  /** Tồn khả dụng mọi kho (đã trừ phần giữ, hàng khoá). */
  readonly available: number;
  /** Phần thiếu khi cộng dồn mọi phiếu so với tồn khả dụng; 0 khi đủ cho tất cả. */
  readonly shortage: number;
}

/**
 * Tổng hợp nhu cầu vật tư để thủ kho nắm tổng thể: cộng số cần của mọi phiếu yêu cầu xuất đang chờ (chỉ dòng xuất,
 * chưa ghi sổ) theo vật tư, đặt cạnh tồn mọi kho. Số lượng chỉ cộng trong cùng một vật tư nên cùng đơn vị. Dòng thiếu
 * xếp trước, rồi theo nhu cầu giảm dần, rồi theo mã.
 */
export function materialDemandRows(
  requests: readonly StockDocument[],
  stock: readonly StockRow[],
  materials: readonly Material[],
): MaterialDemandRow[] {
  const demand = new Map<string, { quantity: number; documents: Set<string>; code: string; name: string }>();
  for (const document of requests) {
    if (document.status === 'POSTED' || document.status === 'CANCELLED' || document.status === 'REJECTED') continue;
    for (const line of document.lines) {
      if (line.direction !== 'OUT' || !(line.quantity > 0)) continue;
      const entry = demand.get(line.materialId) ?? { quantity: 0, documents: new Set<string>(), code: line.materialCode, name: line.materialName };
      entry.quantity += line.quantity;
      entry.documents.add(document.id);
      demand.set(line.materialId, entry);
    }
  }
  const materialById = new Map(materials.map((material) => [material.id, material]));
  const rows: MaterialDemandRow[] = [];
  for (const [materialId, entry] of demand) {
    const material = materialById.get(materialId);
    const own = stock.filter((row) => row.materialId === materialId);
    const available = own.reduce((sum, row) => sum + row.available, 0);
    rows.push({
      materialId,
      materialCode: material?.code ?? entry.code,
      materialName: material?.name ?? entry.name,
      unit: material?.unit ?? '',
      demand: entry.quantity,
      requestCount: entry.documents.size,
      onHand: own.reduce((sum, row) => sum + row.quantity, 0),
      available,
      shortage: Math.max(0, Math.round((entry.quantity - available) * 1000) / 1000),
    });
  }
  return rows.sort((a, b) => Number(b.shortage > 0) - Number(a.shortage > 0) || b.demand - a.demand || a.materialCode.localeCompare(b.materialCode));
}
