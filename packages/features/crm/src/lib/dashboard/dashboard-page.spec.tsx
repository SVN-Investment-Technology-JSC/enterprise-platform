/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type SalesDashboard } from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { CrmDashboard } from './dashboard-page';

const mockLoad = jest.fn();
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  loadDashboard: (...args: unknown[]) => mockLoad(...args),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: () => null,
  Popconfirm: () => null,
  toast: { success: jest.fn(), error: jest.fn() },
  useTenantThemeVars: () => ({}),
  tenantAntdToken: (base: unknown) => base,
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: ({ value, 'aria-label': label }: { value?: string; 'aria-label'?: string }) => <input aria-label={label} value={value ?? ''} readOnly />,
}));

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  } as never;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
  })) as never;
});

const EMPTY = { total: 0, items: [] };

function dashboard(): SalesDashboard {
  return {
    period: 'month',
    range: { from: '2026-11-01', to: '2026-11-28' },
    previous: { from: '2026-10-01', to: '2026-10-28' },
    asOf: '2026-11-28',
    scope: 'team',
    kpis: {
      revenue: { value: 1_250_000_000, previous: 1_000_000_000, changePercent: 25 },
      profit: { value: 250_000_000, previous: 300_000_000, changePercent: -16.7 },
      marginPercent: { value: 20, previous: 30, changePoints: -10 },
      newOrders: { value: 4, previous: 2, changePercent: 100 },
      winRate: { value: 50, previous: 50, changePoints: 0, won: 1, lost: 1 },
      pipeline: { count: 3, value: 14_000_000, weightedValue: 5_400_000 },
      receivables: { balance: 8_000_000, overdue: 0, overdueCustomers: 0 },
      pendingQuotes: { count: 2, value: 30_000_000 },
    },
    trend: {
      granularity: 'week',
      buckets: [
        { start: '2026-11-01', end: '2026-11-07', revenue: 500_000_000, orders: 1 },
        { start: '2026-11-08', end: '2026-11-14', revenue: 750_000_000, orders: 3 },
      ],
    },
    pipeline: [{ stage: 'QUALIFY', name: 'Đánh giá', semantic: 'OPEN', count: 3, value: 14_000_000, weightedValue: 5_400_000 }],
    topCustomers: [
      { customerId: 'c1', code: 'KH001', name: 'Công ty An Phát', revenue: 400_000_000, profit: 80_000_000, orderCount: 1 },
      { customerId: 'c2', code: 'KH002', name: 'Công ty Bình Minh', revenue: 850_000_000, profit: -5_000_000, orderCount: 3 },
    ],
    topProducts: [],
    attention: {
      lateDeliveries: EMPTY,
      pendingQuotes: {
        total: 7,
        items: [{ id: 'q1', title: 'BG2600001', subtitle: 'Công ty An Phát', date: '2026-11-20', days: 8, amount: 30_000_000, note: 'Chờ 8 ngày', deepLink: '#quotes/q1' }],
      },
      expiringContracts: EMPTY,
      activities: EMPTY,
      overdueReceivables: EMPTY,
    },
    contractExpiringDays: 30,
  };
}

async function renderDashboard() {
  const navigate = jest.fn();
  render(<CrmDashboard capabilities={{ ...CRM_NO_CAPABILITIES, canReadReport: true }} navigate={navigate} />);
  await screen.findByLabelText('Chỉ số chính');
  return navigate;
}

beforeEach(() => {
  mockLoad.mockReset();
});

describe('CrmDashboard', () => {
  it('thẻ chỉ số hiện số rút gọn, bấm thẻ mở trang liên quan', async () => {
    mockLoad.mockResolvedValue(dashboard());
    const navigate = await renderDashboard();
    expect(mockLoad).toHaveBeenCalledWith({ period: 'month' });
    const value = screen.getByText('1,3 tỷ');
    expect(value.getAttribute('title')).toBe('1.250.000.000 ₫');
    const revenue = value.closest('button') as HTMLButtonElement;
    expect(revenue.textContent).toContain('▲ +25% so với kỳ trước');
    fireEvent.click(revenue);
    expect(navigate).toHaveBeenLastCalledWith('reports');
    fireEvent.click(screen.getByText('Báo giá chờ duyệt', { selector: 'span' }).closest('button') as HTMLButtonElement);
    expect(navigate).toHaveBeenLastCalledWith('quotes');
  });

  it('bảng khách hàng sắp xếp được, bấm dòng mở hồ sơ; tiền có dấu chấm ngăn nghìn', async () => {
    mockLoad.mockResolvedValue(dashboard());
    const navigate = await renderDashboard();
    const table = screen.getByLabelText('Khách hàng doanh thu cao nhất', { selector: 'div' });
    const names = () => Array.from(table.querySelectorAll('tbody tr.ant-table-row')).map((row) => row.textContent ?? '');
    expect(names()[0]).toContain('Công ty An Phát');
    expect(table.textContent).toContain('850.000.000');
    fireEvent.click(within(table).getAllByText('Doanh thu')[0]);
    expect(names()[0]).toContain('Công ty An Phát');
    fireEvent.click(within(table).getAllByText('Doanh thu')[0]);
    expect(names()[0]).toContain('Công ty Bình Minh');
    fireEvent.click(within(table).getByText('Công ty Bình Minh'));
    expect(navigate).toHaveBeenLastCalledWith('customers', 'c2');
  });

  it('biểu đồ: rê lên cột hiện số đầy đủ; mục cần chú ý mở chi tiết, còn nữa thì có Xem tất cả', async () => {
    mockLoad.mockResolvedValue(dashboard());
    const navigate = await renderDashboard();
    const column = within(screen.getByRole('group', { name: 'Biểu đồ doanh thu' })).getAllByRole('button')[1];
    fireEvent.mouseEnter(column);
    expect(screen.getByText('750.000.000 ₫')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: /BG2600001/ }));
    expect(navigate).toHaveBeenLastCalledWith('quotes', 'q1');
    fireEvent.click(screen.getByRole('button', { name: /Xem tất cả 7 mục/ }));
    expect(navigate).toHaveBeenLastCalledWith('quotes');
  });

  it('đổi kỳ gọi lại API; lỗi lần đầu hiện khối lỗi có nút Thử lại', async () => {
    mockLoad.mockRejectedValueOnce({ message: 'Máy chủ bận.' }).mockResolvedValue(dashboard());
    render(<CrmDashboard capabilities={CRM_NO_CAPABILITIES} navigate={jest.fn()} />);
    expect(await screen.findByText('Máy chủ bận.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    });
    expect(await screen.findByLabelText('Chỉ số chính')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Năm nay' }));
    });
    expect(mockLoad).toHaveBeenLastCalledWith({ period: 'year' });
  });
});
