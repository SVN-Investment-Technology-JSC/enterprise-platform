import { randomBytes } from 'node:crypto';
import {
  QUOTE_LINE_COLUMNS_MAX,
  QUOTE_LINE_HIDDEN_KEY,
  QUOTE_LINE_ORDER_KEY,
  isDefaultLineColumnOrder,
  normalizeHiddenLineColumns,
  resolveLineColumnOrder,
  QUOTE_LINE_COLUMN_KEY_PREFIX,
  QUOTE_LINE_COLUMN_LABEL_MAX,
  QUOTE_LINE_COLUMN_TYPES,
  QUOTE_LINE_COLUMN_VALUE_MAX,
  QUOTE_LINE_RESERVED_COLUMN_LABELS,
  QUOTE_LINE_VALUE_KEY_PREFIX,
  QUOTE_SAVED_COLUMNS_MAX,
  type QuoteLineCellValue,
  type QuoteLineColumn,
  type QuoteLineColumnType,
  type QuoteSavedColumn,
} from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';
import { cleanText, foldLabel } from './extra-fields.js';

/**
 * Cột thêm nhanh của bảng dòng hàng và giá trị ô: hàm thuần, không DB.
 *
 * Lưu trong `quote_versions.custom_fields` (JSONB, không cần migration) cùng trường thêm nhanh, xem `quote-line-extras.ts`
 * của contracts: `c:<id cột>` là định nghĩa cột, `v:<id dòng>` là các ô của dòng. Dữ liệu hỏng thì bỏ qua khi đọc, không
 * bao giờ làm hỏng việc mở báo giá.
 */

const NUMBER_MAX = 1e15;
const ID_PATTERN = /^[a-z0-9]{4,16}$/;
const RESERVED = new Set(QUOTE_LINE_RESERVED_COLUMN_LABELS.map(foldLabel));

/** Giá trị ô theo id dòng rồi id cột. */
export type LineCellValues = Readonly<Record<string, Readonly<Record<string, QuoteLineCellValue>>>>;

export interface StoredLineExtras {
  readonly columns: QuoteLineColumn[];
  readonly values: LineCellValues;
  /** Khoá cột chuẩn bị tắt ở báo giá này. */
  readonly hidden: string[];
  /** Thứ tự cột đã lưu (thô, chưa thêm cột thiếu); rỗng là chưa đặt. */
  readonly order: string[];
}

function fail(code: string, message: string): never {
  throw new CrmValidationError(code, message);
}

export const lineColumnKey = (id: string): string => `${QUOTE_LINE_COLUMN_KEY_PREFIX}${id}`;
export const lineValueKey = (lineId: string): string => `${QUOTE_LINE_VALUE_KEY_PREFIX}${lineId}`;

const columnType = (value: unknown): QuoteLineColumnType | undefined =>
  QUOTE_LINE_COLUMN_TYPES.find((candidate) => candidate === value);

/** Kiểm tra giá trị đã lưu có hợp với kiểu cột (đọc lại, không ném lỗi). */
function storedCell(type: QuoteLineColumnType, value: unknown): QuoteLineCellValue | undefined {
  if (type === 'NUMBER' || type === 'MONEY') {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== 'string' || value === '') return undefined;
  if (type === 'DATE' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  return value;
}

/** Tách cột JSONB đã lưu thành cột thêm nhanh (xếp theo `order`, bỏ mục hỏng) và giá trị ô (chỉ cột, dòng hợp lệ). */
export function decodeStoredLineExtras(raw: unknown): StoredLineExtras {
  const found: { column: QuoteLineColumn; order: number }[] = [];
  const cells = new Map<string, Record<string, unknown>>();
  let hidden: string[] = [];
  let order: string[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (key === QUOTE_LINE_HIDDEN_KEY) {
        hidden = normalizeHiddenLineColumns(value);
      } else if (key === QUOTE_LINE_ORDER_KEY) {
        order = Array.isArray(value) ? value.filter((token): token is string => typeof token === 'string') : [];
      } else if (key.startsWith(QUOTE_LINE_COLUMN_KEY_PREFIX)) {
        const id = key.slice(QUOTE_LINE_COLUMN_KEY_PREFIX.length);
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const entry = value as Record<string, unknown>;
        const type = columnType(entry['type']);
        if (!ID_PATTERN.test(id) || typeof entry['label'] !== 'string' || !entry['label'] || !type) continue;
        const order =
          typeof entry['order'] === 'number' && Number.isFinite(entry['order']) ? entry['order'] : Number.MAX_SAFE_INTEGER;
        found.push({ column: { id, label: entry['label'], type, visible: entry['visible'] !== false }, order });
      } else if (key.startsWith(QUOTE_LINE_VALUE_KEY_PREFIX)) {
        const lineId = key.slice(QUOTE_LINE_VALUE_KEY_PREFIX.length);
        // `__proto__` làm khoá đối tượng sẽ đổi nguyên mẫu: dữ liệu như vậy không phải id dòng, bỏ qua.
        if (lineId !== '__proto__' && value && typeof value === 'object' && !Array.isArray(value)) {
          cells.set(lineId, value as Record<string, unknown>);
        }
      }
    }
  }
  found.sort((a, b) => a.order - b.order || a.column.id.localeCompare(b.column.id));
  const columns = found.slice(0, QUOTE_LINE_COLUMNS_MAX).map((item) => item.column);
  const byId = new Map(columns.map((column) => [column.id, column]));
  const values: Record<string, Record<string, QuoteLineCellValue>> = {};
  for (const [lineId, row] of cells) {
    const kept: Record<string, QuoteLineCellValue> = {};
    for (const [columnId, value] of Object.entries(row)) {
      const column = byId.get(columnId);
      const cell = column ? storedCell(column.type, value) : undefined;
      if (cell !== undefined) kept[columnId] = cell;
    }
    if (Object.keys(kept).length) values[lineId] = kept;
  }
  return { columns, values, hidden, order };
}

/** Phần ghi vào cột JSONB: định nghĩa cột (kèm `order`) và ô có giá trị. Trả đối tượng rỗng khi không có cột. */
export function encodeStoredLineExtras(
  columns: readonly QuoteLineColumn[],
  values: LineCellValues,
  hidden: readonly string[] = [],
  order: readonly string[] = [],
): Record<string, unknown> {
  const stored: Record<string, unknown> = {};
  const hiddenKeys = normalizeHiddenLineColumns(hidden);
  if (hiddenKeys.length) stored[QUOTE_LINE_HIDDEN_KEY] = hiddenKeys;
  // Thứ tự mặc định thì không lưu (báo giá in theo thứ tự cột của mẫu như trước).
  const extraIds = columns.map((column) => column.id);
  const resolved = resolveLineColumnOrder(order, extraIds);
  if (!isDefaultLineColumnOrder(resolved, extraIds)) stored[QUOTE_LINE_ORDER_KEY] = resolved;
  columns.forEach((column, order) => {
    stored[lineColumnKey(column.id)] = { label: column.label, type: column.type, visible: column.visible, order };
  });
  if (!columns.length) return stored;
  for (const [lineId, row] of Object.entries(values)) {
    if (Object.keys(row).length) stored[lineValueKey(lineId)] = row;
  }
  return stored;
}

const newId = (): string => randomBytes(5).toString('hex');

/**
 * Danh sách cột sau khi áp phần gửi lên (`patch`):
 * - `undefined`: giữ `previous`; `null` hoặc `[]`: xoá hết; mảng: thay toàn bộ, thứ tự mảng là thứ tự hiển thị.
 * - Tối đa `QUOTE_LINE_COLUMNS_MAX`; tên bắt buộc, tối đa `QUOTE_LINE_COLUMN_LABEL_MAX` ký tự, không trùng nhau (không phân
 *   biệt hoa thường) và không trùng tên cột chuẩn. Cột đã có (cùng mã, cùng tên) không bị kiểm lại tên cột chuẩn.
 */
export function applyLineColumns(previous: readonly QuoteLineColumn[], patch: unknown): QuoteLineColumn[] {
  if (patch === undefined) return [...previous];
  if (patch === null) return [];
  if (!Array.isArray(patch)) fail('LINE_COLUMN_INVALID', 'Danh sách cột thêm nhanh không hợp lệ.');
  if (patch.length > QUOTE_LINE_COLUMNS_MAX) {
    fail('LINE_COLUMN_LIMIT', `Mỗi báo giá chỉ thêm nhanh tối đa ${QUOTE_LINE_COLUMNS_MAX} cột.`);
  }
  return checkLineColumns(previous, patch);
}

function checkLineColumns(previous: readonly QuoteLineColumn[], patch: readonly unknown[]): QuoteLineColumn[] {
  const before = new Map(previous.map((column) => [column.id, foldLabel(column.label)]));
  const usedIds = new Set<string>();
  const usedLabels = new Set<string>();
  const result: QuoteLineColumn[] = [];
  for (const item of patch) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('LINE_COLUMN_INVALID', 'Cột thêm nhanh không hợp lệ.');
    const entry = item as Record<string, unknown>;
    if (typeof entry['label'] !== 'string') fail('LINE_COLUMN_INVALID', 'Vui lòng nhập tên cho cột.');
    const label = cleanText(entry['label']).replace(/\s+/g, ' ').trim();
    if (!label) fail('LINE_COLUMN_INVALID', 'Vui lòng nhập tên cho cột.');
    if (label.length > QUOTE_LINE_COLUMN_LABEL_MAX) {
      fail('LINE_COLUMN_INVALID', `Tên cột tối đa ${QUOTE_LINE_COLUMN_LABEL_MAX} ký tự.`);
    }
    let type: QuoteLineColumnType = 'TEXT';
    if (entry['type'] !== undefined && entry['type'] !== null) {
      const found = columnType(entry['type']);
      if (!found) fail('LINE_COLUMN_INVALID', `Kiểu của cột "${label}" không hợp lệ.`);
      type = found;
    }
    let id = typeof entry['id'] === 'string' ? entry['id'].trim().toLowerCase() : '';
    if (id && !ID_PATTERN.test(id)) fail('LINE_COLUMN_INVALID', 'Mã cột thêm nhanh không hợp lệ.');
    if (id && usedIds.has(id)) fail('LINE_COLUMN_INVALID', 'Mã cột thêm nhanh bị trùng.');
    while (!id || usedIds.has(id)) id = newId();
    const folded = foldLabel(label);
    if (usedLabels.has(folded)) fail('LINE_COLUMN_DUPLICATE', `Tên cột "${label}" bị trùng, vui lòng đặt tên khác.`);
    if (RESERVED.has(folded) && before.get(id) !== folded) {
      fail('LINE_COLUMN_RESERVED', `"${label}" là cột có sẵn của bảng dòng hàng, vui lòng đặt tên khác.`);
    }
    const visible = entry['visible'] === undefined || entry['visible'] === null ? true : entry['visible'] === true;
    usedIds.add(id);
    usedLabels.add(folded);
    result.push({ id, label, type, visible });
  }
  return result;
}

/** Giá trị một ô theo kiểu cột; rỗng (`null`, chuỗi rỗng) là `undefined` (xoá ô). */
export function parseCellValue(column: Pick<QuoteLineColumn, 'label' | 'type'>, raw: unknown): QuoteLineCellValue | undefined {
  const name = `"${column.label}"`;
  if (raw === null || raw === undefined) return undefined;
  switch (column.type) {
    case 'TEXT': {
      if (typeof raw !== 'string' && typeof raw !== 'number') {
        fail('LINE_CELL_INVALID', `Giá trị của cột ${name} phải là văn bản.`);
      }
      const text = cleanText(String(raw)).trim();
      if (text.length > QUOTE_LINE_COLUMN_VALUE_MAX) {
        fail('LINE_CELL_INVALID', `Giá trị của cột ${name} tối đa ${QUOTE_LINE_COLUMN_VALUE_MAX} ký tự.`);
      }
      return text === '' ? undefined : text;
    }
    case 'NUMBER':
    case 'MONEY': {
      if (typeof raw === 'string' && raw.trim() === '') return undefined;
      const value = typeof raw === 'string' ? Number(raw.trim()) : raw;
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > NUMBER_MAX) {
        fail('LINE_CELL_INVALID', `Giá trị của cột ${name} phải là một số hợp lệ.`);
      }
      return value;
    }
    case 'DATE': {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (text === '' && typeof raw === 'string') return undefined;
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
      const valid =
        !!match &&
        new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).toISOString().slice(0, 10) === text;
      if (!valid) {
        fail('LINE_CELL_INVALID', `Giá trị của cột ${name} phải là ngày dạng năm-tháng-ngày (ví dụ 2026-11-02).`);
      }
      return text;
    }
  }
}

/**
 * Giá trị ô sau khi áp phần sửa: gộp vào `current`, kiểm theo cột. Id dòng không có trong `lineIds` hoặc id cột không có
 * trong `columns`: lỗi (client đang xem bản cũ). Ô trống bị xoá.
 */
export function applyLineCells(
  columns: readonly QuoteLineColumn[],
  lineIds: ReadonlySet<string>,
  current: LineCellValues,
  patch: unknown,
): LineCellValues {
  if (patch === undefined || patch === null) return current;
  if (typeof patch !== 'object' || Array.isArray(patch)) fail('LINE_CELL_INVALID', 'Giá trị ô không hợp lệ.');
  const byId = new Map(columns.map((column) => [column.id, column]));
  const next: Record<string, Record<string, QuoteLineCellValue>> = {};
  for (const [lineId, row] of Object.entries(current)) next[lineId] = { ...row };
  for (const [lineId, cells] of Object.entries(patch as Record<string, unknown>)) {
    if (!lineIds.has(lineId)) fail('LINE_CELL_INVALID', 'Không tìm thấy dòng báo giá; vui lòng tải lại báo giá.');
    if (!cells || typeof cells !== 'object' || Array.isArray(cells)) fail('LINE_CELL_INVALID', 'Giá trị ô không hợp lệ.');
    const row = (next[lineId] ??= {});
    for (const [columnId, raw] of Object.entries(cells as Record<string, unknown>)) {
      const column = byId.get(columnId);
      if (!column) fail('LINE_CELL_INVALID', 'Không tìm thấy cột; vui lòng tải lại báo giá.');
      const value = parseCellValue(column, raw);
      if (value === undefined) delete row[columnId];
      else row[columnId] = value;
    }
  }
  return pruneLineCells(columns, lineIds, next);
}

/**
 * Giữ ô còn hợp lệ: dòng còn trong phiên bản, cột còn tồn tại và giá trị còn đúng kiểu (đổi kiểu cột thì ô của cột đó
 * bị bỏ). Gọi sau mỗi lần sửa dòng, cột để dòng bị xoá, cột bị bỏ không để lại dữ liệu rác.
 */
export function pruneLineCells(
  columns: readonly QuoteLineColumn[],
  lineIds: ReadonlySet<string>,
  values: LineCellValues,
): LineCellValues {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const kept: Record<string, Record<string, QuoteLineCellValue>> = {};
  for (const [lineId, row] of Object.entries(values)) {
    if (!lineIds.has(lineId)) continue;
    const cells: Record<string, QuoteLineCellValue> = {};
    for (const [columnId, value] of Object.entries(row)) {
      const column = byId.get(columnId);
      if (column && storedCell(column.type, value) !== undefined) cells[columnId] = value;
    }
    if (Object.keys(cells).length) kept[lineId] = cells;
  }
  return kept;
}

/** Đổi id dòng (phiên bản mới dùng id dòng mới): `mapping` là id cũ -> id mới; dòng không có trong `mapping` bị bỏ. */
export function remapLineCells(values: LineCellValues, mapping: ReadonlyMap<string, string>): LineCellValues {
  const next: Record<string, Readonly<Record<string, QuoteLineCellValue>>> = {};
  for (const [lineId, row] of Object.entries(values)) {
    const target = mapping.get(lineId);
    if (target) next[target] = row;
  }
  return next;
}

// ---------------------------------------------------------------------------
// Cột đã lưu của từng người ("Lưu dùng lại")
// ---------------------------------------------------------------------------

/** Khoá lưu danh sách cột đã lưu của một người trong `crm_schema.settings`. */
export const quoteSavedColumnsSettingKey = (userId: string): string => `quote.saved-columns.${userId}`;

/**
 * Kiểm và chuẩn hoá danh sách gửi lên (thay toàn bộ): tối đa `QUOTE_SAVED_COLUMNS_MAX`, tên không trùng (không phân biệt hoa
 * thường), cùng luật tên và kiểu với cột thêm nhanh. `null` hoặc `undefined` là danh sách rỗng.
 */
export function normalizeSavedColumns(raw: unknown): QuoteSavedColumn[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail('SAVED_COLUMN_INVALID', 'Danh sách cột đã lưu không hợp lệ.');
  if (raw.length > QUOTE_SAVED_COLUMNS_MAX) {
    fail('SAVED_COLUMN_LIMIT', `Chỉ lưu dùng lại tối đa ${QUOTE_SAVED_COLUMNS_MAX} cột.`);
  }
  // Danh sách lưu dài tới QUOTE_SAVED_COLUMNS_MAX; báo giá mới chỉ lấy tối đa QUOTE_LINE_COLUMNS_MAX cột đầu.
  const items = raw.map((item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? { label: (item as Record<string, unknown>)['label'], type: (item as Record<string, unknown>)['type'] }
      : item,
  );
  return checkLineColumns([], items).map((column) => ({ label: column.label, type: column.type }));
}

/** Đọc lại bản đã lưu: mục hỏng hoặc trùng tên bị bỏ, quá số lượng thì cắt; không bao giờ ném lỗi. */
export function parseStoredSavedColumns(raw: unknown): QuoteSavedColumn[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: QuoteSavedColumn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const label = typeof entry['label'] === 'string' ? entry['label'].trim() : '';
    const type = columnType(entry['type']);
    if (!label || !type) continue;
    const key = foldLabel(label);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ label, type });
    if (result.length >= QUOTE_SAVED_COLUMNS_MAX) break;
  }
  return result;
}

/** Cột cho báo giá mới từ danh sách đã lưu: mục không hợp lệ (ví dụ nay trùng tên cột chuẩn) bị bỏ, tối đa 10 cột; không bao giờ ném lỗi. */
export function savedColumnsToLineColumns(saved: readonly QuoteSavedColumn[]): QuoteLineColumn[] {
  const usable: QuoteSavedColumn[] = [];
  for (const column of saved) {
    try {
      applyLineColumns([], [{ label: column.label, type: column.type }]);
      usable.push(column);
    } catch {
      // bỏ qua mục không hợp lệ
    }
  }
  try {
    return applyLineColumns([], usable.slice(0, QUOTE_LINE_COLUMNS_MAX).map((column) => ({ label: column.label, type: column.type })));
  } catch {
    return [];
  }
}

/**
 * Thứ tự cột sau khi áp phần gửi lên: `undefined` giữ `current`; `null` hoặc `[]` về mặc định; mảng thì mã lạ, trùng bị bỏ,
 * cột còn thiếu thêm vào cuối. Luôn trả danh sách đầy đủ.
 */
export function applyLineColumnOrder(columns: readonly QuoteLineColumn[], current: readonly string[], patch: unknown): string[] {
  const extraIds = columns.map((column) => column.id);
  if (patch === undefined) return resolveLineColumnOrder(current, extraIds);
  if (patch === null) return resolveLineColumnOrder([], extraIds);
  if (!Array.isArray(patch)) fail('LINE_ORDER_INVALID', 'Thứ tự cột không hợp lệ.');
  return resolveLineColumnOrder(patch, extraIds);
}
