export const INVENTORY_TASK_TEMPLATE_RESOLVER = Symbol('INVENTORY_TASK_TEMPLATE_RESOLVER');

/**
 * Reads Role E task lists from the Inventory module.
 *
 * Called only when publishing a definition: the result is frozen into
 * raci_assignments.e_task_config so a published version keeps running the same
 * task list even if the source asset changes afterwards.
 */
export interface InventoryTaskTemplateResolver {
  resolveAssetTaskTemplate(
    tenantId: string,
    assetCode: string,
  ): Promise<Record<string, unknown>[] | null>;

  /**
   * Tên và đơn vị của một vật tư, đọc **lúc công bố** để đóng băng vào bước.
   * Trả `null` khi mã không tồn tại — công bố sẽ bị chặn.
   */
  resolveMaterial(
    tenantId: string,
    materialCode: string,
  ): Promise<{ name: string; unit: string } | null>;

  /**
   * Tồn khả dụng hiện tại, đọc **lúc chạy** và không bao giờ đóng băng: đây
   * chính là con số cần tươi mới nhất.
   */
  readAvailability(tenantId: string, materialCode: string): Promise<number>;

  /**
   * Tạo giữ chỗ THẬT bên Kho cho một dòng vật tư của bước (`POST v1/internal/reservations`).
   *
   * Idempotent theo `idempotencyKey`: gọi lại cùng khoá và cùng nội dung trả lại đúng phiếu đã có (kể cả khi phiếu đó
   * đã nhả/hết hạn — bên gọi phải nhìn `status`). Thiếu tồn thì ném `InventoryReservationShortageError`; khoá trùng nhưng khác nội dung thì ném `InventoryReservationKeyConflictError`.
   *
   * Tuỳ chọn: cổng cũ không có thì Quy trình chỉ kiểm tồn như trước, không giữ chỗ.
   */
  reserveMaterials?(
    tenantId: string,
    input: {
      idempotencyKey: string;
      /** Hồ sơ Quy trình giữ hàng (UUID) — nguồn của phiếu giữ chỗ. */
      instanceId: string;
      notes?: string;
      items: { materialCode: string; warehouseCode: string; quantityReserved: number }[];
    },
  ): Promise<{ reservationCode: string; status: string }>;

  /**
   * Nhả một phiếu giữ chỗ. Idempotent ở phía Kho (phiếu đã đóng hoặc không còn thì coi như đã nhả).
   *
   * Lỗi thì ném ra: bên gọi ghi log cảnh báo và giữ mã để thử lại lượt sau, KHÔNG được nuốt im.
   */
  releaseReservation(tenantId: string, reservationCode: string): Promise<void>;

  /** Tồn khả dụng theo từng kho, để chọn kho giữ chỗ. */
  readAvailabilityByWarehouse(
    tenantId: string,
    materialCode: string,
  ): Promise<{ warehouseCode: string; available: number }[]>;
}

/** Kho từ chối giữ chỗ vì không đủ tồn khả dụng (409 `RESERVATION_INSUFFICIENT_STOCK`). */
export class InventoryReservationShortageError extends Error {
  constructor(
    message: string,
    readonly shortages: readonly { materialCode: string; warehouseCode?: string; requested: number; available: number }[] = [],
  ) {
    super(message);
    this.name = 'InventoryReservationShortageError';
    Object.setPrototypeOf(this, InventoryReservationShortageError.prototype);
  }
}

/** Cùng khoá chống lặp nhưng Kho thấy nội dung khác lần đầu (409 `IDEMPOTENCY_KEY_CONFLICT`). */
export class InventoryReservationKeyConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InventoryReservationKeyConflictError';
    Object.setPrototypeOf(this, InventoryReservationKeyConflictError.prototype);
  }
}

/** Phiếu giữ chỗ còn hiệu lực (chưa nhả, chưa hết hạn, chưa xuất hết). */
export function isOpenReservationStatus(status: string | undefined): boolean {
  return status === 'RESERVED' || status === 'PARTIALLY_ISSUED' || status === 'PENDING';
}
