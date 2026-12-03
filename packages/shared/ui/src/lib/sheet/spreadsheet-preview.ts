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
import type { Cell, CellValue, Color, Workbook, Worksheet } from 'exceljs';

/** Trần số dòng, số cột hiện ra; quá thì cắt và báo người dùng tải xuống. */
export const SHEET_PREVIEW_MAX_ROWS = 2000;
export const SHEET_PREVIEW_MAX_COLUMNS = 50;
/** Số ảnh nhúng (logo, chữ ký) tối đa dựng lại trên một sheet, và dung lượng tối đa của mỗi ảnh. */
export const SHEET_PREVIEW_MAX_IMAGES = 20;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export interface SheetPreviewLimits {
  readonly maxRows: number;
  readonly maxColumns: number;
}

const DEFAULT_LIMITS: SheetPreviewLimits = {
  maxRows: SHEET_PREVIEW_MAX_ROWS,
  maxColumns: SHEET_PREVIEW_MAX_COLUMNS,
};

export type SheetAlign = 'left' | 'center' | 'right';

export interface SheetBorderEdge {
  /** Bề dày điểm ảnh. */
  readonly width: number;
  readonly style: 'solid' | 'dashed' | 'dotted' | 'double';
  /** `#rrggbb`. */
  readonly color: string;
}

export interface SheetBorders {
  readonly top?: SheetBorderEdge;
  readonly right?: SheetBorderEdge;
  readonly bottom?: SheetBorderEdge;
  readonly left?: SheetBorderEdge;
}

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
  /** Chuỗi `font-family` dựng từ tên font của tệp (kèm font dự phòng cùng kiểu có chân/không chân). */
  readonly fontFamily?: string;
  /** Điểm ảnh (cỡ pt của tệp x 96/72). */
  readonly fontSize?: number;
}

/** Một đoạn chữ có kiểu riêng trong ô nhiều kiểu (rich text). */
export interface SheetRun {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strike?: boolean;
  readonly color?: string;
  readonly fontFamily?: string;
  readonly fontSize?: number;
}

export interface SheetCell {
  readonly text: string;
  readonly align: SheetAlign;
  /** Ô là số hoặc ngày: căn phải trừ khi tệp đặt căn khác. */
  readonly numeric: boolean;
  readonly rowSpan?: number;
  readonly colSpan?: number;
  readonly style?: SheetCellStyle;
  /** Ô tự xuống dòng (`wrapText`). Không xuống dòng thì chữ nằm một dòng và tràn sang ô trống bên phải như Excel. */
  readonly wrap?: boolean;
  /** Thụt lề (đơn vị của Excel). */
  readonly indent?: number;
  /** Có khi ô có nhiều kiểu chữ; `text` vẫn là chữ thuần. */
  readonly runs?: readonly SheetRun[];
  /** Cạnh cần vẽ của ô (cạnh dùng chung với ô bên cạnh chỉ vẽ một lần, ở ô trên/ô trái). */
  readonly border?: SheetBorders;
}

/** Ảnh nhúng trong sheet, neo theo ô như Excel. Chỉ số theo lưới đang hiện (0 là cột/dòng hiện đầu tiên). */
export interface SheetImage {
  readonly src: string;
  readonly col: number;
  readonly row: number;
  /** Lệch so với góc trên trái của ô neo, điểm ảnh. */
  readonly colOffset: number;
  readonly rowOffset: number;
  /** Kích thước điểm ảnh; vắng thì tính từ ô neo cuối (`toCol`, `toRow`). */
  readonly width?: number;
  readonly height?: number;
  readonly toCol?: number;
  readonly toRow?: number;
  readonly toColOffset?: number;
  readonly toRowOffset?: number;
}

export interface SheetGrid {
  /** Chữ cái cột (A, B, …) và bề rộng điểm ảnh, chỉ các cột hiện ra. */
  readonly columns: readonly { readonly letter: string; readonly width: number }[];
  /** `null`: ô bị ô gộp phía trên/bên trái phủ (hoặc bị chữ tràn phủ), không vẽ. */
  readonly rows: readonly {
    readonly number: number;
    /** Chiều cao điểm ảnh theo tệp; vắng thì dùng `defaultRowHeight`. */
    readonly height?: number;
    readonly cells: readonly (SheetCell | null)[];
  }[];
  /** Số dòng, số cột có dữ liệu (không tính dòng/cột ẩn). */
  readonly totalRows: number;
  readonly totalColumns: number;
  readonly truncatedRows: boolean;
  readonly truncatedColumns: boolean;
  /** Tệp bật đường lưới (mặc định). Tắt thì chỉ vẽ viền do tệp đặt. */
  readonly showGridLines: boolean;
  readonly defaultRowHeight: number;
  readonly images: readonly SheetImage[];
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
// Màu: ARGB, theme (kèm độ sáng tint) và bảng màu indexed của Excel
// ---------------------------------------------------------------------------

/** Màu theme theo thứ tự OOXML: lt1, dk1, lt2, dk2, accent1..6, hlink, folHlink (bảng Office mặc định). */
export const OFFICE_THEME_COLORS: readonly string[] = [
  '#ffffff', '#000000', '#e7e6e6', '#44546a', '#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47', '#0563c1', '#954f72',
];

/** Một phần bảng màu `indexed` của Excel (các màu hay gặp). */
const INDEXED_COLORS: Readonly<Record<number, string>> = {
  0: '#000000', 1: '#ffffff', 2: '#ff0000', 3: '#00ff00', 4: '#0000ff', 5: '#ffff00', 6: '#ff00ff', 7: '#00ffff',
  8: '#000000', 9: '#ffffff', 10: '#ff0000', 11: '#00ff00', 12: '#0000ff', 13: '#ffff00', 14: '#ff00ff', 15: '#00ffff',
  16: '#800000', 17: '#008000', 18: '#000080', 19: '#808000', 20: '#800080', 21: '#008080', 22: '#c0c0c0', 23: '#808080',
  43: '#ffffcc', 44: '#ccffff', 45: '#660066', 46: '#ff8080', 47: '#0066cc', 48: '#ccccff', 64: '#000000', 65: '#ffffff',
};

function hexToRgb(hex: string): [number, number, number] {
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

/** Độ sáng theo công thức của Excel: tint âm làm tối, tint dương làm sáng, tính trên độ sáng HSL. */
export function applyTint(hex: string, tint: number): string {
  if (!tint) return hex;
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let sat = 0;
  if (d !== 0) {
    sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const hue = (p: number, q: number, t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  if (sat === 0) return rgbToHex([l * 255, l * 255, l * 255]);
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
  const p = 2 * l - q;
  return rgbToHex([hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255]);
}

/** Màu của tệp (ARGB, theme + tint, indexed) về `#rrggbb`; không xác định được thì `undefined`. */
/** Màu theo kiểu của OOXML; exceljs chỉ khai báo `argb`/`theme` nhưng tệp thật còn có `tint`, `indexed`. */
export type SheetColor = Partial<Color> & { readonly tint?: number; readonly indexed?: number };

export function resolveColor(color: SheetColor | undefined, palette: readonly string[] = OFFICE_THEME_COLORS): string | undefined {
  if (!color) return undefined;
  if (typeof color.argb === 'string' && /^[0-9a-f]{8}$/i.test(color.argb)) return `#${color.argb.slice(2).toLowerCase()}`;
  if (typeof color.argb === 'string' && /^[0-9a-f]{6}$/i.test(color.argb)) return `#${color.argb.toLowerCase()}`;
  if (typeof color.theme === 'number') {
    const base = palette[color.theme] ?? OFFICE_THEME_COLORS[color.theme];
    return base ? applyTint(base, color.tint ?? 0) : undefined;
  }
  if (typeof color.indexed === 'number') return INDEXED_COLORS[color.indexed];
  return undefined;
}

/** Bảng màu theme của chính tệp (nếu đọc được), thiếu thì dùng bảng Office. */
export function themePalette(workbook: Workbook): readonly string[] {
  const themes = (workbook as unknown as { model?: { themes?: unknown } }).model?.themes;
  const xml = typeof themes === 'string' ? themes : themes && typeof themes === 'object' ? Object.values(themes as Record<string, unknown>).find((v) => typeof v === 'string') : undefined;
  if (typeof xml !== 'string') return OFFICE_THEME_COLORS;
  const pick = (tag: string): string | undefined => {
    const block = new RegExp(`<a:${tag}>([\\s\\S]*?)</a:${tag}>`).exec(xml)?.[1];
    const value = block && (/srgbClr val="([0-9a-fA-F]{6})"/.exec(block)?.[1] ?? /lastClr="([0-9a-fA-F]{6})"/.exec(block)?.[1]);
    return value ? `#${value.toLowerCase()}` : undefined;
  };
  const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  return order.map((tag, index) => pick(tag) ?? (OFFICE_THEME_COLORS[index] as string));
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
  const palette = themePalette(workbook);
  return workbook.worksheets
    .filter((sheet) => sheet.state !== 'hidden' && sheet.state !== 'veryHidden')
    .map((sheet) => ({ name: sheet.name, build: () => buildWorksheetGrid(sheet, date1904, limits, palette) }));
}

/** Loại giá trị `Merge` của exceljs: ô bị một ô gộp phủ lên. */
const MERGE_VALUE_TYPE = 1;

/** pt (đơn vị của Excel cho cỡ chữ, chiều cao dòng) sang điểm ảnh. */
const PT_TO_PX = 96 / 72;
const EMU_PER_PX = 9525;
/** Cỡ chữ mặc định của Excel (Calibri 11 pt). */
const DEFAULT_FONT_PX = 11 * PT_TO_PX;

const BORDER_STYLES: Readonly<Record<string, { readonly width: number; readonly style: SheetBorderEdge['style'] }>> = {
  thin: { width: 1, style: 'solid' },
  hair: { width: 1, style: 'dotted' },
  dotted: { width: 1, style: 'dotted' },
  dashed: { width: 1, style: 'dashed' },
  dashDot: { width: 1, style: 'dashed' },
  dashDotDot: { width: 1, style: 'dashed' },
  medium: { width: 2, style: 'solid' },
  mediumDashed: { width: 2, style: 'dashed' },
  mediumDashDot: { width: 2, style: 'dashed' },
  mediumDashDotDot: { width: 2, style: 'dashed' },
  slantDashDot: { width: 2, style: 'dashed' },
  thick: { width: 3, style: 'solid' },
  double: { width: 3, style: 'double' },
};

type EdgeName = 'top' | 'right' | 'bottom' | 'left';

function describeBorders(cell: Cell, palette: readonly string[]): SheetBorders | undefined {
  const border = cell.border;
  if (!border) return undefined;
  const out: { -readonly [K in EdgeName]?: SheetBorderEdge } = {};
  for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
    const side = border[edge];
    const spec = side?.style ? BORDER_STYLES[side.style] : undefined;
    if (side && spec) out[edge] = { ...spec, color: resolveColor(side.color, palette) ?? '#000000' };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Ước lượng bề rộng chữ (điểm ảnh), để biết chữ không xuống dòng có tràn khỏi ô không. Hơi rộng tay: tràn thừa vô hại, cắt thiếu thì mất chữ. */
export function estimateTextWidth(text: string, fontPx: number, bold = false): number {
  let units = 0;
  for (const ch of text) {
    if (ch === ' ') units += 0.32;
    else if (/[ilj.,;:'!|()[\]/\\`]/.test(ch)) units += 0.34;
    else if (/[mwMW@%]/.test(ch)) units += 0.9;
    else if (/[A-ZÀ-ỸĐ]/.test(ch)) units += 0.68;
    else if (/[0-9]/.test(ch)) units += 0.58;
    else units += 0.56;
  }
  return units * fontPx * (bold ? 1.06 : 1) + 4;
}

export function buildWorksheetGrid(
  sheet: Worksheet,
  date1904: boolean,
  limits: SheetPreviewLimits = DEFAULT_LIMITS,
  palette: readonly string[] = OFFICE_THEME_COLORS,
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
  const defaultRowHeight = Math.round((sheet.properties?.defaultRowHeight ?? 15) * PT_TO_PX);

  const columns = columnsShown.map((c) => ({
    letter: columnLetter(c),
    width: widthInPixels(sheet.getColumn(c).width ?? defaultWidth),
  }));

  // Viền thô của từng vị trí (kể cả ô bị ô gộp phủ): cạnh của ô gộp nằm ở các ô rìa của nó.
  const rawBorders: (SheetBorders | undefined)[][] = rowsShown.map((r) => {
    const row = sheet.findRow(r);
    return columnsShown.map((c) => {
      const cell = row?.findCell(c);
      return cell ? describeBorders(cell, palette) : undefined;
    });
  });

  // Ô gộp: ô chủ (góc trên trái) luôn được duyệt trước các ô nó phủ, vì đi
  // theo thứ tự dòng rồi cột; ô bị phủ nới rowSpan/colSpan của ô chủ.
  const masters = new Map<string, { cell: MutableCell; rowIndex: number; columnIndex: number }>();
  const cellRows: (MutableCell | null)[][] = [];
  const rowMeta = rowsShown.map((r) => {
    const height = sheet.findRow(r)?.height;
    return { number: r, height: typeof height === 'number' && height > 0 ? Math.round(height * PT_TO_PX) : undefined };
  });
  rowsShown.forEach((r, rowIndex) => {
    const row = sheet.findRow(r);
    cellRows.push(
      columnsShown.map((c, columnIndex): MutableCell | null => {
        const cell = row?.findCell(c);
        if (!cell) return { ...EMPTY_CELL };
        if (cell.type === MERGE_VALUE_TYPE) {
          const master = masters.get(cell.master.address);
          if (master) {
            master.cell.rowSpan = Math.max(master.cell.rowSpan ?? 1, rowIndex - master.rowIndex + 1);
            master.cell.colSpan = Math.max(master.cell.colSpan ?? 1, columnIndex - master.columnIndex + 1);
            return null;
          }
          // Ô chủ nằm ở dòng/cột ẩn: hiện ô trống thay vì để hở lưới.
          return { ...EMPTY_CELL };
        }
        const view = describeCell(cell, date1904, palette);
        if (cell.isMerged) masters.set(cell.address, { cell: view, rowIndex, columnIndex });
        return view;
      }),
    );
  });

  spillText(cellRows, columns);
  resolveBorders(cellRows, rawBorders);

  const rows = rowMeta.map((meta, index) => ({ ...meta, cells: (cellRows[index] ?? []) as readonly (SheetCell | null)[] }));
  const showGridLines = sheet.views?.[0] ? (sheet.views[0] as { showGridLines?: boolean }).showGridLines !== false : true;

  return {
    columns,
    rows,
    totalRows: visibleRows.length,
    totalColumns: visibleColumns.length,
    truncatedRows: visibleRows.length > rowsShown.length,
    truncatedColumns: visibleColumns.length > columnsShown.length,
    showGridLines,
    defaultRowHeight,
    images: readImages(sheet, rowsShown, columnsShown, columns, rowMeta, defaultRowHeight),
  };
}

type MutableCell = { -readonly [K in keyof SheetCell]: SheetCell[K] };

const EMPTY_CELL: SheetCell = { text: '', align: 'left', numeric: false };

/**
 * Chữ không xuống dòng thì tràn sang các ô trống bên phải như Excel (cho tới khi đủ chỗ hoặc gặp ô có chữ/ô gộp); ô bị tràn phủ
 * thành `null`. Chỉ áp dụng cho chữ căn trái: số không tràn (Excel hiện ###), chữ căn phải/giữa giữ trong ô.
 */
function spillText(cellRows: (MutableCell | null)[][], columns: readonly { readonly width: number }[]): void {
  for (const cells of cellRows) {
    for (let c = 0; c < cells.length; c += 1) {
      const cell = cells[c];
      if (!cell || !cell.text || cell.wrap || cell.numeric || cell.align !== 'left' || (cell.colSpan ?? 1) > 1 || (cell.rowSpan ?? 1) > 1) continue;
      const fontPx = cell.style?.fontSize ?? DEFAULT_FONT_PX;
      const indent = (cell.indent ?? 0) * 9;
      const needed = estimateTextWidth(cell.text.replace(/\s*\n\s*/g, ' '), fontPx, Boolean(cell.style?.bold)) + 8 + indent;
      let available = columns[c]?.width ?? 0;
      let next = c + 1;
      while (available < needed && next < cells.length) {
        const neighbour = cells[next];
        if (!neighbour || neighbour.text || (neighbour.colSpan ?? 1) > 1 || (neighbour.rowSpan ?? 1) > 1) break;
        available += columns[next]?.width ?? 0;
        cells[next] = null;
        next += 1;
      }
      if (next > c + 1) cell.colSpan = next - c;
    }
  }
}

/**
 * Cạnh viền cần vẽ của từng ô. Mỗi cạnh chung giữa hai ô chỉ vẽ một lần: ô vẽ cạnh phải và cạnh dưới (lấy của chính nó hoặc cạnh
 * trái/trên của ô bên cạnh), còn cạnh trên/trái chỉ vẽ ở dòng/cột đầu. Ô gộp lấy cạnh ở các ô rìa của vùng gộp.
 */
function resolveBorders(cellRows: (MutableCell | null)[][], raw: (SheetBorders | undefined)[][]): void {
  const first = (items: readonly (SheetBorderEdge | undefined)[]): SheetBorderEdge | undefined => items.find((item) => item !== undefined);
  cellRows.forEach((cells, r) => {
    cells.forEach((cell, c) => {
      if (!cell) return;
      const rowEnd = Math.min(cellRows.length - 1, r + (cell.rowSpan ?? 1) - 1);
      const colEnd = Math.min(cells.length - 1, c + (cell.colSpan ?? 1) - 1);
      const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
      const down = span(r, rowEnd);
      const across = span(c, colEnd);
      const edges: { -readonly [K in EdgeName]?: SheetBorderEdge } = {};
      const right = first(down.map((row) => raw[row]?.[colEnd]?.right)) ?? first(down.map((row) => raw[row]?.[colEnd + 1]?.left));
      const bottom = first(across.map((col) => raw[rowEnd]?.[col]?.bottom)) ?? first(across.map((col) => raw[rowEnd + 1]?.[col]?.top));
      const top = r === 0 ? first(across.map((col) => raw[r]?.[col]?.top)) : undefined;
      const left = c === 0 ? first(down.map((row) => raw[row]?.[c]?.left)) : undefined;
      if (right) edges.right = right;
      if (bottom) edges.bottom = bottom;
      if (top) edges.top = top;
      if (left) edges.left = left;
      if (Object.keys(edges).length) cell.border = edges;
    });
  });
}

/** Ảnh nhúng neo theo ô (logo, chữ ký). Ảnh quá lớn hoặc neo ở cột/dòng không hiện thì bỏ. */
function readImages(
  sheet: Worksheet,
  rowsShown: readonly number[],
  columnsShown: readonly number[],
  columns: readonly { readonly width: number }[],
  rowMeta: readonly { readonly height?: number }[],
  defaultRowHeight: number,
): SheetImage[] {
  const out: SheetImage[] = [];
  let images: ReturnType<Worksheet['getImages']> = [];
  try {
    images = sheet.getImages();
  } catch {
    return out;
  }
  const workbook = (sheet as unknown as { workbook?: Workbook }).workbook;
  const columnIndex = (nativeCol: number) => columnsShown.indexOf(Math.floor(nativeCol) + 1);
  const rowIndex = (nativeRow: number) => rowsShown.indexOf(Math.floor(nativeRow) + 1);
  const offset = (value: number | undefined) => ((typeof value === 'number' ? value : 0) > 1000 ? (value as number) / EMU_PER_PX : (value as number | undefined) ?? 0);
  for (const placed of images) {
    if (out.length >= SHEET_PREVIEW_MAX_IMAGES) break;
    const media = workbook?.getImage(Number(placed.imageId));
    const buffer = media?.buffer as Uint8Array | undefined;
    if (!media || !buffer || buffer.byteLength > MAX_IMAGE_BYTES) continue;
    const range = placed.range as {
      tl?: { nativeCol?: number; nativeRow?: number; nativeColOff?: number; nativeRowOff?: number; col?: number; row?: number };
      br?: { nativeCol?: number; nativeRow?: number; nativeColOff?: number; nativeRowOff?: number };
      ext?: { width?: number; height?: number };
    };
    const tl = range.tl;
    if (!tl) continue;
    const col = columnIndex(tl.nativeCol ?? tl.col ?? 0);
    const row = rowIndex(tl.nativeRow ?? tl.row ?? 0);
    if (col < 0 || row < 0) continue;
    const image: { -readonly [K in keyof SheetImage]: SheetImage[K] } = {
      src: imageDataUrl(buffer, media.extension),
      col,
      row,
      colOffset: offset(tl.nativeColOff),
      rowOffset: offset(tl.nativeRowOff),
    };
    if (range.br && range.br.nativeCol !== undefined) {
      image.toCol = columnIndex(range.br.nativeCol);
      image.toRow = rowIndex(range.br.nativeRow ?? 0);
      image.toColOffset = offset(range.br.nativeColOff);
      image.toRowOffset = offset(range.br.nativeRowOff);
      if ((image.toCol as number) < 0 || (image.toRow as number) < 0) {
        delete image.toCol;
        delete image.toRow;
      }
    }
    if (range.ext?.width && range.ext.height) {
      image.width = range.ext.width > 5000 ? range.ext.width / EMU_PER_PX : range.ext.width;
      image.height = range.ext.height > 5000 ? range.ext.height / EMU_PER_PX : range.ext.height;
    }
    if (image.width === undefined && image.toCol === undefined) continue;
    out.push(image);
  }
  void columns;
  void rowMeta;
  void defaultRowHeight;
  return out;
}

function imageDataUrl(bytes: Uint8Array, extension: string | undefined): string {
  const mime = extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : extension === 'gif' ? 'image/gif' : extension === 'bmp' ? 'image/bmp' : 'image/png';
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const encode = typeof btoa === 'function' ? btoa : (value: string) => Buffer.from(value, 'binary').toString('base64');
  return `data:${mime};base64,${encode(binary)}`;
}

/** Bề rộng cột Excel (đơn vị ký tự) sang điểm ảnh, giới hạn để cột rỗng hay cột rất rộng không làm vỡ bảng. */
function widthInPixels(characters: number): number {
  return Math.min(800, Math.max(24, Math.round(characters * 7 + 5)));
}

function hasContent(value: CellValue): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value.length > 0;
  return true;
}

/** Tên font của tệp sang `font-family`, kèm font dự phòng cùng kiểu (có chân hay không) để bố cục không lệch nhiều khi máy không có font đó. */
export function fontStack(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const clean = name.replace(/['";{}<>]/g, '').trim();
  if (!clean) return undefined;
  const serif = /times|georgia|cambria|garamond|palatino|book antiqua|century|serif/i.test(clean) && !/sans/i.test(clean);
  const mono = /courier|consolas|mono/i.test(clean);
  const fallback = mono ? "'Courier New', monospace" : serif ? "'Times New Roman', Times, serif" : "Calibri, Carlito, 'Segoe UI', Arial, sans-serif";
  return `'${clean}', ${fallback}`;
}

const fontPx = (size: number | undefined): number | undefined => (typeof size === 'number' && size > 0 ? Math.round(size * PT_TO_PX * 10) / 10 : undefined);

function describeCell(cell: Cell, date1904: boolean, palette: readonly string[]): MutableCell {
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
  const view: MutableCell = { text, align, numeric };
  const style = describeStyle(cell, palette);
  if (style) view.style = style;
  if (cell.alignment?.wrapText) view.wrap = true;
  const indent = cell.alignment?.indent;
  if (typeof indent === 'number' && indent > 0) view.indent = indent;
  const runs = describeRuns(cell.value, palette);
  if (runs) view.runs = runs;
  return view;
}

function describeRuns(value: CellValue | undefined, palette: readonly string[]): SheetRun[] | undefined {
  const rich = value && typeof value === 'object' && 'richText' in value && Array.isArray(value.richText) ? value.richText : undefined;
  if (!rich || rich.length === 0) return undefined;
  return rich.map((part) => {
    const font = part.font;
    const run: { -readonly [K in keyof SheetRun]: SheetRun[K] } = { text: part.text ?? '' };
    if (font?.bold) run.bold = true;
    if (font?.italic) run.italic = true;
    if (font?.underline) run.underline = true;
    if (font?.strike) run.strike = true;
    const color = resolveColor(font?.color, palette);
    if (color) run.color = color;
    const family = fontStack(font?.name);
    if (family) run.fontFamily = family;
    const size = fontPx(font?.size);
    if (size) run.fontSize = size;
    return run;
  });
}

function describeStyle(cell: Cell, palette: readonly string[]): SheetCellStyle | undefined {
  const font = cell.font;
  const fill = cell.fill;
  const vertical = cell.alignment?.vertical;
  const style: { -readonly [K in keyof SheetCellStyle]: SheetCellStyle[K] } = {};
  if (font?.bold) style.bold = true;
  if (font?.italic) style.italic = true;
  if (font?.underline) style.underline = true;
  if (font?.strike) style.strike = true;
  const color = resolveColor(font?.color, palette);
  if (color) style.color = color;
  const family = fontStack(font?.name);
  if (family) style.fontFamily = family;
  const size = fontPx(font?.size);
  if (size) style.fontSize = size;
  if (fill?.type === 'pattern' && fill.pattern === 'solid') {
    const background = resolveColor(fill.fgColor, palette);
    if (background) style.background = background;
  }
  if (vertical === 'top') style.verticalAlign = 'top';
  else if (vertical === 'middle' || vertical === 'distributed' || vertical === 'justify') style.verticalAlign = 'middle';
  return Object.keys(style).length ? style : undefined;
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
    showGridLines: true,
    defaultRowHeight: 20,
    images: [],
  };
}

/**
 * Lưới chữ trơn từ một mảng dòng đã đọc ở nơi khác (ví dụ tệp .xls/.ods đời cũ do thư viện khác đọc): không có định dạng, chỉ có chữ,
 * số căn phải. Cắt theo trần dòng/cột như CSV.
 */
export function gridFromRows(rows: readonly (readonly string[])[], limits: SheetPreviewLimits = DEFAULT_LIMITS): SheetGrid {
  const totalColumns = Math.max(0, ...rows.map((row) => row.length));
  const columnCount = Math.min(totalColumns, limits.maxColumns);
  const kept = rows.slice(0, limits.maxRows);
  return {
    columns: Array.from({ length: columnCount }, (_, index) => ({ letter: columnLetter(index + 1), width: 120 })),
    rows: kept.map((values, index) => ({
      number: index + 1,
      cells: Array.from({ length: columnCount }, (_, c): SheetCell => {
        const value = values[c] ?? '';
        const numeric = NUMERIC_TEXT.test(value.trim());
        return { text: value, align: numeric ? 'right' : 'left', numeric };
      }),
    })),
    totalRows: rows.length,
    totalColumns,
    truncatedRows: rows.length > kept.length,
    truncatedColumns: totalColumns > columnCount,
    showGridLines: true,
    defaultRowHeight: 20,
    images: [],
  };
}
