/**
 * Định mức tồn (tối thiểu / tối đa), đề xuất nhập và hồ sơ tra cứu theo mã quét (mã QR, mã vạch).
 *
 * Nội dung mã QR của một mặt hàng/thiết bị CHÍNH LÀ mã `code` thuần (ví dụ `AST-MBA-KHO-01`): mọi ứng dụng quét
 * đọc được mà không cần biết định dạng riêng. Tra cứu theo mã đó qua `GET v1/lookup/:code`.
 */

// ---------------------------------------------------------------- Định mức tồn

/** Hệ số "sắp hết": khả dụng không quá 120% mức tối thiểu thì cảnh báo sớm. */
export const NEAR_MIN_FACTOR = 1.2;

/**
 * Trạng thái tồn so với định mức:
 *  - `NO_NORM`: chưa đặt tối thiểu (≤ 0) nên không có ngưỡng để so;
 *  - `OUT`: có định mức nhưng khả dụng ≤ 0;
 *  - `BELOW_MIN`: khả dụng < tối thiểu (cùng điều kiện phát cảnh báo `inventory.stock.low`);
 *  - `NEAR_MIN`: tối thiểu ≤ khả dụng ≤ 120% tối thiểu;
 *  - `OK`: còn lại.
 */
export const STOCK_LEVEL_STATUSES = ['OK', 'NEAR_MIN', 'BELOW_MIN', 'OUT', 'NO_NORM'] as const;
export type StockLevelStatus = (typeof STOCK_LEVEL_STATUSES)[number];

export const STOCK_LEVEL_STATUS_LABEL: Readonly<Record<StockLevelStatus, string>> = {
  OK: 'Đủ',
  NEAR_MIN: 'Sắp hết',
  BELOW_MIN: 'Dưới tối thiểu',
  OUT: 'Hết hàng',
  NO_NORM: 'Chưa đặt định mức',
};

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export function stockLevelStatus(available: number, minStock: number): StockLevelStatus {
  if (!(minStock > 0)) return 'NO_NORM';
  if (available <= 0) return 'OUT';
  if (available < minStock) return 'BELOW_MIN';
  if (available <= minStock * NEAR_MIN_FACTOR) return 'NEAR_MIN';
  return 'OK';
}

/** Số còn thiếu so với tối thiểu: `tối thiểu − khả dụng` nếu dương, không thì 0. */
export function stockShortage(available: number, minStock: number): number {
  if (!(minStock > 0)) return 0;
  return round3(Math.max(minStock - available, 0));
}

/**
 * Số lượng đề xuất nhập thêm. Chỉ đề xuất khi trạng thái là Sắp hết, Dưới tối thiểu hoặc Hết hàng.
 * Mức đích là tối đa nếu có đặt (tối đa ≥ tối thiểu), nếu không là `2 × tối thiểu`; đề xuất = đích − khả dụng
 * (không âm, làm tròn 3 chữ số thập phân).
 */
export function suggestedOrderQuantity(available: number, minStock: number, maxStock: number): number {
  const status = stockLevelStatus(available, minStock);
  if (status === 'OK' || status === 'NO_NORM') return 0;
  const target = maxStock > 0 && maxStock >= minStock ? maxStock : 2 * minStock;
  return round3(Math.max(target - Math.max(available, 0), 0));
}

export const STOCK_LEVEL_SORT_KEYS = [
  'code',
  'name',
  'unit',
  'category',
  'onHand',
  'reserved',
  'available',
  'minStock',
  'maxStock',
  'shortage',
  'suggestedOrder',
  'status',
] as const;
export type StockLevelSortKey = (typeof STOCK_LEVEL_SORT_KEYS)[number];

/** `GET v1/stock-levels`. Số liệu tính ở máy chủ; sắp xếp, lọc, phân trang cũng ở máy chủ. */
export interface StockLevelQuery {
  readonly search?: string;
  readonly status?: StockLevelStatus;
  /** Chỉ các dòng cần nhập: Sắp hết, Dưới tối thiểu, Hết hàng. */
  readonly needOrder?: boolean;
  /** Phân loại khai trong Cài đặt (trade_category). */
  readonly category?: string;
  /** Có kho thì chỉ mặt hàng có dòng tồn ở kho đó; số liệu khả dụng vẫn là tổng mọi kho (định mức áp cho tổng). */
  readonly warehouseCode?: string;
  readonly sort?: StockLevelSortKey;
  readonly direction?: 'asc' | 'desc';
  readonly limit?: number;
  readonly offset?: number;
}

export interface StockLevelRow {
  readonly materialId: string;
  readonly code: string;
  readonly name: string;
  readonly unit: string;
  readonly category?: string;
  /** Tồn thực tế, đã giữ, không Đạt, khả dụng: tổng mọi kho. */
  readonly onHand: number;
  readonly reserved: number;
  readonly blocked: number;
  readonly available: number;
  readonly minStock: number;
  readonly maxStock: number;
  readonly shortage: number;
  readonly suggestedOrder: number;
  readonly status: StockLevelStatus;
  /** Tồn thực tế riêng kho đang lọc; không lọc kho thì không có. */
  readonly warehouseOnHand?: number;
}

export type StockLevelSummary = Readonly<Record<StockLevelStatus, number>>;

export interface StockLevelPage {
  readonly rows: readonly StockLevelRow[];
  /** Số dòng của cả tập đã lọc. */
  readonly total: number;
  /** Đếm theo trạng thái trên tập đã lọc TRỪ bộ lọc trạng thái, cho nhãn lọc nhanh. */
  readonly summary: StockLevelSummary;
  readonly limit: number;
  readonly offset: number;
  readonly asOf: string;
}

// ---------------------------------------------------------------- Hồ sơ tra cứu theo mã quét

export type InventoryItemKind = 'MATERIAL' | 'ASSET' | 'SERVICE';

/** Trường khớp với mã đã quét; thử theo thứ tự này, tầng đầu có kết quả thì dừng. */
export const LOOKUP_MATCH_FIELDS = ['CODE', 'BARCODE', 'QR_CODE', 'INTERNAL_CODE', 'SERIAL'] as const;
export type LookupMatchField = (typeof LOOKUP_MATCH_FIELDS)[number];

export const LOOKUP_MATCH_LABEL: Readonly<Record<LookupMatchField, string>> = {
  CODE: 'Mã',
  BARCODE: 'Mã vạch',
  QR_CODE: 'Mã QR',
  INTERNAL_CODE: 'Mã nội bộ',
  SERIAL: 'Số serial',
};

export interface ProfileWarehouseStock {
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly onHand: number;
  readonly reserved: number;
  readonly blocked: number;
  readonly available: number;
  /** Vị trí kệ/ô đã khai cho mặt hàng ở kho này; vị trí chính đứng đầu. */
  readonly locations: readonly string[];
}

export interface ProfileLot {
  readonly lotNo: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly quantity: number;
  readonly available: number;
  /** YYYY-MM-DD. */
  readonly manufacturedOn?: string;
  readonly expiresOn?: string;
  readonly qualityStatus: QualityStatusValue;
}

/** Cùng tập giá trị với `QualityStatus`, khai lại để tệp này không phụ thuộc vòng. */
export type QualityStatusValue = 'PASSED' | 'QUARANTINE' | 'DEFECTIVE' | 'PENDING_INSPECTION';

export interface ProfileSerialItem {
  readonly serialNumber: string;
  readonly stockState?: 'IN_STOCK' | 'ISSUED' | 'IN_TRANSIT' | 'SCRAPPED';
  readonly qualityStatus: QualityStatusValue;
  readonly warehouseCode?: string;
}

export interface ProfileSerials {
  readonly total: number;
  readonly inStock: number;
  readonly issued: number;
  readonly other: number;
  /** Tối đa 20 serial, Trong kho trước. */
  readonly items: readonly ProfileSerialItem[];
}

export interface ProfileReservation {
  readonly reservationCode: string;
  readonly status: string;
  readonly referenceType: string;
  readonly warehouseCode: string;
  /** Phần còn giữ = đã giữ − đã xuất. */
  readonly quantity: number;
  readonly expiresAt?: string;
}

export interface ProfileTransaction {
  readonly transactionCode: string;
  readonly type: string;
  readonly quantity: number;
  readonly warehouseCode: string;
  readonly documentCode?: string;
  readonly note?: string;
  readonly createdAt: string;
}

export interface ProfileRelatedItem {
  readonly code: string;
  readonly name: string;
  readonly unit?: string;
  readonly status?: string;
  readonly quantity?: number;
  readonly isCriticalSpare?: boolean;
}

export interface ProfileAssetInfo {
  readonly type?: string;
  readonly status?: string;
  readonly criticality?: string;
  readonly usageState?: string;
  readonly serialNumber?: string;
  /** Chuỗi vị trí lắp đặt từ gốc tới cha trực tiếp. */
  readonly location: readonly { readonly code: string; readonly name: string }[];
  /** Người đang giữ (id nhân sự); giao diện tự đổi sang tên. */
  readonly assignedEmployeeId?: string;
  readonly parent?: ProfileRelatedItem;
  readonly children: readonly ProfileRelatedItem[];
  /** Phụ tùng tiêu chuẩn (BOM). */
  readonly spareParts: readonly ProfileRelatedItem[];
}

export interface InventoryItemProfile {
  readonly kind: InventoryItemKind;
  readonly code: string;
  readonly name: string;
  readonly unit?: string;
  /** Phân loại khai trong Cài đặt. */
  readonly category?: string;
  readonly barcode?: string;
  readonly qrCode?: string;
  readonly description?: string;
  readonly isActive: boolean;
  readonly trackingMode: 'NONE' | 'LOT' | 'SERIAL';
  readonly minStock: number;
  readonly maxStock: number;
  readonly stockStatus: StockLevelStatus;
  readonly totals: {
    readonly onHand: number;
    readonly reserved: number;
    readonly blocked: number;
    readonly available: number;
  };
  /** Giá vốn bình quân gia quyền; null khi người xem không có quyền xem giá hoặc chưa có tồn. */
  readonly avgCost: number | null;
  readonly costVisible: boolean;
  readonly byWarehouse: readonly ProfileWarehouseStock[];
  readonly lots: readonly ProfileLot[];
  /** Có khi mặt hàng theo dõi serial. */
  readonly serials?: ProfileSerials;
  readonly reservations: readonly ProfileReservation[];
  /** Năm (5) giao dịch gần nhất, mới trước. */
  readonly recentTransactions: readonly ProfileTransaction[];
  /** Có khi là thiết bị. */
  readonly asset?: ProfileAssetInfo;
  /** Vật tư là phụ tùng của những thiết bị nào. */
  readonly usedInAssets: readonly ProfileRelatedItem[];
  readonly matchedBy: LookupMatchField;
  readonly matchedValue: string;
}

export interface InventoryLookupCandidate {
  readonly code: string;
  readonly name: string;
  readonly kind: InventoryItemKind;
  readonly unit?: string;
  readonly matchedBy: LookupMatchField;
  /** Giá trị đã khớp (mã vạch, serial...) để người chọn phân biệt. */
  readonly matchedValue: string;
}

/**
 * Kết quả `GET v1/lookup/:code`: một mã khớp duy nhất thì có `profile`; nhiều mã khớp thì `profile` trống và
 * `candidates` liệt kê để người dùng chọn; không khớp mã nào thì máy chủ trả 404 (`NOT_FOUND`).
 */
export interface InventoryLookupResponse {
  readonly query: string;
  readonly profile?: InventoryItemProfile;
  readonly candidates: readonly InventoryLookupCandidate[];
}

/** Nội dung mã QR in cho một mặt hàng/thiết bị: chính mã `code` thuần, không tiền tố, không URL. */
export function qrContentForCode(code: string): string {
  return code.trim();
}

const SCAN_LINK = /#(?:stock|inventory)\/scan\/([^?#\s]+)/i;

/**
 * Chuẩn hoá chuỗi vừa quét hoặc dán: bỏ khoảng trắng và ký tự điều khiển (máy quét USB hay thêm CR/LF), và nếu là
 * liên kết `…#stock/scan/<mã>` thì lấy phần mã. Rỗng thì trả chuỗi rỗng.
 */
export function normalizeScannedCode(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const link = SCAN_LINK.exec(cleaned);
  if (link) {
    try {
      return decodeURIComponent(link[1]).trim();
    } catch {
      return link[1].trim();
    }
  }
  return cleaned;
}

/** Mã tối đa 100 ký tự (cột `materials.code`); dài hơn thì chắc chắn không phải mã sản phẩm. */
export const MAX_LOOKUP_CODE_LENGTH = 255;
