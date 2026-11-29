import { inTransaction } from '@enterprise-platform/adapter-database';
import {
  INVENTORY_ASSET_DISPOSED_STATUS,
  INVENTORY_ASSET_STATUS_CHANGED,
} from '@enterprise-platform/contracts-integration';
import type { Pool, PoolClient } from 'pg';

/** Lý do tạm dừng ghi trên lịch khi thiết bị bị Kho thanh lý. */
export const ASSET_DISPOSED_PAUSED_REASON = 'ASSET_DISPOSED';
/** Thiết bị đã khôi phục sau thanh lý: lịch vẫn tạm dừng, chờ người dùng bật lại bằng tay. */
export const ASSET_RESTORED_PAUSED_REASON = 'ASSET_RESTORED';
/** Lý do do module Quy trình đặt và tự gỡ khi module bật lại; lịch của thiết bị đã thanh lý không được để nó bật lên. */
const ENTITLEMENT_PAUSED_REASON = 'PROCEDURE_ENTITLEMENT_DISABLED';

/** Sự kiện của Kho mà Bảo trì nghe để biết thiết bị còn dùng được hay không. */
export const MAINTENANCE_ASSET_EVENT_TYPES = [INVENTORY_ASSET_STATUS_CHANGED] as const;

/**
 * `paused`: đã tạm dừng lịch của thiết bị vừa thanh lý; `noted`: thiết bị khôi phục, lịch vẫn tạm dừng nhưng đổi lý do
 * để giao diện không còn nói "đã thanh lý"; `ignored`: không có gì để đổi (thiết bị không có lịch đang chạy, sự kiện lặp,
 * đổi trạng thái không liên quan thanh lý, payload sai).
 */
export type AssetEventOutcome = 'paused' | 'noted' | 'ignored';

export function isMaintenanceAssetEvent(type: string): boolean {
  return (MAINTENANCE_ASSET_EVENT_TYPES as readonly string[]).includes(type);
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const isDisposed = (value: unknown): boolean => text(value)?.toUpperCase() === INVENTORY_ASSET_DISPOSED_STATUS;

/**
 * Sự kiện này có thể làm đổi lịch bảo trì hay không: chỉ khi thiết bị VÀO hoặc RA khỏi trạng thái thanh lý. Worker dùng
 * hàm này để quyết định sự kiện có đáng thử lại khi DB chưa sẵn sàng (loại khác thì bỏ qua êm, không nghẽn hàng đợi).
 */
export function assetEventAffectsSchedules(type: string, payload: unknown): boolean {
  if (!isMaintenanceAssetEvent(type) || typeof payload !== 'object' || payload === null) return false;
  const body = payload as Record<string, unknown>;
  if (!text(body['assetCode'])) return false;
  return isDisposed(body['status']) !== isDisposed(body['previousStatus']);
}

/**
 * Áp một sự kiện đổi trạng thái thiết bị của Kho lên lịch bảo trì.
 *
 *  - Thiết bị bị thanh lý (`status = DISPOSED`): mọi lịch đang chạy của thiết bị tạm dừng với lý do `ASSET_DISPOSED`.
 *    Không xoá lịch, không đụng phiếu đã sinh (phiếu đang mở vẫn làm nốt hoặc đóng như thường).
 *  - Thiết bị khôi phục (rời `DISPOSED`): KHÔNG tự bật lại lịch (người dùng quyết định có tiếp tục bảo trì không); lịch
 *    còn lý do `ASSET_DISPOSED` đổi sang `ASSET_RESTORED` để giao diện không còn khẳng định thiết bị đã thanh lý.
 *
 * Chạy lặp an toàn: câu SELECT khoá dòng chỉ lấy lịch còn cần đổi nên sự kiện giao lại không tìm thấy gì. Khoá dòng
 * `FOR UPDATE` cùng kiểu với bộ sinh phiếu (`generateDueOccurrences` dùng `SKIP LOCKED`), nên không có chuyện bộ sinh phiếu
 * đang giữ lịch này mà ta lại ghi đè, hay sinh thêm một phiếu sau khi ta đã tạm dừng.
 */
export async function applyAssetStatusEvent(
  pool: Pool,
  type: string,
  payload: Record<string, unknown>,
): Promise<AssetEventOutcome> {
  if (!assetEventAffectsSchedules(type, payload)) return 'ignored';
  const assetCode = text(payload['assetCode']) as string;
  return inTransaction(pool, (client) =>
    isDisposed(payload['status']) ? pauseForDisposal(client, assetCode) : noteRestore(client, assetCode),
  );
}

async function pauseForDisposal(client: PoolClient, assetCode: string): Promise<AssetEventOutcome> {
  // Lịch đang chạy, và lịch đang bị module Quy trình tắt tạm (nó tự bật lại khi module bật: với thiết bị đã thanh lý thì sai).
  const locked = await client.query<{ id: string }>(
    `SELECT id FROM maintenance_schema.schedules
      WHERE asset_code = $1
        AND (status = 'active' OR (status = 'paused' AND paused_reason = $2))
      ORDER BY id
        FOR UPDATE`,
    [assetCode, ENTITLEMENT_PAUSED_REASON],
  );
  if (locked.rows.length === 0) return 'ignored';
  await client.query(
    `UPDATE maintenance_schema.schedules
        SET status = 'paused', paused_reason = $2, updated_at = now()
      WHERE id = ANY($1::uuid[])`,
    [locked.rows.map((row) => row.id), ASSET_DISPOSED_PAUSED_REASON],
  );
  return 'paused';
}

async function noteRestore(client: PoolClient, assetCode: string): Promise<AssetEventOutcome> {
  const locked = await client.query<{ id: string }>(
    `SELECT id FROM maintenance_schema.schedules
      WHERE asset_code = $1 AND status = 'paused' AND paused_reason = $2
      ORDER BY id
        FOR UPDATE`,
    [assetCode, ASSET_DISPOSED_PAUSED_REASON],
  );
  if (locked.rows.length === 0) return 'ignored';
  await client.query(
    `UPDATE maintenance_schema.schedules
        SET paused_reason = $2, updated_at = now()
      WHERE id = ANY($1::uuid[])`,
    [locked.rows.map((row) => row.id), ASSET_RESTORED_PAUSED_REASON],
  );
  return 'noted';
}
