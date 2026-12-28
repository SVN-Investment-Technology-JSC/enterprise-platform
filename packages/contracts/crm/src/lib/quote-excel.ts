/** Mapping columns are zero-based; row numbers are the numbers shown in Excel. */
export const QUOTE_EXCEL_FIELDS = {
  position: 'STT',
  code: 'Mã vật tư',
  name: 'Tên vật tư / thiết bị',
  origin: 'Xuất xứ',
  unit: 'Đơn vị tính',
  quantity: 'Số lượng',
  material: 'Đơn giá / Vật tư',
  labor: 'Đơn giá nhân công',
  amount: 'Thành tiền',
} as const;
export type QuoteExcelField = keyof typeof QUOTE_EXCEL_FIELDS;
export const QUOTE_EXCEL_REQUIRED: QuoteExcelField[] = ['name', 'unit', 'quantity', 'material'];
export const QUOTE_EXCEL_MAX_COLUMNS = 64;
export const QUOTE_EXCEL_MAX_HEADER = 80;
export interface QuoteExcelTemplate {
  id: string;
  name: string;
  active: boolean;
  isDefault: boolean;
  headerRow: number;
  firstRow: number;
  columns: Partial<Record<QuoteExcelField, number>>;
  /** Chỉ giữ tiêu đề dạng văn bản. Không lưu bảng giá mẫu, công thức hoặc các trang tính khác. */
  headers: string[][];
  widths: number[];
  merges: number[][];
  /** Phần đầu và cuối tuỳ chọn, do quản trị viên soạn để tránh phát hành dữ liệu khách cũ. */
  heading: string;
  footer: string;
}
export interface QuoteExcelSettings {
  version: number;
  templates: QuoteExcelTemplate[];
}

export const excelFieldKeys = Object.keys(QUOTE_EXCEL_FIELDS) as QuoteExcelField[];

export function quoteExcelLabel(template: QuoteExcelTemplate, index: number) {
  return template.headers.map((row) => row[index]?.trim()).filter(Boolean).join(' / ');
}

export function quoteExcelProblem(input: QuoteExcelTemplate): string | undefined {
  const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max && !v.includes('\0');
  const integer = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
  if (!input || !text(input.name, 100) || !input.name.trim()) return 'Nhập tên mẫu, tối đa 100 ký tự.';
  const { id, active, isDefault, headerRow, firstRow, columns, headers, widths, merges, heading, footer } = input;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(id) || typeof active !== 'boolean' || typeof isDefault !== 'boolean')
    return 'Thông tin mẫu không hợp lệ.';
  if (isDefault && !active) return 'Hãy đặt một mẫu khác làm mặc định trước khi tắt mẫu này.';
  if (!integer(headerRow, 1, QUOTE_EXCEL_MAX_HEADER) || !integer(firstRow, headerRow + 1, QUOTE_EXCEL_MAX_HEADER + 1))
    return 'Dòng dữ liệu đầu tiên phải nằm sau tiêu đề, tối đa dòng 81.';
  if (!text(heading, 2000) || !text(footer, 2000) || (heading && heading.split('\n').length >= headerRow))
    return 'Kiểm tra số dòng trước tiêu đề và nội dung đầu, cuối mẫu (tối đa 2.000 ký tự mỗi phần).';
  if (!Array.isArray(widths) || !integer(widths.length, 4, QUOTE_EXCEL_MAX_COLUMNS) ||
      widths.some((w) => !Number.isFinite(w) || w < 1 || w > 120) ||
      !Array.isArray(headers) || headers.length !== firstRow - headerRow ||
      headers.some((r) => !Array.isArray(r) || r.length !== widths.length || r.some((v) => !text(v, 300))))
    return 'Chọn đúng vùng tiêu đề và trang tính có từ 4 đến 64 cột.';
  if (!Array.isArray(merges) || merges.length > 256) return 'Vùng gộp tiêu đề không hợp lệ.';
  const used = new Set<number>();
  for (const range of merges) {
    if (!Array.isArray(range) || range.length !== 4) return 'Vùng gộp tiêu đề không hợp lệ.';
    const [a, b, c, d] = range;
    if (!integer(a, 0, headers.length - 1) || !integer(c, a, headers.length - 1) ||
        !integer(b, 0, widths.length - 1) || !integer(d, b, widths.length - 1)) return 'Vùng gộp nằm ngoài tiêu đề.';
    for (let i = a; i <= c; i++) for (let j = b; j <= d; j++) {
      const cell = i * widths.length + j;
      if (used.has(cell)) return 'Các vùng gộp tiêu đề bị chồng nhau.';
      used.add(cell);
    }
  }
  if (!columns || typeof columns !== 'object' || Array.isArray(columns) ||
      Object.keys(columns).some((k) => !Object.hasOwn(QUOTE_EXCEL_FIELDS, k))) return 'Cấu hình cột không hợp lệ.';
  const assigned = new Set<number>();
  for (const key of excelFieldKeys) {
    const index = columns[key];
    if (index === undefined) {
      if (QUOTE_EXCEL_REQUIRED.includes(key)) return 'Chọn cột cho ' + QUOTE_EXCEL_FIELDS[key] + '.';
      continue;
    }
    if (!integer(index, 0, widths.length - 1) || !quoteExcelLabel(input, index)) return 'Cột ' + QUOTE_EXCEL_FIELDS[key] + ' thiếu tiêu đề.';
    if (assigned.has(index)) return 'Mỗi cột Excel chỉ được gán cho một trường.';
    assigned.add(index);
  }
  return undefined;
}
