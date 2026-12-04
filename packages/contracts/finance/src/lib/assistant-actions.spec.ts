import { assistantActionProblems, toCatalogItem } from '@enterprise-platform/contracts-assistant';
import { FINANCE_ASSISTANT_ACTIONS } from './assistant-actions.js';
import { FINANCE_KIND_PERMISSIONS, financeMissingFields } from './contracts-finance.js';

const { createPayment, createReceipt } = FINANCE_ASSISTANT_ACTIONS;

describe('FINANCE_ASSISTANT_ACTIONS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantActionProblems(FINANCE_ASSISTANT_ACTIONS)).toEqual([]);
    expect(createPayment.permission).toBe(FINANCE_KIND_PERMISSIONS.PAYMENT.create);
    expect(createReceipt.permission).toBe(FINANCE_KIND_PERMISSIONS.RECEIPT.create);
  });

  it('ô bắt buộc khớp điều kiện gửi duyệt; Trợ lý không điền số tài khoản, ngân hàng', () => {
    const required = Object.entries(toCatalogItem(createPayment).draft).flatMap(([name, field]) => (field.required ? [name] : []));
    expect(required).toEqual(['content', 'reasonId', 'accountId', 'lines']);
    expect(financeMissingFields({ kind: 'PAYMENT', voucherDate: '2026-12-04', postingDate: '2026-12-04', totalAmount: 0 })).toEqual([
      'content', 'reason', 'account', 'amount',
    ]);
    expect(Object.keys(createPayment.draft).filter((field) => /AccountNo|Bank/.test(field))).toEqual([]);
  });
});
