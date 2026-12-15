/**
 * Cột thêm nhanh của bảng dòng hàng và dòng tự do của báo giá (làm thẳng trong báo giá, không cần cấu hình trước).
 *
 * LƯU TRỮ (không cần migration): cùng cột JSONB `quote_versions.custom_fields` với trường thêm nhanh.
 * - `c:<id cột>` -> `{ label, type, visible, order }`: định nghĩa cột (thứ tự hiển thị nằm ở `order`).
 * - `v:<id dòng>` -> `{ "<id cột>": giá trị }`: giá trị ô của một dòng (ô trống không lưu).
 * - `h:cols` -> mảng khoá cột chuẩn (`QUOTE_LINE_STANDARD_COLUMNS`) bị tắt ở báo giá này.
 * API không lộ các khoá này: cột ở `QuoteFormData.lineColumns`, giá trị ô ở `QuoteLine.extraValues`.
 *
 * Dòng tự do: dòng không lấy từ danh mục Kho. Bảng `quote_lines` bắt buộc có `material_id`, nên dòng tự do mang một mã
 * giả duy nhất có tiền tố `QUOTE_FREE_LINE_ID_PREFIX` (không bao giờ trùng mặt hàng Kho), `material_kind = 'SERVICE'`
 * (không tồn kho, không xuất kho), `material_code` rỗng, giá là giá ghi đè (`overrideUnitPrice`).
 */

export const QUOTE_LINE_COLUMN_KEY_PREFIX = 'c:';
export const QUOTE_LINE_VALUE_KEY_PREFIX = 'v:';
export const QUOTE_LINE_HIDDEN_KEY = 'h:cols';
export const QUOTE_LINE_COLUMN_TYPES = ['TEXT', 'NUMBER', 'DATE', 'MONEY'] as const;
export type QuoteLineColumnType = (typeof QUOTE_LINE_COLUMN_TYPES)[number];
export const QUOTE_LINE_COLUMN_TYPE_LABELS: Readonly<Record<QuoteLineColumnType, string>> = {
  TEXT: 'Văn bản',
  NUMBER: 'Số',
  DATE: 'Ngày',
  MONEY: 'Tiền',
};
/** Số cột thêm nhanh tối đa mỗi báo giá, độ dài tên cột và giá trị chữ tối đa. */
export const QUOTE_LINE_COLUMNS_MAX = 10;
export const QUOTE_LINE_COLUMN_LABEL_MAX = 100;
export const QUOTE_LINE_COLUMN_VALUE_MAX = 1000;
/** Số cột "Lưu dùng lại" tối đa của một người. */
export const QUOTE_SAVED_COLUMNS_MAX = 20;

/**
 * Tên cột chuẩn của bảng dòng hàng (màn hình và bản in): cột thêm nhanh không được trùng (không phân biệt hoa thường,
 * bỏ khoảng trắng thừa).
 */
export const QUOTE_LINE_RESERVED_COLUMN_LABELS: readonly string[] = [
  'TT',
  '#',
  'STT',
  'Mã hàng',
  'Mã',
  'Mặt hàng',
  'Tên hàng hoá, dịch vụ',
  'Tên hàng',
  'ĐVT',
  'Đơn vị tính',
  'Số lượng',
  'Tồn khả dụng',
  'Đơn giá gốc',
  'Đơn giá',
  'Đơn giá sau CK',
  'Nguồn giá',
  'Chính sách đã áp',
  'Chiết khấu',
  'Chiết khấu (%)',
  'Thành tiền',
  'VAT',
  'VAT (%)',
  'Tiền VAT',
  'Tổng cộng',
  'Nhóm hàng',
  'Giá vốn ước tính',
  'Biên',
];

/**
 * Cột chuẩn của bảng dòng hàng trên màn báo giá mà từng báo giá bật/tắt được (số thứ tự, Mặt hàng, Số lượng luôn hiện).
 * `costOnly`: chỉ người được xem giá vốn mới thấy cột (và mới bật/tắt được).
 */
export const QUOTE_LINE_STANDARD_COLUMNS = [
  { key: 'stock', label: 'Tồn khả dụng', costOnly: false },
  { key: 'listPrice', label: 'Đơn giá gốc', costOnly: false },
  { key: 'priceSource', label: 'Nguồn giá', costOnly: false },
  { key: 'policies', label: 'Chính sách đã áp', costOnly: false },
  { key: 'discount', label: 'Chiết khấu', costOnly: false },
  { key: 'unitPrice', label: 'Đơn giá sau CK', costOnly: false },
  { key: 'lineAmount', label: 'Thành tiền', costOnly: false },
  { key: 'vat', label: 'VAT', costOnly: false },
  { key: 'cost', label: 'Giá vốn ước tính', costOnly: true },
  { key: 'margin', label: 'Biên', costOnly: true },
] as const;
export type QuoteLineStandardColumnKey = (typeof QUOTE_LINE_STANDARD_COLUMNS)[number]['key'];

/** Cột chuẩn tắt ở báo giá thì cột in tương ứng của mẫu cũng không in (cột chuẩn không có trong bảng này không in). */
export const QUOTE_LINE_HIDDEN_PRINT_KEYS: Readonly<Partial<Record<QuoteLineStandardColumnKey, readonly string[]>>> = {
  listPrice: ['listPrice'],
  discount: ['discountPercent'],
  unitPrice: ['unitPrice'],
  lineAmount: ['lineAmount'],
  vat: ['vatRate', 'vatAmount'],
};

/** Khoá cột chuẩn hợp lệ, bỏ trùng, giữ thứ tự khai báo; khoá lạ bị bỏ. */
export function normalizeHiddenLineColumns(value: unknown): QuoteLineStandardColumnKey[] {
  if (!Array.isArray(value)) return [];
  return QUOTE_LINE_STANDARD_COLUMNS.map((column) => column.key).filter((key) => value.includes(key));
}

/** Nội dung trông như số ("1.500.000", "12,5", "-3", "10%"): canh phải ở màn hình và bản in. */
export function looksNumeric(text: string): boolean {
  return /^[-+]?\d[\d.,\s]*%?$/.test(text.trim());
}

/** Canh lề của một cột thêm nhanh: số (tiền) canh phải; ngày giữa; chữ trái, trừ khi mọi ô có chữ đều trông như số. */
export function lineColumnAlign(type: QuoteLineColumnType, texts: readonly string[]): 'left' | 'center' | 'right' {
  if (type === 'NUMBER' || type === 'MONEY') return 'right';
  if (type === 'DATE') return 'center';
  const filled = texts.map((text) => text.trim()).filter(Boolean);
  return filled.length > 0 && filled.every(looksNumeric) ? 'right' : 'left';
}

/** Một cột thêm nhanh của bảng dòng hàng (thuộc riêng một phiên bản báo giá). */
export interface QuoteLineColumn {
  /** Mã ngắn `[a-z0-9]{4,16}`, duy nhất trong báo giá. */
  readonly id: string;
  readonly label: string;
  readonly type: QuoteLineColumnType;
  /** `false`: ẩn khỏi bảng và bản in (giữ dữ liệu). */
  readonly visible: boolean;
}

/** Một cột gửi lên. Gửi `lineColumns` là thay TOÀN BỘ danh sách (thứ tự mảng là thứ tự hiển thị). `id` rỗng thì server sinh mã. */
export interface SaveQuoteLineColumn {
  readonly id?: string;
  readonly label: string;
  readonly type?: QuoteLineColumnType;
  readonly visible?: boolean;
}

/** Giá trị ô: văn bản, ngày `yyyy-mm-dd` là chuỗi; số, tiền là số; ô trống không có khoá (gửi `null` hoặc rỗng để xoá). */
export type QuoteLineCellValue = string | number;
export type QuoteLineExtraValues = Readonly<Record<string, QuoteLineCellValue>>;
/** Phần sửa ô gửi lên: `{ [id dòng]: { [id cột]: giá trị | null } }`, chỉ gửi ô cần đổi. */
export type SaveQuoteLineCells = Readonly<Record<string, Readonly<Record<string, QuoteLineCellValue | null>>>>;

/** Cột đã tick "Lưu dùng lại" của một người: tên và kiểu. Báo giá mới của người đó tự có sẵn các cột này (ô trống). */
export interface QuoteSavedColumn {
  readonly label: string;
  readonly type: QuoteLineColumnType;
}

/** `GET/PUT /v1/quote-saved-columns/me`. */
export interface MyQuoteSavedColumns {
  readonly columns: readonly QuoteSavedColumn[];
  readonly updatedAt: string | null;
}
export interface SaveMyQuoteSavedColumnsRequest {
  readonly columns: readonly QuoteSavedColumn[];
}

// ---------------------------------------------------------------------------
// Dòng tự do
// ---------------------------------------------------------------------------

/** Mã giả của dòng tự do: `00000000-0000-4000-8000-` + 12 ký tự hex ngẫu nhiên (hợp lệ dạng UUID, không có ở Kho). */
export const QUOTE_FREE_LINE_ID_PREFIX = '00000000-0000-4000-8000-';
export const QUOTE_FREE_LINE_NAME_MAX = 300;

export function isQuoteFreeMaterialId(materialId: string | null | undefined): boolean {
  return typeof materialId === 'string' && materialId.toLowerCase().startsWith(QUOTE_FREE_LINE_ID_PREFIX);
}

/** Dòng tự do: không có trong danh mục Kho, không tồn kho, không giá vốn. */
export function isQuoteFreeLine(line: { readonly materialId: string }): boolean {
  return isQuoteFreeMaterialId(line.materialId);
}

/** Số mặt hàng gõ nhanh lưu tối đa của một người. */
export const QUOTE_SAVED_ITEMS_MAX = 200;

/** Dòng tự do người dùng đã nhớ để gõ nhanh lần sau (gợi ý tên, tự điền ĐVT, đơn giá, VAT). Không phải mặt hàng Kho. */
export interface QuoteSavedItem {
  readonly name: string;
  readonly unit: string;
  readonly unitPrice: number;
  /** Thuế suất (%); rỗng là theo mặc định của hệ thống. */
  readonly vatRate: number | null;
}

/** `GET/PUT /v1/quote-saved-items/me`. */
export interface MyQuoteSavedItems {
  readonly items: readonly QuoteSavedItem[];
  readonly updatedAt: string | null;
}
export interface SaveMyQuoteSavedItemsRequest {
  readonly items: readonly QuoteSavedItem[];
}
