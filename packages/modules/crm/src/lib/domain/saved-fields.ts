import {
  QUOTE_EXTRA_FIELD_TYPES,
  QUOTE_SAVED_FIELDS_MAX,
  type CustomFieldDefinition,
  type QuoteExtraField,
  type QuoteSavedField,
} from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';
import { applyExtraFields } from './extra-fields.js';

/**
 * Trường đã lưu của từng người ("Lưu dùng lại"): hàm thuần, không DB.
 *
 * Lưu riêng cho mỗi người ở `crm_schema.settings` (khoá `quote.saved-fields.<userId>`, giá trị là mảng JSON
 * `{label, type, value}`, không cần migration). Báo giá mới của người đó tự có sẵn các trường này dưới dạng trường thêm nhanh.
 */

/** Khoá lưu danh sách trường đã lưu của một người trong `crm_schema.settings`. */
export const quoteSavedFieldsSettingKey = (userId: string): string => `quote.saved-fields.${userId}`;

/**
 * Kiểm và chuẩn hoá danh sách gửi lên (thay toàn bộ): tối đa `QUOTE_SAVED_FIELDS_MAX`, nhãn không trùng (không phân biệt hoa
 * thường), cùng luật nhãn, kiểu, giá trị với trường thêm nhanh. `null` hoặc `undefined` là danh sách rỗng.
 */
export function normalizeSavedFields(raw: unknown): QuoteSavedField[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new CrmValidationError('SAVED_FIELD_INVALID', 'Danh sách trường đã lưu không hợp lệ.');
  if (raw.length > QUOTE_SAVED_FIELDS_MAX) {
    throw new CrmValidationError('SAVED_FIELD_LIMIT', `Chỉ lưu dùng lại tối đa ${QUOTE_SAVED_FIELDS_MAX} trường.`);
  }
  // Bỏ mã (nếu client gửi) để không lưu mã dòng của một báo giá cụ thể.
  const items = raw.map((item) => (item && typeof item === 'object' && !Array.isArray(item) ? { ...(item as object), id: undefined } : item));
  return applyExtraFields([], [], items).map((field) => ({ label: field.label, type: field.type, value: field.value }));
}

/** Đọc lại bản đã lưu: mục hỏng hoặc trùng nhãn bị bỏ, quá số lượng thì cắt; không bao giờ ném lỗi. */
export function parseStoredSavedFields(raw: unknown): QuoteSavedField[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: QuoteSavedField[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const label = typeof entry['label'] === 'string' ? entry['label'].trim() : '';
    const value = entry['value'];
    if (!label || (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value)))) continue;
    const key = label.toLocaleLowerCase('vi');
    if (seen.has(key)) continue;
    seen.add(key);
    const type = QUOTE_EXTRA_FIELD_TYPES.find((candidate) => candidate === entry['type']) ?? 'TEXT';
    result.push({ label, type, value });
    if (result.length >= QUOTE_SAVED_FIELDS_MAX) break;
  }
  return result;
}

/**
 * Trường thêm nhanh cho báo giá mới từ danh sách đã lưu. Trường mà tên nay trùng trường cấu hình sẵn đang bật thì bỏ qua
 * (nhập ở trường đó); mục nào không hợp lệ cũng bỏ qua, không bao giờ chặn việc lập báo giá.
 */
export function savedFieldsToExtras(definitions: readonly CustomFieldDefinition[], saved: readonly QuoteSavedField[]): QuoteExtraField[] {
  const defined = new Set(definitions.filter((definition) => definition.active).map((definition) => definition.name.trim().toLocaleLowerCase('vi')));
  const usable: QuoteExtraField[] = [];
  for (const field of saved) {
    if (defined.has(field.label.trim().toLocaleLowerCase('vi'))) continue;
    try {
      usable.push(...applyExtraFields([], [], [{ label: field.label, type: field.type, value: field.value }]));
    } catch {
      // bỏ qua mục không hợp lệ
    }
  }
  try {
    return applyExtraFields([], [], usable.map((field) => ({ label: field.label, type: field.type, value: field.value })));
  } catch {
    return [];
  }
}
