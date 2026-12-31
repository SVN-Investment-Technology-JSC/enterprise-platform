/** Một dòng khi sửa đề xuất vật tư. Cùng quy tắc với lúc tạo (`CreateWarehouseMaterialProposalRequest`). */
export interface UpdateMaterialProposalLineInput {
  readonly materialCode: string;
  readonly quantity: number;
  readonly warehouseCode?: string;
  /** Ngày cần hàng YYYY-MM-DD. */
  readonly neededOn?: string;
}

/**
 * Sửa nội dung đề xuất vật tư do thủ kho lập, khi đề xuất đang Bị từ chối (kể cả sau khi người lập thu hồi). Danh
 * sách dòng gửi lên thay thế toàn bộ dòng cũ. Sau khi sửa, gửi duyệt lại bằng `submit`.
 */
export interface UpdateMaterialProposalRequest {
  readonly note?: string;
  readonly lines: readonly UpdateMaterialProposalLineInput[];
}
