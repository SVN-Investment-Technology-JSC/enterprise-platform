/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HrmApiError, hrmEmployeeOptions, hrmFetch } from '../hrm-api';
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

const INSTANCE = '0b0b0b0b-0000-4000-8000-000000000001';
const leave = (id: string, createdAt: string) => ({
  id,
  employeeId: 'e1',
  status: 'PENDING',
  reasonName: 'Nghỉ việc riêng',
  fromDate: '2026-03-02',
  toDate: '2026-03-03',
  createdAt,
  ...(id === 'l1' ? { procedureInstanceId: INSTANCE, procedureSyncStatus: 'RUNNING' } : {}),
});

let directApprovals: unknown[] = [];
function setup() {
  fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
    if (path.startsWith('/request-direct-approvals')) return { data: directApprovals };
    if (path === '/approval-scope') return { data: { noReportingLine: false, message: null } };
    if (path === '/request-workflows')
      return {
        data: [
          { id: 'k1', request_kind: 'LEAVE', request_id: 'l1', instance_id: INSTANCE, instance_code: 'PE-1', status: 'RUNNING', last_error: '' },
        ],
      };
    if (path === '/request-reversals') return { data: [] };
    if (path === '/request-direct-approvers')
      return { data: [{ requestKind: 'leave', requestId: 'l2', assigneeName: 'Lê Quản Lý' }] };
    if (path === '/request-workflows/approvers' && init?.method === 'POST')
      return {
        data: [
          {
            instanceId: INSTANCE,
            approvalSummary: {
              approvedCount: 1,
              requiredCount: 2,
              approvers: [
                { stepId: 's2', stepName: 'Phê duyệt', label: 'Nguyễn A', status: 'approved', actorName: 'Nguyễn A', at: '2026-03-01T02:00:00.000Z', approvalMode: 'all' },
                { stepId: 's2', stepName: 'Phê duyệt', label: 'Trần B', status: 'pending', approvalMode: 'all' },
              ],
            },
          },
        ],
      };
    if (path.startsWith('/request-comments')) return { data: [] };
    if (path.startsWith('/leave-requests?')) return { data: [leave('l1', '2026-03-01T01:00:00.000Z'), leave('l2', '2026-03-02T01:00:00.000Z')] };
    if (path.includes('forApproval=1')) return { data: [] };
    return { data: {} };
  }) as never);
  employeesMock.mockResolvedValue([{ value: 'e1', label: 'NV001 · Nguyễn Văn An', department: 'Kỹ thuật' }]);
}

beforeEach(() => {
  directApprovals = [];
  fetchMock.mockReset();
  employeesMock.mockReset();
});

describe('ApprovalsScreen: người duyệt chỉ hiện ở panel chi tiết, chỉ có tên người', () => {
  it('danh sách ngoài chỉ có tiến độ "1/2 đã duyệt", không liệt kê từng người; một lần gọi theo lô cho các hồ sơ quy trình', async () => {
    setup();
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-ALL'));
    const row = await screen.findByTestId('approval-row-l1');
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === '/request-workflows/approvers')).toBe(true));
    // Bảng chỉ có tiến độ "1/2 đã duyệt" dưới chip trạng thái, không liệt kê từng người (xem ở chi tiết).
    expect(row.textContent).not.toMatch(/Nguyễn A|Trần B|Chờ:/);
    expect(within(row).getByTestId('approval-progress-l1').textContent).toBe('1/2 đã duyệt');
    // Đã có người duyệt (1/2) nhưng chưa đủ: chip là "Đang duyệt" (xanh dương), không phải "Chờ duyệt" của đơn chưa ai duyệt.
    expect(within(row).getByText('Đang duyệt')).toBeTruthy();
    expect(within(row).queryByText('Chờ duyệt')).toBeNull();
    expect(screen.queryByTestId('approver-col-l1')).toBeNull();
    expect(screen.queryByTestId('approver-col-l2')).toBeNull();
    expect(screen.queryByTestId('approver-cell')).toBeNull();
    expect(screen.queryByText('Lê Quản Lý')).toBeNull();

    const calls = fetchMock.mock.calls.filter(([path]) => path === '/request-workflows/approvers');
    for (const [, init] of calls) {
      expect(JSON.parse(String((init as RequestInit).body))).toEqual({ instanceIds: [INSTANCE] });
    }
  });

  it('panel chi tiết: đơn nhiều người liệt kê tên từng người kèm trạng thái ngắn và dòng chế độ', async () => {
    setup();
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-ALL'));
    fireEvent.click(await screen.findByTestId('approval-row-l1'));
    const list = await screen.findByTestId('approver-list');
    expect(list.textContent).toContain('Cần cả hai người duyệt');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.getAttribute('data-status'))).toEqual(['approved', 'pending']);
    expect(items[0].textContent).toMatch(/^Nguyễn AĐã duyệt/);
    expect(items[1].textContent).toBe('Trần BĐang chờ');
  });

  it('duyệt trực tiếp "tất cả phải duyệt": chi tiết hiện tên từng người, không kèm chức danh; người đã duyệt phần mình không còn được chọn duyệt', async () => {
    directApprovals = [
      {
        requestKind: 'leave',
        requestId: 'l2',
        approvedCount: 1,
        requiredCount: 2,
        approvedByMe: true,
        approvers: [
          { stepId: 'direct', stepName: 'Duyệt trực tiếp', slotId: 'PRIMARY', label: 'Trưởng phòng HC (Lê Quản Lý)', status: 'approved', actorName: 'Lê Quản Lý', at: '2026-03-02T02:00:00.000Z', approvalMode: 'all' },
          { stepId: 'direct', stepName: 'Duyệt trực tiếp', slotId: 'FALLBACK', label: 'Phó phòng HC (Võ Phó)', status: 'pending', approvalMode: 'all' },
        ],
      },
    ];
    setup();
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-ALL'));
    const row = await screen.findByTestId('approval-row-l2');
    expect(within(row).queryByRole('checkbox')).toBeNull();
    fireEvent.click(row);
    const list = await screen.findByTestId('approver-list');
    expect(list.textContent).toContain('Cần cả hai người duyệt');
    expect(list.textContent).toContain('Lê Quản LýĐã duyệt');
    expect(list.textContent).toContain('Võ PhóĐang chờ');
    expect(list.textContent).not.toMatch(/Trưởng phòng|Phó phòng|\(/);
  });
  const partial = (overrides: Record<string, unknown> = {}) => ({
    requestKind: 'leave',
    requestId: 'l2',
    approvedCount: 1,
    requiredCount: 2,
    approvedByMe: true,
    myPartDone: true,
    waitingFor: ['Phó phòng HC (Võ Phó)'],
    approvers: [
      { stepId: 'direct', stepName: 'Duyệt trực tiếp', slotId: 'PRIMARY', label: 'Trưởng phòng HC (Lê Quản Lý)', status: 'approved', actorName: 'Lê Quản Lý', at: '2026-03-02T02:00:00.000Z', approvalMode: 'all', isMe: true, comment: 'Đồng ý' },
      { stepId: 'direct', stepName: 'Duyệt trực tiếp', slotId: 'FALLBACK', label: 'Phó phòng HC (Võ Phó)', status: 'pending', approvalMode: 'all', isMe: false },
    ],
    ...overrides,
  });

  it('đã duyệt phần mình: bảng hiện "1/2 đã duyệt" và dòng đang chờ; chi tiết đánh dấu bạn, ý kiến, ẩn Duyệt / Từ chối, có Rút lại duyệt', async () => {
    directApprovals = [partial()];
    setup();
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-ALL'));
    const row = await screen.findByTestId('approval-row-l2');
    const progress = within(row).getByTestId('approval-progress-l2');
    expect(progress.textContent).toContain('1/2 đã duyệt');
    expect(progress.textContent).toContain('Bạn đã duyệt, đang chờ Võ Phó');
    // Không còn Duyệt trên dòng.
    expect(within(row).queryByRole('button', { name: /^Duyệt đơn/ })).toBeNull();
    fireEvent.click(row);
    const list = await screen.findByTestId('approver-list');
    expect(list.textContent).toContain('Lê Quản Lý(bạn)');
    expect(list.textContent).toContain('Ý kiến: Đồng ý');
    const bar = await screen.findByTestId('my-part-done');
    expect(bar.textContent).toContain('Bạn đã duyệt, đang chờ Võ Phó');
    const panel = screen.getByLabelText('Chi tiết đơn');
    expect(within(panel).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Từ chối' })).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Rút lại duyệt của tôi' }));
    const dialog = await screen.findByRole('dialog', { name: /Rút lại duyệt của tôi/ });
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Nhầm đơn' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Xác nhận' })).pop() as HTMLElement);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([path, init]) => path === '/requests/leave/l2/withdraw-approval' && (init as RequestInit)?.method === 'POST'),
      ).toHaveLength(1),
    );
    const call = fetchMock.mock.calls.find(([path]) => path === '/requests/leave/l2/withdraw-approval');
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({ reason: 'Nhầm đơn' });
  });

  it('người còn lại chưa duyệt vẫn thấy nút Duyệt bình thường', async () => {
    directApprovals = [partial({ approvedByMe: false, myPartDone: false, approvers: partial().approvers.map((a) => ({ ...a, isMe: false })) })];
    setup();
    render(<ApprovalsScreen />);
    const row = await screen.findByTestId('approval-row-l2');
    expect(within(row).getByRole('button', { name: /^Duyệt đơn/ })).toBeTruthy();
    fireEvent.click(row);
    const panel = await screen.findByLabelText('Chi tiết đơn');
    expect(within(panel).getByRole('button', { name: 'Duyệt' })).toBeTruthy();
    expect(within(panel).queryByTestId('my-part-done')).toBeNull();
  });

  it('máy chủ báo 409 HRM_ALREADY_APPROVED_BY_ME (trang cũ): đọc lại tiến độ và chuyển sang dòng "đang chờ", không còn nút Duyệt', async () => {
    setup();
    const base = fetchMock.getMockImplementation() as (path: string, init?: RequestInit) => Promise<unknown>;
    let approvedElsewhere = false;
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      if (path.startsWith('/request-direct-approvals')) return { data: approvedElsewhere ? [partial()] : [] };
      if (path === '/leave-requests/l2/approve' && init?.method === 'POST') {
        approvedElsewhere = true;
        throw new HrmApiError('Bạn đã duyệt phần của mình; đơn đang chờ Võ Phó duyệt.', 409, 'HRM_ALREADY_APPROVED_BY_ME');
      }
      return base(path, init);
    }) as never);
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('approval-row-l2'));
    const panel = await screen.findByLabelText('Chi tiết đơn');
    fireEvent.click(within(panel).getByRole('button', { name: 'Duyệt' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement);
    expect((await screen.findByTestId('my-part-done')).textContent).toContain('Bạn đã duyệt, đang chờ Võ Phó');
    expect(within(screen.getByLabelText('Chi tiết đơn')).queryByRole('button', { name: 'Duyệt' })).toBeNull();
  });

  it('tab chưa có số khi danh sách chưa về, rồi hiện đúng số dòng khi cả danh sách lẫn tiến độ duyệt đã về (không số tạm rồi nhảy)', async () => {
    setup();
    const base = fetchMock.getMockImplementation() as (path: string, init?: RequestInit) => Promise<unknown>;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      if (path.startsWith('/request-direct-approvals')) await gate;
      return base(path, init);
    }) as never);
    render(<ApprovalsScreen />);
    await new Promise((r) => setTimeout(r, 50));
    // Tiến độ duyệt chưa về: không hiện số nào (không đoán), cũng không phân tab trên dữ liệu thiếu.
    expect(screen.getByTestId('tab-MINE').textContent).toBe('Chờ tôi duyệt');
    expect(screen.getByTestId('tab-ALL').textContent).toBe('Tất cả');
    release?.();
    await waitFor(() => expect(screen.getByTestId('tab-MINE').textContent).toMatch(/^Chờ tôi duyệt \(\d+\)$/));
    expect(fetchMock.mock.calls.filter(([path]) => String(path).startsWith('/request-approval-counts')).length).toBe(0);
  });
});
