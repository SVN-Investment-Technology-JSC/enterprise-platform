import { CUSTOMER_OPEN_ORDER_EVENT, customerOrderIdFromPath, openCustomerOrder } from './customer-portal-context';

describe('Đường dẫn thẻ đơn hàng của cổng khách (W4 trong vỏ W1)', () => {
  const ID = '0b6c2d4e-1111-4222-8333-444455556666';

  it('nhận `/<mã-dn>/don-hang/<id>` của đúng doanh nghiệp đang mở (không phân biệt hoa thường), bỏ đuôi ?/#', () => {
    expect(customerOrderIdFromPath(`/poso/don-hang/${ID}`, 'poso')).toBe(ID);
    expect(customerOrderIdFromPath(`/POSO/don-hang/${ID}?tab=tien-do`, 'poso')).toBe(ID);
    expect(customerOrderIdFromPath(`/poso/don-hang/${ID}/`, 'poso')).toBe(ID);
  });

  it('doanh nghiệp khác, chưa mở doanh nghiệp hoặc đường dẫn khác thì null (chuyển trang như cũ)', () => {
    expect(customerOrderIdFromPath(`/savina/don-hang/${ID}`, 'poso')).toBeNull();
    expect(customerOrderIdFromPath(`/poso/don-hang/${ID}`, null)).toBeNull();
    expect(customerOrderIdFromPath(`/poso/chat/${ID}`, 'poso')).toBeNull();
    expect(customerOrderIdFromPath('https://evil.example/poso/don-hang/x', 'poso')).toBeNull();
  });

  it('openCustomerOrder phát sự kiện window cho vỏ cổng', () => {
    const seen: unknown[] = [];
    const on = (event: Event) => seen.push((event as CustomEvent).detail);
    window.addEventListener(CUSTOMER_OPEN_ORDER_EVENT, on);
    openCustomerOrder(ID);
    window.removeEventListener(CUSTOMER_OPEN_ORDER_EVENT, on);
    expect(seen).toEqual([{ orderId: ID }]);
  });
});
