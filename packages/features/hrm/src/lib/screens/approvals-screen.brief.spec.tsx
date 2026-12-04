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

    fireEvent.click(await screen.findByRole('button', { name: 'Trợ lý' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nghiệm thu trạm bơm 2 đơn · 4 giờ' }));

    const first = await screen.findByTestId('approval-row-o1');
    expect((within(first).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(within(screen.getByTestId('approval-row-o2')).queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Đã chọn 1 đơn')).toBeTruthy();
  });

  it('bấm đơn có cảnh báo thì mở chi tiết đơn đó', async () => {
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Trợ lý' }));
    fireEvent.click(await screen.findByText('Giờ ghi trong đơn khác giờ đăng ký'));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Đơn của Nguyễn Văn An' })).toBeTruthy());
  });
});
