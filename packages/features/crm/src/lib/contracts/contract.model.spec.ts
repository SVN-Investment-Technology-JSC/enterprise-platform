import type { ContractDetail, PaymentTerm } from '@enterprise-platform/contracts-crm';
import {
  PAYMENT_BY_ISSUE_TEXT,
  canOfferProjectFromContract,
  linkedProjectCount,
  contractLineTotals,
  contractValidityText,
  contractValueSummary,
  grossUnitPrice,
  parseDiscountPercent,
  paymentTermsText,
  priceAfterDiscount,
  sourceQuoteLabel,
} from './contract.model';

const term = (extra: Partial<PaymentTerm>): PaymentTerm => ({
  id: 't',
  seq: 1,
  name: 'Ký',
  percent: 30,
  amount: 3_000_000,
  condition: 'SIGN',
  dueDate: null,
  dueDays: null,
  status: 'PENDING',
  note: null,
  ...extra,
});

const orders = [
  { id: 'o1', code: 'DH1', status: 'CONFIRMED', totalAmount: 4_000_000, orderDate: '2026-11-01' },
  { id: 'o2', code: 'DH2', status: 'CANCELLED', totalAmount: 9_000_000, orderDate: '2026-11-02' },
] satisfies ContractDetail['orders'];

describe('contract.model', () => {
  it('tóm tắt giá trị: bỏ đơn đã huỷ, còn lại = giá trị - đơn; đợt thanh toán đủ 100% thì cân', () => {
    expect(contractValueSummary({ value: 10_000_000, orders, paymentTerms: [] })).toEqual({
      value: 10_000_000,
      orderCount: 1,
      ordersTotal: 4_000_000,
      remaining: 6_000_000,
      termCount: 0,
      termsTotal: 0,
      termsBalanced: false,
    });
    const balanced = contractValueSummary({
      value: 10_000_000,
      orders: [],
      paymentTerms: [term({}), term({ id: 't2', name: 'Giao', percent: null, amount: 7_000_000 })],
    });
    expect(balanced).toMatchObject({ termCount: 2, termsTotal: 10_000_000, termsBalanced: true });
    expect(contractValueSummary({ value: 1_000_000, orders, paymentTerms: [term({ percent: 50 })] })).toMatchObject({
      remaining: -3_000_000,
      termsBalanced: false,
    });
  });

  it('điều khoản thanh toán thành câu; không có đợt thì theo từng đơn xuất kho', () => {
    expect(paymentTermsText([])).toBe(PAYMENT_BY_ISSUE_TEXT);
    expect(paymentTermsText([term({}), term({ name: 'Giao', percent: null, amount: 7_000_000 })])).toBe('Ký 30% · Giao 7.000.000 ₫');
  });

  it('hiệu lực và tên báo giá gốc', () => {
    expect(contractValidityText({ validFrom: '2026-11-01', validTo: null })).toBe('01/11/2026 – không thời hạn');
    expect(contractValidityText({ validFrom: '2026-11-01', validTo: '2026-12-31' })).toBe('01/11/2026 – 31/12/2026');
    expect(sourceQuoteLabel({ quoteName: ' Cáp đồng ', quoteCode: 'BG1' })).toBe('Cáp đồng');
    expect(sourceQuoteLabel({ quoteName: null, quoteCode: 'BG1' })).toBe('BG1');
  });
});

describe('giá và chiết khấu của dòng', () => {
  it('đổi xuôi, ngược giữa giá trước chiết khấu và giá khung', () => {
    expect(priceAfterDiscount(100_000, 10)).toBe(90_000);
    expect(grossUnitPrice(90_000, 10)).toBe(100_000);
    expect(grossUnitPrice(90_000, 0)).toBe(90_000);
    expect(priceAfterDiscount(100_001, 12.5)).toBe(87_500.88);
  });

  it('ô chiết khấu: trống là 0, ngoài khoảng thì undefined', () => {
    expect(['', '0', '12.5', '100', '-1'].map(parseDiscountPercent)).toEqual([0, 0, 12.5, undefined, undefined]);
  });

  it('tổng dòng: bỏ dòng chưa có số lượng, thuế làm tròn từng dòng', () => {
    expect(
      contractLineTotals([
        { quantity: 1.5, unitPrice: 333.33, vatRate: 8 },
        { quantity: null, unitPrice: 1_000, vatRate: 10 },
      ]),
    ).toEqual({ goods: 500, vat: 40, total: 540, unpriced: 1 });
  });
});

describe('tạo dự án từ hợp đồng', () => {
  it('chỉ hợp đồng Hiệu lực, không chỉ xem, và Không gian làm việc cho phép', () => {
    expect(canOfferProjectFromContract({ status: 'ACTIVE' }, true)).toBe(true);
    expect(canOfferProjectFromContract({ status: 'ACTIVE' }, false)).toBe(false);
    expect(canOfferProjectFromContract({ status: 'ACTIVE', readOnly: true }, true)).toBe(false);
    for (const status of ['DRAFT', 'COMPLETED', 'LIQUIDATED', 'CANCELLED']) {
      expect(canOfferProjectFromContract({ status }, true)).toBe(false);
    }
  });

  it('đếm dự án khác nhau đang gắn (gắn vào công việc cùng dự án chỉ tính một)', () => {
    expect(linkedProjectCount([])).toBe(0);
    expect(linkedProjectCount([{ projectId: 'a' }, { projectId: 'a' }, { projectId: 'b' }])).toBe(2);
  });
});
