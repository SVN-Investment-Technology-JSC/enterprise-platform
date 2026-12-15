import {
  QUOTE_EXTRA_FIELDS_MAX,
  QUOTE_EXTRA_FIELD_LABEL_MAX,
  QUOTE_FEES_MAX,
  type QuoteExtraField,
  type QuoteExtraFieldType,
  type SaveQuoteExtraField,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type QuoteAdjustmentMode,
  type QuoteFee,
  type QuoteLinkTargetType,
  type QuoteOrderAmountInput,
  type QuoteTemplate,
  type QuoteVersion,
  type UpdateQuoteVersionRequest,
} from '@enterprise-platform/contracts-crm';

import { buildSignature, sameSignature, signatureStateOf, type SignatureState } from './quote-signature.model';

/** Logic thuần của form báo giá theo mẫu (P2I-10, P2I-08, P2I-06): kiểm nhập, dựng yêu cầu gửi server. */

/** Lời tiếng Việt theo mã lỗi của server (dùng khi server không kèm câu hoàn chỉnh). */
const ERROR_TEXT: Readonly<Record<string, string>> = {
  QUOTE_CODE_EXISTS: 'Mã báo giá đã tồn tại. Vui lòng nhập mã khác hoặc bấm "Sinh lại".',
  TEMPLATE_REQUIRED: 'Vui lòng chọn mẫu báo giá.',
  ORDER_AMOUNT_CONFLICT: 'Chỉ nhập theo phần trăm hoặc theo số tiền, không nhập cả hai.',
  ORDER_DISCOUNT_NOT_ALLOWED: 'Mẫu báo giá này tính chiết khấu theo dòng, không nhập chiết khấu tổng đơn.',
  ORDER_TAX_NOT_ALLOWED: 'Mẫu báo giá này tính thuế theo dòng, không nhập thuế tổng đơn.',
  LINE_DISCOUNT_NOT_ALLOWED: 'Mẫu báo giá này tính chiết khấu theo tổng đơn, không ghi đè % chiết khấu theo dòng.',
  CUSTOM_FIELD_REQUIRED: 'Vui lòng nhập đầy đủ các trường tuỳ biến bắt buộc.',
  CUSTOM_FIELD_INVALID: 'Giá trị trường tuỳ biến không hợp lệ.',
  EXTRA_FIELD_INVALID: 'Trường thêm nhanh không hợp lệ.',
  EXTRA_FIELD_DUPLICATE: 'Tên trường thêm nhanh bị trùng.',
  EXTRA_FIELD_DEFINED: 'Tên này là trường cấu hình sẵn của báo giá, vui lòng nhập vào trường đó.',
  EXTRA_FIELD_LIMIT: 'Quá số trường thêm nhanh cho phép.',
};

export function quoteFormErrorMessage(cause: unknown, fallback: string): string {
  const { code, message } = (cause ?? {}) as { code?: string; message?: string };
  if (typeof message === 'string' && message) return message;
  return (code && ERROR_TEXT[code]) || fallback;
}

/** Mẫu quyết định ô nào được nhập: chiết khấu, thuế tổng đơn chỉ khi mẫu có chế độ ORDER. */
export function templateModes(template: Pick<QuoteTemplate, 'discountMode' | 'taxMode'> | undefined): {
  discount: QuoteAdjustmentMode;
  tax: QuoteAdjustmentMode;
} {
  return { discount: template?.discountMode ?? 'LINE', tax: template?.taxMode ?? 'LINE' };
}

export type OrderField = 'percent' | 'amount';
export interface OrderAmountText {
  readonly percent: string;
  readonly amount: string;
}
export const EMPTY_ORDER_AMOUNT: OrderAmountText = { percent: '', amount: '' };

/** Nhập một ô thì ô kia bị xoá (loại trừ); xoá hết ô vừa nhập thì cả hai rỗng. */
export function setOrderAmountField(_current: OrderAmountText, field: OrderField, text: string): OrderAmountText {
  return field === 'percent' ? { percent: text, amount: '' } : { percent: '', amount: text };
}

/** Ô còn lại bị khoá khi một ô đã có giá trị. */
export function lockedOrderField(value: OrderAmountText): OrderField | undefined {
  if (value.percent.trim() !== '') return 'amount';
  if (value.amount.trim() !== '') return 'percent';
  return undefined;
}

/** Chấp nhận `1.000,5`, `1000.5` và `1,5` (dấu phẩy thập phân kiểu Việt). */
export function parseDecimal(text: string): number | undefined {
  const raw = text.trim().replace(/\s/g, '');
  if (!raw) return undefined;
  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  let normalized: string;
  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(/,/g, '');
  } else if (lastComma >= 0) {
    normalized = /^\d{1,3}(,\d{3}){2,}$/.test(raw) ? raw.replace(/,/g, '') : raw.replace(',', '.');
  } else {
    normalized = (raw.match(/\./g) ?? []).length > 1 ? raw.replace(/\./g, '') : raw;
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : undefined;
}

/** `null` là xoá; lỗi nếu số sai hoặc nhập cả hai ô. */
export function buildOrderAmount(
  value: OrderAmountText,
  label: 'chiết khấu' | 'thuế',
): { ok: true; value: QuoteOrderAmountInput | null } | { ok: false; error: string } {
  const hasPercent = value.percent.trim() !== '';
  const hasAmount = value.amount.trim() !== '';
  if (hasPercent && hasAmount) return { ok: false, error: `Chỉ nhập ${label} theo phần trăm hoặc theo số tiền, không nhập cả hai.` };
  if (!hasPercent && !hasAmount) return { ok: true, value: null };
  if (hasPercent) {
    const percent = parseDecimal(value.percent);
    if (percent === undefined || percent < 0 || percent > 100) return { ok: false, error: `Phần trăm ${label} phải từ 0 đến 100.` };
    return { ok: true, value: { percent } };
  }
  const amount = parseDecimal(value.amount);
  if (amount === undefined || amount < 0) return { ok: false, error: `Số tiền ${label} phải là số không âm.` };
  return { ok: true, value: { amount } };
}

/** Điền ô nhập từ kết quả server: giữ kiểu người dùng đã nhập. */
export function orderAmountText(
  value: { percent: number; amount: number; inputKind: 'PERCENT' | 'AMOUNT' | null } | undefined,
): OrderAmountText {
  if (!value || value.inputKind === null) return EMPTY_ORDER_AMOUNT;
  return value.inputKind === 'PERCENT' ? { percent: String(value.percent), amount: '' } : { percent: '', amount: String(value.amount) };
}

// Khoản phí trên cả hợp đồng
export interface FeeRow {
  readonly key: string;
  readonly feeType: string;
  readonly amount: string;
}

let feeSeq = 0;
export const newFeeRow = (feeType = '', amount = ''): FeeRow => ({ key: `fee-${(feeSeq += 1)}`, feeType, amount });
export const feeRowsOf = (fees: readonly QuoteFee[]): FeeRow[] => fees.map((fee) => newFeeRow(fee.feeType, String(fee.amount)));

export function buildFees(rows: readonly FeeRow[]): { ok: true; fees: QuoteFee[] } | { ok: false; error: string } {
  const fees: QuoteFee[] = [];
  for (const row of rows) {
    if (!row.feeType.trim() && !row.amount.trim()) continue;
    const amount = parseDecimal(row.amount);
    if (amount === undefined || amount < 0) return { ok: false, error: 'Số tiền của khoản phí phải là số không âm.' };
    fees.push({ feeType: row.feeType.trim(), amount });
  }
  if (fees.length > QUOTE_FEES_MAX) return { ok: false, error: `Tối đa ${QUOTE_FEES_MAX} khoản phí.` };
  return { ok: true, fees };
}

// Trường tuỳ biến
export type CustomFieldTexts = Readonly<Record<string, string>>;

export const activeFields = (definitions: readonly CustomFieldDefinition[]): CustomFieldDefinition[] =>
  definitions.filter((field) => field.active).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'vi'));

export function customFieldTexts(values: Readonly<Record<string, CustomFieldValue>> | undefined): CustomFieldTexts {
  return Object.fromEntries(Object.entries(values ?? {}).map(([id, value]) => [id, String(value)]));
}

/** Tên các trường bắt buộc còn trống. */
export function missingRequiredFields(definitions: readonly CustomFieldDefinition[], texts: CustomFieldTexts): string[] {
  return activeFields(definitions)
    .filter((field) => field.required && !(texts[field.id] ?? '').trim())
    .map((field) => field.name);
}

export const requiredFieldsMessage = (names: readonly string[]): string =>
  names.length === 1
    ? `Vui lòng nhập trường "${names[0]}".`
    : `Vui lòng nhập các trường bắt buộc: ${names.map((name) => `"${name}"`).join(', ')}.`;

/** Gửi mọi trường đang dùng: rỗng là `null` (xoá); số lỗi trả về tên trường. */
export function buildCustomFields(
  definitions: readonly CustomFieldDefinition[],
  texts: CustomFieldTexts,
): { ok: true; values: Record<string, CustomFieldValue | null> } | { ok: false; error: string } {
  const values: Record<string, CustomFieldValue | null> = {};
  for (const field of activeFields(definitions)) {
    const text = (texts[field.id] ?? '').trim();
    if (!text) values[field.id] = null;
    else if (field.fieldType === 'NUMBER') {
      const value = parseDecimal(text);
      if (value === undefined) return { ok: false, error: `Trường "${field.name}" phải là số.` };
      values[field.id] = value;
    } else if (field.fieldType === 'SELECT' && !field.options.includes(text)) {
      return { ok: false, error: `Giá trị của trường "${field.name}" không nằm trong danh sách lựa chọn.` };
    } else values[field.id] = text;
  }
  return { ok: true, values };
}

// Trường thêm nhanh (kiểu Excel: tên và giá trị, chỉ thuộc báo giá này)

/** Một dòng đang nhập; `key` chỉ để React nhận dòng, `id` là mã server cấp (rỗng với dòng mới). */
export interface ExtraRow {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly type: QuoteExtraFieldType;
  /** Nhập dạng chữ: số theo kiểu gõ của ô số, ngày `yyyy-mm-dd`. */
  readonly value: string;
}

let extraRowSeed = 0;
export const newExtraRow = (label = '', type: QuoteExtraFieldType = 'TEXT'): ExtraRow => ({
  key: `extra-${Date.now().toString(36)}-${++extraRowSeed}`,
  id: '',
  label,
  type,
  value: '',
});

export const extraRowsOf = (fields: readonly QuoteExtraField[] | undefined): ExtraRow[] =>
  (fields ?? []).map((field) => ({ key: `extra-${field.id}`, id: field.id, label: field.label, type: field.type, value: String(field.value) }));

/** Dòng trống hẳn (chưa gõ gì) thì bỏ qua khi lưu, như hàng trống cuối bảng Excel. */
const isBlankExtra = (row: ExtraRow): boolean => !row.label.trim() && !row.value.trim();

const foldExtra = (label: string): string => label.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('vi');

/** Tên trường cấu hình sẵn đang bật mà `label` trùng (không phân biệt hoa thường), nếu có. */
export function definitionNamed(definitions: readonly CustomFieldDefinition[], label: string): CustomFieldDefinition | undefined {
  const folded = foldExtra(label);
  return folded ? activeFields(definitions).find((field) => foldExtra(field.name) === folded) : undefined;
}

/** Dựng `extraFields` gửi server theo thứ tự dòng; lỗi nhập trả câu tiếng Việt. */
export function buildExtraFields(
  rows: readonly ExtraRow[],
  definitions: readonly CustomFieldDefinition[] = [],
): { ok: true; fields: SaveQuoteExtraField[] } | { ok: false; error: string } {
  const filled = rows.filter((row) => !isBlankExtra(row));
  if (filled.length > QUOTE_EXTRA_FIELDS_MAX) return { ok: false, error: `Tối đa ${QUOTE_EXTRA_FIELDS_MAX} trường thêm nhanh.` };
  const seen = new Set<string>();
  const fields: SaveQuoteExtraField[] = [];
  for (const row of filled) {
    const label = row.label.trim().replace(/\s+/g, ' ');
    if (!label) return { ok: false, error: 'Vui lòng nhập tên cho trường thêm nhanh.' };
    if (label.length > QUOTE_EXTRA_FIELD_LABEL_MAX) return { ok: false, error: `Tên trường thêm nhanh tối đa ${QUOTE_EXTRA_FIELD_LABEL_MAX} ký tự.` };
    const folded = foldExtra(label);
    if (seen.has(folded)) return { ok: false, error: `Tên trường "${label}" bị trùng.` };
    seen.add(folded);
    if (!row.id && definitionNamed(definitions, label)) return { ok: false, error: `"${label}" là trường cấu hình sẵn ở trên, vui lòng nhập vào trường đó.` };
    const text = row.value.trim();
    let value: string | number = text;
    if (row.type === 'NUMBER' && text) {
      const parsed = parseDecimal(text);
      if (parsed === undefined) return { ok: false, error: `Giá trị của trường "${label}" phải là số.` };
      value = parsed;
    }
    fields.push({ ...(row.id ? { id: row.id } : {}), label, type: row.type, value });
  }
  return { ok: true, fields };
}

/** Lỗi nhập phần Thông tin chung. */
export function generalInfoError(input: { name: string; code: string; requireCode: boolean }): string | undefined {
  if (!input.name.trim()) return 'Vui lòng nhập tên báo giá.';
  if (input.requireCode && !input.code.trim()) return 'Vui lòng nhập mã báo giá hoặc bấm "Sinh lại".';
  return undefined;
}

/** Liên kết trùng đã có: tránh gửi lên server rồi mới báo lỗi. */
export function hasLink(
  links: readonly { targetType: QuoteLinkTargetType; targetId: string }[],
  targetType: QuoteLinkTargetType,
  targetId: string,
): boolean {
  return links.some((link) => link.targetType === targetType && link.targetId === targetId);
}

// Khối "Cập nhật thông tin báo giá" trên màn báo giá (nhập trực tiếp, lưu chung bằng nút Lưu)

/** Phần thông tin thêm của phiên bản: ngày tính giá, vận chuyển, chiết khấu và thuế tổng đơn, phí, ghi chú, trường tuỳ biến. */
export interface QuoteDetailsState {
  readonly priceDate: string;
  readonly shipping: string;
  readonly shippingVat: string;
  readonly shippingCost: string;
  readonly discount: OrderAmountText;
  readonly tax: OrderAmountText;
  readonly fees: readonly FeeRow[];
  /** In ở mục "Ghi chú" của báo giá. */
  readonly note: string;
  readonly custom: CustomFieldTexts;
  /** Trường thêm nhanh (thứ tự dòng là thứ tự in). */
  readonly extra: readonly ExtraRow[];
  /** Chữ ký người lập (nhập ở mục "Chữ ký báo giá", lưu chung bằng nút Lưu). */
  readonly signature: SignatureState;
}

export function quoteDetailsOf(version: QuoteVersion): QuoteDetailsState {
  const form = version.form;
  return {
    priceDate: version.priceDate ?? '',
    shipping: version.shipping.amount ? String(version.shipping.amount) : '',
    shippingVat: String(version.shipping.vatRate),
    shippingCost: version.shipping.amount || version.shipping.cost ? String(version.shipping.cost) : '',
    discount: orderAmountText(form.orderDiscount),
    tax: orderAmountText(form.orderTax),
    fees: feeRowsOf(form.fees),
    note: version.note ?? '',
    custom: customFieldTexts(form.customFields),
    extra: extraRowsOf(form.extraFields),
    signature: signatureStateOf(form.signature),
  };
}

/** Giống nhau sau khi bỏ khoảng trắng hai đầu; bỏ qua khoá dòng phí, dòng phí trống, trường tuỳ biến trống. */
export function sameQuoteDetails(left: QuoteDetailsState, right: QuoteDetailsState): boolean {
  const normal = (state: QuoteDetailsState) =>
    JSON.stringify({
      priceDate: state.priceDate,
      shipping: state.shipping.trim(),
      shippingVat: state.shippingVat.trim(),
      shippingCost: state.shippingCost.trim(),
      discount: [state.discount.percent.trim(), state.discount.amount.trim()],
      tax: [state.tax.percent.trim(), state.tax.amount.trim()],
      fees: state.fees.filter((row) => row.feeType.trim() || row.amount.trim()).map((row) => [row.feeType.trim(), row.amount.trim()]),
      note: state.note.trim(),
      custom: Object.entries(state.custom)
        .filter(([, value]) => value.trim())
        .map(([id, value]) => [id, value.trim()])
        .sort(([a], [b]) => a.localeCompare(b)),
      extra: state.extra.filter((row) => !isBlankExtra(row)).map((row) => [row.id, row.label.trim(), row.type, row.value.trim()]),
    });
  return normal(left) === normal(right) && sameSignature(left.signature, right.signature);
}

/**
 * Phần yêu cầu sửa phiên bản cho khối thông tin thêm; chiết khấu, thuế tổng đơn chỉ gửi khi mẫu tính theo tổng đơn.
 * Lỗi nhập trả câu tiếng Việt. Không kiểm trường bắt buộc (bên gọi kiểm để chỉ ra ô thiếu).
 */
export function buildQuoteDetailsPatch(
  state: QuoteDetailsState,
  fields: readonly CustomFieldDefinition[],
  modes: { readonly discount: QuoteAdjustmentMode; readonly tax: QuoteAdjustmentMode },
):
  | {
      ok: true;
      patch: Pick<UpdateQuoteVersionRequest, 'priceDate' | 'shipping' | 'orderDiscount' | 'orderTax' | 'fees' | 'note' | 'customFields' | 'extraFields' | 'signature'>;
    }
  | { ok: false; error: string } {
  const fees = buildFees(state.fees);
  if (!fees.ok) return fees;
  const discount = modes.discount === 'ORDER' ? buildOrderAmount(state.discount, 'chiết khấu') : undefined;
  if (discount && !discount.ok) return discount;
  const tax = modes.tax === 'ORDER' ? buildOrderAmount(state.tax, 'thuế') : undefined;
  if (tax && !tax.ok) return tax;
  const custom = buildCustomFields(fields, state.custom);
  if (!custom.ok) return custom;
  const extra = buildExtraFields(state.extra, fields);
  if (!extra.ok) return extra;
  const signature = buildSignature(state.signature);
  if (!signature.ok) return signature;
  const amount = state.shipping.trim() ? (parseDecimal(state.shipping) ?? Number.NaN) : 0;
  const cost = state.shippingCost.trim() ? (parseDecimal(state.shippingCost) ?? Number.NaN) : null;
  if (Number.isNaN(amount) || amount < 0) return { ok: false, error: 'Phí vận chuyển thu khách phải là số không âm.' };
  if (cost !== null && (Number.isNaN(cost) || cost < 0)) return { ok: false, error: 'Chi phí vận chuyển bên bán chịu phải là số không âm.' };
  return {
    ok: true,
    patch: {
      priceDate: state.priceDate || null,
      shipping: amount || cost ? { amount, vatRate: parseDecimal(state.shippingVat) ?? null, cost } : null,
      orderDiscount: discount?.ok ? discount.value : undefined,
      orderTax: tax?.ok ? tax.value : undefined,
      fees: fees.fees,
      note: state.note.trim() || null,
      customFields: custom.values,
      extraFields: extra.fields,
      signature: signature.signature,
    },
  };
}
