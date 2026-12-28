import { looksLikeCustomerPhone } from './connect-contracts.js';

describe('looksLikeCustomerPhone (ô "Tên đăng nhập" chung: số điện thoại thì đi đường của khách)', () => {
  it.each(['0901234567', '090 123 4567', '090.123.4567', '090-123-4567', '+84901234567', '+84 90 123 45 67', '(028) 3823 4567', ' 0901234567 ', '849012345'])('nhận "%s" là số điện thoại', (value) => {
    expect(looksLikeCustomerPhone(value)).toBe(true);
  });

  it.each([
    ['', 'rỗng'],
    ['   ', 'chỉ khoảng trắng'],
    ['admin@savina.com', 'email'],
    ['0901234567@savina.com', 'email bắt đầu bằng số'],
    ['nguyenvana', 'tên đăng nhập chữ'],
    ['nv0901234567', 'có chữ cái'],
    ['12345678', 'ít hơn 9 chữ số'],
    ['1234567890123456', 'nhiều hơn 15 chữ số'],
    ['+84_901_234_567', 'ký tự lạ'],
    ['090123456#', 'ký tự lạ ở cuối'],
  ])('không nhận "%s" (%s)', (value) => {
    expect(looksLikeCustomerPhone(value)).toBe(false);
  });
});
