/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hrmFetch } from '../hrm-api';
import PayslipsScreen from './payslips-screen';

jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn() };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;

const period = { periodCode: 'KL-2026-11', fromDate: '2026-11-01', toDate: '2026-11-30', paymentDate: '2026-12-05' };
const total = { full_name: 'Nguyễn Văn An', employee_code: 'NV001', gross_salary: '13000000', net_salary: '11740000' };

const regular = {
  id: 'p-reg',
  tenantId: 't',
  payrollRunId: 'r1',
  employeeId: 'e1',
  payslipNo: 'PS-0001',
  status: 'PUBLISHED',
  issuedAt: '2026-12-01T00:00:00Z',
  createdAt: '2026-12-01T00:00:00Z',
  kind: 'REGULAR',
  adjustsPayslipId: null,
  snapshotJson: {
    period,
    total,
    items: [
      { description: 'Lương theo công', amount: '12000000' },
      { description: 'Thực lĩnh', amount: '11740000' },
    ],
  },
  lines: [
    { name: 'Lương theo công', type: 'EARNING', amount: 12_000_000, explanation: '12.000.000 đ × 22 / 22 công' },
    { name: 'Thưởng KPI', type: 'EARNING', amount: 1_000_000, explanation: '1.000.000 đ × 100% KPI' },
    { name: 'BHXH, BHYT, BHTN', type: 'STATUTORY_DEDUCTION', amount: 1_260_000, explanation: '10,5% lương đóng bảo hiểm' },
  ],
};

const adjustment = {
  ...regular,
  id: 'p-adj',
  payrollRunId: 'r2',
  payslipNo: 'PS-0002',
  status: 'VIEWED',
  issuedAt: '2026-12-08T00:00:00Z',
  kind: 'ADJUSTMENT',
  adjustsPayslipId: 'p-reg',
  snapshotJson: {
    kind: 'ADJUSTMENT',
    period,
    total: { ...total, gross_salary: 500000, net_salary: 447500, full_net_salary: 12187500 },
    items: [{ description: 'Thưởng KPI', amount: 500000 }],
  },
  lines: [
    { name: 'Thưởng KPI', type: 'EARNING', amount: 500_000, explanation: 'Tăng so với phiếu trước', change: 'INCREASE', delta: 500_000 },
    {
      name: 'BHXH, BHYT, BHTN',
      type: 'STATUTORY_DEDUCTION',
      amount: 52_500,
      explanation: 'Tăng so với phiếu trước',
      change: 'INCREASE',
      delta: 52_500,
    },
  ],
};

const older = {
  ...regular,
  id: 'p-old',
  payslipNo: 'PS-OLD',
  status: 'VIEWED',
  issuedAt: '2026-10-05T00:00:00Z',
  kind: undefined,
  adjustsPayslipId: undefined,
  lines: undefined,
  snapshotJson: {
    period: { ...period, periodCode: 'KL-2026-09' },
    total: { ...total, net_salary: '9000000' },
    items: [{ description: 'Lương cơ bản cũ', amount: '9000000' }],
  },
};

let payslips: unknown[] = [];

beforeEach(() => {
  window.history.replaceState(null, '', '/profile?view=payslips');
  payslips = [adjustment, regular, older];
  fetchMock.mockReset();
  fetchMock.mockImplementation((async (path: string) => {
    if (path === '/my-payslips') return { data: payslips };
    if (path.endsWith('/viewed')) return { data: { id: path.split('/')[2], status: 'VIEWED' } };
    throw new Error(`Unexpected request ${path}`);
  }) as never);
});

const listButtons = () =>
  screen.getAllByRole('button').filter((b) => /PS-(\d{4}|OLD)/.test(b.textContent ?? '')).map((b) => b.textContent?.match(/PS-(\d{4}|OLD)/)?.[0]);

describe('Phiếu lương của tôi', () => {
  it('phiếu có dòng: nhóm Thu nhập, Khấu trừ, Thực lĩnh kèm diễn giải; báo đã xem khi mở phiếu mới', async () => {
    payslips = [regular, older];
    render(<PayslipsScreen />);
    const earnings = await screen.findByTestId('payslip-earnings');
    expect(within(earnings).getByText('Thu nhập')).toBeTruthy();
    expect(within(earnings).getByText('12.000.000 đ × 22 / 22 công')).toBeTruthy();
    expect(within(earnings).getByText('13.000.000 đ')).toBeTruthy();
    const deductions = screen.getByTestId('payslip-deductions');
    expect(within(deductions).getByText('BHXH, BHYT, BHTN')).toBeTruthy();
    expect(within(deductions).getByText(/−1\.260\.000 đ/)).toBeTruthy();
    expect(screen.getByTestId('payslip-net').textContent).toContain('11.740.000 đ');
    // Bảng khoản cũ không hiện khi đã có dòng chuẩn hoá.
    expect(screen.queryByText('Khoản mục lương & phụ cấp')).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/my-payslips/p-reg/viewed', { method: 'POST' }));
  });

  it('phiếu điều chỉnh đứng ngay sau phiếu gốc, có nhãn; dòng tăng giảm theo chênh lệch; về được phiếu gốc', async () => {
    render(<PayslipsScreen />);
    await screen.findByTestId('payslip-lines');
    expect(listButtons()).toEqual(['PS-0001', 'PS-0002', 'PS-OLD']);
    // Mặc định mở phiếu đầu danh sách máy chủ trả (phiếu điều chỉnh mới nhất).
    expect(screen.getAllByText('Phiếu điều chỉnh').length).toBeGreaterThan(0);
    const earnings = screen.getByTestId('payslip-earnings');
    expect(within(earnings).getByText('Tăng so với phiếu trước')).toBeTruthy();
    expect(within(earnings).getAllByText(/\+500\.000 đ/).length).toBeGreaterThan(0);
    expect(within(screen.getByTestId('payslip-deductions')).getAllByText(/\+52\.500 đ/).length).toBeGreaterThan(0);
    const net = screen.getByTestId('payslip-net');
    expect(net.textContent).toContain('+447.500 đ');
    expect(net.textContent).toContain('Thực lĩnh sau điều chỉnh: 12.187.500 đ');
    // Phiếu đã xem: không gọi lại.
    expect(fetchMock).not.toHaveBeenCalledWith('/my-payslips/p-adj/viewed', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Xem phiếu gốc' }));
    expect(await screen.findByText(/Kỳ này đã có 1 phiếu điều chỉnh/)).toBeTruthy();
    expect(screen.getByTestId('payslip-net').textContent).toContain('11.740.000 đ');
  });

  it('khoản phạt theo bậc: chi tiết từng lần thu gọn, bấm "Xem chi tiết" thì mở bảng ngày / phút / lần / số tiền', async () => {
    payslips = [
      {
        ...regular,
        lines: [
          ...regular.lines,
          {
            name: 'Phạt đi muộn',
            type: 'OTHER_DEDUCTION',
            amount: 30_000,
            explanation: '',
            penaltyEvents: [
              { date: '2026-11-03', minutes: 5, occurrence: 1, amount: 10_000 },
              { date: '2026-11-12', minutes: 8, occurrence: 2, amount: 20_000 },
            ],
          },
          { name: 'Quên chấm công', type: 'OTHER_DEDUCTION', amount: 20_000, explanation: '', penaltyEvents: [{ date: '2026-11-20', occurrence: 1, amount: 20_000 }] },
        ],
      },
    ];
    render(<PayslipsScreen />);
    const deductions = await screen.findByTestId('payslip-deductions');
    const [late, missing] = within(deductions).getAllByTestId('penalty-events') as HTMLDetailsElement[];
    expect(late.open).toBe(false);
    expect(within(late).getByText('Xem chi tiết')).toBeTruthy();
    expect(within(late).getByText('(2 lần)')).toBeTruthy();
    fireEvent.click(within(late).getByText('Xem chi tiết'));
    const table = within(late).getByRole('table', { name: 'Chi tiết Phạt đi muộn' });
    const rows = within(table).getAllByRole('row').map((r) => r.textContent);
    expect(rows[0]).toContain('Phút muộn');
    expect(rows.slice(1)).toEqual(['03/11/20265110.000 đ', '12/11/20268220.000 đ']);
    // Quên chấm công: không có cột phút.
    expect(within(missing).queryByText('Phút muộn')).toBeNull();
    expect(within(missing).getByText('20/11/2026')).toBeTruthy();
    // Khoản thường không có chi tiết.
    expect(within(screen.getByTestId('payslip-earnings')).queryByTestId('penalty-events')).toBeNull();
  });

  it('phiếu cũ không có dòng: giữ cách hiển thị cũ', async () => {
    payslips = [older];
    render(<PayslipsScreen />);
    expect(await screen.findByText('Khoản mục lương & phụ cấp')).toBeTruthy();
    expect(screen.getByText('Lương cơ bản cũ')).toBeTruthy();
    expect(screen.queryByTestId('payslip-lines')).toBeNull();
    expect(screen.getByTestId('payslip-net').textContent).toContain('9.000.000 đ');
  });

  it('báo đã xem lỗi thì bỏ qua, phiếu vẫn hiện; nút in vẫn gọi in', async () => {
    payslips = [regular];
    fetchMock.mockImplementation((async (path: string) => {
      if (path === '/my-payslips') return { data: payslips };
      throw new Error('Mất kết nối');
    }) as never);
    const print = jest.spyOn(window, 'print').mockImplementation(() => undefined);
    render(<PayslipsScreen />);
    expect(await screen.findByTestId('payslip-earnings')).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/my-payslips/p-reg/viewed', { method: 'POST' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /In \/ Lưu PDF/ }));
    expect(print).toHaveBeenCalled();
    print.mockRestore();
  });
});
