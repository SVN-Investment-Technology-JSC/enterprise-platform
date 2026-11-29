/**
 * Dòng đơn bán, dòng hợp đồng còn giữ mã mặt hàng mà Kho đã xoá (mặt hàng bị xoá hẳn khỏi danh mục, không phải ngừng
 * dùng). Bán hàng không đọc DB Kho nên cờ do máy chủ tính khi đọc chi tiết (hỏi Kho theo lô); Kho không trả lời thì
 * không đánh dấu (coi là không biết).
 */

/** Mã lỗi khi giữ hàng, yêu cầu xuất kho cho dòng dùng mặt hàng không còn trong Kho (409). */
export const MATERIAL_NOT_IN_INVENTORY = 'MATERIAL_NOT_IN_INVENTORY';

/** Nhãn đỏ cạnh tên mặt hàng của dòng bị đánh dấu. */
export const MATERIAL_MISSING_LABEL = 'Vật tư không còn trong Kho';

/** Dòng mang cờ; `SalesOrderLine` và `ContractLine` đều khớp. */
export interface MaterialMissingFlag {
  readonly materialMissing?: boolean;
}

/** Các dòng bị đánh dấu thiếu vật tư. */
export function missingMaterialLines<T extends MaterialMissingFlag>(lines: readonly T[]): T[] {
  return lines.filter((line) => line.materialMissing === true);
}

/** Khung cảnh báo đầu trang chi tiết đơn bán. */
export function orderMaterialMissingWarning(count: number): string {
  return `Có ${count} dòng dùng vật tư đã bị xoá khỏi Kho. Đơn này không thể giữ hàng hoặc xuất kho cho các dòng đó. Chọn vật tư thay thế hoặc xoá dòng.`;
}

/** Khung cảnh báo đầu trang chi tiết hợp đồng. */
export function contractMaterialMissingWarning(count: number): string {
  return `Có ${count} dòng dùng vật tư đã bị xoá khỏi Kho. Đơn bán lập từ hợp đồng này không thể giữ hàng hoặc xuất kho cho các dòng đó. Chọn vật tư thay thế hoặc xoá dòng.`;
}

/** Ghi chú trên nhãn khi mã vật tư vẫn còn ở Kho nhưng là bản ghi khác (mặt hàng đã được tạo lại). */
export const MATERIAL_RECREATED_NOTE =
  'Mã vẫn còn ở Kho nhưng là bản ghi khác (mặt hàng đã được tạo lại); chọn lại vật tư để gắn đúng bản ghi.';

/**
 * Lỗi 409 khi giữ hàng hoặc yêu cầu xuất kho cho đơn có dòng thiếu vật tư: nói tên mã và hướng xử lý.
 * `lines`: dòng thiếu (số dòng và mã), `action`: việc đang làm.
 */
export function materialMissingMessage(
  orderCode: string,
  lines: readonly { readonly lineNo: number; readonly materialCode: string }[],
  action: 'reserve' | 'issue',
  editable: boolean,
): string {
  const list = lines.map((line) => `dòng ${line.lineNo} (${line.materialCode})`).join(', ');
  const what = action === 'reserve' ? 'giữ hàng' : 'yêu cầu xuất kho';
  const fix = editable
    ? 'Chọn vật tư thay thế hoặc xoá dòng ở đơn Nháp rồi thử lại.'
    : 'Đơn ở trạng thái này không sửa dòng được: huỷ đơn rồi lập đơn mới với vật tư thay thế.';
  return `Không thể ${what} cho đơn ${orderCode}: ${list} dùng vật tư đã bị xoá khỏi Kho. ${fix}`;
}
