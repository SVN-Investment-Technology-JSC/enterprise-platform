import type {
  StockLevelRow,
  StockLevelSortKey,
  StockLevelStatus,
  StockLevelSummary,
} from '@enterprise-platform/contracts-inventory';

/** Bộ lọc danh sách định mức tồn đã kiểm ở service. */
export interface StockLevelFilter {
  readonly search?: string;
  readonly status?: StockLevelStatus;
  readonly needOrder?: boolean;
  readonly category?: string;
  readonly warehouseCode?: string;
}

export interface StockLevelPaging {
  readonly sort: StockLevelSortKey;
  readonly direction: 'asc' | 'desc';
  readonly limit: number;
  readonly offset: number;
}

export type { InventoryItemProfileCore, LookupMatch } from '../domain/item-profile.js';
import type { InventoryItemProfileCore, LookupMatch } from '../domain/item-profile.js';

/**
 * Truy vấn chỉ đọc cho định mức tồn và tra cứu theo mã quét, cộng một việc ghi duy nhất: kiểm lại cảnh báo sắp
 * hết sau khi đổi định mức. Tách khỏi `InventoryStore` để phần này không đụng vào cổng lưu trữ chung.
 */
export interface InventoryInsightStore {
  stockLevels(
    tenantId: string,
    filter: StockLevelFilter,
    paging: StockLevelPaging,
  ): Promise<{ rows: readonly StockLevelRow[]; total: number; summary: StockLevelSummary }>;

  /**
   * Mặt hàng khớp với mã quét. Thử lần lượt Mã, Mã vạch, Mã QR, Mã nội bộ, Serial; tầng đầu có kết quả thì dừng.
   * Tối đa 20 dòng.
   */
  findMatches(tenantId: string, code: string): Promise<LookupMatch[]>;

  loadProfile(tenantId: string, match: LookupMatch): Promise<InventoryItemProfileCore | null>;

  /**
   * Sau khi đổi tối thiểu/tối đa: nếu mặt hàng đang dưới mức tối thiểu thì ghi sự kiện `inventory.stock.low` vào
   * outbox, MỘT lần cho mỗi giá trị tối thiểu (khoá `sourceId` cố định theo mặt hàng và mức), nên lưu lại cùng giá
   * trị hay sửa tối đa không phát thêm. Trả true khi vừa phát.
   */
  recheckLowStock(tenantId: string, materialCode: string): Promise<boolean>;
}

export const INVENTORY_INSIGHT_STORE = 'INVENTORY_INSIGHT_STORE';
