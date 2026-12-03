import { cleanup, render, screen } from '@testing-library/react';
import * as api from '../workspace-api';
import { CustomersView } from './customers-view';

jest.mock('../workspace-api', () => ({
  listCustomers: jest.fn(),
  getCustomer: jest.fn(),
  listAllProjects: jest.fn().mockResolvedValue([]),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
}));

const listCustomers = api.listCustomers as jest.Mock;

describe('CustomersView: danh sách khách hàng', () => {
  afterEach(cleanup);

  it('mã khách hàng và tên là hai ô riêng (mã một cột, tên thẳng hàng), không dính liền chữ', async () => {
    listCustomers.mockResolvedValue([
      { id: 'c1', code: 'KH000009', name: 'Công ty TNHH MTV Điện mặt trời Quảng Ngãi', contractCount: 1, projectCount: 1 },
      { id: 'c2', code: 'LH_1658', name: 'Nhà máy thủy điện Đăk Mi 4', contractCount: 0, projectCount: 0 },
    ]);
    render(<CustomersView customersReadOnly />);
    const name = await screen.findByText('Nhà máy thủy điện Đăk Mi 4');
    const code = screen.getByText('LH_1658');
    // Cùng là con trực tiếp của dòng (lưới hai cột), không lồng mã vào trong ô tên.
    expect(name.parentElement?.closest('button')).toBe(code.closest('button'));
    expect(name.contains(code)).toBe(false);
    expect(code.parentElement?.tagName).toBe('BUTTON');
    expect(screen.getByText('KH000009').parentElement?.tagName).toBe('BUTTON');
  });
});
