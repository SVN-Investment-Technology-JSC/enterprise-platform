import {
  QUOTE_LINE_COLUMNS_MAX,
  QUOTE_LINE_COLUMN_LABEL_MAX,
  QUOTE_LINE_COLUMN_VALUE_MAX,
  QUOTE_LINE_RESERVED_COLUMN_LABELS,
  formatQuoteDate,
  formatQuoteMoney,
  formatQuoteNumber,
  type QuoteLine,
  type QuoteLineCellValue,
  type QuoteLineColumn,
  type QuoteLineColumnType,
  type QuoteSavedColumn,
  type SaveQuoteLineColumn,
} from '@enterprise-platform/contracts-crm';
import { foldName } from './use-my-saved-lines';

/** Logic thuần của cột thêm nhanh và dòng tự do trong bảng dòng hàng báo giá. */

const RESERVED = new Set(QUOTE_LINE_RESERVED_COLUMN_LABELS.map(foldName));

/** Giá trị ô của một dòng theo cột; không có thì `undefined`. */
export const cellOf = (line: Pick<QuoteLine, 'extraValues'>, column: Pick<QuoteLineColumn, 'id'>): QuoteLineCellValue | undefined =>
  line.extraValues?.[column.id];

/** Chữ hiển thị của ô (bảng ở chế độ chỉ xem): tiền, số theo vi-VN, ngày dd/mm/yyyy. Không có giá trị thì chuỗi rỗng. */
export function cellDisplay(column: Pick<QuoteLineColumn, 'type'>, value: QuoteLineCellValue | undefined): string {
  if (value === undefined || value === '') return '';
  if (column.type === 'MONEY') return typeof value === 'number' ? formatQuoteMoney(value) : String(value);
  if (column.type === 'NUMBER') return typeof value === 'number' ? formatQuoteNumber(value, 4) : String(value);
  if (column.type === 'DATE') return typeof value === 'string' ? formatQuoteDate(value) || value : '';
  return String(value);
}

/** Cột số, tiền canh phải; ngày, văn bản canh trái (cùng quy ước với bản in). */
export const isNumericColumn = (type: QuoteLineColumnType): boolean => type === 'NUMBER' || type === 'MONEY';

/** Giá trị gõ trong ô (chuỗi) đổi thành giá trị gửi server: rỗng là `null` (xoá ô); số không hợp lệ là lỗi. */
export function parseCellText(column: Pick<QuoteLineColumn, 'type' | 'label'>, text: string): { ok: true; value: QuoteLineCellValue | null } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: null };
  if (column.type === 'NUMBER' || column.type === 'MONEY') {
    const value = Number(trimmed);
    if (!Number.isFinite(value) || Math.abs(value) > 1e15) return { ok: false, error: `Giá trị của cột "${column.label}" phải là một số hợp lệ.` };
    return { ok: true, value };
  }
  if (trimmed.length > QUOTE_LINE_COLUMN_VALUE_MAX) {
    return { ok: false, error: `Giá trị của cột "${column.label}" tối đa ${QUOTE_LINE_COLUMN_VALUE_MAX} ký tự.` };
  }
  return { ok: true, value: trimmed };
}

/** Chữ ban đầu của ô nhập cho một giá trị (số dạng chuẩn để `VnNumberInput` định dạng). */
export const cellEditText = (value: QuoteLineCellValue | undefined): string => (value === undefined ? '' : String(value));

/** Một hàng trong hộp quản lý cột. `id` rỗng là cột mới. */
export interface ColumnRow {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly type: QuoteLineColumnType;
  readonly visible: boolean;
  /** Ô "Lưu dùng lại". */
  readonly save: boolean;
}

let sequence = 0;
export const newColumnRowKey = (): string => `new-${(sequence += 1)}`;

export function rowsFromColumns(columns: readonly QuoteLineColumn[], saved: readonly QuoteSavedColumn[] | undefined): ColumnRow[] {
  const savedNames = new Set((saved ?? []).map((column) => foldName(column.label)));
  return columns.map((column) => ({ key: column.id, id: column.id, label: column.label, type: column.type, visible: column.visible, save: savedNames.has(foldName(column.label)) }));
}

/**
 * Kiểm các hàng rồi dựng danh sách cột gửi server (thay toàn bộ) và danh sách cột dùng lại mới. Cột đang có trong danh sách
 * dùng lại mà bị xoá hoặc bỏ tick thì gỡ khỏi danh sách dùng lại; đổi tên cột đã lưu thì thay bản cũ.
 */
export function buildColumnPatch(
  rows: readonly ColumnRow[],
  previous: readonly QuoteLineColumn[],
  saved: readonly QuoteSavedColumn[] | undefined,
): { ok: true; columns: SaveQuoteLineColumn[]; saved: QuoteSavedColumn[] | undefined } | { ok: false; error: string } {
  if (rows.length > QUOTE_LINE_COLUMNS_MAX) return { ok: false, error: `Mỗi báo giá chỉ thêm nhanh tối đa ${QUOTE_LINE_COLUMNS_MAX} cột.` };
  const before = new Map(previous.map((column) => [column.id, foldName(column.label)]));
  const seen = new Set<string>();
  for (const row of rows) {
    const label = row.label.replace(/\s+/g, ' ').trim();
    if (!label) return { ok: false, error: 'Vui lòng nhập tên cho mọi cột.' };
    if (label.length > QUOTE_LINE_COLUMN_LABEL_MAX) return { ok: false, error: `Tên cột tối đa ${QUOTE_LINE_COLUMN_LABEL_MAX} ký tự.` };
    const folded = foldName(label);
    if (seen.has(folded)) return { ok: false, error: `Tên cột "${label}" bị trùng, vui lòng đặt tên khác.` };
    seen.add(folded);
    if (RESERVED.has(folded) && (!row.id || before.get(row.id) !== folded)) {
      return { ok: false, error: `"${label}" là cột có sẵn của bảng dòng hàng, vui lòng đặt tên khác.` };
    }
  }
  const columns = rows.map((row) => ({ ...(row.id ? { id: row.id } : {}), label: row.label.replace(/\s+/g, ' ').trim(), type: row.type, visible: row.visible }));
  if (!saved) return { ok: true, columns, saved: undefined };
  // Cột đã lưu dùng lại: bỏ các tên mà hàng hiện tại không còn tick (kể cả tên cũ của cột vừa đổi tên), rồi thêm hàng đang tick.
  const touched = new Set([...previous.map((column) => foldName(column.label)), ...rows.map((row) => foldName(row.label))]);
  const keep = saved.filter((column) => !touched.has(foldName(column.label)));
  const ticked = rows.filter((row) => row.save).map((row) => ({ label: row.label.replace(/\s+/g, ' ').trim(), type: row.type }));
  const next = [...keep, ...ticked];
  const changed = JSON.stringify(next) !== JSON.stringify(saved);
  return { ok: true, columns, saved: changed ? next : undefined };
}

/** Dòng tự do: kiểm ô nhập rồi dựng yêu cầu thêm dòng. */
export interface FreeLineText {
  readonly name: string;
  readonly unit: string;
  readonly quantity: string;
  readonly price: string;
  readonly vat: string;
}

export const EMPTY_FREE_LINE: FreeLineText = { name: '', unit: '', quantity: '1', price: '', vat: '' };

export function buildFreeLine(
  text: FreeLineText,
  taxByOrder: boolean,
): { ok: true; line: { freeName: string; unit: string; quantity: number; overrideUnitPrice: number; overrideVatRate?: number | null } } | { ok: false; error: string; field: keyof FreeLineText } {
  const name = text.name.replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, error: 'Vui lòng nhập tên hàng hoá, dịch vụ.', field: 'name' };
  if (name.length > 300) return { ok: false, error: 'Tên hàng hoá, dịch vụ tối đa 300 ký tự.', field: 'name' };
  const unit = text.unit.trim();
  if (!unit) return { ok: false, error: 'Vui lòng nhập đơn vị tính.', field: 'unit' };
  const quantity = Number(text.quantity.trim() === '' ? Number.NaN : text.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return { ok: false, error: 'Số lượng phải lớn hơn 0.', field: 'quantity' };
  if (text.price.trim() === '') return { ok: false, error: 'Vui lòng nhập đơn giá.', field: 'price' };
  const price = Number(text.price);
  if (!Number.isFinite(price) || price < 0) return { ok: false, error: 'Đơn giá phải là số không âm.', field: 'price' };
  let vat: number | null = null;
  if (!taxByOrder && text.vat.trim() !== '') {
    vat = Number(text.vat);
    if (!Number.isFinite(vat) || vat < 0 || vat > 100) return { ok: false, error: 'Thuế suất phải từ 0 đến 100%.', field: 'vat' };
  }
  return { ok: true, line: { freeName: name, unit, quantity, overrideUnitPrice: price, ...(vat === null ? {} : { overrideVatRate: vat }) } };
}
