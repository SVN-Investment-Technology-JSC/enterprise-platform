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
    if (path === '/request-direct-approvals') return { data: directApprovals };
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

describe('ApprovalsScreen: cột "Người duyệt"', () => {
  it('một lần gọi theo lô cho các hồ sơ quy trình; hiện "1/2 đã duyệt", từng người; đơn trực tiếp giữ như cũ', async () => {
    setup();
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-ALL'));
    const cell = await screen.findByTestId('approver-col-l1');
    await waitFor(() => expect(cell.textContent).toContain('1/2 đã duyệt'));
    expect(cell.textContent).toContain('Nguyễn A');
    expect(cell.textContent).toContain('Trần B');

    const calls = fetchMock.mock.calls.filter(([path]) => path === '/request-workflows/approvers');
    expect(calls.length).toBeGreaterThan(0);
    for (const [, init] of calls) {
      expect(JSON.parse(String((init as RequestInit).body))).toEqual({ instanceIds: [INSTANCE] });
    }

    expect(within(screen.getByTestId('approver-col-l2')).getByText('Lê Quản Lý')).toBeTruthy();
  });

  it('duyệt trực tiếp "tất cả phải duyệt": cột và chi tiết hiện từng người; người đã duyệt phần mình không còn được chọn duyệt', async () => {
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
    const cell = await screen.findByTestId('approver-col-l2');
    await waitFor(() => expect(cell.textContent).toContain('1/2 đã duyệt'));
    expect(cell.textContent).toContain('Phó phòng HC (Võ Phó)');
    const row = screen.getByTestId('approval-row-l2');
    expect((within(row).getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(row);
    const list = await screen.findByTestId('approver-list');
    expect(list.textContent).toContain('Cả hai phải duyệt');
    expect(list.textContent).toContain('Trưởng phòng HC (Lê Quản Lý)Đã duyệt');
  });

  it('bấm tiêu đề "Người duyệt" để sắp xếp theo số người đã duyệt', async () => {
    setup();
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-ALL'));
    await waitFor(() => expect(screen.getByTestId('approver-col-l1').textContent).toContain('1/2 đã duyệt'));
    const order = () => screen.getAllByTestId(/^approval-row-/).map((row) => row.getAttribute('data-testid'));
    expect(order()).toEqual(['approval-row-l2', 'approval-row-l1']);
    const header = screen.getByRole('button', { name: /Người duyệt/ });
    fireEvent.click(header);
    expect(header.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    // l2 (trực tiếp, chưa ai duyệt: 0/1) trước l1 (1/2).
    expect(order()).toEqual(['approval-row-l2', 'approval-row-l1']);
    fireEvent.click(header);
    expect(header.closest('th')?.getAttribute('aria-sort')).toBe('descending');
    expect(order()).toEqual(['approval-row-l1', 'approval-row-l2']);
  });
});
