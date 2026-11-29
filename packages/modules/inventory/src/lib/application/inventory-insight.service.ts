import {
  STOCK_LEVEL_SORT_KEYS,
  STOCK_LEVEL_STATUSES,
  normalizeScannedCode,
  type InventoryLookupResponse,
  type StockLevelPage,
  type StockLevelQuery,
  type StockLevelSortKey,
  type StockLevelStatus,
} from '@enterprise-platform/contracts-inventory';
import { InventoryError } from '../domain/inventory.error.js';
import { assertLookupCode, finishItemProfile, lookupNotFound, toCandidate } from '../domain/item-profile.js';
import type { InventoryInsightStore } from './inventory-insight-store.port.js';
import type { InventoryActor } from './inventory.application.js';

export const STOCK_LEVEL_DEFAULT_PAGE_SIZE = 50;
export const STOCK_LEVEL_MAX_PAGE_SIZE = 5000;
const SEARCH_MAX = 100;

/** Người có quyền ghi kho hoặc duyệt chứng từ thấy được giá vốn; người chỉ đọc thì không. */
export function canSeeCost(actor: InventoryActor): boolean {
  return actor.canManage || actor.canWriteTransactions === true || actor.canApproveDocuments === true;
}

/** Định mức tồn và tra cứu theo mã quét. Chỉ đọc (quyền `inventory.read` của guard), trừ việc kiểm lại cảnh báo. */
export class InventoryInsightService {
  constructor(private readonly store: InventoryInsightStore) {}

  async stockLevels(actor: InventoryActor, query: StockLevelQuery): Promise<StockLevelPage> {
    const sort = (query.sort ?? 'status') as StockLevelSortKey;
    if (!STOCK_LEVEL_SORT_KEYS.includes(sort)) {
      throw new InventoryError('VALIDATION', `Không sắp xếp được theo cột "${String(query.sort)}".`);
    }
    if (query.status !== undefined && !STOCK_LEVEL_STATUSES.includes(query.status as StockLevelStatus)) {
      throw new InventoryError('VALIDATION', `Trạng thái tồn "${String(query.status)}" không hợp lệ.`);
    }
    const size = Math.trunc(Number(query.limit));
    const skip = Math.trunc(Number(query.offset));
    const limit =
      Number.isFinite(size) && size > 0 ? Math.min(size, STOCK_LEVEL_MAX_PAGE_SIZE) : STOCK_LEVEL_DEFAULT_PAGE_SIZE;
    const offset = Number.isFinite(skip) && skip > 0 ? skip : 0;
    const search = query.search?.trim().slice(0, SEARCH_MAX) || undefined;
    const result = await this.store.stockLevels(
      actor.tenantId,
      {
        search,
        status: query.status,
        needOrder: query.needOrder === true,
        category: query.category?.trim() || undefined,
        warehouseCode: query.warehouseCode?.trim() || undefined,
      },
      // Mặc định: nặng nhất lên trước (Hết hàng, Dưới tối thiểu...).
      { sort, direction: query.direction === 'desc' ? 'desc' : 'asc', limit, offset },
    );
    return { ...result, limit, offset, asOf: new Date().toISOString() };
  }

  /**
   * Tra cứu theo mã quét. `includeCost` false cho đường nội bộ của ứng dụng quét bên ngoài: dịch vụ không xem giá vốn.
   * Một mặt hàng khớp thì trả hồ sơ; nhiều thì trả danh sách chọn; không có thì 404.
   */
  async lookup(
    actor: InventoryActor,
    rawCode: string,
    options: { readonly includeCost?: boolean } = {},
  ): Promise<InventoryLookupResponse> {
    const code = normalizeScannedCode(rawCode ?? '');
    assertLookupCode(code);
    const matches = await this.store.findMatches(actor.tenantId, code);
    if (matches.length === 0) throw lookupNotFound(code);
    if (matches.length > 1) {
      // Mã trùng chữ hoa/thường hoặc cùng mã vạch/serial ở nhiều mặt hàng: để người dùng chọn.
      const exact = matches.find((match) => match.matchedBy === 'CODE' && match.code === code);
      if (!exact) return { query: code, candidates: matches.map(toCandidate) };
      return this.profileOf(actor, code, exact, options.includeCost);
    }
    return this.profileOf(actor, code, matches[0], options.includeCost);
  }

  /** Gọi sau khi đổi tối thiểu/tối đa; lỗi ở đây không được làm hỏng việc lưu định mức đã thành công. */
  async onLevelsChanged(tenantId: string, materialCode: string): Promise<void> {
    try {
      await this.store.recheckLowStock(tenantId, materialCode);
    } catch {
      // Cảnh báo sẽ phát ở lần phát sinh tồn kế tiếp; không chặn thao tác lưu.
    }
  }

  private async profileOf(
    actor: InventoryActor,
    code: string,
    match: Parameters<InventoryInsightStore['loadProfile']>[1],
    includeCost = true,
  ): Promise<InventoryLookupResponse> {
    const core = await this.store.loadProfile(actor.tenantId, match);
    if (!core) throw lookupNotFound(code);
    const profile = finishItemProfile(core, match.matchedBy, match.matchedValue, includeCost && canSeeCost(actor));
    return { query: code, profile, candidates: [] };
  }
}
