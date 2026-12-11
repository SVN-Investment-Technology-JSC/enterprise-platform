/** @jest-environment jsdom */
import { render, screen, waitFor, within } from '@testing-library/react';
import { HrmApiError, hrmFetch } from '../hrm-api';
import HrmDashboardPage from './dashboard-screen';

let mockActions: string[] = [];
let mockUserId = 'u-me';
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: mockActions,
    userId: mockUserId,
    loading: false,
    error: '',
    displayName: '',
    can: (p: string) => mockActions.includes(p),
    any: (list: readonly string[]) => list.some((p) => mockActions.includes(p)),
  }),
}));
jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn() };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const paths = () => fetchMock.mock.calls.map((call) => call[0] as string);
/** Các lời gọi dữ liệu cá nhân của giao diện mới (bảng công, phép, phiếu lương) tách khỏi các lời gọi theo quyền. */
const PERSONAL = /^\/(my-profile|leave-types|timesheet-board|my-payslips|employees\/)/;
const accessPaths = () => paths().filter((p) => !PERSONAL.test(p));

const noShiftContext = {
  employeeId: 'e1',
  workDate: '2026-03-02',
  timezone: 'Asia/Ho_Chi_Minh',
  requireGps: false,
  shift: null,
};
const shiftContext = {
  ...noShiftContext,
  shift: {
    window: {
      start: '2026-03-02T01:00:00.000Z',
      end: '2026-03-02T10:30:00.000Z',
      graceLateMinutes: 10,
      graceEarlyMinutes: 10,
    },
  },
};

/** Một quyền duyệt chung: Bàn làm việc gọi mọi loại đơn đang dùng; loại test không nêu thì rỗng. */
const OTHER_APPROVAL_LISTS = {
  '/business-trip-requests': { data: [] },
  '/attendance-corrections': { data: [] },
  '/absence-requests': { data: [] },
  '/custom-requests': { data: [] },
};

function respond(map: Record<string, unknown>) {
  fetchMock.mockImplementation(async (path: string) => {
    const key = Object.keys(map).find((k) => path.startsWith(k));
    if (!key) throw new Error(`Unexpected request ${path}`);
    const value = map[key];
    if (value instanceof Error) throw value;
    return value as never;
  });
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe('HrmDashboardPage', () => {
  it('nhan vien chi goi endpoint tu phuc vu', async () => {
    mockActions = ['hrm.read', 'hrm.self.read', 'hrm.self.attendance'];
    respond({ '/my-attendance-context': { data: noShiftContext } });
    render(<HrmDashboardPage />);
    await waitFor(() => expect(accessPaths()).toEqual(['/my-attendance-context']));
    expect(paths().some((p) => p.includes('/dashboard/overview'))).toBe(false);
    expect(paths().some((p) => p.includes('timesheet-periods'))).toBe(false);
    expect(paths().some((p) => p.includes('payroll-periods'))).toBe(false);
    expect(screen.queryByText('Cần xử lý')).toBeNull();
    expect(screen.queryByText(/Ca hành chính chuẩn/)).toBeNull();
    // Thẻ Chấm công hôm nay đang ẩn nên không còn nút vào ca, ra ca trên Bàn làm việc.
    expect(screen.queryByRole('button', { name: /Ghi nhận vào ca/ })).toBeNull();
  });

  it('the cham cong hom nay bi an: du co ca va quyen cham cong cung khong hien nut vao ca', async () => {
    mockActions = ['hrm.self.read', 'hrm.self.attendance'];
    respond({ '/my-attendance-context': { data: shiftContext } });
    render(<HrmDashboardPage />);
    await waitFor(() => expect(accessPaths()).toContain('/my-attendance-context'));
    expect(screen.queryByLabelText('Chấm công hôm nay')).toBeNull();
    expect(screen.queryByRole('button', { name: /Ghi nhận vào ca/ })).toBeNull();
    expect(screen.queryByText(/08:00 - 17:30/)).toBeNull();
  });

  it('nguoi duyet dem don cho duyet, chi goi loai duoc duyet, kem forApproval=1', async () => {
    mockActions = ['hrm.self.read', 'hrm.request.approve', 'hrm.request.approve.all'];
    respond({
      '/my-attendance-context': { data: noShiftContext },
      '/leave-requests': {
        data: [{ status: 'PENDING' }, { status: 'APPROVED' }, { status: 'PENDING' }],
      },
      '/ot-requests': { data: [{ status: 'PEER_CONFIRMED' }] },
      ...OTHER_APPROVAL_LISTS,
    });
    render(<HrmDashboardPage />);
    const leave = await screen.findByRole('link', { name: /Nghỉ phép/ });
    await waitFor(() => expect(within(leave).getByText('2')).toBeTruthy());
    expect(leave.getAttribute('href')).toContain('/approvals?type=leave');
    const ot = screen.getByRole('link', { name: /Tăng ca/ });
    await waitFor(() => expect(within(ot).getByText('1')).toBeTruthy());
    expect(ot.getAttribute('href')).toContain('/approvals?type=ot');
    expect(accessPaths().sort()).toEqual(
      [
        '/my-attendance-context',
        '/request-direct-approvers',
        '/leave-requests?forApproval=1',
        '/ot-requests?forApproval=1',
        '/business-trip-requests?forApproval=1',
        '/attendance-corrections?forApproval=1',
        '/absence-requests?forApproval=1',
        '/custom-requests?forApproval=1',
      ].sort(),
    );
    expect(screen.queryByRole('link', { name: /Tạm ứng/ })).toBeNull();
    const procedure = screen.getByRole('link', { name: /Theo dõi quy trình/ });
    expect(procedure.getAttribute('href')).toBe('/modules/procedure#workspace');
  });

  it('đơn của nhân viên đang điều động thuộc QLTT khác: quản lý cũ không đếm; QLTT và người duyệt toàn quyền thì đếm', async () => {
    const lists = {
      '/leave-requests': { data: [{ id: 'r-acting', status: 'PENDING' }, { id: 'r-normal', status: 'PENDING' }] },
      '/ot-requests': { data: [] },
      ...OTHER_APPROVAL_LISTS,
      '/request-direct-approvers': { data: [{ requestKind: 'leave', requestId: 'r-acting', assigneeName: 'QLTT', actingManagerUserId: 'u-acting' }] },
    };
    // Quản lý cũ (có quyền duyệt theo phạm vi): chỉ đếm đơn thường.
    mockUserId = 'u-old-manager';
    mockActions = ['hrm.request.approve'];
    respond(lists);
    const first = render(<HrmDashboardPage />);
    const oldLeave = await screen.findByRole('link', { name: /Nghỉ phép/ });
    await waitFor(() => expect(within(oldLeave).getByText('1')).toBeTruthy());
    first.unmount();
    // QLTT: đếm cả hai đơn (đơn của nhân viên điều động thuộc họ).
    mockUserId = 'u-acting';
    respond(lists);
    const second = render(<HrmDashboardPage />);
    const actingLeave = await screen.findByRole('link', { name: /Nghỉ phép/ });
    await waitFor(() => expect(within(actingLeave).getByText('2')).toBeTruthy());
    second.unmount();
    // Người duyệt toàn quyền: đếm cả hai.
    mockUserId = 'u-hr';
    mockActions = ['hrm.request.approve', 'hrm.request.approve.all'];
    respond(lists);
    render(<HrmDashboardPage />);
    const hrLeave = await screen.findByRole('link', { name: /Nghỉ phép/ });
    await waitFor(() => expect(within(hrLeave).getByText('2')).toBeTruthy());
    mockUserId = 'u-me';
  });

  it('403 khong hien so 0 gia', async () => {
    mockActions = ['hrm.request.approve'];
    respond({
      '/leave-requests': new HrmApiError('Forbidden', 403),
      '/ot-requests': { data: [] },
      ...OTHER_APPROVAL_LISTS,
    });
    render(<HrmDashboardPage />);
    const leave = await screen.findByRole('link', { name: /Nghỉ phép/ });
    await waitFor(() =>
      expect(within(leave).getByText('Không có quyền xem')).toBeTruthy(),
    );
    expect(within(leave).queryByText('0')).toBeNull();
  });

  it('khong con khoi cham cong toan don vi, ky cong, ky luong tren Ban lam viec', async () => {
    mockActions = ['hrm.dashboard.read', 'hrm.timesheet.read', 'hrm.payroll.read'];
    respond({});
    render(<HrmDashboardPage />);
    await screen.findByText('Bàn làm việc');
    expect(screen.queryByLabelText('Chấm công hôm nay của toàn đơn vị')).toBeNull();
    expect(screen.queryByLabelText('Kỳ công')).toBeNull();
    expect(screen.queryByLabelText('Kỳ lương')).toBeNull();
    expect(accessPaths()).toEqual([]);
  });

  it('khong co quyen nao thi khong goi API', async () => {
    mockActions = [];
    render(<HrmDashboardPage />);
    expect(await screen.findByText(/chưa được cấp quyền/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
