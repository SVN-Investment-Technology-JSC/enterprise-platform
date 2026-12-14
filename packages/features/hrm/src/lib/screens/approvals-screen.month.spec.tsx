/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
// Tháng hiện tại cố định để test không phụ thuộc ngày chạy.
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

const leave = (id: string, status: string, fromDate: string, toDate = fromDate) => ({
  id,
  employeeId: 'e1',
  status,
  reasonName: 'Nghỉ việc riêng',
  fromDate,
  toDate,
  createdAt: '2026-01-01T01:00:00.000Z',
});
/** Dữ liệu của MÁY CHỦ: lọc theo appliedFrom/appliedTo (+ includePending) đúng như API thật. */
const DATA = [
  leave('mar-done', 'APPROVED', '2026-03-10'),
  leave('feb-mar-done', 'APPROVED', '2026-02-27', '2026-03-02'),
  leave('feb-done', 'APPROVED', '2026-02-10'),
  leave('mar-pending', 'PENDING', '2026-03-12'),
  leave('jan-pending', 'PENDING', '2026-01-12'),
];
const serverFilter = (path: string) => {
  const query = new URLSearchParams(path.split('?')[1]);
  const from = query.get('appliedFrom');
  const to = query.get('appliedTo');
  return DATA.filter((r) => {
    if (query.get('includePending') === '1' && r.status === 'PENDING') return true;
    return (!from || r.toDate >= from) && (!to || r.fromDate <= to);
  });
};

let gates: Record<string, Promise<void>> = {};
const callLog: string[] = [];

function setup(options: { directDelay?: Promise<void>; directData?: unknown[] } = {}) {
  callLog.length = 0;
  fetchMock.mockImplementation((async (path: string) => {
    callLog.push(path);
    if (path.startsWith('/request-direct-approvals')) {
      await options.directDelay;
      return { data: options.directData ?? [] };
    }
    if (path === '/approval-scope') return { data: { noReportingLine: false, message: null } };
    if (path === '/request-workflows' || path === '/request-reversals' || path === '/request-direct-approvers') return { data: [] };
    if (path.startsWith('/leave-requests?')) {
      const gate = Object.entries(gates).find(([key]) => path.includes(key))?.[1];
      if (gate) await gate;
      return { data: serverFilter(path), meta: { total: 0 } };
    }
    if (path.includes('forApproval=1')) return { data: [] };
    throw new Error(`Unexpected request ${path}`);
  }) as never);
  employeesMock.mockResolvedValue([{ value: 'e1', label: 'NV001 · Nguyễn Văn An', department: 'Kỹ thuật' }]);
}

const rowIds = () => screen.queryAllByTestId(/^approval-row-/).map((el) => (el.getAttribute('data-testid') ?? '').replace('approval-row-', '')).sort();
const tabText = (id: string) => screen.getByTestId(`tab-${id}`).textContent ?? '';
const leaveCalls = () => callLog.filter((p) => p.startsWith('/leave-requests?'));

beforeEach(() => {
  fetchMock.mockReset();
  employeesMock.mockReset();
  gates = {};
});

describe('Đơn từ cần xử lý: bộ chọn tháng', () => {
  it('mặc định tháng hiện tại: tải đúng tháng + đơn chờ; hai tab chờ thấy đơn chờ ở tháng khác, Đã xử lý và Tất cả chỉ có tháng này', async () => {
    setup();
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-mar-pending');
    // Một lượt gọi, lọc ở máy chủ theo tháng 03/2026 và kèm mọi đơn chờ.
    expect(leaveCalls()).toHaveLength(1);
    expect(leaveCalls()[0]).toContain('appliedFrom=2026-03-01');
    expect(leaveCalls()[0]).toContain('appliedTo=2026-03-31');
    expect(leaveCalls()[0]).toContain('includePending=1');
    expect(rowIds()).toEqual(['jan-pending', 'mar-pending']);
    expect(tabText('MINE')).toBe('Chờ tôi duyệt (2)');
    expect(tabText('PROCESSING')).toBe('Đang xử lý (0)');
    expect(tabText('DONE')).toBe('Đã xử lý (2)');
    expect(tabText('ALL')).toBe('Tất cả (3)');
    // Báo nhẹ: còn 1 đơn chờ ở tháng khác.
    expect(screen.getByRole('status').textContent).toContain('Còn 1 đơn đang chờ ở tháng khác (1 đơn chờ bạn duyệt)');
    fireEvent.click(screen.getByTestId('tab-DONE'));
    await waitFor(() => expect(rowIds()).toEqual(['feb-mar-done', 'mar-done']));
    fireEvent.click(screen.getByTestId('tab-ALL'));
    await waitFor(() => expect(rowIds()).toEqual(['feb-mar-done', 'mar-done', 'mar-pending']));
    // Thẻ thống kê theo tháng đang chọn.
    expect(screen.getByTestId('stat-card-LEAVE').textContent).toContain('3');
  });

  it('tháng trước: tải lại đúng tháng, đơn vắt tháng hiện ở mọi tháng nó chạm tới, đơn chờ vẫn ở hai tab chờ', async () => {
    setup();
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-mar-pending');
    fireEvent.click(screen.getByRole('button', { name: 'Tháng trước' }));
    await waitFor(() => expect(leaveCalls()).toHaveLength(2));
    expect(leaveCalls()[1]).toContain('appliedFrom=2026-02-01');
    expect(leaveCalls()[1]).toContain('appliedTo=2026-02-28');
    await waitFor(() => expect(tabText('DONE')).toBe('Đã xử lý (2)'));
    fireEvent.click(screen.getByTestId('tab-DONE'));
    await waitFor(() => expect(rowIds()).toEqual(['feb-done', 'feb-mar-done']));
    fireEvent.click(screen.getByTestId('tab-MINE'));
    await waitFor(() => expect(rowIds()).toEqual(['jan-pending', 'mar-pending']));
  });

  it('"Tất cả các tháng": tải không lọc ngày nhưng có giới hạn; không còn dải báo đơn chờ ở tháng khác', async () => {
    setup();
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-mar-pending');
    fireEvent.click(screen.getByRole('button', { name: 'Tất cả các tháng' }));
    await waitFor(() => expect(leaveCalls()).toHaveLength(2));
    expect(leaveCalls()[1]).toContain('limit=5000');
    expect(leaveCalls()[1]).not.toContain('appliedFrom');
    await waitFor(() => expect(tabText('ALL')).toBe('Tất cả (5)'));
    expect(screen.queryByText(/đang chờ ở tháng khác/)).toBeNull();
  });

  it('khoảng "Ngày công" nhập tay thắng tháng: tải theo khoảng đó', async () => {
    setup();
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-mar-pending');
    fireEvent.change(screen.getByLabelText('Ngày công từ'), { target: { value: '01/02/2026' } });
    fireEvent.change(screen.getByLabelText('Ngày công đến'), { target: { value: '28/02/2026' } });
    await waitFor(() => expect(leaveCalls().some((p) => p.includes('appliedFrom=2026-02-01') && p.includes('appliedTo=2026-02-28'))).toBe(true));
    await waitFor(() => expect(tabText('DONE')).toBe('Đã xử lý (2)'));
  });

  it('kết quả của lượt tải cũ đến muộn không ghi đè tháng mới chọn', async () => {
    let releaseMarch: () => void = () => undefined;
    gates['appliedFrom=2026-03-01'] = new Promise<void>((resolve) => {
      releaseMarch = resolve;
    });
    setup();
    render(<ApprovalsScreen />);
    await waitFor(() => expect(leaveCalls()).toHaveLength(1));
    // Đổi sang tháng 2 khi tháng 3 còn chưa về.
    fireEvent.click(screen.getByRole('button', { name: 'Tháng trước' }));
    await waitFor(() => expect(tabText('DONE')).toBe('Đã xử lý (2)'));
    await act(async () => {
      releaseMarch();
      await new Promise((r) => setTimeout(r, 20));
    });
    fireEvent.click(screen.getByTestId('tab-DONE'));
    await waitFor(() => expect(rowIds()).toEqual(['feb-done', 'feb-mar-done']));
  });
});

describe('Đơn từ cần xử lý: tải song song, không phân tab sai khi dữ liệu về muộn', () => {
  it('tiến độ duyệt được gọi ngay cùng lúc với danh sách (không đợi danh sách), cùng khoảng tháng', async () => {
    gates['/leave-requests'] = new Promise<void>(() => undefined);
    setup({ directDelay: new Promise<void>(() => undefined) });
    render(<ApprovalsScreen />);
    // Cả hai chưa về mà đều đã được gọi.
    await waitFor(() => expect(callLog.some((p) => p.startsWith('/request-direct-approvals'))).toBe(true));
    expect(leaveCalls()).toHaveLength(1);
    expect(callLog.find((p) => p.startsWith('/request-direct-approvals'))).toBe('/request-direct-approvals?appliedFrom=2026-03-01&appliedTo=2026-03-31');
  });

  it('danh sách về trước, tiến độ duyệt về sau: không hiện đơn nào và không có số ở tab cho tới khi cả hai về; sau đó đơn tôi đã duyệt nằm đúng ở "Đang xử lý"', async () => {
    let releaseDirect: () => void = () => undefined;
    setup({
      directDelay: new Promise<void>((resolve) => {
        releaseDirect = resolve;
      }),
      directData: [{ requestKind: 'leave', requestId: 'jan-pending', approvedCount: 1, requiredCount: 2, approvedByMe: true, myPartDone: true, waitingFor: ['Võ Phó'], approvers: [] }],
    });
    render(<ApprovalsScreen />);
    await waitFor(() => expect(leaveCalls()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    // Đang tải: không có hàng nào (không xếp tạm đơn tôi đã duyệt vào "Chờ tôi duyệt") và tab chưa có số.
    expect(rowIds()).toEqual([]);
    expect(tabText('MINE')).toBe('Chờ tôi duyệt');
    expect(tabText('PROCESSING')).toBe('Đang xử lý');
    releaseDirect();
    await screen.findByTestId('approval-row-mar-pending');
    expect(rowIds()).toEqual(['mar-pending']);
    expect(tabText('MINE')).toBe('Chờ tôi duyệt (1)');
    expect(tabText('PROCESSING')).toBe('Đang xử lý (1)');
    // Đơn chờ ở tháng 1 (ngoài tháng đang xem) vẫn hiện ở "Đang xử lý" vì tôi đã duyệt phần mình.
    fireEvent.click(screen.getByTestId('tab-PROCESSING'));
    await waitFor(() => expect(rowIds()).toEqual(['jan-pending']));
  });

  it('tiến độ duyệt lỗi: danh sách vẫn hiện (rơi về một người duyệt như cũ), không treo ở trạng thái tải', async () => {
    setup();
    const base = fetchMock.getMockImplementation() as (path: string) => Promise<unknown>;
    fetchMock.mockImplementation((async (path: string) => {
      if (path.startsWith('/request-direct-approvals')) throw new Error('boom');
      return base(path);
    }) as never);
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-mar-pending');
    expect(tabText('MINE')).toBe('Chờ tôi duyệt (2)');
  });
});
