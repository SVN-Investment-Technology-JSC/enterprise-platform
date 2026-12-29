import {
  CONTRACT_TYPE_LABELS,
  contractLineVat,
  type ContractChangeField,
  type ContractDetail,
  type ContractLine,
  type ContractType,
  type CrmFieldChange,
  type PaymentTerm,
} from '@enterprise-platform/contracts-crm';
import { formatDay, formatQuantity, paymentTermTotals } from '../fulfillment.model';
import { formatPercent, parseInputNumber } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';

/** Câu ghi cách thanh toán khi hợp đồng không có đợt: công nợ ghi theo từng lần xuất kho của đơn. */
export const PAYMENT_BY_ISSUE_TEXT = 'Theo từng đơn xuất kho';

/** Tóm tắt giá trị ở cột phải chi tiết hợp đồng. */
export interface ContractValueSummary {
  readonly value: number;
  /** Đơn bán chưa huỷ lập từ hợp đồng. */
  readonly orderCount: number;
  readonly ordersTotal: number;
  /** Giá trị hợp đồng trừ tổng đơn bán; âm là đơn đã vượt giá trị hợp đồng. */
  readonly remaining: number;
  readonly termCount: number;
  /** Tổng các đợt thanh toán đã lưu. */
  readonly termsTotal: number;
  /** Có đợt và tổng các đợt bằng giá trị hợp đồng. */
  readonly termsBalanced: boolean;
}

export function contractValueSummary(detail: Pick<ContractDetail, 'value' | 'orders' | 'paymentTerms'>): ContractValueSummary {
  const orders = detail.orders.filter((order) => order.status !== 'CANCELLED');
  const ordersTotal = orders.reduce((sum, order) => sum + order.totalAmount, 0);
  const totals = paymentTermTotals(
    detail.paymentTerms.map((term) => ({ percent: term.percent, amount: term.percent === null ? term.amount : null })),
    detail.value,
  );
  return {
    value: detail.value,
    orderCount: orders.length,
    ordersTotal,
    remaining: detail.value - ordersTotal,
    termCount: detail.paymentTerms.length,
    termsTotal: totals.amount,
    termsBalanced: detail.paymentTerms.length > 0 && totals.balanced,
  };
}

/** "Ký 30% · Giao hàng 50% · Nghiệm thu 20%"; đợt nhập số tiền ghi số tiền; không có đợt thì theo từng đơn xuất kho. */
export function paymentTermsText(terms: readonly Pick<PaymentTerm, 'name' | 'percent' | 'amount'>[]): string {
  if (!terms.length) return PAYMENT_BY_ISSUE_TEXT;
  return terms.map((term) => `${term.name} ${term.percent !== null ? formatPercent(term.percent) : formatMoney(term.amount)}`).join(' · ');
}

/** "01/11/2026 – 31/12/2026" hoặc "01/11/2026 – không thời hạn". */
export function contractValidityText(contract: Pick<ContractDetail, 'validFrom' | 'validTo'>): string {
  return `${formatDay(contract.validFrom)} – ${contract.validTo ? formatDay(contract.validTo) : 'không thời hạn'}`;
}

/** Tên báo giá gốc để hiện cho người dùng: tên báo giá, không có thì mã. */
export function sourceQuoteLabel(contract: Pick<ContractDetail, 'quoteName' | 'quoteCode'>): string {
  return contract.quoteName?.trim() || contract.quoteCode || '';
}

// --- Dòng mặt hàng ------------------------------------------------------------

/** Thành tiền trước VAT, làm tròn đến đồng như máy chủ (số lượng 3, giá 2 chữ số thập phân nên nhân bằng số nguyên). */
export function contractLineAmountOf(quantity: number | null, unitPrice: number): number | null {
  return quantity === null ? null : Math.round((Math.round(quantity * 1000) * Math.round(unitPrice * 100)) / 100_000);
}

/** Tiền thuế của dòng; dòng chưa có số lượng thì chưa có. */
export function contractLineVatOf(line: Pick<ContractLine, 'lineAmount' | 'vatRate'>): number | null {
  return line.lineAmount === null ? null : contractLineVat(line.lineAmount, line.vatRate);
}

export interface ContractLineTotals {
  readonly goods: number;
  readonly vat: number;
  readonly total: number;
  /** Số dòng chưa có số lượng nên không nằm trong tổng. */
  readonly unpriced: number;
}

export function contractLineTotals(lines: readonly Pick<ContractLine, 'quantity' | 'unitPrice' | 'vatRate'>[]): ContractLineTotals {
  let goods = 0;
  let vat = 0;
  let unpriced = 0;
  for (const line of lines) {
    const amount = contractLineAmountOf(line.quantity, line.unitPrice);
    if (amount === null) {
      unpriced += 1;
      continue;
    }
    goods += amount;
    vat += contractLineVat(amount, line.vatRate);
  }
  return { goods, vat, total: goods + vat, unpriced };
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** Giá khung (sau chiết khấu) từ giá trước chiết khấu và %. */
export const priceAfterDiscount = (price: number, discountPercent: number) => round2((price * (100 - discountPercent)) / 100);

/** Giá trước chiết khấu tính ngược từ giá khung đã lưu, để điền sẵn khi sửa. */
export const grossUnitPrice = (unitPrice: number, discountPercent: number) =>
  discountPercent > 0 && discountPercent < 100 ? round2((unitPrice * 100) / (100 - discountPercent)) : unitPrice;

/** Ô chiết khấu: trống là 0; ngoài khoảng 0 đến dưới 100 thì `undefined`. */
export function parseDiscountPercent(value: string): number | undefined {
  if (!value.trim()) return 0;
  const number = parseInputNumber(value);
  return number !== undefined && number >= 0 && number < 100 ? number : undefined;
}

// --- Lịch sử sửa ---------------------------------------------------------------

const CHANGE_LABELS: Readonly<Record<ContractChangeField, string>> = {
  type: 'Loại hợp đồng',
  customer: 'Khách hàng',
  title: 'Tên hợp đồng',
  signedDate: 'Ngày ký',
  validFrom: 'Hiệu lực từ',
  validTo: 'Hiệu lực đến',
  value: 'Giá trị hợp đồng',
  warrantyMonths: 'Số tháng bảo hành',
  warehouseCode: 'Kho',
  owner: 'Người phụ trách',
  note: 'Ghi chú',
  paymentTerms: 'Đợt thanh toán',
  lineAdded: 'Thêm dòng',
  lineRemoved: 'Bỏ dòng',
  lineQuantity: 'Số lượng',
  lineUnitPrice: 'Giá khung',
  lineVatRate: 'VAT',
  lineDiscountPercent: 'Chiết khấu',
  lineNote: 'Ghi chú dòng',
};

/** "Giá khung · Cáp đồng (Cái): 1.000.000 đ → 900.000 đ". */
export function contractChangeText(change: CrmFieldChange, nameOf: (userId: string) => string): string {
  const { field, subject } = change;
  const show = (value: string | number | null): string => {
    if (value === null || value === '') return 'trống';
    if (field === 'value' || field === 'lineUnitPrice') return formatMoney(Number(value));
    if (field === 'lineVatRate' || field === 'lineDiscountPercent') return formatPercent(Number(value));
    if (field === 'lineQuantity' || field === 'lineAdded' || field === 'lineRemoved') return formatQuantity(Number(value));
    if (field === 'signedDate' || field === 'validFrom' || field === 'validTo') return formatDay(String(value));
    if (field === 'type') return CONTRACT_TYPE_LABELS[value as ContractType] ?? String(value);
    if (field === 'owner') return nameOf(String(value));
    return String(value);
  };
  const label = CHANGE_LABELS[field] ?? field;
  if (field === 'lineAdded' || field === 'lineRemoved') {
    const quantity = field === 'lineAdded' ? change.to : change.from;
    return `${label}: ${subject ?? ''}${quantity === null ? '' : `, số lượng ${show(quantity)}`}`;
  }
  return `${label}${subject ? ` · ${subject}` : ''}: ${show(change.from)} → ${show(change.to)}`;
}

/** Nút "Tạo dự án" ở chi tiết hợp đồng: chỉ hợp đồng đang Hiệu lực, người xem không chỉ-xem, và Không gian làm việc cho phép. */
export function canOfferProjectFromContract(contract: { readonly status: string; readonly readOnly?: boolean }, workspaceCapable: boolean): boolean {
  return workspaceCapable && contract.status === 'ACTIVE' && contract.readOnly !== true;
}

/** Số dự án (không tính công việc lẻ) đang gắn hợp đồng, để nhắc trước khi tạo thêm dự án. */
export function linkedProjectCount(items: ReadonlyArray<{ readonly projectId: string }>): number {
  return new Set(items.map((item) => item.projectId)).size;
}
