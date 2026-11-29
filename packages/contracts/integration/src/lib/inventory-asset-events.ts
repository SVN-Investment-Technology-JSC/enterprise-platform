/**
 * Sự kiện đổi trạng thái thiết bị của Kho, để module khác (Bảo trì) theo dõi mà không đọc bảng của Kho.
 *
 * Kho phát `inventory.asset.status-changed` cùng transaction với thay đổi trạng thái (thanh lý, khôi phục, dừng, bảo trì...).
 * Mỗi lần trạng thái chuẩn hoá thật sự đổi mới có một sự kiện; ghi lại cùng trạng thái thì không phát.
 */
export const INVENTORY_ASSET_STATUS_CHANGED = 'inventory.asset.status-changed';

/** Khoá trạng thái chuẩn của thiết bị bên Kho. Giá trị lạ (nhãn cũ chưa chuẩn hoá) vẫn được chuyển nguyên văn. */
export type InventoryAssetStatus = 'OPERATING' | 'STOPPED' | 'MAINTENANCE' | 'DISPOSED';

export interface InventoryAssetStatusChangedPayload {
  readonly assetCode: string;
  readonly assetName: string;
  /** Trạng thái mới (khoá chuẩn, ví dụ `DISPOSED`). */
  readonly status: InventoryAssetStatus | (string & {});
  /** Trạng thái trước đó; thiết bị chưa có trạng thái được coi là `OPERATING`. */
  readonly previousStatus: InventoryAssetStatus | (string & {});
  /** ISO 8601, thời điểm ghi nhận thay đổi ở Kho. */
  readonly changedAt: string;
  /** Null khi hệ thống tự đổi. */
  readonly actorUserId: string | null;
}

export const INVENTORY_ASSET_DISPOSED_STATUS = 'DISPOSED';
