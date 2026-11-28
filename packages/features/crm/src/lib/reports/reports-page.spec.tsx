/**
 * @jest-environment jsdom
 */
import type { ReceivableReport, SalesAlertList, SalesReport } from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ReportsPage } from './reports-page';

const mockSales = jest.fn();
const mockConversion = jest.fn();
const mockAlerts = jest.fn();
const mockReceivables = jest.fn();
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  loadSalesReport: (...args: unknown[]) => mockSales(...args),
  loadConversionReport: (...args: unknown[]) => mockConversion(...args),
  loadSalesAlerts: (...args: unknown[]) => mockAlerts(...args),
  loadReceivableReport: (...args: unknown[]) => mockReceivables(...args),
}));
jest.mock('../crm-context', () => ({
  useCrm: () => ({
    people: [
      { userId: 'u1', displayName: 'Nguyễn Văn A' },
      { userId: 'u2', displayName: 'Trần Thị B' },
    ],
    groups: [],
    currentUserId: 'u1',
  }),
  groupOptions: () => [],
  labelOptions: (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label })),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: ({ name, value }: { name?: string; value?: string }) => <span data-testid={`select-${name ?? 'none'}`} data-value={value} />,
  Popconfirm: ({ children }: { children: unknown }) => children,
  toast: { success: jest.fn(), error: jest.fn() },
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

const figures = { quantity: 5, revenue: 3_000_000, vatAmount: 300_000, costAmount: 2_000_000, profit: 1_000_000, marginPercent: 33.33, orderCount: 2 };
const salesReport: SalesReport = {
  from: '2026-11-01',
  to: '2026-11-28',
  groupBy: 'owner',
  truncated: false,
  rows: [
    { key: 'u1', code: null, label: '', ...figures, revenue: 1_000_000, profit: -200_000 },
    { key: 'u2', code: null, label: '', ...figures, revenue: 2_000_000, profit: 1_200_000 },
  ],
  totals: figures,
};
const alerts: SalesAlertList = {
  contractExpiringDays: 30,
  items: [
    { kind: 'QUOTE_PENDING', id: 'q1', code: 'BG2600001', customerId: 'c1', customerName: 'Công ty An Phát', ownerUserId: 'u1', date: '2026-11-20', days: 8, summary: 'Báo giá trạm bơm chờ duyệt', deepLink: '#quotes/q1' },
    { kind: 'DELIVERY_LATE', id: 'o1', code: 'DB2600001', customerId: 'c1', customerName: 'Công ty An Phát', ownerUserId: 'u2', date: '2026-11-10', days: 3, summary: 'Đơn trạm bơm giao trễ', deepLink: '#orders/o1' },
  ],
};
const receivables: ReceivableReport = {
  asOf: '2026-11-28',
  customers: [
    {
      customerId: 'c1',
      customerCode: 'KH001',
      customerName: 'Công ty An Phát',
      ownerUserId: 'u1',
      customerGroupName: null,
      region: 'Hà Nội',
      revenue: 10_000_000,
      collected: 4_000_000,
      adjusted: 0,
      balance: 6_000_000,
      uncollectedRevenue: 6_000_000,
      overdueAmount: 2_000_000,
      nextDueDate: '2026-12-05',
      oldestOverdueDate: '2026-11-01',
      overdueOrderCount: 1,
    },
  ],
  overdueOrders: [
    { orderId: 'o1', orderCode: 'DB2600001', customerId: 'c1', customerCode: 'KH001', customerName: 'Công ty An Phát', ownerUserId: 'u1', dueDate: '2026-11-01', daysOverdue: 27, overdueAmount: 2_000_000 },
  ],
  totals: { revenue: 10_000_000, collected: 4_000_000, adjusted: 0, balance: 6_000_000, uncollectedRevenue: 6_000_000, overdueAmount: 2_000_000 },
};

const bodyRows = (label: string) =>
  Array.from(screen.getByLabelText(label, { selector: 'div' }).querySelectorAll('tbody tr.ant-table-row')).map((row) => row.textContent ?? '');

beforeEach(() => {
  jest.clearAllMocks();
  mockSales.mockResolvedValue(salesReport);
  mockConversion.mockReturnValue(new Promise(() => undefined));
  mockAlerts.mockResolvedValue(alerts);
  mockReceivables.mockResolvedValue(receivables);
});

async function renderPage() {
  const props = { onOpenCustomer: jest.fn(), onOpenAlert: jest.fn(), onOpenOrder: jest.fn() };
  render(<ReportsPage {...props} />);
  await screen.findByText('Trần Thị B');
  return props;
}

describe('ReportsPage', () => {
  it('doanh thu: dòng tổng cộng theo số của server, sắp xếp trên toàn bộ dòng, tiền có dấu chấm', async () => {
    await renderPage();
    expect(mockSales).toHaveBeenCalledWith(expect.objectContaining({ groupBy: 'owner', ownerUserId: '', customerGroupId: '', region: '' }));
    const table = screen.getByLabelText('Bảng doanh thu, lợi nhuận', { selector: 'div' });
    const summary = table.querySelector('.ant-table-summary') as HTMLElement;
    expect(summary.textContent).toContain('Tổng cộng');
    expect(summary.textContent).toContain('3.000.000');
    expect(bodyRows('Bảng doanh thu, lợi nhuận')[0]).toContain('Nguyễn Văn A');
    fireEvent.click(within(table).getAllByText('Lợi nhuận gộp')[0]);
    fireEvent.click(within(table).getAllByText('Lợi nhuận gộp')[0]);
    expect(bodyRows('Bảng doanh thu, lợi nhuận')[0]).toContain('Trần Thị B');
    expect(bodyRows('Bảng doanh thu, lợi nhuận')[1]).toContain('-200.000');
  });

  it('cảnh báo: số đếm theo loại, bấm dòng mở đúng chứng từ', async () => {
    const props = await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Cảnh báo' }));
    });
    await screen.findByText('Báo giá trạm bơm chờ duyệt');
    // Không hiện mã chứng từ ở bảng; khách và nội dung là ô chính.
    expect(screen.queryByText('BG2600001')).toBeNull();
    expect(screen.getByRole('radio', { name: /Tất cả\s*2/ })).toBeTruthy();
    expect(screen.getByText('Trễ 3 ngày')).toBeTruthy();
    fireEvent.click(screen.getByText('Báo giá trạm bơm chờ duyệt'));
    expect(props.onOpenAlert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'QUOTE_PENDING', id: 'q1' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: /Đơn giao trễ/ }));
    });
    expect(mockAlerts).toHaveBeenLastCalledWith({ ownerUserId: '', kind: 'DELIVERY_LATE' });
  });

  it('công nợ: nút Sổ nợ và bấm dòng mở sổ khách, bấm đơn quá hạn mở đơn', async () => {
    const props = await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Công nợ phải thu' }));
    });
    const overdue = await screen.findByLabelText('Bảng đơn quá hạn thanh toán', { selector: 'div' });
    expect(screen.queryByText('DB2600001')).toBeNull();
    expect(screen.queryByText('KH001')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mở sổ công nợ' }));
    expect(props.onOpenCustomer).toHaveBeenCalledWith('c1');
    fireEvent.click(await within(overdue).findByText('Công ty An Phát'));
    expect(props.onOpenOrder).toHaveBeenCalledWith('o1');
    expect(screen.getByLabelText('Bảng công nợ theo khách hàng', { selector: 'div' }).querySelector('.ant-table-summary')?.textContent).toContain('6.000.000');
  });

  it('lỗi tải hiện khối lỗi có nút Thử lại', async () => {
    mockSales.mockRejectedValueOnce({ message: 'Máy chủ bận.' });
    render(<ReportsPage onOpenCustomer={jest.fn()} onOpenAlert={jest.fn()} onOpenOrder={jest.fn()} />);
    expect(await screen.findByText('Máy chủ bận.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    });
    expect(await screen.findByText('Trần Thị B')).toBeTruthy();
    expect(mockSales).toHaveBeenCalledTimes(2);
  });
});
