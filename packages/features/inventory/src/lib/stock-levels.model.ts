import {
  STOCK_LEVEL_STATUS_LABEL,
  type StockLevelRow,
  type StockLevelStatus,
  type StockLevelSummary,
} from '@enterprise-platform/contracts-inventory';

/** Bộ lọc nhanh theo trạng thái: "Cần nhập" gộp Hết hàng, Dưới tối thiểu, Sắp hết. */
export type StockLevelFilterId = 'ALL' | 'NEED_ORDER' | StockLevelStatus;

export const STOCK_LEVEL_FILTERS: readonly { id: StockLevelFilterId; label: string }[] = [
  { id: 'ALL', label: 'Tất cả' },
  { id: 'NEED_ORDER', label: 'Cần nhập' },
  { id: 'OUT', label: STOCK_LEVEL_STATUS_LABEL.OUT },
  { id: 'BELOW_MIN', label: STOCK_LEVEL_STATUS_LABEL.BELOW_MIN },
  { id: 'NEAR_MIN', label: STOCK_LEVEL_STATUS_LABEL.NEAR_MIN },
  { id: 'OK', label: STOCK_LEVEL_STATUS_LABEL.OK },
  { id: 'NO_NORM', label: STOCK_LEVEL_STATUS_LABEL.NO_NORM },
];

/** Đoạn sau `#stock/` đã có nghĩa riêng: tab con của trang Kho hàng và hash cũ `reorder`. */
const STOCK_HASH_RESERVED: ReadonlySet<string> = new Set(['goods', 'warehouse', 'serials', 'movements', 'history', 'stocktake', 'stocktakes', 'proposals', 'reorder', 'queue', 'intake', 'demand', 'purchase-orders', 'purchase-demand', 'suppliers']);

/**
 * Mặt hàng cần mở từ hash `#stock/<id mặt hàng>` (thông báo "Tồn kho dưới ngưỡng", `/inventory/materials/<id>`): trang
 * Kho mở tab Nhà kho, tìm sẵn mặt hàng và mở drawer tồn của nó. Hash khác (tab con, chứng từ...) trả `undefined`.
 */
export function stockMaterialHashTarget(hash: string): string | undefined {
  const [head, second, ...rest] = hash.replace(/^#/, '').split('/');
  if (head !== 'stock' || !second || rest.length > 0 || STOCK_HASH_RESERVED.has(second)) return undefined;
  try {
    return decodeURIComponent(second).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Số mặt hàng của từng bộ lọc nhanh, từ phần đếm theo trạng thái của máy chủ. */
export function filterCounts(summary: StockLevelSummary): Record<StockLevelFilterId, number> {
  const all = summary.OK + summary.NEAR_MIN + summary.BELOW_MIN + summary.OUT + summary.NO_NORM;
  return { ...summary, ALL: all, NEED_ORDER: summary.OUT + summary.BELOW_MIN + summary.NEAR_MIN };
}

/** Tham số lọc trạng thái gửi API từ bộ lọc nhanh. */
export function statusQuery(filter: StockLevelFilterId): { status?: StockLevelStatus; needOrder?: boolean } {
  if (filter === 'ALL') return {};
  if (filter === 'NEED_ORDER') return { needOrder: true };
  return { status: filter };
}

/**
 * Kiểm định mức nhập tay: không âm, và tối thiểu không được lớn hơn tối đa khi đã đặt tối đa (tối đa 0 là chưa đặt).
 * Trả lời báo lỗi bằng tiếng Việt, hoặc undefined khi hợp lệ.
 */
export function validateLevels(minStock: number, maxStock: number): string | undefined {
  if (!Number.isFinite(minStock) || !Number.isFinite(maxStock)) return 'Định mức phải là số.';
  if (minStock < 0 || maxStock < 0) return 'Định mức không được âm.';
  if (maxStock > 0 && minStock > maxStock) return 'Tối thiểu không được lớn hơn tối đa.';
  return undefined;
}

/** Chữ số từ ô nhập số (dạng chuẩn `12.5` hoặc rỗng) thành số; rỗng là 0. */
export function parseLevel(canonical: string): number {
  return canonical.trim() === '' ? 0 : Number(canonical);
}

function stamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}_${two(date.getHours())}${two(date.getMinutes())}`;
}

/** Cột xuất Excel của bảng tồn kho; thứ tự ở đây là thứ tự cột trong tệp. `warehouseOnHand` chỉ có khi đang lọc một kho. */
export const STOCK_EXPORT_COLUMNS = [
  { key: 'code', header: 'Mã vật tư' },
  { key: 'name', header: 'Tên vật tư' },
  { key: 'category', header: 'Phân loại' },
  { key: 'unit', header: 'ĐVT' },
  { key: 'warehouseOnHand', header: 'Tồn tại kho' },
  { key: 'onHand', header: 'Tồn thực tế' },
  { key: 'reserved', header: 'Đã giữ' },
  { key: 'available', header: 'Khả dụng' },
  { key: 'minStock', header: 'Tồn tối thiểu' },
  { key: 'status', header: 'Trạng thái' },
] as const;

export type StockExportColumnKey = (typeof STOCK_EXPORT_COLUMNS)[number]['key'];

export const DEFAULT_STOCK_EXPORT_COLUMNS: readonly StockExportColumnKey[] = ['code', 'name', 'category', 'unit', 'onHand', 'available', 'status'];

function stockExportValue(row: StockLevelRow, key: StockExportColumnKey): string | number {
  switch (key) {
    case 'code':
      return row.code;
    case 'name':
      return row.name;
    case 'category':
      return row.category ?? '';
    case 'unit':
      return row.unit;
    case 'warehouseOnHand':
      return row.warehouseOnHand ?? '';
    case 'onHand':
      return row.onHand;
    case 'reserved':
      return row.reserved;
    case 'available':
      return row.available;
    case 'minStock':
      return row.minStock > 0 ? row.minStock : '';
    case 'status':
      return STOCK_LEVEL_STATUS_LABEL[row.status];
  }
}

/** Dòng Excel của bảng tồn kho theo các cột đã chọn (thứ tự chuẩn, không theo thứ tự bấm); không có cột nào thì dùng mặc định. */
export function stockSheetRows(
  rows: readonly StockLevelRow[],
  columns: readonly StockExportColumnKey[] = DEFAULT_STOCK_EXPORT_COLUMNS,
): Record<string, string | number>[] {
  const wanted = new Set(columns);
  const picked = STOCK_EXPORT_COLUMNS.filter((column) => wanted.has(column.key));
  const use = picked.length > 0 ? picked : STOCK_EXPORT_COLUMNS.filter((column) => DEFAULT_STOCK_EXPORT_COLUMNS.includes(column.key));
  return rows.map((row) => Object.fromEntries(use.map((column) => [column.header, stockExportValue(row, column.key)])));
}

/** Xuất bảng tồn kho (đúng các dòng đang lọc) ra Excel; trả tên tệp. */
export async function exportStockLevelsToExcel(
  rows: readonly StockLevelRow[],
  columns: readonly StockExportColumnKey[] = DEFAULT_STOCK_EXPORT_COLUMNS,
  now = new Date(),
): Promise<string> {
  const XLSX = await import('xlsx');
  const data = stockSheetRows(rows, columns);
  const sheet = XLSX.utils.json_to_sheet(data);
  const widths: Readonly<Record<string, number>> = { 'Mã vật tư': 16, 'Tên vật tư': 38, 'Phân loại': 18, 'ĐVT': 8 };
  sheet['!cols'] = Object.keys(data[0] ?? {}).map((header) => ({ wch: widths[header] ?? 14 }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Tồn kho');
  const fileName = `Ton_kho_${stamp(now)}.xlsx`;
  XLSX.writeFile(book, fileName);
  return fileName;
}
