import type { ContractDetail, PaymentTerm } from '@enterprise-platform/contracts-crm';
import { PAYMENT_BY_ISSUE_TEXT, contractValidityText, contractValueSummary, paymentTermsText, sourceQuoteLabel } from './contract.model';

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
