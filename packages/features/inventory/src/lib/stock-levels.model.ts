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
const STOCK_HASH_RESERVED: ReadonlySet<string> = new Set(['goods', 'warehouse', 'serials', 'movements', 'history', 'stocktakes', 'reorder']);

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

/** Dòng Excel của danh sách cần nhập: có đủ cột để lập đề nghị mua. */
export function needOrderSheetRows(rows: readonly StockLevelRow[]): Record<string, string | number>[] {
  return rows.map((row, index) => ({
    STT: index + 1,
    'Mã vật tư': row.code,
    'Tên vật tư': row.name,
    'Phân loại': row.category ?? '',
    ĐVT: row.unit,
    'Tồn thực tế': row.onHand,
    'Giữ chỗ': row.reserved,
    'Khả dụng': row.available,
    'Tối thiểu': row.minStock,
    'Tối đa': row.maxStock,
    Thiếu: row.shortage,
    'Đề xuất nhập': row.suggestedOrder,
    'Trạng thái': STOCK_LEVEL_STATUS_LABEL[row.status],
  }));
}

/** Xuất danh sách vật tư cần nhập ra Excel; trả tên tệp. */
export async function exportNeedOrderToExcel(rows: readonly StockLevelRow[], now = new Date()): Promise<string> {
  const XLSX = await import('xlsx');
  const data = needOrderSheetRows(rows);
  const sheet = XLSX.utils.json_to_sheet(data);
  sheet['!cols'] = [6, 16, 38, 18, 8, 12, 10, 12, 12, 12, 10, 14, 18].map((wch) => ({ wch }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Cần nhập');
  const fileName = `Vat_tu_can_nhap_${stamp(now)}.xlsx`;
  XLSX.writeFile(book, fileName);
  return fileName;
}
