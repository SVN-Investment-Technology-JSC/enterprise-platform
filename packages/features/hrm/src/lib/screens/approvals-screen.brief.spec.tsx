/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hrmEmployeeOptions, hrmFetch } from '../hrm-api';
import ApprovalsScreen from './approvals-screen';

jest.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: () => null }),
}));
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: ['hrm.request.approve'],
    loading: false,
    error: '',
    displayName: '',
    can: (p: string) => p === 'hrm.request.approve',
    any: (list: readonly string[]) => list.includes('hrm.request.approve'),
    // Không có phạm vi xem theo nhánh: màn hình hiện theo đúng quyền thật.
    get viewActions() {
      return this.actions;
    },
    get anyView() {
      return this.any;
    },
  }),
}));
jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn(), hrmEmployeeOptions: jest.fn() };
});

const originalFetch = global.fetch;
/** 12 đơn làm thêm giờ, o1 gửi sớm nhất nên nằm cuối (trang 2); o2 chạy qua quy trình nên không duyệt hàng loạt được. */
const overtime = Array.from({ length: 12 }, (_, i) => ({
  id: `o${i + 1}`,
  employeeId: 'e1',
  status: 'PENDING',
  workDate: '2026-03-05',
  plannedMinutes: 120,
  totalMinutes: 120,
  createdAt: `2026-03-${String(i + 1).padStart(2, '0')}T01:00:00.000Z`,
  ...(i === 1 ? { procedureInstanceId: 'p1', procedureSyncStatus: 'RUNNING' } : {}),
}));

beforeEach(() => {
  (hrmFetch as jest.Mock).mockImplementation(async (path: string) => ({
    data: path.startsWith('/ot-requests?') ? overtime : path === '/approval-scope' ? { noReportingLine: false } : [],
  }));
  (hrmEmployeeOptions as jest.Mock).mockResolvedValue([{ value: 'e1', label: 'NV001 · Nguyễn Văn An', department: 'Kỹ thuật' }]);
  global.fetch = jest.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.includes('/catalog')
        ? { modules: [{ key: 'assistant', entitlementStatus: 'active' }] }
        : {
            status: 'ready',
            title: 'Đơn làm thêm giờ chờ duyệt',
            groups: [{ label: 'Nghiệm thu trạm bơm', ids: ['o1', 'o2'] }],
            flags: [{ id: 'o3', code: 'hours-mismatch', text: 'Giờ ghi trong đơn khác giờ đăng ký', stated: 60, actual: 120 }],
          },
  })) as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
});

describe('ApprovalsScreen: nhóm đơn từ Trợ lý', () => {
  it('chọn nhóm: thấy các đơn của nhóm dù đang lọc hay ở trang sau, chỉ tick đơn duyệt trực tiếp', async () => {
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-o12');
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm đơn' }), { target: { value: 'không có ai' } });
    expect(screen.queryByTestId('approval-row-o12')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: /^Trợ lý/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nghiệm thu trạm bơm 2 đơn · 4 giờ' }));

    const first = await screen.findByTestId('approval-row-o1');
    expect((within(first).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(within(screen.getByTestId('approval-row-o2')).queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Đã chọn 1 đơn')).toBeTruthy();
  });

  /** Mở Trợ lý rồi bấm một nhóm; nhóm "Chưa xếp" gồm o3 đến o12, trong đó o3 có cảnh báo. */
  const pickGroup = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name: /^Trợ lý/ }));
    fireEvent.click(await screen.findByRole('button', { name }));
  };
  const LOOSE = 'Chưa xếp 10 đơn · 20 giờ';

  it('duyệt hàng loạt cả nhóm không duyệt đơn đang có cảnh báo', async () => {
    render(<ApprovalsScreen />);
    await pickGroup(LOOSE);
    fireEvent.click(await screen.findByRole('button', { name: 'Duyệt hàng loạt' }));
    await screen.findByText('Duyệt 9 đơn đã chọn?');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement);
    const approved = () => (hrmFetch as jest.Mock).mock.calls.map(([path]) => path).filter((path) => path.endsWith('/approve'));
    await waitFor(() => expect(approved()).toHaveLength(9));
    expect(approved()).not.toContain('/ot-requests/o3/approve');
  });

  it('đổi bộ lọc thì bỏ tick của nhóm, kể cả khi đã sắp xếp lại bảng', async () => {
    render(<ApprovalsScreen />);
    const search = screen.getByRole('textbox', { name: 'Tìm đơn' });
    await pickGroup(LOOSE);
    expect(screen.getByText('Đã chọn 9 đơn')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'không có ai' } });
    expect(screen.queryByText(/^Đã chọn/)).toBeNull();

    await pickGroup(LOOSE);
    fireEvent.click(screen.getAllByRole('button', { name: /^Sắp xếp theo/ })[0]);
    expect(screen.getByText('Đã chọn 9 đơn')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'không có ai' } });
    expect(screen.queryByText(/^Đã chọn/)).toBeNull();
  });

  it('chọn nhóm khác thì tick theo nhóm mới', async () => {
    render(<ApprovalsScreen />);
    await pickGroup('Nghiệm thu trạm bơm 2 đơn · 4 giờ');
    expect(screen.getByText('Đã chọn 1 đơn')).toBeTruthy();
    await pickGroup(LOOSE);
    expect(screen.getByText('Đã chọn 9 đơn')).toBeTruthy();
  });

  it('không có đơn làm thêm giờ nhưng đủ đơn công tác: gom đơn công tác, chọn nhóm thì lọc sang Công tác', async () => {
    const trips = overtime.slice(0, 8).map(({ id, employeeId, status, createdAt }) => ({
      id: id.replace('o', 't'),
      employeeId,
      status,
      createdAt,
      fromDate: '2026-03-05',
      toDate: '2026-03-06',
      destination: 'Trạm A',
    }));
    (hrmFetch as jest.Mock).mockImplementation(async (path: string) => ({
      data: path.startsWith('/business-trip-requests?') ? trips : path === '/approval-scope' ? { noReportingLine: false } : [],
    }));
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.includes('/catalog')
          ? { modules: [{ key: 'assistant', entitlementStatus: 'active' }] }
          : { status: 'ready', title: 'Đơn công tác chờ duyệt', groups: [{ label: 'Trạm A', ids: ['t1', 't2'] }], flags: [] },
    }));
    render(<ApprovalsScreen />);
    await pickGroup('Trạm A 2 đơn');
    expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes('briefs/hrm.trip-queue.brief'))).toBe(true);
    expect((within(await screen.findByTestId('approval-row-t1')).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Đã chọn 2 đơn')).toBeTruthy();
    expect(screen.getByTestId('stat-card-BUSINESS_TRIP').getAttribute('aria-pressed')).toBe('true');
  });

  it('bấm đơn có cảnh báo thì mở chi tiết đơn đó', async () => {
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /^Trợ lý/ }));
    fireEvent.click(await screen.findByText('Giờ ghi trong đơn khác giờ đăng ký'));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Đơn của Nguyễn Văn An' })).toBeTruthy());
  });
});
