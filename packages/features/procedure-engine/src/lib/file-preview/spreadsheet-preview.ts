/**
 * Đọc bảng tính (Excel .xlsx, CSV) thành lưới chữ để xem trước trong trang.
 *
 * Tệp do người dùng tải lên là dữ liệu không tin cậy: Excel đọc bằng
 * `exceljs` (không dùng SheetJS `xlsx` 0.18 vì có lỗi prototype pollution và
 * ReDoS khi đọc tệp lạ), CSV đọc bằng bộ tách tự viết ở đây. Kết quả chỉ là
 * chữ đã định dạng và vài thuộc tính hiển thị; giao diện dựng bằng React nên
 * nội dung ô luôn được escape.
 *
 * Số và ngày hiện theo định dạng hiển thị của ô với dấu kiểu Việt Nam
 * (10.000,5; ngày dd/mm/yyyy).
 */
import type { Cell, CellValue, Workbook, Worksheet } from 'exceljs';

/** Trần số dòng, số cột hiện ra; quá thì cắt và báo người dùng tải xuống. */
export const SHEET_PREVIEW_MAX_ROWS = 2000;
export const SHEET_PREVIEW_MAX_COLUMNS = 50;

export interface SheetPreviewLimits {
  readonly maxRows: number;
  readonly maxColumns: number;
}

const DEFAULT_LIMITS: SheetPreviewLimits = {
  maxRows: SHEET_PREVIEW_MAX_ROWS,
  maxColumns: SHEET_PREVIEW_MAX_COLUMNS,
};

export type SheetAlign = 'left' | 'center' | 'right';

export interface SheetCellStyle {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strike?: boolean;
  /** `#rrggbb`. */
  readonly color?: string;
  /** `#rrggbb`. */
  readonly background?: string;
  readonly verticalAlign?: 'top' | 'middle' | 'bottom';
}

export interface SheetCell {
  readonly text: string;
  readonly align: SheetAlign;
  /** Ô là số hoặc ngày: căn phải trừ khi tệp đặt căn khác. */
  readonly numeric: boolean;
  readonly rowSpan?: number;
  readonly colSpan?: number;
  readonly style?: SheetCellStyle;
}

export interface SheetGrid {
  /** Chữ cái cột (A, B, …) và bề rộng điểm ảnh, chỉ các cột hiện ra. */
  readonly columns: readonly { readonly letter: string; readonly width: number }[];
  /** `null`: ô bị ô gộp phía trên/bên trái phủ, không vẽ. */
  readonly rows: readonly { readonly number: number; readonly cells: readonly (SheetCell | null)[] }[];
  /** Số dòng, số cột có dữ liệu (không tính dòng/cột ẩn). */
  readonly totalRows: number;
  readonly totalColumns: number;
  readonly truncatedRows: boolean;
  readonly truncatedColumns: boolean;
}

/** Một sheet; lưới dựng khi người dùng mở tới nó, để workbook nhiều sheet không dựng thừa. */
export interface SheetSource {
  readonly name: string;
  readonly build: () => SheetGrid;
}

/** A, B, …, Z, AA, AB… */
export function columnLetter(index: number): string {
  let n = index;
  let out = '';
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------

/**
 * Đọc tệp .xlsx. Thư viện chỉ được nạp khi gọi hàm này (dynamic import), nên
 * trang không phải tải nó về khi người dùng không mở tệp Excel nào.
 */
export async function readWorkbookPreview(
  data: ArrayBuffer,
  limits: SheetPreviewLimits = DEFAULT_LIMITS,
): Promise<SheetSource[]> {
  const loaded = await import('exceljs');
  // Gói CommonJS/UMD: tuỳ trình đóng gói mà lớp nằm ở `default` hay ở gốc.
  const { Workbook: WorkbookClass } = (loaded as unknown as { default?: typeof loaded }).default ?? loaded;
  const workbook: Workbook = new WorkbookClass();
  await workbook.xlsx.load(data);
  const date1904 = Boolean(workbook.properties?.date1904);
  return workbook.worksheets
    .filter((sheet) => sheet.state !== 'hidden' && sheet.state !== 'veryHidden')
    .map((sheet) => ({ name: sheet.name, build: () => buildWorksheetGrid(sheet, date1904, limits) }));
}

/** Loại giá trị `Merge` của exceljs: ô bị một ô gộp phủ lên. */
const MERGE_VALUE_TYPE = 1;

export function buildWorksheetGrid(
  sheet: Worksheet,
  date1904: boolean,
  limits: SheetPreviewLimits = DEFAULT_LIMITS,
): SheetGrid {
  // Phạm vi thật của dữ liệu: bỏ qua phần chỉ có định dạng (nhiều tệp kẻ
  // khung tới dòng 1000 mà để trống).
  let lastRow = 0;
  let lastColumn = 0;
  sheet.eachRow((row, rowNumber) => {
    row.eachCell((cell, columnNumber) => {
      if (cell.type === MERGE_VALUE_TYPE || hasContent(cell.value)) {
        if (rowNumber > lastRow) lastRow = rowNumber;
        if (columnNumber > lastColumn) lastColumn = columnNumber;
      }
    });
  });

  const visibleRows: number[] = [];
  for (let r = 1; r <= lastRow; r += 1) if (!sheet.findRow(r)?.hidden) visibleRows.push(r);
  const visibleColumns: number[] = [];
  for (let c = 1; c <= lastColumn; c += 1) if (!sheet.getColumn(c).hidden) visibleColumns.push(c);

  const rowsShown = visibleRows.slice(0, limits.maxRows);
  const columnsShown = visibleColumns.slice(0, limits.maxColumns);
  const defaultWidth = sheet.properties?.defaultColWidth ?? 8.43;

  const columns = columnsShown.map((c) => ({
    letter: columnLetter(c),
    width: widthInPixels(sheet.getColumn(c).width ?? defaultWidth),
  }));

  // Ô gộp: ô chủ (góc trên trái) luôn được duyệt trước các ô nó phủ, vì đi
  // theo thứ tự dòng rồi cột; ô bị phủ nới rowSpan/colSpan của ô chủ.
  const masters = new Map<string, { cell: MutableCell; rowIndex: number; columnIndex: number }>();
  const rows = rowsShown.map((r, rowIndex) => {
    const row = sheet.findRow(r);
    const cells = columnsShown.map((c, columnIndex): SheetCell | null => {
      const cell = row?.findCell(c);
      if (!cell) return EMPTY_CELL;
      if (cell.type === MERGE_VALUE_TYPE) {
        const master = masters.get(cell.master.address);
        if (master) {
          master.cell.rowSpan = Math.max(master.cell.rowSpan ?? 1, rowIndex - master.rowIndex + 1);
          master.cell.colSpan = Math.max(master.cell.colSpan ?? 1, columnIndex - master.columnIndex + 1);
          return null;
        }
        // Ô chủ nằm ở dòng/cột ẩn: hiện ô trống thay vì để hở lưới.
        return EMPTY_CELL;
      }
      const view = describeCell(cell, date1904);
      if (cell.isMerged) masters.set(cell.address, { cell: view, rowIndex, columnIndex });
      return view;
    });
    return { number: r, cells };
  });

  return {
    columns,
    rows,
    totalRows: visibleRows.length,
    totalColumns: visibleColumns.length,
    truncatedRows: visibleRows.length > rowsShown.length,
    truncatedColumns: visibleColumns.length > columnsShown.length,
  };
}

type MutableCell = { -readonly [K in keyof SheetCell]: SheetCell[K] };

const EMPTY_CELL: SheetCell = { text: '', align: 'left', numeric: false };

/** Bề rộng cột Excel (đơn vị ký tự) sang điểm ảnh, giới hạn để cột rỗng hay cột rất rộng không làm vỡ bảng. */
function widthInPixels(characters: number): number {
  return Math.min(480, Math.max(24, Math.round(characters * 7 + 5)));
}

function hasContent(value: CellValue): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value.length > 0;
  return true;
}

function describeCell(cell: Cell, date1904: boolean): MutableCell {
  const { text, kind } = formatCellValue(cell.value, cell.numFmt, date1904);
  const numeric = kind === 'number' || kind === 'date';
  const horizontal = cell.alignment?.horizontal;
  const align: SheetAlign =
    horizontal === 'center' || horizontal === 'centerContinuous' || horizontal === 'distributed'
      ? 'center'
      : horizontal === 'right'
        ? 'right'
        : horizontal === 'left' || horizontal === 'justify' || horizontal === 'fill'
          ? 'left'
          : numeric
            ? 'right'
            : kind === 'boolean' || kind === 'error'
              ? 'center'
              : 'left';
  const style = describeStyle(cell);
  return style ? { text, align, numeric, style } : { text, align, numeric };
}

function describeStyle(cell: Cell): SheetCellStyle | undefined {
  const font = cell.font;
  const fill = cell.fill;
  const vertical = cell.alignment?.vertical;
  const style: { -readonly [K in keyof SheetCellStyle]: SheetCellStyle[K] } = {};
  if (font?.bold) style.bold = true;
  if (font?.italic) style.italic = true;
  if (font?.underline) style.underline = true;
  if (font?.strike) style.strike = true;
  const color = argbToHex(font?.color?.argb);
  if (color) style.color = color;
  if (fill?.type === 'pattern' && fill.pattern === 'solid') {
    const background = argbToHex(fill.fgColor?.argb);
    if (background) style.background = background;
  }
  if (vertical === 'top') style.verticalAlign = 'top';
  else if (vertical === 'middle' || vertical === 'distributed' || vertical === 'justify') style.verticalAlign = 'middle';
  return Object.keys(style).length ? style : undefined;
}

/** Chỉ nhận đúng dạng AARRGGBB; màu theo theme của tệp thì bỏ qua. */
function argbToHex(argb: string | undefined): string | undefined {
  return argb && /^[0-9a-f]{8}$/i.test(argb) ? `#${argb.slice(2).toLowerCase()}` : undefined;
}

// ---------------------------------------------------------------------------
// Định dạng giá trị ô
// ---------------------------------------------------------------------------

type ValueKind = 'empty' | 'text' | 'number' | 'date' | 'boolean' | 'error';

/**
 * Chữ hiển thị của một giá trị ô theo mã định dạng số (`numFmt`) của ô, như
 * Excel hiện trên màn hình — dấu theo kiểu Việt Nam.
 */
export function formatCellValue(
  value: CellValue | undefined,
  numFmt: string | undefined,
  date1904 = false,
): { text: string; kind: ValueKind } {
  if (value == null) return { text: '', kind: 'empty' };
  if (typeof value === 'number') {
    const format = parseFormat(numFmt);
    const section = pickNumberSection(format, value);
    if (section.isDate) {
      return { text: formatDate(serialToDate(value, date1904), section.tokens), kind: 'date' };
    }
    return { text: formatNumber(value, format, section), kind: 'number' };
  }
  if (typeof value === 'string') return { text: formatText(value, parseFormat(numFmt)), kind: 'text' };
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE', kind: 'boolean' };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { text: '', kind: 'empty' };
    const format = parseFormat(numFmt);
    const section = format.sections[0];
    const tokens = section?.isDate ? section.tokens : defaultDateTokens(value);
    return { text: formatDate(value, tokens), kind: 'date' };
  }
  if (typeof value === 'object') {
    if ('error' in value) return { text: String(value.error), kind: 'error' };
    if ('richText' in value && Array.isArray(value.richText)) {
      return { text: value.richText.map((part) => part.text ?? '').join(''), kind: 'text' };
    }
    if ('hyperlink' in value) {
      const text = value.text as unknown;
      if (typeof text === 'string') return { text, kind: 'text' };
      if (text && typeof text === 'object' && 'richText' in text) {
        return formatCellValue(text as CellValue, numFmt, date1904);
      }
      return { text: String(value.hyperlink ?? ''), kind: 'text' };
    }
    if ('formula' in value || 'sharedFormula' in value) {
      const result = (value as { result?: unknown }).result;
      if (result == null) return { text: '', kind: 'empty' };
      return formatCellValue(result as CellValue, numFmt, date1904);
    }
  }
  return { text: '', kind: 'empty' };
}

type Token =
  | { readonly t: 'lit'; readonly v: string }
  | { readonly t: 'num'; readonly v: string }
  | { readonly t: 'date'; readonly v: string }
  | { readonly t: 'elapsed'; readonly v: 'h' | 'm' | 's'; readonly n: number }
  | { readonly t: 'ampm'; readonly v: string }
  | { readonly t: 'at' }
  | { readonly t: 'general' };

interface Section {
  readonly tokens: readonly Token[];
  readonly isDate: boolean;
  readonly percent: number;
}

interface Format {
  readonly sections: readonly Section[];
}

/**
 * Mã định dạng dựng sẵn mà exceljs trả theo kiểu Mỹ; Excel tiếng Việt hiện
 * ngày theo dd/mm/yyyy.
 */
const LOCALE_FORMATS: Record<string, string> = {
  'mm-dd-yy': 'dd/mm/yyyy',
  'm/d/yy "h":mm': 'dd/mm/yyyy hh:mm',
  'm/d/yy h:mm': 'dd/mm/yyyy hh:mm',
};

const formatCache = new Map<string, Format>();

function parseFormat(numFmt: string | undefined): Format {
  const raw = numFmt && numFmt.trim() ? numFmt : 'General';
  const cached = formatCache.get(raw);
  if (cached) return cached;
  const source = LOCALE_FORMATS[raw] ?? raw;
  const format: Format = { sections: splitSections(source).map(tokenize) };
  if (formatCache.size > 500) formatCache.clear();
  formatCache.set(raw, format);
  return format;
}

function splitSections(format: string): string[] {
  const sections: string[] = [];
  let current = '';
  let quoted = false;
  let bracket = false;
  for (let i = 0; i < format.length; i += 1) {
    const ch = format[i];
    if (ch === '\\' && !quoted) {
      current += ch + (format[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (ch === '"' && !bracket) quoted = !quoted;
    else if (ch === '[' && !quoted) bracket = true;
    else if (ch === ']' && !quoted) bracket = false;
    if (ch === ';' && !quoted && !bracket) {
      sections.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  sections.push(current);
  return sections;
}

const NUMBER_CHARS = '0#?.,';

function tokenize(section: string): Section {
  const tokens: Token[] = [];
  let percent = 0;
  const literal = (text: string) => {
    const last = tokens[tokens.length - 1];
    if (last?.t === 'lit') tokens[tokens.length - 1] = { t: 'lit', v: last.v + text };
    else tokens.push({ t: 'lit', v: text });
  };
  let i = 0;
  while (i < section.length) {
    const ch = section[i];
    const rest = section.slice(i);
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      literal(end < 0 ? section.slice(i + 1) : section.slice(i + 1, end));
      i = end < 0 ? section.length : end + 1;
    } else if (ch === '\\') {
      literal(section[i + 1] ?? '');
      i += 2;
    } else if (ch === '_') {
      // Chừa chỗ bằng bề rộng ký tự sau; ở đây coi như một khoảng trắng.
      literal(' ');
      i += 2;
    } else if (ch === '*') {
      // Lặp ký tự cho kín ô: bỏ qua.
      i += 2;
    } else if (ch === '[') {
      const end = section.indexOf(']', i);
      const body = end < 0 ? section.slice(i + 1) : section.slice(i + 1, end);
      i = end < 0 ? section.length : end + 1;
      if (body.startsWith('$')) {
        // [$₫-42A]: ký hiệu tiền tệ kèm mã vùng.
        const symbol = body.slice(1).split('-')[0];
        if (symbol) literal(symbol);
      } else if (/^(h+|m+|s+)$/i.test(body)) {
        tokens.push({ t: 'elapsed', v: body[0].toLowerCase() as 'h' | 'm' | 's', n: body.length });
      }
      // Màu ([Red]), điều kiện ([>100]): bỏ qua.
    } else if (/^general/i.test(rest)) {
      tokens.push({ t: 'general' });
      i += 7;
    } else if (/^am\/pm/i.test(rest)) {
      tokens.push({ t: 'ampm', v: 'AM/PM' });
      i += 5;
    } else if (/^a\/p/i.test(rest)) {
      tokens.push({ t: 'ampm', v: 'A/P' });
      i += 3;
    } else if (ch === '@') {
      tokens.push({ t: 'at' });
      i += 1;
    } else if (ch === '%') {
      percent += 1;
      literal('%');
      i += 1;
    } else if (/[ymdhs]/i.test(ch)) {
      let j = i;
      while (j < section.length && section[j].toLowerCase() === ch.toLowerCase()) j += 1;
      tokens.push({ t: 'date', v: section.slice(i, j).toLowerCase() });
      i = j;
    } else if (ch === '.' && /^\.0+/.test(rest) && lastDateToken(tokens)?.startsWith('s')) {
      // Phần lẻ của giây: ss.00
      const match = /^\.0+/.exec(rest)?.[0] ?? '.0';
      tokens.push({ t: 'date', v: match });
      i += match.length;
    } else if (NUMBER_CHARS.includes(ch) || ((ch === 'E' || ch === 'e') && /^[eE][+-]/.test(rest))) {
      let j = i;
      while (j < section.length) {
        const c = section[j];
        if (NUMBER_CHARS.includes(c)) j += 1;
        else if ((c === 'E' || c === 'e') && /[+-]/.test(section[j + 1] ?? '')) j += 2;
        else break;
      }
      const last = tokens[tokens.length - 1];
      if (last?.t === 'num') tokens[tokens.length - 1] = { t: 'num', v: last.v + section.slice(i, j) };
      else tokens.push({ t: 'num', v: section.slice(i, j) });
      i = j;
    } else {
      literal(ch);
      i += 1;
    }
  }
  const isDate = tokens.some((token) => token.t === 'date' || token.t === 'elapsed');
  return { tokens, isDate, percent };
}

function lastDateToken(tokens: readonly Token[]): string | undefined {
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    if (token.t === 'date') return token.v;
    if (token.t !== 'lit') return undefined;
  }
  return undefined;
}

function pickNumberSection(format: Format, value: number): Section {
  const [positive, negative, zero] = format.sections;
  if (value < 0 && negative && negative.tokens.length) return negative;
  if (value === 0 && zero && zero.tokens.length) return zero;
  return positive;
}

function formatNumber(value: number, format: Format, section: Section): string {
  if (!Number.isFinite(value)) return String(value);
  // Phần âm có mục riêng thì mục đó tự mang dấu (thường là ngoặc), dùng trị tuyệt đối.
  const ownNegative = value < 0 && format.sections[1] === section && format.sections.length > 1;
  const sign = value < 0 && !ownNegative ? '-' : '';
  const magnitude = Math.abs(value) * 100 ** section.percent;

  let usedNumber = false;
  let out = '';
  for (const token of section.tokens) {
    if (token.t === 'lit') out += token.v;
    else if (token.t === 'general') {
      out += formatGeneral(magnitude);
      usedNumber = true;
    } else if (token.t === 'num' && !usedNumber) {
      out += formatPattern(magnitude, token.v);
      usedNumber = true;
    }
  }
  // Mục chỉ có chữ (hoặc rỗng như ";;;" để giấu số) thì hiện đúng phần chữ đó.
  return usedNumber ? sign + out : out;
}

/** Kiểu "General" của Excel: số nguyên để nguyên, số lẻ tối đa 10 chữ số có nghĩa. */
function formatGeneral(value: number): string {
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e11 || abs < 1e-9) {
    const [mantissa, exponent] = value.toExponential(5).split('e');
    const trimmed = mantissa.replace(/\.?0+$/, '').replace('.', ',');
    const power = Number(exponent);
    return `${trimmed}E${power < 0 ? '-' : '+'}${String(Math.abs(power)).padStart(2, '0')}`;
  }
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toPrecision(10))).replace('.', ',');
}

/** Mẫu số như `#,##0.00`, `0%`, `0.00E+00`. */
function formatPattern(value: number, pattern: string): string {
  const exponentAt = pattern.search(/[eE][+-]/);
  if (exponentAt >= 0) {
    const mantissaPattern = pattern.slice(0, exponentAt);
    const decimals = (mantissaPattern.split('.')[1] ?? '').replace(/[^0#?]/g, '').length;
    const exponentDigits = pattern.slice(exponentAt + 2).replace(/[^0]/g, '').length || 1;
    const [mantissa, exponent] = value.toExponential(decimals).split('e');
    const power = Number(exponent);
    return `${mantissa.replace('.', ',')}E${power < 0 ? '-' : '+'}${String(Math.abs(power)).padStart(exponentDigits, '0')}`;
  }

  const dot = pattern.indexOf('.');
  let integerPattern = dot >= 0 ? pattern.slice(0, dot) : pattern;
  const fractionPattern = dot >= 0 ? pattern.slice(dot + 1).replace(/,/g, '') : '';
  // Dấu phẩy cuối phần nguyên: chia cho 1.000 mỗi dấu.
  let scaled = value;
  while (integerPattern.endsWith(',')) {
    scaled /= 1000;
    integerPattern = integerPattern.slice(0, -1);
  }
  const grouping = integerPattern.includes(',');
  const minInteger = (integerPattern.match(/0/g) ?? []).length;
  const maxFraction = (fractionPattern.match(/[0#?]/g) ?? []).length;
  const minFraction = (fractionPattern.match(/0/g) ?? []).length;

  const fixed = scaled.toFixed(Math.min(maxFraction, 20));
  const [integerDigits, fractionDigits = ''] = fixed.split('.');
  let fraction = fractionDigits;
  while (fraction.length > minFraction && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  let integer = integerDigits === '0' && minInteger === 0 ? '' : integerDigits;
  if (integer.length < minInteger) integer = integer.padStart(minInteger, '0');
  if (grouping) integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return dot >= 0 ? `${integer},${fraction}` : integer;
}

function formatText(value: string, format: Format): string {
  // Mục thứ tư dành cho chữ; một mục duy nhất có "@" cũng áp cho chữ.
  const section =
    format.sections.length >= 4
      ? format.sections[3]
      : format.sections.find((candidate) => candidate.tokens.some((token) => token.t === 'at'));
  if (!section || !section.tokens.some((token) => token.t === 'at')) return value;
  return section.tokens.map((token) => (token.t === 'lit' ? token.v : token.t === 'at' ? value : '')).join('');
}

/** Số ngày kiểu Excel sang Date (giờ UTC), như exceljs làm. */
function serialToDate(serial: number, date1904: boolean): Date {
  return new Date(Math.round((serial - 25569 + (date1904 ? 1462 : 0)) * 86_400_000));
}

function defaultDateTokens(date: Date): Token[] {
  const hasTime = date.getUTCHours() || date.getUTCMinutes() || date.getUTCSeconds();
  return tokenize(hasTime ? 'dd/mm/yyyy hh:mm' : 'dd/mm/yyyy').tokens.slice();
}

const MONTH_SHORT = new Intl.DateTimeFormat('vi-VN', { month: 'short', timeZone: 'UTC' });
const MONTH_LONG = new Intl.DateTimeFormat('vi-VN', { month: 'long', timeZone: 'UTC' });
const WEEKDAY_SHORT = new Intl.DateTimeFormat('vi-VN', { weekday: 'short', timeZone: 'UTC' });
const WEEKDAY_LONG = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', timeZone: 'UTC' });

/** Mốc 30/12/1899 của Excel, dùng cho [h] (số giờ cộng dồn). */
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

function formatDate(date: Date, tokens: readonly Token[]): string {
  const twelveHour = tokens.some((token) => token.t === 'ampm');
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  const hours = date.getUTCHours();
  let out = '';
  tokens.forEach((token, index) => {
    // Trong mẫu ngày, ký tự số như "." của dd.mm.yyyy chỉ là chữ.
    if (token.t === 'lit' || token.t === 'num') {
      out += token.v;
      return;
    }
    if (token.t === 'ampm') {
      const pm = hours >= 12;
      out += token.v === 'A/P' ? (pm ? 'P' : 'A') : pm ? 'PM' : 'AM';
      return;
    }
    if (token.t === 'elapsed') {
      const elapsedMs = date.getTime() - EXCEL_EPOCH_MS;
      const unit = token.v === 'h' ? 3_600_000 : token.v === 'm' ? 60_000 : 1000;
      out += pad(Math.floor(elapsedMs / unit), token.n);
      return;
    }
    if (token.t !== 'date') return;
    const v = token.v;
    if (v.startsWith('.')) {
      const digits = v.length - 1;
      out += `,${pad(Math.floor((date.getUTCMilliseconds() / 1000) * 10 ** digits), digits)}`;
    } else if (v[0] === 'y') {
      out += v.length <= 2 ? pad(date.getUTCFullYear() % 100, 2) : String(date.getUTCFullYear());
    } else if (v[0] === 'd') {
      if (v.length === 1) out += date.getUTCDate();
      else if (v.length === 2) out += pad(date.getUTCDate(), 2);
      else out += (v.length === 3 ? WEEKDAY_SHORT : WEEKDAY_LONG).format(date);
    } else if (v[0] === 'h') {
      const h = twelveHour ? hours % 12 || 12 : hours;
      out += v.length === 1 ? h : pad(h, 2);
    } else if (v[0] === 's') {
      out += v.length === 1 ? date.getUTCSeconds() : pad(date.getUTCSeconds(), 2);
    } else if (v[0] === 'm') {
      if (v.length <= 2 && isMinute(tokens, index)) {
        out += v.length === 1 ? date.getUTCMinutes() : pad(date.getUTCMinutes(), 2);
      } else if (v.length === 1) out += date.getUTCMonth() + 1;
      else if (v.length === 2) out += pad(date.getUTCMonth() + 1, 2);
      else if (v.length === 3) out += MONTH_SHORT.format(date);
      else if (v.length === 4) out += MONTH_LONG.format(date);
      else out += MONTH_LONG.format(date).charAt(0).toUpperCase();
    }
  });
  return out;
}

/** "m"/"mm" là phút khi đứng ngay sau giờ hoặc ngay trước giây; còn lại là tháng. */
function isMinute(tokens: readonly Token[], index: number): boolean {
  for (let i = index - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    if (token.t === 'lit') continue;
    if ((token.t === 'date' && token.v[0] === 'h') || (token.t === 'elapsed' && token.v === 'h')) return true;
    break;
  }
  for (let i = index + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.t === 'lit') continue;
    return (token.t === 'date' && token.v[0] === 's') || (token.t === 'elapsed' && token.v === 's');
  }
  return false;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** Đoán dấu tách theo dòng đầu: phẩy, chấm phẩy (Excel tiếng Việt hay dùng) hoặc tab. */
function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, 64 * 1024).split(/\r\n|\n|\r/, 1)[0] ?? '';
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of firstLine) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch] += 1;
  }
  const [best, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return count > 0 ? best : ',';
}

const NUMERIC_TEXT = /^[-+]?(\d[\d.,\s]*)(%|\s?(đ|₫|VND))?$/i;

/** Tách CSV (RFC 4180: ngoặc kép, "" là dấu ngoặc kép, xuống dòng trong ngoặc). */
export function parseCsvGrid(source: string, limits: SheetPreviewLimits = DEFAULT_LIMITS): SheetGrid {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const delimiter = detectDelimiter(text);
  const kept: string[][] = [];
  let totalRows = 0;
  let totalColumns = 0;
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;

  const endRow = () => {
    row.push(field);
    field = '';
    // Dòng trống hẳn (thường là dòng cuối tệp) không tính.
    if (!(row.length === 1 && row[0] === '')) {
      totalRows += 1;
      if (row.length > totalColumns) totalColumns = row.length;
      if (kept.length < limits.maxRows) kept.push(row.slice(0, limits.maxColumns));
    }
    row = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      endRow();
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else field += ch;
    i += 1;
  }
  if (field !== '' || row.length) endRow();

  const columnCount = Math.min(totalColumns, limits.maxColumns);
  const columns = Array.from({ length: columnCount }, (_, index) => ({
    letter: columnLetter(index + 1),
    width: 120,
  }));
  const rows = kept.map((values, index) => ({
    number: index + 1,
    cells: Array.from({ length: columnCount }, (_, c): SheetCell => {
      const value = values[c] ?? '';
      const numeric = NUMERIC_TEXT.test(value.trim());
      return { text: value, align: numeric ? 'right' : 'left', numeric };
    }),
  }));
  return {
    columns,
    rows,
    totalRows,
    totalColumns,
    truncatedRows: totalRows > kept.length,
    truncatedColumns: totalColumns > columnCount,
  };
}
