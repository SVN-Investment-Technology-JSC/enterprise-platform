/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
// Dữ liệu mẫu nằm ở tháng 3/2026: cố định "tháng hiện tại" của màn hình để các tab theo tháng không phụ thuộc ngày chạy test.
jest.mock('../hrm-timesheet-format', () => ({
  ...jest.requireActual('../hrm-timesheet-format'),
  currentMonthVn: () => '2026-03',
}));
jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn(), hrmEmployeeOptions: jest.fn() };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const employeesMock = hrmEmployeeOptions as jest.MockedFunction<typeof hrmEmployeeOptions>;

const leave = (id: string, n: number) => ({
  id,
  employeeId: 'e1',
  status: 'PENDING',
  reasonName: 'Nghỉ việc riêng',
  fromDate: '2026-03-02',
  toDate: '2026-03-03',
  createdAt: `2026-03-01T01:${String(n).padStart(2, '0')}:00.000Z`,
});
/** Đơn tăng ca nhóm hai khoảng (cần cả hai người duyệt), người dùng đã duyệt phần mình. */
const otGroup = {
  id: 'o1',
  employeeId: 'e1',
  status: 'PENDING',
  reasonName: 'Tăng ca cuối tháng',
  paid: true,
  workDate: '2026-03-05',
  plannedMinutes: 60,
  createdAt: '2026-02-01T01:00:00.000Z',
  groupId: 'o1',
  groupRanges: [
    { id: 'o1', workDate: '2026-03-05', startTime: '18:00', endTime: '19:00', plannedMinutes: 60 },
    { id: 'o2', workDate: '2026-03-06', startTime: '18:00', endTime: '19:00', plannedMinutes: 60 },
  ],
};
const mineIds = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);

function setup(directDelayMs = 0) {
  fetchMock.mockImplementation((async (path: string) => {
    if (path.startsWith('/request-direct-approvals')) {
      await new Promise((r) => setTimeout(r, directDelayMs));
      return {
        data: [
          {
            requestKind: 'ot',
            requestId: 'o1',
            approvedCount: 1,
            requiredCount: 2,
            approvedByMe: true,
            myPartDone: true,
            waitingFor: ['Võ Phó'],
            approvers: [],
          },
        ],
      };
    }
    if (path === '/approval-scope') return { data: { noReportingLine: false, message: null } };
    if (path === '/request-workflows' || path === '/request-reversals' || path === '/request-direct-approvers') return { data: [] };
    if (path.startsWith('/request-approval-counts'))
      return { data: { all: 31, mine: 30, processing: 1, done: 0, byKind: { leave: { mine: 30 }, ot: { mine: 0 } } } };
    if (path.startsWith('/leave-requests?')) return { data: mineIds.map((id, i) => leave(id, i)) };
    if (path.startsWith('/ot-requests?')) return { data: [otGroup] };
    if (path.includes('forApproval=1')) return { data: [] };
    if (path.startsWith('/request-comments')) return { data: [] };
    throw new Error(`Unexpected request ${path}`);
  }) as never);
  employeesMock.mockResolvedValue([{ value: 'e1', label: 'NV001 · Nguyễn Văn An', department: 'Kỹ thuật' }]);
}

const rowIds = () => screen.queryAllByTestId(/^approval-row-/).map((el) => el.getAttribute('data-testid'));
const tabText = (id: string) => screen.getByTestId(`tab-${id}`).textContent ?? '';

beforeEach(() => {
  fetchMock.mockReset();
  employeesMock.mockReset();
});

describe('Duyệt đơn: tab "Đang xử lý" khi loại đơn = tất cả', () => {
  it('đang đứng ở tab khi tiến độ duyệt (/request-direct-approvals) về sau danh sách: danh sách tự cập nhật theo, số tab khớp số dòng', async () => {
    setup(300);
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l30');
    // Tiến độ duyệt chưa về: bấm ngay sang "Đang xử lý".
    fireEvent.click(screen.getByTestId('tab-PROCESSING'));
    await waitFor(() => expect(rowIds()).toEqual(['approval-row-o1']), { timeout: 3000 });
    expect(tabText('PROCESSING')).toContain('1');
    // Về "Chờ tôi duyệt": 30 đơn nghỉ phép, không còn đơn tăng ca.
    fireEvent.click(screen.getByTestId('tab-MINE'));
    await waitFor(() => expect(rowIds()).not.toContain('approval-row-o1'));
    expect(tabText('MINE')).toContain('30');
  });

  it('tiến độ duyệt về trước khi bấm tab: thấy đúng 1 đơn', async () => {
    setup(0);
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l30');
    await new Promise((r) => setTimeout(r, 100));
    fireEvent.click(screen.getByTestId('tab-PROCESSING'));
    await waitFor(() => expect(rowIds()).toEqual(['approval-row-o1']));
    expect(tabText('PROCESSING')).toContain('1');
  });

  it('đang ở trang 2 của "Chờ tôi duyệt" rồi đổi tab: về trang 1, số tab khớp số dòng', async () => {
    setup();
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l30');
    await waitFor(() => expect(tabText('MINE')).toContain('30'));
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => expect(rowIds()).not.toContain('approval-row-l30'));
    fireEvent.click(screen.getByTestId('tab-PROCESSING'));
    await waitFor(() => expect(rowIds()).toEqual(['approval-row-o1']));
  });

  it('bấm thẻ loại đơn giữ nguyên tab đang đứng; số thẻ theo tab hiện tại', async () => {
    setup();
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l30');
    await waitFor(() => expect(tabText('MINE')).toContain('30'));
    fireEvent.click(screen.getByTestId('tab-PROCESSING'));
    await waitFor(() => expect(rowIds()).toEqual(['approval-row-o1']));
    expect(screen.getByTestId('stat-card-ALL').textContent).toContain('Đang xử lý');
    expect(screen.getByTestId('stat-card-ALL').textContent).toContain('1');
    expect(screen.getByTestId('stat-card-OT').textContent).toContain('1');
    expect(screen.getByTestId('stat-card-LEAVE').textContent).toContain('0');
    fireEvent.click(screen.getByTestId('stat-card-OT'));
    expect(screen.getByTestId('tab-PROCESSING').getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(rowIds()).toEqual(['approval-row-o1']));
    fireEvent.click(screen.getByTestId('stat-card-LEAVE'));
    await waitFor(() => expect(rowIds()).toEqual([]));
  });
});
