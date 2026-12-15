import {
  QUOTE_LINE_ALL_STANDARD_COLUMNS,
  QUOTE_LINE_COLUMNS_MAX,
  QUOTE_LINE_COLUMN_TYPES,
  QUOTE_SAVED_LAYOUT_MAX,
  lineStandardToken,
  type QuoteLineColumn,
  type QuoteSavedLayoutItem,
} from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';
import { foldLabel } from './extra-fields.js';
import { applyLineColumns, normalizeSavedColumns } from './line-extras.js';

/**
 * Bố cục cột đã lưu của từng người ("Lưu bố cục này làm mặc định của tôi"): hàm thuần, không DB.
 *
 * Lưu riêng cho mỗi người ở `crm_schema.settings` (khoá `quote.saved-layout.<userId>`, mảng JSON các mục theo thứ tự hiển thị,
 * không cần migration). Báo giá mới của người đó tự áp bố cục: thứ tự, cột chuẩn tắt và cột thêm nhanh đã tick.
 */

export const quoteSavedLayoutSettingKey = (userId: string): string => `quote.saved-layout.${userId}`;

const STANDARD = new Map(QUOTE_LINE_ALL_STANDARD_COLUMNS.map((column) => [column.key, column]));
const bad = (message: string): never => {
  throw new CrmValidationError('SAVED_LAYOUT_INVALID', message);
};

/** Kiểm và chuẩn hoá danh sách gửi lên (thay toàn bộ): cột chuẩn đúng khoá, không trùng, cột bắt buộc luôn hiện; cột thêm nhanh theo luật tên và kiểu của cột. */
export function normalizeSavedLayout(raw: unknown): QuoteSavedLayoutItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return bad('Bố cục cột đã lưu không hợp lệ.');
  if (raw.length > QUOTE_SAVED_LAYOUT_MAX) return bad(`Bố cục lưu tối đa ${QUOTE_SAVED_LAYOUT_MAX} mục.`);
  const seen = new Set<string>();
  const checked: { item: Record<string, unknown>; index: number }[] = [];
  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) bad('Mục của bố cục không hợp lệ.');
    checked.push({ item: item as Record<string, unknown>, index });
  });
  // Cột thêm nhanh: kiểm tên, kiểu, trùng bằng luật của cột (tối đa như danh sách cột đã lưu).
  const cols = checked.filter(({ item }) => item['kind'] === 'col');
  const normalizedCols = normalizeSavedColumns(cols.map(({ item }) => ({ label: item['label'], type: item['type'] })));
  let colIndex = 0;
  return checked.map(({ item }): QuoteSavedLayoutItem => {
    const visible = item['visible'] !== false;
    if (item['kind'] === 'std') {
      const key = typeof item['key'] === 'string' ? item['key'] : '';
      const column = STANDARD.get(key);
      if (!column) return bad('Cột có sẵn trong bố cục không hợp lệ.');
      if (seen.has(key)) return bad('Cột có sẵn bị lặp trong bố cục.');
      seen.add(key);
      return { kind: 'std', key, visible: column.fixed ? true : visible };
    }
    if (item['kind'] === 'col') {
      const column = normalizedCols[colIndex++];
      return { kind: 'col', label: column.label, type: column.type, visible };
    }
    return bad('Mục của bố cục không hợp lệ.');
  });
}

/** Đọc lại bản đã lưu: mục hỏng hoặc trùng bị bỏ, quá số lượng thì cắt; không bao giờ ném lỗi. */
export function parseStoredSavedLayout(raw: unknown): QuoteSavedLayoutItem[] {
  if (!Array.isArray(raw)) return [];
  const seenStd = new Set<string>();
  const seenCol = new Set<string>();
  const result: QuoteSavedLayoutItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const visible = entry['visible'] !== false;
    if (entry['kind'] === 'std') {
      const column = typeof entry['key'] === 'string' ? STANDARD.get(entry['key']) : undefined;
      if (!column || seenStd.has(column.key)) continue;
      seenStd.add(column.key);
      result.push({ kind: 'std', key: column.key, visible: column.fixed ? true : visible });
    } else if (entry['kind'] === 'col') {
      const label = typeof entry['label'] === 'string' ? entry['label'].trim() : '';
      const type = QUOTE_LINE_COLUMN_TYPES.find((candidate) => candidate === entry['type']);
      if (!label || !type || seenCol.has(foldLabel(label))) continue;
      seenCol.add(foldLabel(label));
      result.push({ kind: 'col', label, type, visible });
    }
    if (result.length >= QUOTE_SAVED_LAYOUT_MAX) break;
  }
  return result;
}

/**
 * Cột cho báo giá mới từ bố cục đã lưu: cột thêm nhanh (tối đa 10, mục không hợp lệ như nay trùng tên cột chuẩn thì bỏ), thứ
 * tự đầy đủ và cột chuẩn bị tắt. Không bao giờ ném lỗi.
 */
export function savedLayoutToQuote(items: readonly QuoteSavedLayoutItem[]): { columns: QuoteLineColumn[]; order: string[]; hidden: string[] } {
  const usable: Extract<QuoteSavedLayoutItem, { kind: 'col' }>[] = [];
  for (const item of items) {
    if (item.kind !== 'col' || usable.length >= QUOTE_LINE_COLUMNS_MAX) continue;
    try {
      applyLineColumns([], [...usable, item].map((column) => ({ label: column.label, type: column.type })));
      usable.push(item);
    } catch {
      // bỏ qua mục không hợp lệ
    }
  }
  let columns: QuoteLineColumn[] = [];
  try {
    columns = applyLineColumns([], usable.map((column) => ({ label: column.label, type: column.type, visible: column.visible })));
  } catch {
    return { columns: [], order: items.filter((item) => item.kind === 'std').map((item) => lineStandardToken(item.key)), hidden: [] };
  }
  const byLabel = new Map(columns.map((column) => [foldLabel(column.label), column]));
  const order: string[] = [];
  const hidden: string[] = [];
  for (const item of items) {
    if (item.kind === 'std') {
      order.push(lineStandardToken(item.key));
      if (!item.visible) hidden.push(item.key);
    } else {
      const column = byLabel.get(foldLabel(item.label));
      if (column) order.push(column.id);
    }
  }
  return { columns, order, hidden };
}
