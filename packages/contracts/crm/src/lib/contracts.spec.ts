import { defaultContractTitle } from './contracts.js';

describe('defaultContractTitle', () => {
  it('theo tên báo giá, bỏ chữ "Báo giá" ở đầu', () => {
    expect(defaultContractTitle({ quoteName: 'Cung cấp cáp đồng dự án A', customerName: 'Khách A', quoteCode: 'BG1' })).toBe(
      'Hợp đồng Cung cấp cáp đồng dự án A',
    );
    expect(defaultContractTitle({ quoteName: 'Báo giá - Cáp đồng', customerName: 'Khách A' })).toBe('Hợp đồng Cáp đồng');
    expect(defaultContractTitle({ quoteName: '  báo giá xi măng ', customerName: 'Khách A' })).toBe('Hợp đồng xi măng');
  });

  it('không có tên báo giá thì theo tên khách, rồi theo mã báo giá', () => {
    expect(defaultContractTitle({ quoteName: null, customerName: 'Công ty B', quoteCode: 'BG2' })).toBe('Hợp đồng Công ty B');
    expect(defaultContractTitle({ quoteName: 'Báo giá', customerName: ' ', quoteCode: 'BG2' })).toBe('Hợp đồng theo báo giá BG2');
    expect(defaultContractTitle({})).toBe('Hợp đồng');
  });
});
