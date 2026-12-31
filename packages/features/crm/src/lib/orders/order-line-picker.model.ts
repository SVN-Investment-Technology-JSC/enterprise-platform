import type { CrmCatalogMaterial } from '@enterprise-platform/contracts-crm';
import { parseInputNumber, parseVatRate } from '../pricing/pricing.model';
import { parseQuantity } from '../quotes/quote-line-picker.model';

/**
 * Logic thuần của hộp thoại "Thêm dòng đơn": chọn nhiều mặt hàng, mỗi mặt hàng có số lượng, đơn giá, thuế suất riêng.
 * Đơn giá điền sẵn từ giá bán đề xuất của Kho; mặt hàng Kho chưa có giá thì để trống và bắt buộc nhập.
 */

export interface OrderPick {
  readonly material: CrmCatalogMaterial;
  readonly quantity: string;
  readonly price: string;
  readonly vat: string;
}

export type OrderPickMap = ReadonlyMap<string, OrderPick>;
export type OrderPickField = 'quantity' | 'price' | 'vat';

/** Lỗi theo mặt hàng: ô lỗi và câu lỗi (ô nào lỗi thì tô đỏ ô đó). */
export interface OrderPickError {
  readonly materialId: string;
  readonly field: OrderPickField;
  readonly message: string;
}

export interface OrderLineInput {
  readonly materialId: string;
  readonly quantity: number;
  readonly overrideUnitPrice: number | null;
  readonly overrideVatRate: number | null;
}

/** Giá bán đề xuất của Kho dưới dạng chữ để điền vào ô; rỗng khi Kho chưa có giá. */
export const suggestedPrice = (material: Pick<CrmCatalogMaterial, 'salePrice'>): string =>
  material.salePrice === null || material.salePrice === undefined ? '' : String(material.salePrice);

/**
 * Thuế suất khai ở Kho dưới dạng chữ để điền vào ô (Kho để trống là 10%); rỗng khi Kho chưa trả thuế suất
 * (`undefined`: để bảng giá quyết định).
 */
export const suggestedVat = (material: Pick<CrmCatalogMaterial, 'vatRate'>): string =>
  material.vatRate === undefined ? '' : String(material.vatRate ?? 10);

export function pickOrderMaterials(picked: OrderPickMap, materials: readonly CrmCatalogMaterial[], on: boolean): OrderPickMap {
  const next = new Map(picked);
  for (const material of materials) {
    if (!on) next.delete(material.id);
    else if (!next.has(material.id)) next.set(material.id, { material, quantity: '1', price: suggestedPrice(material), vat: suggestedVat(material) });
  }
  return next;
}

export function setOrderPickField(picked: OrderPickMap, id: string, field: OrderPickField, value: string): OrderPickMap {
  const current = picked.get(id);
  if (!current) return picked;
  return new Map(picked).set(id, { ...current, [field]: value });
}

export type BuildOrderLinesResult =
  | { readonly ok: true; readonly lines: OrderLineInput[] }
  | { readonly ok: false; readonly errors: readonly OrderPickError[] };

/**
 * Dựng các dòng gửi lên server; gom mọi lỗi của mọi dòng một lượt để tô đỏ hết các ô thiếu.
 * `withPrice` false (đơn lập từ báo giá): không có cột giá, thuế suất, chỉ gửi số lượng.
 * Giá để đúng bằng giá đề xuất của Kho thì không ghi đè (đơn vẫn tính theo bảng giá hoặc hợp đồng); sửa giá hoặc
 * mặt hàng Kho chưa có giá thì ghi đè. Thuế suất làm tương tự với thuế suất khai ở Kho.
 */
export function buildOrderLines(picked: OrderPickMap, withPrice: boolean): BuildOrderLinesResult {
  const errors: OrderPickError[] = [];
  const lines: OrderLineInput[] = [];
  for (const [id, entry] of picked) {
    const quantity = parseQuantity(entry.quantity);
    if (quantity === undefined || quantity <= 0) errors.push({ materialId: id, field: 'quantity', message: 'Số lượng phải lớn hơn 0.' });
    let overrideUnitPrice: number | null = null;
    let overrideVatRate: number | null = null;
    if (withPrice) {
      const priceText = entry.price.trim();
      if (!priceText) errors.push({ materialId: id, field: 'price', message: 'Chưa nhập đơn giá.' });
      else {
        const price = parseInputNumber(priceText);
        if (price === undefined || price < 0) errors.push({ materialId: id, field: 'price', message: 'Đơn giá phải là số không âm.' });
        else if (priceText !== suggestedPrice(entry.material)) overrideUnitPrice = price;
      }
      const vatText = entry.vat.trim();
      if (vatText) {
        const vat = parseVatRate(vatText);
        if (!vat.ok) errors.push({ materialId: id, field: 'vat', message: vat.error });
        else if (vatText !== suggestedVat(entry.material)) overrideVatRate = vat.value;
      }
    }
    if (quantity !== undefined && !errors.some((error) => error.materialId === id)) {
      lines.push({ materialId: id, quantity, overrideUnitPrice, overrideVatRate });
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, lines };
}

/** Câu tổng hợp lỗi để ghi trên form: "Dòng 2 (VT-02): Chưa nhập đơn giá.". */
export function describeOrderPickErrors(errors: readonly OrderPickError[], picked: OrderPickMap): string[] {
  const order = [...picked.keys()];
  return errors.map((error) => {
    const index = order.indexOf(error.materialId);
    const code = picked.get(error.materialId)?.material.code;
    return `Dòng ${index + 1}${code ? ` (${code})` : ''}: ${error.message}`;
  });
}

/** Ô nào của mặt hàng nào đang lỗi. */
export const hasOrderPickError = (errors: readonly OrderPickError[], id: string, field: OrderPickField): boolean =>
  errors.some((error) => error.materialId === id && error.field === field);
