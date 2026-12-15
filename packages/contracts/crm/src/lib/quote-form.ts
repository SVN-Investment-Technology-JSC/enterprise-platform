/**
 * Báo giá theo mẫu (GĐI): mẫu báo giá, loại báo giá, mã báo giá theo mẫu cấu hình, chiết khấu và thuế tổng đơn,
 * phí trên hợp đồng.
 *
 * Mẫu báo giá quyết định chiết khấu và thuế tính theo dòng (`LINE`, như engine giá phase 1) hay theo tổng đơn
 * (`ORDER`): đã chốt tạm theo đề xuất Q-P2-8, để không tính trùng chiết khấu và VAT.
 */

import type { QuoteLayout } from './quote-layout.js';
import type { QuoteSeller } from './sales-organizations.js';

export const QUOTE_ADJUSTMENT_MODES = ['LINE', 'ORDER'] as const;
export type QuoteAdjustmentMode = (typeof QUOTE_ADJUSTMENT_MODES)[number];

export const QUOTE_ADJUSTMENT_MODE_LABELS: Readonly<Record<QuoteAdjustmentMode, string>> = {
  LINE: 'Theo dòng',
  ORDER: 'Theo tổng đơn',
};

/** Số khoản phí tối đa trên một phiên bản. */
export const QUOTE_FEES_MAX = 20;

export interface QuoteTemplate {
  readonly id: string;
  readonly name: string;
  readonly discountMode: QuoteAdjustmentMode;
  readonly taxMode: QuoteAdjustmentMode;
  readonly description: string | null;
  readonly active: boolean;
  readonly isDefault: boolean;
  readonly sortOrder: number;
  /** Mẫu đã có bố cục in thiết kế riêng (phase 3); `false` là dùng bố cục mặc định. */
  readonly hasLayout: boolean;
}

export interface QuoteType {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly active: boolean;
  readonly isDefault: boolean;
  readonly sortOrder: number;
}

export interface SaveQuoteTemplateRequest {
  readonly name: string;
  readonly discountMode: QuoteAdjustmentMode;
  readonly taxMode: QuoteAdjustmentMode;
  readonly description?: string | null;
  readonly active?: boolean;
  readonly isDefault?: boolean;
  readonly sortOrder?: number;
}

/**
 * Bố cục in của mẫu (`GET/PUT /v1/quote-templates/:id/layout`). `layout` rỗng là mẫu dùng bố cục mặc định.
 * `updatedAt`, `updatedBy`: lần lưu hoặc xoá bố cục gần nhất; rỗng khi chưa từng lưu.
 */
export interface QuoteTemplateLayout {
  readonly layout: QuoteLayout | null;
  readonly updatedAt: string | null;
  readonly updatedBy: string | null;
}

/**
 * Lưu bố cục. `layout: null` là xoá bố cục (mẫu quay về bố cục mặc định).
 * `expectedUpdatedAt`: giá trị `updatedAt` đọc được lúc mở trình thiết kế; lệch với bản đang lưu thì 409
 * `LAYOUT_CONFLICT`. Không gửi trường này thì ghi đè, không kiểm.
 */
export interface SaveQuoteTemplateLayoutRequest {
  readonly layout: QuoteLayout | null;
  readonly expectedUpdatedAt?: string | null;
}

/** Mã lỗi 409 khi bố cục vừa được người khác sửa. */
export const QUOTE_LAYOUT_CONFLICT_CODE = 'LAYOUT_CONFLICT';

export interface SaveQuoteTypeRequest {
  readonly name: string;
  readonly description?: string | null;
  readonly active?: boolean;
  readonly isDefault?: boolean;
  readonly sortOrder?: number;
}

/** Chiết khấu hoặc thuế tổng đơn: nhập phần trăm hoặc số tiền, không nhập cả hai. */
export interface QuoteOrderAmountInput {
  readonly percent?: number | null;
  readonly amount?: number | null;
}

/** Giá trị đã tính: nhập số tiền thì `percent` là phần trăm tính ngược, nhập phần trăm thì `amount` là số tiền. */
export interface QuoteOrderAmount {
  readonly percent: number;
  readonly amount: number;
  /** Kiểu người dùng đã nhập; rỗng khi không nhập. */
  readonly inputKind: 'PERCENT' | 'AMOUNT' | null;
}

export interface QuoteFee {
  readonly feeType: string;
  readonly amount: number;
}

/** Các trường theo mẫu của một phiên bản báo giá. */
export interface QuoteFormData {
  readonly quoteName: string | null;
  readonly quoteDate: string | null;
  readonly templateId: string | null;
  readonly templateName: string | null;
  readonly quoteTypeId: string | null;
  readonly quoteTypeName: string | null;
  readonly discountMode: QuoteAdjustmentMode;
  readonly taxMode: QuoteAdjustmentMode;
  readonly orderDiscount: QuoteOrderAmount;
  readonly orderTax: QuoteOrderAmount;
  readonly fees: readonly QuoteFee[];
  readonly feesAmount: number;
  /** Giá trị trường tuỳ biến theo id định nghĩa (P2I-06); báo giá cũ chưa nhập thì rỗng `{}`. */
  readonly customFields: QuoteCustomFields;
  /** Trường thêm nhanh ngay trong báo giá, theo thứ tự hiển thị; không có thì rỗng `[]`. */
  readonly extraFields: readonly QuoteExtraField[];
  /**
   * Chữ ký, thông tin liên hệ của người lập báo giá, chụp lại vào phiên bản (sửa chữ ký cá nhân sau này không đổi báo giá
   * cũ). Rỗng là chưa có (báo giá cũ): bản in dùng thông tin người phụ trách như trước.
   */
  readonly signature: QuoteSignature | null;
  /** Tổ chức báo giá đã chọn (plan mục 16); rỗng là không chọn (báo giá cũ hoặc người lập bỏ trống). */
  readonly organizationId: string | null;
  readonly organizationName: string | null;
  /** Thông tin tổ chức in lên báo giá (biến `company.*`), sửa được riêng cho báo giá khi còn Nháp. */
  readonly seller: QuoteSeller | null;
}

/** Mẫu mã báo giá, lưu ở Cài đặt: ví dụ `{yyyymmdd}/BG//{seq}` cho ra `20261102/BG//383`. */
export interface QuoteCodeSettings {
  /** Rỗng: dùng mã mặc định `BG<yy><5 chữ số>`. */
  readonly pattern: string | null;
  /** Mẫu mã đang lưu với số thứ tự 1 (minh hoạ định dạng). */
  readonly example: string;
  /** Mã sẽ sinh nếu tạo báo giá ngay: số thứ tự kế tiếp của sequence, bỏ qua mã đã có; chỉ xem, chưa chiếm số. */
  readonly next: string;
}

export interface SaveQuoteCodeSettingsRequest {
  readonly pattern?: string | null;
}

export interface GeneratedQuoteCode {
  readonly code: string;
}

export const QUOTE_CODE_PATTERN_HELP =
  'Mẫu mã dùng {yyyymmdd}, {yyyy}, {yy}, {mm}, {dd} và đúng một {seq} (hoặc {seq:N} đệm số 0 đủ N chữ số); ' +
  'phần còn lại là chữ không dấu, số, / . _ -.';

// ---------------------------------------------------------------------------
// Trường tuỳ biến (P2I-06)
// ---------------------------------------------------------------------------

/** Đối tượng có trường tuỳ biến; đợt này chỉ báo giá, mở rộng bằng cách thêm giá trị (kèm migration nới ràng buộc). */
export const CUSTOM_FIELD_ENTITY_TYPES = ['quote'] as const;
export type CustomFieldEntityType = (typeof CUSTOM_FIELD_ENTITY_TYPES)[number];

export const CUSTOM_FIELD_TYPES = ['SELECT', 'TEXT', 'NUMBER', 'DATE'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CUSTOM_FIELD_TYPE_LABELS: Readonly<Record<CustomFieldType, string>> = {
  SELECT: 'Danh sách chọn',
  TEXT: 'Văn bản',
  NUMBER: 'Số',
  DATE: 'Ngày',
};

/** Số trường tuỳ biến tối đa cho một loại đối tượng, và số lựa chọn tối đa của một trường danh sách. */
export const CUSTOM_FIELDS_MAX = 50;
export const CUSTOM_FIELD_OPTIONS_MAX = 100;

export interface CustomFieldDefinition {
  readonly id: string;
  readonly entityType: CustomFieldEntityType;
  readonly name: string;
  readonly fieldType: CustomFieldType;
  /** Lựa chọn khi `fieldType = 'SELECT'`; các kiểu khác rỗng. */
  readonly options: readonly string[];
  readonly required: boolean;
  readonly sortOrder: number;
  readonly active: boolean;
}

export interface SaveCustomFieldRequest {
  readonly entityType?: CustomFieldEntityType;
  readonly name: string;
  readonly fieldType: CustomFieldType;
  readonly options?: readonly string[];
  readonly required?: boolean;
  readonly sortOrder?: number;
  /** `false` là tắt trường: không nhập được nữa, giá trị đã lưu giữ nguyên. */
  readonly active?: boolean;
}

/** Giá trị trường: danh sách chọn, văn bản, ngày là chuỗi (ngày dạng `yyyy-mm-dd`); số là số. */
export type CustomFieldValue = string | number;
export type QuoteCustomFields = Readonly<Record<string, CustomFieldValue>>;

// ---------------------------------------------------------------------------
// Trường thêm nhanh trong báo giá (kiểu Excel): chỉ thuộc báo giá đó, không cần định nghĩa sẵn
// ---------------------------------------------------------------------------

/**
 * Lưu trong cột `quote_versions.custom_fields` (JSONB, không cần migration), khoá `x:<id>` và giá trị
 * `{ label, value, type, order }`. API không lộ khoá này: `QuoteFormData.customFields` chỉ có trường theo định nghĩa,
 * trường thêm nhanh nằm ở `QuoteFormData.extraFields` (đã xếp theo `order`).
 */
export const QUOTE_EXTRA_FIELD_KEY_PREFIX = 'x:';
export const QUOTE_EXTRA_FIELD_TYPES = ['TEXT', 'NUMBER', 'DATE'] as const;
export type QuoteExtraFieldType = (typeof QUOTE_EXTRA_FIELD_TYPES)[number];
export const QUOTE_EXTRA_FIELD_TYPE_LABELS: Readonly<
  Record<QuoteExtraFieldType, string>
> = {
  TEXT: 'Văn bản',
  NUMBER: 'Số',
  DATE: 'Ngày',
};
/** Số trường thêm nhanh tối đa mỗi báo giá, độ dài nhãn và giá trị chữ tối đa. */
export const QUOTE_EXTRA_FIELDS_MAX = 30;
export const QUOTE_EXTRA_FIELD_LABEL_MAX = 100;
export const QUOTE_EXTRA_FIELD_VALUE_MAX = 1000;

export interface QuoteExtraField {
  /** Mã ngắn `[a-z0-9]{4,16}`, duy nhất trong báo giá. */
  readonly id: string;
  readonly label: string;
  readonly type: QuoteExtraFieldType;
  /** Văn bản, ngày `yyyy-mm-dd` là chuỗi; số là số; để trống là chuỗi rỗng. */
  readonly value: string | number;
}

// ---------------------------------------------------------------------------
// Chữ ký báo giá của từng người dùng
// ---------------------------------------------------------------------------

/**
 * Chữ ký của người lập báo giá: MỘT đoạn văn bản thuần nhiều dòng (họ tên, chức danh, điện thoại, email, lời chào...).
 * Lưu riêng cho mỗi người (`GET/PUT /v1/quote-signature/me`), mỗi báo giá chụp một bản (`QuoteFormData.signature`).
 * Trong `quote_versions.custom_fields` là khoá `s:signature`; API không lộ khoá này.
 *
 * Dữ liệu cũ dạng `{name,title,phone,email,lines}` được server đọc và đổi thành văn bản nhiều dòng khi đọc.
 */
export const QUOTE_SIGNATURE_KEY = 's:signature';
export const QUOTE_SIGNATURE_LIMITS = { chars: 1000, lines: 10 } as const;

export type QuoteSignature = string;

/** Gửi lên: văn bản chữ ký; rỗng hoặc `null` là không có chữ ký (xoá). */
export type SaveQuoteSignature = string | null;

/** Thân `PUT /v1/quote-signature/me`: văn bản liên hệ mặc định mới (thay toàn bộ); rỗng hoặc `null` là xoá. */
export interface SaveMyQuoteSignatureRequest {
  readonly signature: string | null;
}

/** Chữ ký đã lưu của chính người dùng; `signature` rỗng là chưa đặt. */
export interface MyQuoteSignature {
  readonly signature: QuoteSignature | null;
  readonly updatedAt: string | null;
}

export const isQuoteSignatureEmpty = (value: string | null | undefined): boolean => !value || !value.trim();

const SIGNATURE_PHONE_LINE = /(điện thoại|dien thoai|\bsđt\b|\bđt\b|\bsdt\b|\btel\b|\bhotline\b)/i;
const SIGNATURE_PHONE_NUMBER = /\+?\d[\d .()-]{7,}\d/;

/**
 * Cố gắng trích họ tên (dòng đầu), điện thoại, email từ văn bản chữ ký để nối vào mẫu in cũ dùng `owner.name`,
 * `owner.phone`, `owner.email`. Chỉ là phỏng đoán: không tìm được thì trả chuỗi rỗng (mẫu in giữ thông tin người phụ trách).
 */
export function quoteSignatureContacts(text: string | null | undefined): { name: string; phone: string; email: string } {
  const lines = (text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const name = lines[0] && !lines[0].includes('@') && !SIGNATURE_PHONE_LINE.test(lines[0]) && !SIGNATURE_PHONE_NUMBER.test(lines[0]) ? lines[0] : '';
  const phoneLine = lines.find((line) => SIGNATURE_PHONE_LINE.test(line) || SIGNATURE_PHONE_NUMBER.test(line)) ?? '';
  const phone = (SIGNATURE_PHONE_NUMBER.exec(phoneLine)?.[0] ?? '').trim();
  const email = /[^\s:;,<>()]+@[^\s:;,<>()]+\.[^\s:;,<>()]+/.exec(lines.find((line) => line.includes('@')) ?? '')?.[0] ?? '';
  return { name, phone, email };
}

/**
 * Một dòng trường thêm nhanh gửi lên. Gửi `extraFields` là thay TOÀN BỘ danh sách (thứ tự mảng là thứ tự hiển thị);
 * không gửi thì giữ nguyên; `null` hoặc `[]` là xoá hết. `id` rỗng thì server sinh mã.
 */
export interface SaveQuoteExtraField {
  readonly id?: string;
  readonly label: string;
  readonly type?: QuoteExtraFieldType;
  readonly value?: string | number | null;
}

// ---------------------------------------------------------------------------
// Người theo dõi và đối tượng liên quan (P2I-07)
// ---------------------------------------------------------------------------

export interface QuoteFollower {
  readonly userId: string;
  readonly addedAt: string;
  readonly addedBy: string | null;
}

export interface AddQuoteFollowerRequest {
  readonly userId: string;
}

export const QUOTE_LINK_TARGET_TYPES = ['CUSTOMER', 'OPPORTUNITY', 'CONTRACT', 'SALES_ORDER', 'QUOTE'] as const;
export type QuoteLinkTargetType = (typeof QUOTE_LINK_TARGET_TYPES)[number];

export const QUOTE_LINK_TARGET_LABELS: Readonly<Record<QuoteLinkTargetType, string>> = {
  CUSTOMER: 'Khách hàng',
  OPPORTUNITY: 'Dự án bán hàng',
  CONTRACT: 'Hợp đồng',
  SALES_ORDER: 'Đơn bán',
  QUOTE: 'Báo giá',
};

/** Số đối tượng liên quan tối đa của một báo giá. */
export const QUOTE_LINKS_MAX = 100;

export interface QuoteLink {
  readonly id: string;
  readonly targetType: QuoteLinkTargetType;
  readonly targetId: string;
  /** Mã hoặc tên để hiển thị. */
  readonly targetLabel: string;
  readonly createdAt: string;
  readonly createdBy: string | null;
}

export interface AddQuoteLinkRequest {
  readonly targetType: QuoteLinkTargetType;
  readonly targetId: string;
}

// ---------------------------------------------------------------------------
// Cột hộp thoại "Thêm dòng báo giá" (quản trị chọn ở Cài đặt)
// ---------------------------------------------------------------------------

/** Cột thông tin chọn được; cột Mã và Số lượng luôn hiện. */
export const QUOTE_LINE_PICKER_COLUMNS = ['name', 'kind', 'tradeCategory', 'unit', 'totalAvailable', 'avgCost', 'salePrice'] as const;
export type QuoteLinePickerColumn = (typeof QUOTE_LINE_PICKER_COLUMNS)[number];

export const QUOTE_LINE_PICKER_COLUMN_LABELS: Readonly<Record<QuoteLinePickerColumn, string>> = {
  name: 'Tên',
  kind: 'Nhóm',
  tradeCategory: 'Phân loại',
  unit: 'ĐVT',
  totalAvailable: 'Tồn khả dụng',
  avgCost: 'Giá vốn bình quân',
  salePrice: 'Giá bán đề xuất (Kho)',
};

/** Chưa cấu hình: hiện mọi cột. */
export const DEFAULT_QUOTE_LINE_PICKER_COLUMNS: readonly QuoteLinePickerColumn[] = QUOTE_LINE_PICKER_COLUMNS;

export interface QuoteLinePickerSettings {
  /** Cột hiện, theo thứ tự cố định của `QUOTE_LINE_PICKER_COLUMNS`. */
  readonly columns: readonly QuoteLinePickerColumn[];
}

/** Giữ cột hợp lệ, bỏ trùng, xếp theo thứ tự cố định; không phải mảng thì `undefined`. */
export function normalizeQuoteLinePickerColumns(value: unknown): QuoteLinePickerColumn[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return QUOTE_LINE_PICKER_COLUMNS.filter((column) => value.includes(column));
}
