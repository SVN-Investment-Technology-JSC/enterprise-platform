/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HrmApiError, hrmEmployeeOptions, hrmFetch } from '../hrm-api';
import ApprovalsScreen from './approvals-screen';

let mockActions: string[] = [];
let mockType: string | null = null;
let mockTab: string | null = null;
jest.mock('next/navigation', () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === 'type' ? mockType : key === 'tab' ? mockTab : null),
  }),
}));
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: mockActions,
    loading: false,
    error: '',
    displayName: '',
    can: (p: string) => mockActions.includes(p),
    any: (list: readonly string[]) => list.some((p) => mockActions.includes(p)),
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
const paths = () => fetchMock.mock.calls.map((call) => call[0] as string);
const NOISE = ['/approval-scope', '/request-workflows', '/request-reversals', '/request-direct-approvers', '/request-direct-approvals', '/request-approval-counts'];
const listPaths = () => paths().filter((p) => !NOISE.some((n) => p === n || p.startsWith(`${n}?`)) && !p.startsWith('/request-comments'));
const posts = (prefix: string) =>
  fetchMock.mock.calls.filter((c) => (c[0] as string).startsWith(prefix) && (c[1] as RequestInit | undefined)?.method === 'POST');

// Lý do (reasonName, chọn từ danh mục) và Mô tả (description, tự do) là hai trường riêng của đơn.
const leave = {
  id: 'l1',
  employeeId: 'e1',
  status: 'PENDING',
  reasonId: 'lt1',
  reasonName: 'Nghỉ việc riêng',
  description: 'Có việc gia đình đột xuất',
  reason: 'Có việc gia đình đột xuất',
  fromDate: '2026-03-02',
  toDate: '2026-03-03',
  createdAt: '2026-03-01T01:00:00.000Z',
};
const ot = {
  id: 'o1',
  employeeId: 'e1',
  status: 'PENDING',
  reasonId: 'r1',
  reasonName: 'Tăng ca cuối tháng',
  description: 'Hoàn thiện báo cáo quý',
  reason: 'Hoàn thiện báo cáo quý',
  paid: true,
  workDate: '2026-03-05',
  plannedMinutes: 120,
  createdAt: '2026-03-02T01:00:00.000Z',
};

interface Setup {
  lists?: Record<string, unknown[] | Error>;
  workflows?: unknown[];
  comments?: unknown[];
  candidates?: unknown[];
  reversals?: { requestId: string; reason: string }[];
}
function setup({ lists = {}, workflows = [], comments = [], candidates = [], reversals = [] }: Setup) {
  fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
    if (path === '/approval-scope') return { data: { noReportingLine: false, message: null } };
    if (path === '/request-workflows') return { data: workflows };
    if (path === '/request-reversals') return { data: reversals };
    if (path === '/request-direct-approvers') return { data: [] };
    if (path.startsWith('/request-comments/mention-candidates')) return { data: candidates };
    if (path.startsWith('/request-comments')) return init?.method === 'POST' ? { data: { id: 'cm-new' } } : { data: comments };
    if (init?.method === 'POST') return { data: {} };
    const key = Object.keys(lists).find((k) => path.startsWith(`/${k}?`));
    // Một quyền duyệt chung nên màn gọi mọi loại đơn đang dùng; loại test không nêu thì trả danh sách rỗng.
    if (!key) {
      if (path.includes('forApproval=1')) return { data: [] };
      throw new Error(`Unexpected request ${path}`);
    }
    const value = lists[key];
    if (value instanceof Error) throw value;
    return { data: value };
  }) as never);
  employeesMock.mockResolvedValue([
    { value: 'e1', label: 'NV001 · Nguyễn Văn An', department: 'Kỹ thuật' },
    { value: 'e2', label: 'NV002 · Trần Thị Bình', department: 'Hành chính' },
  ]);
}

const openRow = async (id: string) => {
  fireEvent.click(await screen.findByTestId(`approval-row-${id}`));
  return screen.findByLabelText('Chi tiết đơn');
};

beforeEach(() => {
  fetchMock.mockReset();
  employeesMock.mockReset();
  mockType = null;
  mockTab = null;
});

/** Mở hộp "Bộ lọc" (Phòng ban, Bước duyệt, Trạng thái, Từ ngày, Đến ngày). */
const openFilters = () => {
  fireEvent.click(screen.getByRole('button', { name: /^Bộ lọc/ }));
  return screen.getByRole('dialog', { name: 'Bộ lọc nâng cao' });
};
/** Mở menu "..." của một dòng rồi chọn một mục (Từ chối, Chỉnh sửa, Hoàn duyệt). */
const chooseFromRowMenu = (id: string, name: string, item: string) => {
  fireEvent.click(within(screen.getByTestId(`approval-row-${id}`)).getByRole('button', { name: `Thêm thao tác cho đơn của ${name}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};
/** Bấm nút "Duyệt" trên một dòng rồi xác nhận. */
const approveOnRow = async (id: string, name: string) => {
  fireEvent.click(within(screen.getByTestId(`approval-row-${id}`)).getByRole('button', { name: `Duyệt đơn của ${name}` }));
  const confirm = (await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement;
  fireEvent.click(confirm);
};

describe('ApprovalsScreen: tải dữ liệu', () => {
  it('mỗi danh sách kèm forApproval=1, gọi mọi loại đơn đang dùng một lượt duy nhất: chỉ tháng đang xem + mọi đơn chờ, lọc ở máy chủ', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    // Năm loại đang dùng (nghỉ phép, OT, công tác, giải trình công, loại tuỳ chỉnh), mỗi loại đúng một lần gọi (không còn lượt nạp lịch sử).
    await waitFor(() => expect(listPaths().length).toBe(6));
    await screen.findByTestId('approval-row-l1');
    expect(listPaths().length).toBe(6);
    for (const p of listPaths()) expect(p).toContain('forApproval=1');
    expect(listPaths().some((p) => p.startsWith('/business-trip-requests'))).toBe(true);
    // Đổi ca, tạm ứng, đính chính hồ sơ bị ẩn: có quyền duyệt vẫn không gọi danh sách.
    for (const hidden of ['/salary-advance-requests', '/shift-change-requests', '/profile-corrections'])
      expect(listPaths().some((p) => p.startsWith(hidden))).toBe(false);
    // Tháng hiện tại (đã cố định 03/2026 trong test) theo ngày áp dụng, kèm mọi đơn chờ ở tháng khác; không còn lọc status ở máy chủ.
    for (const p of listPaths()) {
      expect(p).toContain('appliedFrom=2026-03-01');
      expect(p).toContain('appliedTo=2026-03-31');
      expect(p).toContain('includePending=1');
      expect(p).not.toContain('status=');
    }
    // Tiến độ duyệt tải cùng lượt, cùng khoảng ngày.
    expect(paths().filter((p) => p.startsWith('/request-direct-approvals'))).toEqual(['/request-direct-approvals?appliedFrom=2026-03-01&appliedTo=2026-03-31']);
  });

  it('đơn đã duyệt rồi bị hủy phê duyệt (đã hủy hẳn) hiện nhãn "Đã hủy phê duyệt" kèm lý do, tách khỏi "Đã rút / hủy"', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [{ ...leave, status: 'CANCELLED' }] },
      reversals: [{ requestId: 'l1', reason: 'Nhập nhầm ngày' }],
    });
    render(<ApprovalsScreen />);
    // Đơn đã xử lý nằm ngoài tab "Chờ tôi duyệt" mặc định: sang tab Đã xử lý để xem.
    fireEvent.click(await screen.findByTestId('tab-DONE'));
    const badge = (await screen.findByText('Đã hủy phê duyệt')).closest('[title]');
    expect(badge?.getAttribute('title')).toBe('Lý do: Nhập nhầm ngày');
    expect(screen.queryByText('Đã rút / hủy')).toBeNull();
  });

  it('đơn nhân viên đã rút/hủy không hiện trong bảng và không có trong bộ lọc trạng thái', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave, { ...leave, id: 'l9', status: 'CANCELLED' }] },
    });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    fireEvent.click(screen.getByTestId('tab-ALL'));
    expect(screen.queryByTestId('approval-row-l9')).toBeNull();
    expect(screen.queryByText('Đã rút / hủy')).toBeNull();
  });

  it('mặc định mở tab "Chờ tôi duyệt", không đặt bộ lọc trạng thái', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave, { ...leave, id: 'l2', status: 'APPROVED' }] },
    });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    expect(screen.getByTestId('tab-MINE').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('tab-ALL').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('approval-row-l2')).toBeNull();
    fireEvent.click(screen.getByTestId('tab-ALL'));
    expect(await screen.findByTestId('approval-row-l2')).toBeTruthy();
  });

  it('?type= chọn sẵn bộ lọc loại đơn; không có thì hiện mọi loại', async () => {
    mockActions = ['hrm.request.approve'];
    mockType = 'ot';
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
    const view = render(<ApprovalsScreen />);
    expect(await screen.findByText('Tăng ca cuối tháng')).toBeTruthy();
    expect(screen.queryByText('Nghỉ việc riêng')).toBeNull();
    view.unmount();
    mockType = null;
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    expect(await screen.findByText('Tăng ca cuối tháng')).toBeTruthy();
    expect(screen.getByText('Nghỉ việc riêng')).toBeTruthy();
  });

  it('loại đơn bị 403 được bỏ qua, không báo lỗi', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': new HrmApiError('Forbidden', 403) } });
    render(<ApprovalsScreen />);
    expect(await screen.findByText('Nghỉ việc riêng')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

/** Đơn làm thêm giờ nhiều khoảng như trong ảnh: 10 + 7 + 7 + 11 + 7 giờ = 42 giờ (2520 phút). */
const vnAt = (date: string, time: string) => new Date(`${date}T${time}:00+07:00`).toISOString();
const otRange = (id: string, from: [string, string], to: [string, string], plannedMinutes: number, nextDayRest?: string) => ({
  id,
  workDate: from[0],
  startTime: `${from[1]}:00`,
  endTime: `${to[1]}:00`,
  fromAt: vnAt(...from),
  toAt: vnAt(...to),
  plannedMinutes,
  status: 'PENDING',
  ...(nextDayRest ? { nextDayRest } : {}),
});
const otMany = {
  ...ot,
  id: 'om',
  groupId: 'om',
  workDate: '2026-11-26',
  startTime: '17:00:00',
  endTime: '03:00:00',
  fromAt: vnAt('2026-11-26', '17:00'),
  toAt: vnAt('2026-11-27', '03:00'),
  plannedMinutes: 600,
  nextDayRest: 'NONE',
  groupRanges: [
    otRange('om', ['2026-11-26', '17:00'], ['2026-11-27', '03:00'], 600, 'NONE'),
    otRange('om2', ['2026-11-27', '17:00'], ['2026-11-28', '00:00'], 420, 'FULL'),
    otRange('om3', ['2026-11-28', '16:00'], ['2026-11-28', '23:00'], 420, 'NONE'),
    otRange('om4', ['2026-11-29', '17:00'], ['2026-11-30', '04:00'], 660, 'HALF'),
    otRange('om5', ['2026-11-30', '17:00'], ['2026-12-01', '00:00'], 420, 'NONE'),
  ],
};

describe('ApprovalsScreen: đơn làm thêm giờ hiển thị theo giờ', () => {
  it('đơn nhiều khoảng: tóm tắt một dòng (khoảng đầu, "+4 khoảng", tổng giờ), không xếp 5 dòng', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'ot-requests': [otMany] } });
    render(<ApprovalsScreen />);
    const row = await screen.findByTestId('approval-row-om');
    const summary = within(row).getByTestId('approval-summary-om').textContent ?? '';
    expect(summary).toMatch(/^26\/11(\/2026)? 17:00 – 27\/11(\/2026)? 03:00 · \+4 khoảng · \(42 giờ\)$/);
    expect(within(row).queryByText(/30\/11/)).toBeNull();
    expect(within(row).queryByText(/phút/)).toBeNull();
  });

  it('panel chi tiết: không có nhãn của nghỉ phép; có số khoảng, tổng giờ và bảng từng khoảng kèm sáng hôm sau', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'ot-requests': [otMany] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('om');
    for (const label of ['Số lượng nghỉ', 'Số khoản nghỉ', 'Bắt đầu', 'Kết thúc', 'Thời gian OT đăng ký']) {
      expect(within(panel).queryByText(label)).toBeNull();
    }
    expect(within(panel).queryByText(/phút/)).toBeNull();
    expect(within(panel).getByText('Số khoảng làm thêm')).toBeTruthy();
    expect(within(panel).getByText('Tổng thời gian làm thêm')).toBeTruthy();
    expect(within(panel).getByTestId('ot-total').textContent).toBe('42 giờ');
    const rows = within(panel).getAllByTestId('ot-range-row');
    expect(rows).toHaveLength(5);
    expect(within(panel).getByTestId('ot-ranges-total').textContent).toBe('42 giờ');
    const cells = (i: number) => within(rows[i]).getAllByRole('cell').map((c) => c.textContent);
    expect(cells(0)).toEqual(['T5 26/11', '17:00 - 03:00', '10 giờ', 'Làm việc bình thường']);
    expect(cells(1)).toEqual(['T6 27/11', '17:00 - 00:00', '7 giờ', 'Nghỉ cả ngày']);
    expect(cells(2)).toEqual(['T7 28/11', '16:00 - 23:00', '7 giờ', 'Làm việc bình thường']);
    expect(cells(3)).toEqual(['CN 29/11', '17:00 - 04:00', '11 giờ', 'Nghỉ nửa ngày']);
  });

  it('đơn một khoảng hiện cùng dạng bảng như đơn nhiều khoảng; qua đêm có "Ngày hôm sau", API cũ chưa trả nextDayRest thì "Chưa khai báo (mặc định: làm việc bình thường)"', async () => {
    mockActions = ['hrm.request.approve'];
    const base = {
      ...ot,
      workDate: '2026-11-26',
      startTime: '17:00:00',
      endTime: '03:00:00',
      fromAt: vnAt('2026-11-26', '17:00'),
      toAt: vnAt('2026-11-27', '03:00'),
      plannedMinutes: 600,
    };
    setup({ lists: { 'ot-requests': [{ ...base, id: 'o-full', nextDayRest: 'FULL' }, { ...base, id: 'o-old' }, { ...ot, id: 'o-day' }] } });
    render(<ApprovalsScreen />);
    const lastCell = (p: HTMLElement) => {
      const rows = within(p).getAllByTestId('ot-range-row');
      expect(rows).toHaveLength(1);
      const cells = within(rows[0]).getAllByRole('cell');
      return cells[cells.length - 1].textContent;
    };
    let panel = await openRow('o-full');
    expect(within(panel).getByText('Số khoảng làm thêm')).toBeTruthy();
    expect(lastCell(panel)).toBe('Nghỉ cả ngày');
    expect(within(panel).getByTestId('ot-total').textContent).toBe('10 giờ');
    expect(within(panel).getByTestId('ot-ranges-total').textContent).toBe('10 giờ');
    fireEvent.click(screen.getByTestId('approval-row-o-old'));
    panel = await screen.findByLabelText('Chi tiết đơn');
    expect(lastCell(panel)).toBe('Chưa khai báo (mặc định: làm việc bình thường)');
    fireEvent.click(screen.getByTestId('approval-row-o-day'));
    panel = await screen.findByLabelText('Chi tiết đơn');
    // Khoảng trong ngày, API chưa trả giá trị: "—" như đơn nhiều khoảng.
    expect(lastCell(panel)).toBe('—');
    expect(within(panel).getByTestId('ot-total').textContent).toBe('2 giờ');
  });

  it('đơn nghỉ nhiều khoản vẫn có số khoản và số lượng nghỉ kèm đơn vị', async () => {
    mockActions = ['hrm.request.approve'];
    const range = (id: string, d: string, duration: number) => ({ id, fromDate: d, toDate: d, fromAt: null, toAt: null, duration, status: 'PENDING' });
    setup({
      lists: {
        'leave-requests': [
          { ...leave, id: 'lg', groupId: 'lg', leaveUnit: 'DAYS', groupRanges: [range('lg', '2026-03-02', 1), range('lg2', '2026-03-09', 1.5)] },
          { ...leave, id: 'lh', leaveUnit: 'HOURS', duration: 4 },
        ],
      },
    });
    render(<ApprovalsScreen />);
    let panel = await openRow('lg');
    expect(within(panel).getByText('Số lượng nghỉ').nextElementSibling?.textContent).toBe('2,5 ngày');
    expect(within(panel).getByText('Số khoản nghỉ').nextElementSibling?.textContent).toBe('2');
    fireEvent.click(screen.getByTestId('approval-row-lh'));
    panel = await screen.findByLabelText('Chi tiết đơn');
    expect(within(panel).getByText('Số lượng nghỉ').nextElementSibling?.textContent).toBe('4 giờ');
  });
});

describe('ApprovalsScreen: danh sách', () => {
  it('hiện tên, mã và phòng ban của người gửi; loại đơn, thời gian, lý do, trạng thái', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const row = await screen.findByTestId('approval-row-l1');
    expect(within(row).getByText('Nguyễn Văn An')).toBeTruthy();
    // Dưới tên chỉ có phòng ban, không có mã nhân viên.
    expect(within(row).getByText('Kỹ thuật')).toBeTruthy();
    expect(row.textContent).not.toContain('NV001');
    expect(within(row).getByText('Nghỉ phép')).toBeTruthy();
    expect(within(row).getByText('Nghỉ việc riêng')).toBeTruthy();
    // Cột "Thời gian / Thời lượng": thời gian áp dụng (bỏ năm khi là năm hiện tại).
    expect(within(row).getByTestId('approval-summary-l1').textContent).toMatch(/^02\/03(\/2026)? – 03\/03(\/2026)?( · .+)?$/);
    // Cột Trạng thái có chip "Chờ duyệt" ở mọi dòng; không còn cột Người duyệt, nhãn Quá hạn, mã nhân viên.
    expect(within(row).getByText('Chờ duyệt')).toBeTruthy();
    expect(screen.queryByText(/Quá hạn/)).toBeNull();
    expect(screen.queryByTestId('approver-col-l1')).toBeNull();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['', 'Nhân viên', 'Loại đơn', 'Thời gian / Thời lượng', 'Lý do', 'Trạng thái', 'Thao tác']);
  });

  it('danh sách không hiện người duyệt dù đơn có quy trình; người duyệt chỉ ở panel chi tiết', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave] },
      workflows: [{ id: 'w1', request_kind: 'LEAVE', request_id: 'l1', instance_id: 'inst-1', instance_code: 'PE-1', status: 'WAITING', last_error: '' }],
    });
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-PROCESSING'));
    const row = await screen.findByTestId('approval-row-l1');
    expect(row.textContent).not.toMatch(/Chờ:|đã duyệt|Người duyệt/);
  });

  it('đơn làm thêm giờ không lương có thẻ Không lương cạnh lý do', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'ot-requests': [ot, { ...ot, id: 'o2', reasonName: 'Làm bù tự nguyện', description: 'Tự nguyện', paid: false }] } });
    render(<ApprovalsScreen />);
    expect(within(await screen.findByTestId('approval-row-o2')).getByText('Không lương')).toBeTruthy();
    expect(within(screen.getByTestId('approval-row-o1')).queryByText('Không lương')).toBeNull();
  });

  it('các tab đếm và lọc đúng theo nhóm đơn; không còn các thẻ chỉ số cũ', async () => {
    mockActions = ['hrm.request.approve'];
    const thisMonth = new Date().toISOString();
    setup({
      lists: {
        'leave-requests': [
          leave,
          { ...leave, id: 'l2', status: 'APPROVED', approvedAt: thisMonth, createdAt: thisMonth },
          { ...leave, id: 'l3', status: 'REJECTED', approvedAt: '2020-01-01T00:00:00Z', createdAt: '2020-01-01T00:00:00Z' },
        ],
      },
      workflows: [{ id: 'w9', request_kind: 'LEAVE', request_id: 'l4', instance_code: 'PE-9', status: 'RUNNING', last_error: '' }],
    });
    // đơn l4 đang chạy quy trình ở bước của người khác: tính là "Đang xử lý", không phải "Chờ tôi duyệt".
    fetchMock.mockImplementation((async (path: string) => {
      if (path === '/approval-scope') return { data: { noReportingLine: false, message: null } };
      if (path === '/request-workflows')
        return { data: [{ id: 'w9', request_kind: 'LEAVE', request_id: 'l4', instance_code: 'PE-9', status: 'WAITING', last_error: '' }] };
      if (!path.startsWith('/leave-requests')) return { data: [] };
      return { data: [leave, { ...leave, id: 'l2', status: 'APPROVED', approvedAt: thisMonth, createdAt: thisMonth }, { ...leave, id: 'l3', status: 'REJECTED', approvedAt: '2020-01-01T00:00:00Z', createdAt: '2020-01-01T00:00:00Z' }, { ...leave, id: 'l4' }] };
    }) as never);
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    expect(screen.queryByTestId('kpi-mine')).toBeNull();
    expect(screen.queryByTestId('kpi-processing')).toBeNull();
    expect(screen.queryByTestId('kpi-overdue')).toBeNull();
    expect(screen.queryByTestId('kpi-done')).toBeNull();
    // Số trên tab tính trên toàn bộ đơn, không phụ thuộc tab đang mở.
    // Cả bốn tab đều có số đơn. "Tất cả" nằm cuối.
    expect(screen.getByTestId('tab-ALL').textContent).toBe('Tất cả (4)');
    expect(screen.getByTestId('tab-MINE').textContent).toBe('Chờ tôi duyệt (1)');
    expect(screen.getByTestId('tab-PROCESSING').textContent).toBe('Đang xử lý (1)');
    expect(screen.getByTestId('tab-DONE').textContent).toBe('Đã xử lý (2)');
    expect(screen.getAllByTestId(/^tab-/).map((t) => t.getAttribute('data-testid'))).toEqual(['tab-MINE', 'tab-PROCESSING', 'tab-DONE', 'tab-ALL']);
    // Sang tab Đã xử lý: đơn đã duyệt có chip "Đã duyệt", đơn từ chối có chip "Từ chối".
    fireEvent.click(screen.getByTestId('tab-DONE'));
    expect(await screen.findByTestId('approval-row-l2')).toBeTruthy();
    expect(within(screen.getByTestId('approval-row-l2')).getByText('Đã duyệt')).toBeTruthy();
    expect(within(screen.getByTestId('approval-row-l3')).getByText('Từ chối')).toBeTruthy();
    expect(screen.queryByTestId('approval-row-l1')).toBeNull();
    expect(screen.getByTestId('approval-row-l2')).toBeTruthy();
    expect(screen.getByTestId('approval-row-l3')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tab-MINE'));
    expect(screen.getByTestId('approval-row-l1')).toBeTruthy();
    expect(screen.queryByTestId('approval-row-l4')).toBeNull();
  });

  it('tìm theo cả lý do lẫn mô tả, không phân biệt dấu', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-o1');
    fireEvent.change(screen.getByLabelText('Tìm đơn'), { target: { value: 'gia dinh' } });
    await waitFor(() => expect(screen.queryByTestId('approval-row-o1')).toBeNull());
    expect(screen.getByTestId('approval-row-l1')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm đơn'), { target: { value: 'cuoi thang' } });
    await waitFor(() => expect(screen.queryByTestId('approval-row-l1')).toBeNull());
    expect(screen.getByTestId('approval-row-o1')).toBeTruthy();
  });

  it('khoảng "Ngày công" lọc theo ngày ÁP DỤNG của đơn (không theo ngày gửi)', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-o1');
    // Nghỉ 02-03/03 và OT ngày 05/03; ngày gửi lần lượt 01/03 và 02/03.
    fireEvent.change(screen.getByLabelText('Ngày công từ'), { target: { value: '04/03/2026' } });
    // Đổi khoảng ngày công tải lại từ máy chủ (khoảng nhập tay thắng tháng).
    expect(await screen.findByTestId('approval-row-o1')).toBeTruthy();
    expect(screen.queryByTestId('approval-row-l1')).toBeNull();
    fireEvent.change(screen.getByLabelText('Ngày công đến'), { target: { value: '04/03/2026' } });
    await waitFor(() => expect(screen.queryByTestId('approval-row-o1')).toBeNull());
    expect(await screen.findByText('Không có đơn nào khớp bộ lọc.')).toBeTruthy();
  });

  it('đơn nghỉ giao một phần với khoảng lọc vẫn hiện', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-o1');
    fireEvent.change(screen.getByLabelText('Ngày công từ'), { target: { value: '03/03/2026' } });
    fireEvent.change(screen.getByLabelText('Ngày công đến'), { target: { value: '04/03/2026' } });
    expect(await screen.findByTestId('approval-row-l1')).toBeTruthy();
    expect(screen.queryByTestId('approval-row-o1')).toBeNull();
  });

  it('khoảng "Ngày công" hiện ở thanh trên cạnh ô tìm kiếm, có gợi ý đúng nghĩa và nút xoá; không dùng nhãn "Từ ngày / Đến ngày" trơn', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-o1');
    // Chưa mở hộp "Bộ lọc" mà đã thấy khoảng ngày công.
    const group = screen.getByRole('group', { name: 'Ngày công' });
    expect(group.getAttribute('title')).toBe('Lọc theo ngày nghỉ, làm thêm, công tác của đơn, không phải ngày gửi đơn');
    expect(screen.queryByText(/Từ ngày|Đến ngày|Ngày gửi/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xoá khoảng ngày công' })).toBeNull();
    // Hộp "Bộ lọc" chỉ còn Phòng ban, Bước duyệt, Trạng thái.
    const box = openFilters();
    expect(within(box).queryByLabelText(/Ngày công/)).toBeNull();
    fireEvent.mouseDown(document.body);
    // Ngày gửi 01/03 và 02/03 đều nằm ngoài khoảng 04-06/03, nhưng chỉ đơn có ngày áp dụng (OT 05/03) hiện.
    fireEvent.change(screen.getByLabelText('Ngày công từ'), { target: { value: '04/03/2026' } });
    fireEvent.change(screen.getByLabelText('Ngày công đến'), { target: { value: '06/03/2026' } });
    expect(await screen.findByTestId('approval-row-o1')).toBeTruthy();
    expect(screen.queryByTestId('approval-row-l1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá khoảng ngày công' }));
    expect(await screen.findByTestId('approval-row-l1')).toBeTruthy();
    expect((screen.getByLabelText('Ngày công từ') as HTMLInputElement).value).toBe('');
  });

  it('phân trang theo số dòng mỗi trang, có nút số trang', async () => {
    mockActions = ['hrm.request.approve'];
    const many = Array.from({ length: 25 }, (_, i) => ({ ...leave, id: `m${i}`, createdAt: `2026-03-${String(i + 1).padStart(2, '0')}T01:00:00.000Z` }));
    setup({ lists: { 'leave-requests': many } });
    render(<ApprovalsScreen />);
    // Môi trường kiểm thử không đo được chiều cao: dùng số dòng mặc định 10 mỗi trang.
    await screen.findByText(/Hiển thị 1–10 trên 25 đơn/);
    expect(screen.getAllByTestId(/^approval-row-/)).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(screen.getByText(/Hiển thị 11–20 trên 25 đơn/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trang 3' }));
    expect(screen.getByText(/Hiển thị 21–25 trên 25 đơn/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Trang 3' }).getAttribute('aria-current')).toBe('page');
  });
});

describe('ApprovalsScreen: chi tiết đơn', () => {
  it('có khối Lý do và Mô tả riêng, thông tin nhân viên, loại đơn', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'ot-requests': [{ ...ot, reasonName: 'Làm bù tự nguyện', description: 'Tự nguyện', paid: false }] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('o1');
    expect(within(panel).getByTestId('detail-title').textContent).toBe('Tăng ca');
    const reason = within(panel).getByTestId('approval-detail-reason');
    expect(reason.textContent).toContain('Làm bù tự nguyện');
    expect(reason.textContent).toContain('Không lương');
    expect(within(panel).getByTestId('approval-detail-description').textContent).toBe('Tự nguyện');
    expect(within(panel).getByText('Kỹ thuật')).toBeTruthy();
    expect(panel.textContent).not.toContain('NV001');
  });

  it('đơn công tác có dự án: hiện dòng Dự án chỉ gồm tên dự án; đơn không gắn dự án thì không có dòng này', async () => {
    mockActions = ['hrm.request.approve'];
    const trip = {
      id: 't1',
      employeeId: 'e1',
      status: 'PENDING',
      destination: 'Đà Nẵng',
      fromDate: '2026-03-05',
      toDate: '2026-03-06',
      daysCount: 2,
      createdAt: '2026-03-02T01:00:00.000Z',
      projectId: 'p1',
      projectName: 'test',
      projectLink: { projectId: 'p1', projectCode: 'DA-2026-001', projectName: 'test', status: 'REGISTERED', projectRequestCode: 'DT001' },
    };
    setup({ lists: { 'business-trip-requests': [trip], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('t1');
    expect(within(panel).getByTestId('approval-detail-project').textContent).toBe('test');
    expect(within(panel).queryByText('DT001')).toBeNull();
    const otPanel = await openRow('o1');
    expect(within(otPanel).queryByTestId('approval-detail-project')).toBeNull();
  });

  it('chưa chọn đơn thì chưa mở hộp thoại chi tiết', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    expect(screen.queryByLabelText('Chi tiết đơn')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('đơn đi theo quy trình: có liên kết Xem quy trình đúng đường dẫn và các bước thật; không hiện nút duyệt trực tiếp', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave] },
      workflows: [{ id: 'w1', request_kind: 'LEAVE', request_id: 'l1', instance_id: 'inst-001', instance_code: 'PE-001', status: 'COMPLETED', last_error: '' }],
    });
    render(<ApprovalsScreen />);
    // Quy trình đã hoàn tất nên đơn không còn thuộc tab "Chờ tôi duyệt" mặc định.
    fireEvent.click(await screen.findByTestId('tab-ALL'));
    const panel = await openRow('l1');
    expect(within(panel).getByRole('link', { name: /Xem quy trình/ }).getAttribute('href')).toBe('/modules/procedure#workspace/inst-001');
    expect(within(panel).queryByRole('button', { name: /Phê duyệt/ })).toBeNull();
  });

  it('đơn duyệt trực tiếp có quy trình hai bước: người gửi rồi người duyệt đang chờ', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    const steps = within(within(panel).getByTestId('flow-stepper')).getAllByRole('listitem');
    expect(steps.map((s) => s.getAttribute('data-state'))).toEqual(['done', 'current']);
    expect(steps[0].textContent).toContain('Người gửi');
    expect(steps[1].textContent).toContain('Đang chờ duyệt');
  });
});

describe('ApprovalsScreen: duyệt và từ chối ngay trên dòng', () => {
  it('đơn chờ tôi duyệt có sẵn nút Duyệt, nút mắt và menu "..."; Duyệt có xác nhận rồi gọi đúng API, không cần ý kiến', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const row = await screen.findByTestId('approval-row-l1');
    expect(within(row).getByRole('button', { name: 'Xem chi tiết đơn của Nguyễn Văn An' })).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Thêm thao tác cho đơn của Nguyễn Văn An' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Từ chối', 'Chỉnh sửa']);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Duyệt đơn của Nguyễn Văn An' }));
    expect(await screen.findByText('Duyệt đơn của Nguyễn Văn An?')).toBeTruthy();
    expect(posts('/leave-requests/l1/approve')).toHaveLength(0);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement);
    await waitFor(() => expect(posts('/leave-requests/l1/approve')).toHaveLength(1));
    expect(posts('/request-comments')).toHaveLength(0);
    // Duyệt xong tải lại danh sách (đơn tải lại từ máy chủ).
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(10));
  });

  it('bấm icon mắt hoặc bấm dòng mở hộp thoại chi tiết; bấm nút Từ chối trong menu không mở chi tiết mà mở hộp từ chối', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const row = await screen.findByTestId('approval-row-l1');
    chooseFromRowMenu('l1', 'Nguyễn Văn An', 'Từ chối');
    const reject = await screen.findByRole('dialog');
    expect(within(reject).getByText('Từ chối đơn của Nguyễn Văn An')).toBeTruthy();
    expect(screen.queryByLabelText('Chi tiết đơn')).toBeNull();
    fireEvent.click(within(reject).getByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Nút mắt mở hộp thoại chi tiết.
    fireEvent.click(within(row).getByRole('button', { name: 'Xem chi tiết đơn của Nguyễn Văn An' }));
    const modal = await screen.findByRole('dialog');
    expect(within(modal).getByLabelText('Chi tiết đơn')).toBeTruthy();
    expect(within(modal).getByTestId('detail-title').textContent).toBe('Nghỉ phép');
    // Đóng bằng nút X, mở lại bằng cách bấm vào dòng.
    fireEvent.click(within(modal).getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByTestId('approval-summary-l1'));
    expect(await screen.findByTestId('detail-title')).toBeTruthy();
  });

  it('hộp thoại chi tiết: Esc đóng ngay; có ý kiến đang gõ dở thì hỏi lại trước khi đóng; có nút chuyển đơn trước / sau', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2', employeeId: 'e2', createdAt: '2026-03-02T01:00:00.000Z' }] } });
    render(<ApprovalsScreen />);
    const modal = await openRow('l2');
    const nav = within(modal).getByRole('group', { name: 'Chuyển đơn' });
    expect((within(nav).getByRole('button', { name: 'Đơn trước' }) as HTMLButtonElement).disabled).toBe(true);
    expect(nav.textContent).toContain('1 / 2');
    fireEvent.click(within(nav).getByRole('button', { name: 'Đơn sau' }));
    await waitFor(() => expect(within(screen.getByLabelText('Chi tiết đơn')).getByRole('heading', { name: 'Nguyễn Văn An' })).toBeTruthy());
    // Gõ ý kiến dở rồi bấm Esc: hỏi lại.
    fireEvent.click(screen.getByRole('button', { name: 'Thêm ý kiến' }));
    fireEvent.change(screen.getByLabelText('Ý kiến xử lý'), { target: { value: 'Đang soạn' } });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(await screen.findByText(/bỏ thay đổi/i)).toBeTruthy();
  });

  it('phím mũi tên đổi đơn, Enter mở chi tiết', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2', createdAt: '2026-03-02T01:00:00.000Z' }] } });
    render(<ApprovalsScreen />);
    const first = await screen.findByTestId('approval-row-l2');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByTestId('approval-row-l1'));
    fireEvent.keyDown(screen.getByTestId('approval-row-l1'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(screen.getByTestId('approval-row-l1'), { key: 'Enter' });
    expect(await screen.findByTestId('detail-title')).toBeTruthy();
  });

  it('Từ chối (menu "...") bắt buộc có ý kiến: để trống thì không gọi API; có ý kiến thì từ chối kèm lý do và ghi vào trao đổi', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    chooseFromRowMenu('l1', 'Nguyễn Văn An', 'Từ chối');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Từ chối đơn của Nguyễn Văn An')).toBeTruthy();
    // Để trống: ô lý do bắt buộc nên không gửi gì.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    expect(posts('/leave-requests/l1/reject')).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toBeTruthy());
    expect(posts('/leave-requests/l1/reject')).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Trùng đợt cao điểm' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() => expect(posts('/leave-requests/l1/reject')).toHaveLength(1));
    expect(JSON.parse(String((posts('/leave-requests/l1/reject')[0][1] as RequestInit).body))).toEqual({ reason: 'Trùng đợt cao điểm' });
    await waitFor(() => expect(posts('/request-comments')).toHaveLength(1));
    expect(JSON.parse(String((posts('/request-comments')[0][1] as RequestInit).body))).toMatchObject({ commentKind: 'DECISION', decision: 'REJECT', body: 'Trùng đợt cao điểm' });
  });

  it('đơn đang chạy quy trình, đến lượt tôi: Duyệt trên dòng đi qua /actions của quy trình, không gọi duyệt trực tiếp', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave] },
      workflows: [{ id: 'w1', request_kind: 'LEAVE', request_id: 'l1', instance_id: 'inst-1', instance_code: 'PE-1', status: 'RUNNING', last_error: '', revision: 3 }],
    });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    await approveOnRow('l1', 'Nguyễn Văn An');
    await waitFor(() => expect(posts('/requests/LEAVE/l1/actions')).toHaveLength(1));
    expect(posts('/leave-requests/l1/approve')).toHaveLength(0);
    expect(JSON.parse(String((posts('/requests/LEAVE/l1/actions')[0][1] as RequestInit).body))).toMatchObject({ action: 'APPROVE' });
  });

  it('đơn chạy quy trình ở bước của người khác: không có nút Duyệt / Từ chối trên dòng', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave] },
      workflows: [{ id: 'w1', request_kind: 'LEAVE', request_id: 'l1', instance_id: 'inst-1', instance_code: 'PE-1', status: 'WAITING', last_error: '' }],
    });
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-PROCESSING'));
    const row = await screen.findByTestId('approval-row-l1');
    expect(within(row).queryByRole('button', { name: /^Duyệt/ })).toBeNull();
    expect(within(row).queryByRole('button', { name: /Thêm thao tác/ })).toBeNull();
    expect(within(row).getByRole('button', { name: /Xem chi tiết/ })).toBeTruthy();
  });

  it('lỗi khi duyệt trên dòng hiện ở thanh cảnh báo đầu trang', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      if (path === '/leave-requests/l1/approve') throw new HrmApiError('Đơn đã được xử lý', 409);
      return original(path, init as never);
    }) as never);
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    await approveOnRow('l1', 'Nguyễn Văn An');
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('ApprovalsScreen: duyệt hàng loạt', () => {
  it('chọn nhiều đơn: thanh ở chân bảng "Đã chọn n đơn", Duyệt hàng loạt duyệt từng đơn rồi bỏ chọn', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2', createdAt: '2026-03-02T01:00:00.000Z' }, { ...leave, id: 'l3', createdAt: '2026-03-03T01:00:00.000Z' }] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    expect(screen.queryByRole('region', { name: 'Duyệt hàng loạt' })).toBeNull();
    expect(screen.getByText(/Hiển thị 1–3 trên 3 đơn/)).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('approval-row-l1')).getByRole('checkbox'));
    fireEvent.click(within(screen.getByTestId('approval-row-l2')).getByRole('checkbox'));
    const bar = screen.getByRole('region', { name: 'Duyệt hàng loạt' });
    expect(within(bar).getByText('Đã chọn 2 đơn')).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Duyệt hàng loạt' }));
    expect(await screen.findByText('Duyệt 2 đơn đã chọn?')).toBeTruthy();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement);
    await waitFor(() => expect(posts('/leave-requests/')).toHaveLength(2));
    expect(posts('/leave-requests/l1/approve')).toHaveLength(1);
    expect(posts('/leave-requests/l2/approve')).toHaveLength(1);
    expect(posts('/leave-requests/l3/approve')).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Duyệt hàng loạt' })).toBeNull());
  });

  it('"Chọn tất cả" chọn mọi đơn duyệt được trong trang; Bỏ chọn xoá lựa chọn', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2' }] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    fireEvent.click(screen.getByLabelText('Chọn tất cả đơn được duyệt trong trang'));
    const bar = screen.getByRole('region', { name: 'Duyệt hàng loạt' });
    expect(within(bar).getByText('Đã chọn 2 đơn')).toBeTruthy();
    expect(within(bar).getByRole('button', { name: 'Từ chối' })).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Hủy chọn' }));
    expect(screen.queryByRole('region', { name: 'Duyệt hàng loạt' })).toBeNull();
  });

  it('Từ chối hàng loạt: một lý do bắt buộc áp cho mọi đơn đã chọn', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2' }, { ...leave, id: 'l3' }] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    fireEvent.click(within(screen.getByTestId('approval-row-l1')).getByRole('checkbox'));
    fireEvent.click(within(screen.getByTestId('approval-row-l3')).getByRole('checkbox'));
    fireEvent.click(within(screen.getByRole('region', { name: 'Duyệt hàng loạt' })).getByRole('button', { name: 'Từ chối' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Từ chối 2 đơn đã chọn')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    expect(posts('/leave-requests/')).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Thiếu chứng từ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() => expect(posts('/leave-requests/')).toHaveLength(2));
    expect(JSON.parse(String((posts('/leave-requests/l1/reject')[0][1] as RequestInit).body))).toEqual({ reason: 'Thiếu chứng từ' });
    expect(posts('/leave-requests/l3/reject')).toHaveLength(1);
    expect(posts('/leave-requests/l2/reject')).toHaveLength(0);
  });
});

describe('ApprovalsScreen: panel chi tiết và thanh hành động dính đáy', () => {
  it('đơn chờ tôi duyệt: đáy panel có Từ chối, Chỉnh sửa, Duyệt; ô ý kiến thu gọn "Thêm ý kiến"', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    const bar = within(panel).getByTestId('detail-actions');
    expect(within(bar).getAllByRole('button').map((x) => x.textContent?.trim())).toEqual(['Thêm ý kiến', 'Từ chối', 'Chỉnh sửa', 'Duyệt']);
    expect(within(panel).queryByRole('button', { name: /Trả lại/ })).toBeNull();
    expect(within(panel).queryByRole('button', { name: /Hoàn duyệt/ })).toBeNull();
    expect(within(panel).queryByLabelText('Ý kiến xử lý')).toBeNull();
    // Thanh đáy là khối cuối của panel (ngoài vùng cuộn), nên luôn thấy được.
    expect(panel.lastElementChild).toBe(bar);
  });

  it('duyệt từ panel kèm ý kiến: gọi duyệt rồi ghi ý kiến vào luồng trao đổi với quyết định APPROVE', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    fireEvent.click(within(panel).getByRole('button', { name: 'Thêm ý kiến' }));
    fireEvent.change(within(panel).getByLabelText('Ý kiến xử lý'), { target: { value: 'Đồng ý, nhớ bàn giao việc' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Duyệt' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement);
    await waitFor(() => expect(posts('/leave-requests/l1/approve')).toHaveLength(1));
    await waitFor(() => expect(posts('/request-comments')).toHaveLength(1));
    expect(JSON.parse(String((posts('/request-comments')[0][1] as RequestInit).body))).toEqual({
      kind: 'LEAVE',
      requestId: 'l1',
      body: 'Đồng ý, nhớ bàn giao việc',
      commentKind: 'DECISION',
      decision: 'APPROVE',
    });
  });

  it('duyệt từ panel không ý kiến thì không ghi thêm bình luận', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    fireEvent.click(within(panel).getByRole('button', { name: 'Duyệt' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement);
    await waitFor(() => expect(posts('/leave-requests/l1/approve')).toHaveLength(1));
    expect(posts('/request-comments')).toHaveLength(0);
  });

  it('từ chối từ panel: hộp thoại điền sẵn ý kiến đã gõ, bắt buộc có lý do, gọi API từ chối kèm lý do', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    fireEvent.click(within(panel).getByRole('button', { name: 'Thêm ý kiến' }));
    fireEvent.change(within(panel).getByLabelText('Ý kiến xử lý'), { target: { value: 'Trùng đợt cao điểm' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Từ chối' }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByRole('textbox') as HTMLInputElement).value).toBe('Trùng đợt cao điểm');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() => expect(posts('/leave-requests/l1/reject')).toHaveLength(1));
    expect(JSON.parse(String((posts('/leave-requests/l1/reject')[0][1] as RequestInit).body))).toEqual({ reason: 'Trùng đợt cao điểm' });
  });

  it('đơn đã duyệt: đáy panel chỉ có Hoàn duyệt (lý do bắt buộc), không có Duyệt', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [{ ...leave, status: 'APPROVED', updatedAt: '2026-11-01T00:00:00.000Z' }] } });
    render(<ApprovalsScreen />);
    fireEvent.click(await screen.findByTestId('tab-DONE'));
    const panel = await openRow('l1');
    expect(within(panel).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Từ chối' })).toBeNull();
    expect(within(panel).getByTestId('reverse-section').textContent).toContain('Không hoàn duyệt được khi kỳ lương đã chốt');
    fireEvent.click(within(panel).getByRole('button', { name: 'Hoàn duyệt' }));
    const dialog = await screen.findByRole('dialog', { name: /Hoàn duyệt/ });
    expect(dialog.textContent).toContain('quỹ phép được trả lại');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Duyệt nhầm' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Xác nhận' })).pop() as HTMLElement);
    await waitFor(() => expect(posts('/requests/leave/l1/reverse')).toHaveLength(1));
    expect(JSON.parse(String((posts('/requests/leave/l1/reverse')[0][1] as RequestInit).body))).toEqual({
      reason: 'Duyệt nhầm',
      expectedUpdatedAt: '2026-11-01T00:00:00.000Z',
    });
  });

  it('người không có quyền duyệt đơn này không thấy nút duyệt và từ chối ở dòng lẫn panel; danh sách rỗng báo đúng', async () => {
    mockActions = ['hrm.request.read'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    // Không có quyền duyệt nên đơn không thuộc "Chờ tôi duyệt": sang tab Đang xử lý.
    expect(await screen.findByText('Không có đơn nào cần bạn duyệt')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tab-PROCESSING'));
    const row = await screen.findByTestId('approval-row-l1');
    expect(within(row).queryByRole('button', { name: /^Duyệt/ })).toBeNull();
    expect(within(row).queryByRole('button', { name: /Thêm thao tác/ })).toBeNull();
    const panel = await openRow('l1');
    expect(within(panel).queryByTestId('approval-action-bar')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Duyệt' })).toBeNull();
  });
});

describe('ApprovalsScreen: không còn "Quá hạn", liên kết sâu, bộ lọc nhanh, sắp xếp', () => {
  const old = { ...leave, createdAt: '2020-01-01T00:00:00.000Z' };

  it('đơn gửi đã lâu không bị gắn nhãn hay đếm "Quá hạn"; không có tab hay thẻ Quá hạn', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [old] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    expect(document.body.textContent).not.toMatch(/Quá hạn|quá hạn/);
    expect(screen.queryByTestId('tab-OVERDUE')).toBeNull();
    expect(screen.queryByTestId('tab-card-filter')).toBeNull();
  });

  it('liên kết cũ ?tab=OVERDUE rơi về tab mặc định "Chờ tôi duyệt", không lỗi', async () => {
    mockActions = ['hrm.request.approve'];
    mockTab = 'OVERDUE';
    setup({ lists: { 'leave-requests': [old, { ...leave, id: 'l2', status: 'APPROVED' }] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    expect(screen.getByTestId('tab-MINE').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('approval-row-l2')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('?tab=DONE mở sẵn tab Đã xử lý', async () => {
    mockActions = ['hrm.request.approve'];
    mockTab = 'done';
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2', status: 'APPROVED' }] } });
    render(<ApprovalsScreen />);
    expect(await screen.findByTestId('approval-row-l2')).toBeTruthy();
    expect(screen.getByTestId('tab-DONE').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('approval-row-l1')).toBeNull();
  });

  it('liên kết sâu ?type=ot&request=<id> mở đúng đơn trong panel', async () => {
    mockActions = ['hrm.request.approve'];
    mockType = 'ot';
    window.history.pushState({}, '', '/modules/hrm/approvals?type=ot&request=o1');
    try {
      setup({ lists: { 'leave-requests': [leave], 'ot-requests': [ot] } });
      render(<ApprovalsScreen />);
      const panel = await screen.findByLabelText('Chi tiết đơn');
      await waitFor(() => expect(within(panel).getByTestId('detail-title').textContent).toBe('Tăng ca'));
      expect(window.location.search).not.toContain('request=');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('hàng thẻ thống kê: tổng chờ tôi duyệt và số đơn chờ theo từng loại; bấm thẻ lọc nhanh theo loại', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2' }], 'ot-requests': [ot] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-o1');
    const cards = screen.getAllByTestId(/^stat-card-/);
    expect(cards.map((c) => c.getAttribute('data-testid'))).toEqual([
      'stat-card-ALL',
      'stat-card-LEAVE',
      'stat-card-OT',
      'stat-card-BUSINESS_TRIP',
      'stat-card-ATTENDANCE',
      'stat-card-ABSENCE',
      'stat-card-CUSTOM',
    ]);
    expect(cards.map((c) => c.textContent)).toEqual(['3Chờ tôi duyệt', '2Nghỉ phép', '1Tăng ca', '0Công tác', '0Giải trình công', '0Vắng mặt', '0Đơn tuỳ chỉnh']);
    expect(screen.getByTestId('stat-card-ALL').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('stat-card-OT'));
    await waitFor(() => expect(screen.queryByTestId('approval-row-l1')).toBeNull());
    expect(screen.getByTestId('approval-row-o1')).toBeTruthy();
    expect(screen.getByTestId('stat-card-OT').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('stat-card-ALL').getAttribute('aria-pressed')).toBe('false');
    // Số trên thẻ không đổi theo loại đang chọn.
    expect(screen.getByTestId('stat-card-LEAVE').textContent).toBe('2Nghỉ phép');
    // Thẻ chỉ là bộ lọc loại đơn, không ép tab: sang tab Đã xử lý thì thẻ đếm đơn của tab đó (không có đơn nào), nhãn thẻ tổng
    // đổi theo tên tab; bấm thẻ tổng bỏ lọc loại và vẫn ở tab Đã xử lý.
    fireEvent.click(screen.getByTestId('tab-DONE'));
    expect(screen.getByTestId('stat-card-ALL').textContent).toBe('0Đã xử lý');
    fireEvent.click(screen.getByTestId('stat-card-ALL'));
    expect(screen.getByTestId('tab-DONE').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('stat-card-OT').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('tab-MINE'));
    expect(await screen.findByTestId('approval-row-l1')).toBeTruthy();
  });

  it('hộp "Bộ lọc" gọn: lọc theo phòng ban; chip bộ lọc đang bật xoá nhanh; bấm ra ngoài thì đóng', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave, { ...leave, id: 'l2', employeeId: 'e2' }] },
    });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l2');
    const box = openFilters();
    expect(within(box).getByText('Phòng ban')).toBeTruthy();
    expect(within(box).getByText('Bước duyệt')).toBeTruthy();
    expect(within(box).getByText('Trạng thái')).toBeTruthy();
    expect(box.className).toContain('sm:w-[320px]');
    fireEvent.click(within(box).getAllByPlaceholderText('Tất cả')[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Hành chính' }));
    await waitFor(() => expect(screen.queryByTestId('approval-row-l1')).toBeNull());
    expect(screen.getByTestId('approval-row-l2')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Bộ lọc/ }).textContent).toContain('1');
    // Bấm ra ngoài đóng hộp; chip còn lại để xoá nhanh.
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Bộ lọc nâng cao' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ lọc Hành chính' }));
    expect(await screen.findByTestId('approval-row-l1')).toBeTruthy();
  });

  it('ô tìm kiếm "Tìm theo nhân viên, lý do, phòng ban..."; khớp cả phòng ban, mã nhân viên ngầm nhưng không hiện mã', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave, { ...leave, id: 'l2', employeeId: 'e2' }] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l2');
    const box = screen.getByLabelText('Tìm đơn') as HTMLInputElement;
    expect(box.placeholder).toBe('Tìm theo nhân viên, lý do, phòng ban...');
    fireEvent.change(box, { target: { value: 'binh' } });
    await waitFor(() => expect(screen.queryByTestId('approval-row-l1')).toBeNull());
    fireEvent.change(box, { target: { value: 'ky thuat' } });
    await waitFor(() => expect(screen.queryByTestId('approval-row-l2')).toBeNull());
    expect(screen.getByTestId('approval-row-l1')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'NV001' } });
    await waitFor(() => expect(screen.queryByTestId('approval-row-l2')).toBeNull());
    expect(screen.getByTestId('approval-row-l1').textContent).not.toContain('NV001');
    expect(document.body.textContent).not.toMatch(/NV00\d/);
  });

  it('sắp xếp theo tiêu đề cột: Nhân viên, Loại đơn, Thời gian, Lý do, Trạng thái (tăng, giảm, bỏ)', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: {
        'leave-requests': [
          { ...leave, id: 'la', employeeId: 'e2', reasonName: 'Việc nhà', fromDate: '2026-05-01', toDate: '2026-05-01', createdAt: '2026-03-01T01:00:00.000Z' },
          { ...leave, id: 'lb', employeeId: 'e1', reasonName: 'Khám bệnh', fromDate: '2026-04-01', toDate: '2026-04-01', createdAt: '2026-03-03T01:00:00.000Z' },
        ],
        'ot-requests': [{ ...ot, id: 'oc', employeeId: 'e1', reasonName: 'Cuối tháng', workDate: '2026-03-10', createdAt: '2026-03-02T01:00:00.000Z' }],
      },
    });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-oc');
    const order = () => screen.getAllByTestId(/^approval-row-/).map((row) => row.getAttribute('data-testid')?.replace('approval-row-', ''));
    // Mặc định: mới gửi nhất trước.
    expect(order()).toEqual(['lb', 'oc', 'la']);
    const header = (name: string) => screen.getByRole('button', { name: `Sắp xếp theo ${name}` });
    const th = (name: string) => header(name).closest('th') as HTMLElement;
    fireEvent.click(header('Nhân viên'));
    expect(th('Nhân viên').getAttribute('aria-sort')).toBe('ascending');
    expect(order()[2]).toBe('la');
    fireEvent.click(header('Nhân viên'));
    expect(th('Nhân viên').getAttribute('aria-sort')).toBe('descending');
    expect(order()[0]).toBe('la');
    fireEvent.click(header('Nhân viên'));
    expect(th('Nhân viên').getAttribute('aria-sort')).toBe('none');
    expect(order()).toEqual(['lb', 'oc', 'la']);
    fireEvent.click(header('Loại đơn'));
    expect(order()[2]).toBe('oc');
    fireEvent.click(header('Thời gian / Thời lượng'));
    expect(order()).toEqual(['oc', 'lb', 'la']);
    fireEvent.click(header('Lý do'));
    expect(order()).toEqual(['oc', 'lb', 'la']);
    fireEvent.click(header('Lý do'));
    expect(order()).toEqual(['la', 'lb', 'oc']);
    fireEvent.click(header('Trạng thái'));
    expect(th('Trạng thái').getAttribute('aria-sort')).toBe('ascending');
  });

  it('kéo giãn cột: phím mũi tên đổi độ rộng, bấm đúp về mặc định, tiêu đề cột có tay nắm', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    const widthOf = () => (screen.getByRole('table').querySelectorAll('col')[4] as HTMLElement).style.width;
    expect(widthOf()).toBe('240px');
    const handle = screen.getByRole('separator', { name: 'Đổi độ rộng cột Lý do' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(widthOf()).toBe('256px');
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(widthOf()).toBe('224px');
    fireEvent.doubleClick(handle);
    expect(widthOf()).toBe('240px');
    // Mọi ô của bảng tự xuống dòng, không cắt chữ.
    expect(screen.getByRole('table').innerHTML).not.toContain('truncate');
  });

  it('màn Duyệt đơn không có nút "Quỹ phép" và "Tạo đơn" (dù có quyền tạo đơn và xem quỹ phép)', async () => {
    mockActions = ['hrm.request.approve', 'hrm.self.request', 'hrm.leave.read'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    expect(screen.queryByText(/Quỹ phép/)).toBeNull();
    expect(screen.queryByText(/Tạo đơn/)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    // Thanh trên chỉ có: tìm kiếm, Ngày công, Bộ lọc, làm mới.
    expect(screen.getByLabelText('Tìm đơn')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Ngày công' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Bộ lọc/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Làm mới' })).toBeTruthy();
  });
});

describe('ApprovalsScreen: nội dung (lý do và mô tả) của đơn', () => {
  const trip = { id: 't1', employeeId: 'e1', status: 'PENDING', reasonName: 'Khảo sát công trình', description: 'Đo đạc mặt bằng', destination: 'Tây Ninh', fromDate: '2026-03-05', toDate: '2026-03-06', daysCount: 2, createdAt: '2026-03-02T01:00:00.000Z' };
  const correction = { id: 'c1', employeeId: 'e2', status: 'PENDING', reasonName: 'Quên chấm công', description: 'Mất điện ở cổng', requestDate: '2026-03-04', newCheckInAt: '08:00:00', newCheckOutAt: '17:00:00', createdAt: '2026-03-02T02:00:00.000Z' };
  const custom = { id: 'x1', employeeId: 'e1', status: 'PENDING', typeName: 'Xin cấp đồng phục', reasonName: 'Đồng phục mới', description: 'Cần 2 bộ size L', createdAt: '2026-03-02T03:00:00.000Z' };

  it('mỗi dòng của mọi loại đơn hiện lý do và mô tả do người nộp nhập, xuống dòng không cắt "…"', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave], 'ot-requests': [ot], 'business-trip-requests': [trip], 'attendance-corrections': [correction], 'custom-requests': [custom] },
    });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-x1');
    const content = (id: string) => screen.getByTestId(`approval-content-${id}`).textContent;
    expect(content('l1')).toBe('Nghỉ việc riêngCó việc gia đình đột xuất');
    expect(content('o1')).toBe('Tăng ca cuối thángHoàn thiện báo cáo quý');
    expect(content('t1')).toBe('Khảo sát công trìnhĐo đạc mặt bằng');
    expect(content('c1')).toBe('Quên chấm côngMất điện ở cổng');
    expect(content('x1')).toBe('Đồng phục mớiCần 2 bộ size L');
    for (const id of ['l1', 'o1', 't1', 'c1', 'x1']) {
      const html = screen.getByTestId(`approval-content-${id}`).innerHTML;
      expect(html).not.toContain('truncate');
      expect(html).not.toContain('line-clamp');
    }
    // Công tác: thời gian, số ngày và địa điểm nằm ở dòng tóm tắt.
    expect(screen.getByTestId('approval-summary-t1').textContent).toMatch(/^05\/03(\/2026)? – 06\/03(\/2026)? · \(2 ngày\) · Tây Ninh$/);
  });

  it('đơn không có lý do lẫn mô tả hiện "Không có nội dung" (mờ) ở dòng và ở chi tiết', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [{ ...leave, reasonName: null, description: null, reason: '' }] } });
    render(<ApprovalsScreen />);
    const row = await screen.findByTestId('approval-row-l1');
    expect(within(row).getByText(/Không có nội dung/).className).toContain('text-slate-400');
    const panel = await openRow('l1');
    expect(within(panel).getByTestId('approval-detail-empty').textContent).toBe('Không có nội dung');
  });

  it('chi tiết luôn có khối "Nội dung" với lý do và mô tả, kể cả đơn nghỉ phép', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    const block = within(panel).getByRole('region', { name: 'Nội dung' });
    expect(within(block).getByTestId('approval-detail-reason').textContent).toBe('Nghỉ việc riêng');
    expect(within(block).getByTestId('approval-detail-description').textContent).toBe('Có việc gia đình đột xuất');
  });

  it('đơn tuỳ chỉnh chỉ có thông tin nhập ở các trường bổ sung thì dòng hiện các giá trị đó, không báo trống', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'custom-requests': [{ ...custom, reasonName: null, description: null, reason: '', fields: { size: 'L', soLuong: 2 } }] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-x1');
    expect(screen.getByTestId('approval-content-x1').textContent).toBe('L · 2');
  });
});

describe('ApprovalsScreen: điện thoại (màn hẹp) hiện thẻ xếp dọc thay bảng', () => {
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });

  it('thẻ có Duyệt / Từ chối đủ lớn để chạm, bấm thẻ mở hộp thoại chi tiết toàn màn hình', async () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 767px'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as never;
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    const card = await screen.findByTestId('approval-row-l1');
    expect(screen.queryByRole('table')).toBeNull();
    expect(card.tagName).toBe('LI');
    expect(within(card).getByTestId('approval-content-l1').textContent).toContain('Nghỉ việc riêng');
    expect(within(card).getByRole('button', { name: 'Duyệt đơn của Nguyễn Văn An' }).className).toContain('h-11');
    fireEvent.click(within(card).getByTestId('approval-summary-l1'));
    const modal = await screen.findByRole('dialog');
    expect(modal.className).toContain('max-sm:h-dvh');
    expect(within(modal).getByTestId('detail-title')).toBeTruthy();
  });
});

describe('ApprovalsScreen: trạng thái tải, rỗng, lỗi', () => {
  it('đang tải hiện khung chờ, xong thì hiện đơn', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    expect(screen.getByRole('status', { name: 'Đang tải danh sách đơn' })).toBeTruthy();
    await screen.findByTestId('approval-row-l1');
    expect(screen.queryByRole('status', { name: 'Đang tải danh sách đơn' })).toBeNull();
  });

  it('không có đơn nào chờ: "Không có đơn nào cần bạn duyệt"; có lọc mà không khớp: "Không có đơn nào khớp bộ lọc."', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-l1');
    fireEvent.change(screen.getByLabelText('Tìm đơn'), { target: { value: 'khong co ai ten nhu vay' } });
    expect(await screen.findByText('Không có đơn nào khớp bộ lọc.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm đơn'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('tab-DONE'));
    expect(await screen.findByText('Không có đơn nào trong tháng 03/2026.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tab-MINE'));
    await screen.findByTestId('approval-row-l1');
  });

  it('lỗi tải danh sách (không phải 403) hiện thanh cảnh báo', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': new HrmApiError('Máy chủ lỗi', 500) } });
    render(<ApprovalsScreen />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('ApprovalsScreen: trao đổi trên đơn', () => {
  const comments = [
    { id: 'c1', requestKind: 'leave', requestId: 'l1', authorUserId: 'u2', authorName: 'Trần Quản Lý', kind: 'COMMENT', decision: null, body: 'Anh Bình @Lê Văn Bình xem giúp', mentions: [{ userId: 'u3', name: 'Lê Văn Bình' }], createdAt: '2026-10-11T03:00:00.000Z', mine: false },
    { id: 'c2', requestKind: 'leave', requestId: 'l1', authorUserId: 'u9', authorName: 'Tôi', kind: 'DECISION', decision: 'REJECT', body: 'Từ chối vì trùng lịch', mentions: [], createdAt: '2026-10-11T04:00:00.000Z', mine: true },
  ];

  it('hiện luồng trao đổi, tô đậm @tên và nhãn quyết định', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] }, comments });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    const thread = await within(panel).findByTestId('thread-list');
    expect(within(thread).getByTestId('mention').textContent).toBe('@Lê Văn Bình');
    expect(within(thread).getByText('Đã từ chối')).toBeTruthy();
    expect(within(thread).getByText('Từ chối vì trùng lịch')).toBeTruthy();
    expect(paths().some((p) => p === '/request-comments?kind=LEAVE&requestId=l1')).toBe(true);
  });

  it('mở từ chuông thông báo (?request=&comment=) thì mở đúng đơn và làm nổi tin nhắn được nhắc', async () => {
    mockActions = ['hrm.request.approve'];
    window.history.pushState({}, '', '/modules/hrm/approvals?request=l1&comment=c1');
    try {
      setup({ lists: { 'leave-requests': [leave] }, comments });
      render(<ApprovalsScreen />);
      const thread = await screen.findByTestId('thread-list');
      const target = await waitFor(() => {
        const el = thread.querySelector('[data-comment-id="c1"]');
        expect(el?.getAttribute('data-highlighted')).toBe('true');
        return el as HTMLElement;
      });
      expect(within(target).getByText('Tin nhắn từ thông báo')).toBeTruthy();
      // Tin nhắn khác trong luồng không bị làm nổi.
      expect(thread.querySelector('[data-comment-id="c2"]')?.getAttribute('data-highlighted')).toBeNull();
      expect(window.location.search).not.toContain('request=');
      expect(window.location.search).not.toContain('comment=');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('gõ @ gợi ý người, chọn thì chèn @Tên và gửi kèm mentionUserIds', async () => {
    mockActions = ['hrm.request.approve'];
    setup({
      lists: { 'leave-requests': [leave] },
      comments: [],
      candidates: [{ userId: 'u3', name: 'Lê Văn Bình', employeeCode: 'NV010', department: 'Kho' }],
    });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    const box = (await within(panel).findByLabelText('Nội dung trao đổi')) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Nhờ @bi', selectionStart: 7 } });
    box.setSelectionRange(7, 7);
    fireEvent.change(box, { target: { value: 'Nhờ @bi' } });
    const option = await screen.findByRole('option', { name: /Lê Văn Bình/ });
    fireEvent.mouseDown(within(option).getByRole('button'));
    expect(box.value).toBe('Nhờ @Lê Văn Bình ');
    expect(within(panel).getByText(/Sẽ thông báo cho: Lê Văn Bình/)).toBeTruthy();
    fireEvent.change(box, { target: { value: 'Nhờ @Lê Văn Bình xem giúp' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Gửi trao đổi' }));
    await waitFor(() => expect(posts('/request-comments')).toHaveLength(1));
    expect(JSON.parse(String((posts('/request-comments')[0][1] as RequestInit).body))).toEqual({
      kind: 'LEAVE',
      requestId: 'l1',
      body: 'Nhờ @Lê Văn Bình xem giúp',
      mentionUserIds: ['u3'],
    });
    await waitFor(() => expect(box.value).toBe(''));
  });

  it('Enter gửi trao đổi, Shift+Enter không gửi, và gợi ý @ chỉ lấy người liên quan tới đơn đang mở', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] }, comments: [], candidates: [] });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    const box = (await within(panel).findByLabelText('Nội dung trao đổi')) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Cần bổ sung giấy tờ' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(posts('/request-comments')).toHaveLength(0);
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(posts('/request-comments')).toHaveLength(1));
    expect(JSON.parse(String((posts('/request-comments')[0][1] as RequestInit).body)).body).toBe('Cần bổ sung giấy tờ');
    fireEvent.change(box, { target: { value: '@' } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([path]) => String(path).includes('mention-candidates?kind=') && String(path).includes('requestId=l1')),
      ).toBe(true),
    );
  });

  it('xoá @Tên khỏi nội dung thì không nhắc người đó nữa', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] }, comments: [], candidates: [{ userId: 'u3', name: 'Lê Văn Bình', employeeCode: null, department: null }] });
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    const box = (await within(panel).findByLabelText('Nội dung trao đổi')) as HTMLTextAreaElement;
    box.setSelectionRange(3, 3);
    fireEvent.change(box, { target: { value: '@bi' } });
    fireEvent.mouseDown(within(await screen.findByRole('option')).getByRole('button'));
    fireEvent.change(box, { target: { value: 'Chỉ nhờ thôi' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Gửi trao đổi' }));
    await waitFor(() => expect(posts('/request-comments')).toHaveLength(1));
    expect(JSON.parse(String((posts('/request-comments')[0][1] as RequestInit).body)).mentionUserIds).toEqual([]);
  });

  it('không có quyền xem luồng trao đổi thì báo rõ, không vỡ màn hình', async () => {
    mockActions = ['hrm.request.approve'];
    setup({ lists: { 'leave-requests': [leave] } });
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      if (path.startsWith('/request-comments?')) throw new HrmApiError('Forbidden', 403);
      return original(path, init as never);
    }) as never);
    render(<ApprovalsScreen />);
    const panel = await openRow('l1');
    expect(await within(panel).findByText('Bạn không có quyền xem trao đổi của đơn này.')).toBeTruthy();
  });
  it('sắp xếp danh sách đơn theo thời gian tạo giảm dần chính xác dù định dạng chuỗi khác nhau', async () => {
    mockActions = ['hrm.request.approve'];
    const olderLeave = { ...leave, id: 'l-old', createdAt: 'Fri Oct 23 2026 11:00:00 GMT+0700' };
    const newerOt = { ...ot, id: 'o-new', createdAt: '2026-10-23T07:41:00.000Z' };
    setup({ lists: { 'leave-requests': [olderLeave], 'ot-requests': [newerOt] } });
    render(<ApprovalsScreen />);
    await screen.findByTestId('approval-row-o-new');
    const rows = screen.getAllByTestId(/^approval-row-/);
    expect(rows[0].getAttribute('data-testid')).toBe('approval-row-o-new');
    expect(rows[1].getAttribute('data-testid')).toBe('approval-row-l-old');
  });
});
