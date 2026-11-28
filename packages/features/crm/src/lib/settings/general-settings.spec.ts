import { customerCodeErrors, customerCodeSample } from './general-settings';

jest.mock('../crm-api', () => ({}));

describe('Mã khách hàng', () => {
  it('xem trước mã kế tiếp theo tiền tố và số chữ số', () => {
    expect(customerCodeSample(' kh ', '5')).toBe('KH00001');
    expect(customerCodeSample('KH', '')).toBe('KH1');
  });

  it('số chữ số 3 đến 12; số phút nhắc bắt buộc', () => {
    expect(customerCodeErrors({ length: '6', reminder: '30' })).toEqual({});
    expect(customerCodeErrors({ length: '2', reminder: '' })).toEqual({ length: 'Số chữ số từ 3 đến 12.', reminder: 'Vui lòng nhập số phút nhắc trước.' });
    expect(customerCodeErrors({ length: '13', reminder: '0' })).toEqual({ length: 'Số chữ số từ 3 đến 12.' });
  });
});
