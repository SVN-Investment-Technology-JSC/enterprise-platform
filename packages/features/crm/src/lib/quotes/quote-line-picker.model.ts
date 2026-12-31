import type { CrmCatalogMaterial, QuoteLineError, QuoteLineInput } from '@enterprise-platform/contracts-crm';
import { formatPercent, parseNumber, parseVatRate } from '../pricing/pricing.model';

/**
 * Logic thuần của hộp thoại "Thêm dòng báo giá" chọn nhiều mặt hàng: tập đã chọn
 * giữ xuyên suốt khi đổi từ khoá tìm, mỗi mặt hàng có số lượng riêng.
 */

export interface PickedMaterial {
  readonly material: CrmCatalogMaterial;
  /** Số lượng đang gõ (chuỗi, để giữ nguyên chữ người dùng nhập). */
  readonly quantity: string;
  /** Đơn giá ghi đè đang gõ; rỗng là lấy theo bảng giá (bắt buộc với mặt hàng "Chưa nhập giá ở Kho"). */
  readonly overridePrice?: string;
  /** Thuế suất sửa tay đang gõ (%); rỗng là theo bảng giá hoặc hợp đồng. */
  readonly overrideVat?: string;
}

/**
 * Số lượng từ ô `VnNumberInput` (giá trị chuẩn `1.234` là một phẩy hai ba bốn, không có ngăn nghìn); chữ kiểu khác
 * (`1.000`, `2,5` gõ tay ở chỗ cũ) thì đọc như `parseNumber`. Cần riêng vì số lượng có tới 3 chữ số thập phân, trùng
 * dạng với nhóm nghìn.
 */
export function parseQuantity(text: string): number | undefined {
  const value = text.trim();
  if (/^-?\d+(\.\d{1,3})?$/.test(value)) return Number(value);
  return parseNumber(value);
}

/** Tập đã chọn theo id mặt hàng; Map giữ thứ tự chọn. */
export type PickedMap = ReadonlyMap<string, PickedMaterial>;

export const DEFAULT_PICK_QUANTITY = '1';

/** Bật hoặc bỏ chọn các mặt hàng; mặt hàng đã chọn giữ số lượng đang gõ. */
export function setPicked(picked: PickedMap, materials: readonly CrmCatalogMaterial[], on: boolean): PickedMap {
  const next = new Map(picked);
  for (const material of materials) {
    if (!on) next.delete(material.id);
    else if (!next.has(material.id)) next.set(material.id, { material, quantity: DEFAULT_PICK_QUANTITY });
  }
  return next;
}

export function setPickedQuantity(picked: PickedMap, id: string, quantity: string): PickedMap {
  const current = picked.get(id);
  if (!current) return picked;
  return new Map(picked).set(id, { ...current, quantity });
}

export function setPickedOverridePrice(picked: PickedMap, id: string, overridePrice: string): PickedMap {
  const current = picked.get(id);
  if (!current) return picked;
  return new Map(picked).set(id, { ...current, overridePrice });
}

export function setPickedOverrideVat(picked: PickedMap, id: string, overrideVat: string): PickedMap {
  const current = picked.get(id);
  if (!current) return picked;
  return new Map(picked).set(id, { ...current, overrideVat });
}

/** Chữ gợi ý ở ô thuế suất: thuế suất khai ở Kho (rỗng là 10%), hoặc "Theo bảng giá" khi Kho chưa trả. */
export function vatPlaceholder(material: Pick<CrmCatalogMaterial, 'vatRate'>): string {
  return material.vatRate === undefined ? 'Theo bảng giá' : `Kho: ${formatPercent(material.vatRate ?? 10)}`;
}

/** Nhãn nút chính: "Thêm N dòng"; "Vẫn thêm N dòng" khi đang xác nhận trùng. */
export function addLinesLabel(count: number, confirmingDuplicates = false): string {
  if (count <= 0) return 'Thêm dòng';
  return `${confirmingDuplicates ? 'Vẫn thêm' : 'Thêm'} ${count} dòng`;
}

/** Các mặt hàng đã chọn mà báo giá đã có. */
export function duplicatePicks(picked: PickedMap, existingMaterialIds: ReadonlySet<string>): PickedMaterial[] {
  return [...picked.values()].filter((entry) => existingMaterialIds.has(entry.material.id));
}

export function duplicateWarning(duplicates: readonly PickedMaterial[]): string {
  const names = duplicates.map((entry) => entry.material.code).join(', ');
  return `${duplicates.length} mặt hàng đã có trong báo giá (${names}). Bấm "Vẫn thêm" để thêm dòng mới cho các mặt hàng này.`;
}

export type BuildLinesResult =
  | { readonly ok: true; readonly lines: QuoteLineInput[] }
  | { readonly ok: false; readonly error: string; readonly invalidIds: readonly string[] };

/**
 * Dựng thân yêu cầu; một số lượng không hợp lệ thì không dựng dòng nào. `taxByOrder` (mẫu tính thuế theo tổng đơn):
 * không gửi thuế suất sửa tay.
 */
export function buildLines(picked: PickedMap, options: { readonly taxByOrder?: boolean } = {}): BuildLinesResult {
  if (picked.size === 0) return { ok: false, error: 'Vui lòng chọn ít nhất một mặt hàng.', invalidIds: [] };
  const lines: QuoteLineInput[] = [];
  const invalidIds: string[] = [];
  let error = '';
  for (const [id, entry] of picked) {
    const quantity = parseQuantity(entry.quantity);
    const priceText = entry.overridePrice?.trim() ?? '';
    const overrideUnitPrice = priceText ? parseNumber(priceText) : undefined;
    const vatText = options.taxByOrder ? '' : (entry.overrideVat?.trim() ?? '');
    const vat = vatText ? parseVatRate(vatText) : undefined;
    if (quantity === undefined || quantity <= 0) {
      invalidIds.push(id);
      error ||= 'Số lượng phải lớn hơn 0.';
    } else if (priceText && (overrideUnitPrice === undefined || overrideUnitPrice < 0)) {
      invalidIds.push(id);
      error ||= 'Đơn giá ghi đè phải là số không âm.';
    } else if (vat && !vat.ok) {
      invalidIds.push(id);
      error ||= vat.error;
    } else {
      lines.push({
        materialId: id,
        quantity,
        ...(overrideUnitPrice === undefined ? {} : { overrideUnitPrice }),
        ...(vat?.ok ? { overrideVatRate: vat.value } : {}),
      });
    }
  }
  if (invalidIds.length) return { ok: false, error, invalidIds };
  return { ok: true, lines };
}

/** Lỗi theo dòng trong thân lỗi 400 `LINES_INVALID` (rỗng nếu không phải loại lỗi này). */
export function lineErrorsOf(cause: unknown): QuoteLineError[] {
  const errors = (cause as { errors?: unknown } | undefined)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.filter(
    (entry): entry is QuoteLineError =>
      typeof entry === 'object' && entry !== null && typeof (entry as QuoteLineError).line === 'number' && typeof (entry as QuoteLineError).message === 'string',
  );
}

/** Câu hiển thị lỗi theo dòng: "Dòng 2 (QA-01): ...". */
export function describeLineErrors(errors: readonly QuoteLineError[], picked: PickedMap): string[] {
  const order = [...picked.values()];
  return errors.map((entry) => {
    const material = order[entry.line - 1]?.material;
    return `Dòng ${entry.line}${material ? ` (${material.code})` : ''}: ${entry.message}`;
  });
}

/**
 * Lỗi theo mặt hàng (id mặt hàng, câu lỗi) để đánh dấu ngay trên dòng của bảng chọn. Số dòng lỗi (`entry.line`, tính từ
 * 1) là thứ tự trong lô đã gửi, cũng là thứ tự chọn; ưu tiên `materialId` server trả về khi khớp mặt hàng đã chọn.
 */
export function lineErrorsByMaterial(errors: readonly QuoteLineError[], picked: PickedMap): ReadonlyMap<string, string> {
  const order = [...picked.values()];
  const result = new Map<string, string>();
  for (const entry of errors) {
    const id = picked.has(entry.materialId ?? '') ? (entry.materialId as string) : order[entry.line - 1]?.material.id;
    if (id && !result.has(id)) result.set(id, entry.message);
  }
  return result;
}

/** Mặt hàng Kho chưa khai giá bán (`null`; `undefined` là Kho chưa trả giá nên không kết luận). */
export const hasNoWarehousePrice = (material: Pick<CrmCatalogMaterial, 'salePrice'>): boolean => material.salePrice === null;

/** Gợi ý cách xử lý khi có dòng chưa có giá bán (`PRICE_NOT_FOUND`); không có lỗi loại này thì không gợi ý. */
export function lineErrorsHint(errors: readonly QuoteLineError[]): string | undefined {
  return errors.some((entry) => entry.code === 'PRICE_NOT_FOUND')
    ? 'Mặt hàng chưa có giá trong bảng giá đã chọn (hoặc chưa nhập giá ở Kho). Nhập "Đơn giá ghi đè" cho dòng đó, chọn bảng giá khác, nhờ quản trị bán hàng cập nhật ở Cài đặt > Bảng giá, hoặc bỏ mặt hàng đó khỏi lần thêm này.'
    : undefined;
}
