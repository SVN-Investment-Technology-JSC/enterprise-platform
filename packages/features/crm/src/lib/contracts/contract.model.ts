import type { ContractDetail, PaymentTerm } from '@enterprise-platform/contracts-crm';
import { formatDay, paymentTermTotals } from '../fulfillment.model';
import { formatPercent } from '../pricing/pricing.model';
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
