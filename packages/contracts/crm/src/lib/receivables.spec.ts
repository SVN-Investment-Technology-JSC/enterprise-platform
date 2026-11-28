import { parseReceivableRoute, receiptDeepLink, receiptRouteSub } from './receivables.js';

describe('đường dẫn mở lần thu', () => {
  const customer = '30000000-0000-4000-8000-000000000003';
  const receipt = '20000000-0000-4000-8000-000000000002';

  it('mở sổ công nợ của khách kèm hộp lần thu, đọc lại được từ đoạn hash', () => {
    expect(receiptDeepLink(customer, receipt)).toBe(`/modules/crm#receivables/${customer}?receipt=${receipt}`);
    expect(parseReceivableRoute(receiptRouteSub(customer, receipt))).toEqual({ customerId: customer, receiptId: receipt });
  });

  it('đường dẫn cũ chỉ có khách vẫn mở sổ như trước; rỗng thì về danh sách', () => {
    expect(parseReceivableRoute(customer)).toEqual({ customerId: customer });
    expect(parseReceivableRoute(`${customer}?receipt=`)).toEqual({ customerId: customer });
    expect(parseReceivableRoute(undefined)).toBeUndefined();
    expect(parseReceivableRoute('?receipt=x')).toBeUndefined();
  });
});
