import { QUOTE_FREE_LINE_NAME_MAX, QUOTE_SAVED_ITEMS_MAX, type QuoteSavedItem } from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';
import { cleanText, foldLabel } from './extra-fields.js';

/**
 * Dòng tự do đã nhớ của từng người (gợi ý khi gõ dòng tự do ở báo giá): hàm thuần, không DB.
 *
 * Lưu riêng cho mỗi người ở `crm_schema.settings` (khoá `quote.saved-items.<userId>`, mảng JSON
 * `{name, unit, unitPrice, vatRate}`, không cần migration). Đây không phải mặt hàng Kho: không tồn kho, không giá vốn,
 * chỉ gợi ý tên và tự điền ĐVT, đơn giá, VAT.
 */

export const quoteSavedItemsSettingKey = (userId: string): string => `quote.saved-items.${userId}`;

const AMOUNT_MAX = 1e13;

const keyOf = (item: Pick<QuoteSavedItem, 'name' | 'unit'>): string => `${foldLabel(item.name)}|${foldLabel(item.unit)}`;

function item(raw: unknown): QuoteSavedItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const name = typeof entry['name'] === 'string' ? cleanText(entry['name']).replace(/\s+/g, ' ').trim() : '';
  const unit = typeof entry['unit'] === 'string' ? cleanText(entry['unit']).replace(/\s+/g, ' ').trim() : '';
  const price = entry['unitPrice'];
  const vat = entry['vatRate'];
  if (!name || name.length > QUOTE_FREE_LINE_NAME_MAX || !unit || unit.length > 50) return null;
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > AMOUNT_MAX) return null;
  const vatRate = typeof vat === 'number' && Number.isFinite(vat) && vat >= 0 && vat <= 100 ? vat : null;
  return { name, unit, unitPrice: price, vatRate };
}

/** Kiểm và chuẩn hoá danh sách gửi lên (thay toàn bộ): tối đa `QUOTE_SAVED_ITEMS_MAX`, mục sai là lỗi, trùng tên và ĐVT thì giữ mục sau. */
export function normalizeSavedItems(raw: unknown): QuoteSavedItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new CrmValidationError('SAVED_ITEM_INVALID', 'Danh sách dòng đã nhớ không hợp lệ.');
  if (raw.length > QUOTE_SAVED_ITEMS_MAX) {
    throw new CrmValidationError('SAVED_ITEM_LIMIT', `Chỉ nhớ tối đa ${QUOTE_SAVED_ITEMS_MAX} dòng.`);
  }
  const byKey = new Map<string, QuoteSavedItem>();
  for (const entry of raw) {
    const parsed = item(entry);
    if (!parsed) throw new CrmValidationError('SAVED_ITEM_INVALID', 'Dòng đã nhớ cần có tên, đơn vị tính và đơn giá hợp lệ.');
    byKey.delete(keyOf(parsed));
    byKey.set(keyOf(parsed), parsed);
  }
  return [...byKey.values()];
}

/** Đọc lại bản đã lưu: mục hỏng bị bỏ, quá số lượng thì cắt; không bao giờ ném lỗi. */
export function parseStoredSavedItems(raw: unknown): QuoteSavedItem[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, QuoteSavedItem>();
  for (const entry of raw) {
    const parsed = item(entry);
    if (parsed) {
      byKey.delete(keyOf(parsed));
      byKey.set(keyOf(parsed), parsed);
    }
  }
  return [...byKey.values()].slice(-QUOTE_SAVED_ITEMS_MAX);
}
