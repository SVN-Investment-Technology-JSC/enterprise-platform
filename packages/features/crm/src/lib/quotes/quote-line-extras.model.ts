import {
  QUOTE_LINE_ALL_STANDARD_COLUMNS,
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
  type QuoteSavedLayoutItem,
  lineStandardToken,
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

/** Lỗi của tên cột (rỗng, quá dài, trùng cột khác, trùng cột có sẵn); `exceptId` là cột đang đổi tên. */
export function checkColumnLabel(label: string, columns: readonly QuoteLineColumn[], exceptId?: string): string | undefined {
  const text = label.replace(/\s+/g, ' ').trim();
  if (!text) return 'Vui lòng nhập tên cho cột.';
  if (text.length > QUOTE_LINE_COLUMN_LABEL_MAX) return `Tên cột tối đa ${QUOTE_LINE_COLUMN_LABEL_MAX} ký tự.`;
  const folded = foldName(text);
  if (columns.some((column) => column.id !== exceptId && foldName(column.label) === folded)) return `Tên cột "${text}" bị trùng, vui lòng đặt tên khác.`;
  const current = columns.find((column) => column.id === exceptId);
  if (RESERVED.has(folded) && !(current && foldName(current.label) === folded)) return `"${text}" là cột có sẵn của bảng dòng hàng, vui lòng đặt tên khác.`;
  return undefined;
}

// --- Danh sách cột duy nhất của hộp "Cột" (cột chuẩn và cột thêm nhanh, theo thứ tự hiển thị) ---------------------------

/** Một hàng của hộp "Cột". `token` là mã trong thứ tự (`std:<khoá>` hoặc id cột thêm nhanh). */
export interface ColumnRowModel {
  readonly token: string;
  readonly kind: 'std' | 'col';
  /** Khoá cột chuẩn hoặc id cột thêm nhanh. */
  readonly id: string;
  readonly label: string;
  /** Cột bắt buộc (STT, Mặt hàng, Số lượng): kéo được, không tắt được. */
  readonly fixed: boolean;
  readonly visible: boolean;
  readonly column?: QuoteLineColumn;
}

const STANDARD_BY_TOKEN = new Map(QUOTE_LINE_ALL_STANDARD_COLUMNS.map((column) => [lineStandardToken(column.key), column]));

/** Hàng hiển thị theo thứ tự; cột giá vốn, biên không có cho người không được xem giá vốn (vẫn giữ trong thứ tự). */
export function columnRows(order: readonly string[], columns: readonly QuoteLineColumn[], hidden: readonly string[], costHidden: boolean): ColumnRowModel[] {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const rows: ColumnRowModel[] = [];
  for (const token of order) {
    const standard = STANDARD_BY_TOKEN.get(token);
    if (standard) {
      if (standard.costOnly && costHidden) continue;
      rows.push({ token, kind: 'std', id: standard.key, label: standard.label, fixed: standard.fixed, visible: standard.fixed || !hidden.includes(standard.key) });
      continue;
    }
    const column = byId.get(token);
    if (column) rows.push({ token, kind: 'col', id: column.id, label: column.label, fixed: false, visible: column.visible, column });
  }
  return rows;
}

/** Dời `token` một bước lên (-1) hoặc xuống (+1) so với hàng đang hiện kề bên (`shown` là các mã đang hiện theo thứ tự). */
export function moveToken(order: readonly string[], shown: readonly string[], token: string, delta: -1 | 1): string[] {
  const at = shown.indexOf(token);
  const neighbour = shown[at + delta];
  if (at < 0 || neighbour === undefined) return [...order];
  return moveBefore(order, token, delta === -1 ? neighbour : null, delta === 1 ? neighbour : null);
}

/** Đặt `token` ngay trước `before`, hoặc ngay sau `after` (một trong hai); không có cả hai thì xuống cuối. */
export function moveBefore(order: readonly string[], token: string, before: string | null, after: string | null = null): string[] {
  const rest = order.filter((item) => item !== token);
  if (before !== null) {
    const index = rest.indexOf(before);
    if (index >= 0) return [...rest.slice(0, index), token, ...rest.slice(index)];
  }
  if (after !== null) {
    const index = rest.indexOf(after);
    if (index >= 0) return [...rest.slice(0, index + 1), token, ...rest.slice(index + 1)];
  }
  return [...rest, token];
}

/** Mã cột thêm nhanh mới do client sinh (`[a-z0-9]{10}`), để đặt đúng vị trí ngay trong một lần lưu. */
export function newColumnId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let index = 0; index < 10; index += 1) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

/**
 * Bố cục lưu làm mặc định của người dùng: mọi cột chuẩn (thứ tự, ẩn hiện) và các cột thêm nhanh đã tick (`ticked` là tên
 * đã gấp). Cột thêm nhanh không tick không vào bố cục.
 */
export function buildSavedLayout(
  order: readonly string[],
  columns: readonly QuoteLineColumn[],
  hidden: readonly string[],
  ticked: ReadonlySet<string>,
): QuoteSavedLayoutItem[] {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const items: QuoteSavedLayoutItem[] = [];
  for (const token of order) {
    const standard = STANDARD_BY_TOKEN.get(token);
    if (standard) {
      items.push({ kind: 'std', key: standard.key, visible: standard.fixed || !hidden.includes(standard.key) });
      continue;
    }
    const column = byId.get(token);
    if (column && ticked.has(foldName(column.label))) items.push({ kind: 'col', label: column.label, type: column.type, visible: column.visible });
  }
  return items;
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
