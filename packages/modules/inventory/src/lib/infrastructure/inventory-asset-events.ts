import {
  INVENTORY_ASSET_STATUS_CHANGED,
  type InventoryAssetStatusChangedPayload,
} from '@enterprise-platform/contracts-integration';
import { normalizeAssetStatus } from '../domain/asset-status.js';
import type { InventoryNotificationEvent } from './inventory-notification-events.js';

/** Trạng thái chuẩn dùng để so sánh; trống nghĩa là thiết bị đang vận hành (cùng quy ước với `isOperatingStatus`). */
export function effectiveAssetStatus(value: unknown): string {
  return normalizeAssetStatus(value === null || value === undefined ? undefined : String(value)) ?? 'OPERATING';
}

export interface AssetStatusChangeInput {
  readonly assetId: string;
  readonly assetCode: string;
  readonly assetName: string;
  /** Trạng thái thô trước khi sửa (đọc trong cùng transaction, đã khoá dòng). */
  readonly previousStatus: unknown;
  /** Trạng thái thô sau khi sửa. */
  readonly status: unknown;
  readonly changedAt?: Date;
  readonly actorUserId?: string | null;
}

/**
 * Sự kiện `inventory.asset.status-changed`, hoặc `undefined` khi trạng thái chuẩn hoá không đổi (ghi lại "Đang vận hành"
 * lên thiết bị đang vận hành, hay thanh lý lần hai, không được phát gì để bên nhận không phải lọc trùng).
 */
export function assetStatusChangedEvent(input: AssetStatusChangeInput): InventoryNotificationEvent | undefined {
  const previousStatus = effectiveAssetStatus(input.previousStatus);
  const status = effectiveAssetStatus(input.status);
  if (previousStatus === status) return undefined;
  const payload: InventoryAssetStatusChangedPayload = {
    assetCode: input.assetCode,
    assetName: input.assetName,
    status,
    previousStatus,
    changedAt: (input.changedAt ?? new Date()).toISOString(),
    actorUserId: input.actorUserId ?? null,
  };
  return {
    type: INVENTORY_ASSET_STATUS_CHANGED,
    aggregateType: 'inventory-asset',
    aggregateId: input.assetId,
    payload: { ...payload },
  };
}
