/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  HrmPayrollOverview,
  HrmPayrollPrecheckResult,
  HrmPayrollRunSummary,
  HrmPayrollVariableInputSheet,
} from '@enterprise-platform/contracts-hrm';
import { HrmApiError, hrmFetch } from '../hrm-api';
import PayrollRunsScreen from './payroll-runs-screen';
import { HrmTabHub } from '../ui/hrm-tab-hub';
import { HRM_HUBS } from '../hrm-hub-tabs';

jest.mock('next/navigation', () => ({
  usePathname: () => '/payroll',
  useSearchParams: () => new URLSearchParams(),
}));

let mockAllowed = new Set<string>();
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: [...mockAllowed],
    loading: false,
    error: '',
    displayName: '',
    can: (a: string) => mockAllowed.has(a),
    any: (list: readonly string[]) => list.some((a) => mockAllowed.has(a)),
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
  return { ...actual, hrmFetch: jest.fn(), downloadHrmExport: jest.fn(() => Promise.resolve()) };
});
jest.mock('../hrm-xlsx', () => ({ downloadXlsx: jest.fn() }));
jest.mock('../ui/toast', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('../ui/payroll-trace-drawer', () => ({ PayrollTraceDrawer: () => null }));
jest.mock('../ui/employee-salary-record', () => ({
  EmployeeSalaryRecord: ({ employeeName }: { employeeName: string }) => <div data-testid="salary-record">Hồ sơ lương {employeeName}</div>,
}));
jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    ...actual,
    SearchableSelect: ({
      options,
      value,
      placeholder,
      onChange,
    }: {
      options: { value: string; label: string }[];
      value: string;
      placeholder?: string;
      onChange: (value: string) => void;
    }) => (
      <select aria-label={placeholder ?? 'Lựa chọn'} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">--</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    ),
  };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;

const ALL = [
  'hrm.payroll.read',
  'hrm.payroll.period.manage',
  'hrm.payroll.calculate',
  'hrm.payroll.input',
  'hrm.payroll.submit',
  'hrm.payroll.approve',
  'hrm.payroll.finalize',
  'hrm.payroll.publish',
  'hrm.payroll.pay',
  'hrm.payroll.export',
  'hrm.payroll.reopen',
  'hrm.salary.read',
];

const runOf = (over: Partial<HrmPayrollRunSummary> = {}): HrmPayrollRunSummary => ({
  id: 'run-1',
  runNo: 1,
  runKind: 'REGULAR',
  adjustsRunId: null,
  status: 'DRAFT',
  calculationVersion: 'HRM_POLICY_V1',
  updatedAt: '2026-12-02T00:00:00.000Z',
  calculatedAt: null,
  calculatedBy: null,
  submittedAt: null,
  submittedBy: null,
  approvedAt: null,
  approvedBy: null,
  rejectedBy: null,
  rejectionReason: null,
  reviewNotes: null,
  finalizedAt: null,
  finalizedBy: null,
  employeeCount: 1,
  totalGross: 12_000_000,
  totalNet: 10_000_000,
  totalNetDelta: null,
  paidCount: 0,
  payslipCount: 0,
  ...over,
});

const overviewOf = (runs: HrmPayrollRunSummary[], scope: 'company' | 'unit' = 'company'): HrmPayrollOverview => ({
  scope,
  periods: [
    {
      id: 'period-12',
      periodCode: 'KL-2026-12',
      month: '2026-12',
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      paymentDate: '2027-01-10',
      status: runs.some((r) => r.status === 'FINALIZED') ? 'LOCKED' : 'OPEN',
      timesheetPeriodId: 'ts-12',
      updatedAt: '2026-12-01T00:00:00.000Z',
      runs,
    },
  ],
});

const TOTAL = {
  id: 'total-1',
  employee_id: 'emp-1',
  full_name: 'Nguyễn Văn An',
  department_name: 'Phòng Kỹ thuật',
  gross_salary: '12000000',
  total_allowance: '1000000',
  total_ot_pay: '0',
  total_statutory_deductions: '1050000',
  personal_income_tax: '950000',
  advance_deductions: '0',
  other_deductions: '0',
  net_salary: '10000000',
  payment_status: 'UNPAID',
};

const PRECHECK: HrmPayrollPrecheckResult = {
  periodId: 'period-12',
  month: '2026-12',
  mode: 'POLICY',
  issues: [
    { severity: 'ERROR', code: 'MISSING_KPI', employeeId: 'emp-1', employeeName: 'Nguyễn Văn An', message: 'Thiếu %KPI của khoản "Thưởng KPI"' },
    { severity: 'WARNING', code: 'MID_PERIOD_CHANGE', employeeId: 'emp-1', employeeName: 'Nguyễn Văn An', message: 'Đổi mức lương giữa kỳ' },
    { severity: 'WARNING', code: 'MISSING_POLICY', employeeId: null, employeeName: null, message: 'Thiếu chính sách' },
    { severity: 'INFO', code: 'EMPLOYEE_COUNT', employeeId: null, employeeName: null, message: '1 nhân viên trong kỳ' },
  ],
  summary: { employees: 1, errors: 1, warnings: 2, infos: 1, ready: false },
};

const SHEET: HrmPayrollVariableInputSheet = {
  month: '2026-12',
  locked: false,
  lockReason: null,
  items: [
    { payItemId: 'kpi', payItemName: 'Thưởng KPI', category: 'EARNING', kind: 'KPI', required: true },
    { payItemId: 'fuel', payItemName: 'Xăng xe', category: 'ALLOWANCE', kind: 'ACTUAL', required: false },
  ],
  rows: [
    {
      employeeId: 'emp-1',
      employeeCode: 'NV001',
      employeeName: 'Nguyễn Văn An',
      departmentName: 'Phòng Kỹ thuật',
      cells: [
        { payItemId: 'kpi', applicable: true, kind: 'KPI', required: true, value: null, note: null, updatedAt: null },
        { payItemId: 'fuel', applicable: true, kind: 'ACTUAL', required: false, value: null, note: null, updatedAt: null },
      ],
    },
  ],
};

type Handler = (body: unknown) => unknown;
let routes: Record<string, unknown | Handler> = {};
const calls: { method: string; path: string; body: unknown }[] = [];

function setup(overview: HrmPayrollOverview, extra: Record<string, unknown | Handler> = {}) {
  routes = {
    'GET /payroll-overview': overview,
    'GET /payroll-sod-settings': { separateCalcFinalize: false, separateFinalizePublish: false, requireReview: true, separateCalcApprove: true, enforced: true },
    'GET /payroll-periods/period-12/precheck': PRECHECK,
    'GET /payroll-variable-inputs?month=2026-12': SHEET,
    'GET /payroll-runs/run-1/totals': [TOTAL],
    'GET /payroll-runs/run-1/items': [],
    ...extra,
  };
  calls.length = 0;
  fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const route = routes[`${method} ${path}`];
    if (route === undefined) return { data: [] };
    const value = typeof route === 'function' ? (route as Handler)(body) : route;
    if (value instanceof Error) throw value;
    return { data: value };
  }) as never);
}

const posted = (path: string) => calls.filter((c) => c.method !== 'GET' && c.path === path);

const goStep = (label: string) =>
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Các bước lập bảng lương' })).getByRole('button', { name: new RegExp(label) }));

async function openPeriod() {
  fireEvent.click(await screen.findByText('Tháng 12/2026'));
  return screen.findByTestId('payroll-period-detail');
}

beforeEach(() => {
  fetchMock.mockReset();
  mockAllowed = new Set(ALL);
});

describe('Bảng lương: danh sách kỳ theo tháng', () => {
  it('hiện tháng, trạng thái tiếng Việt, số người, tổng thực lĩnh, người tính/duyệt/chốt, không có cột mã', async () => {
    setup(
      overviewOf([
        runOf({
          status: 'FINALIZED',
          finalizedAt: '2026-12-05T00:00:00Z',
          calculatedBy: { userId: 'u1', name: 'Kế toán Lan' },
          approvedBy: { userId: 'u2', name: 'Giám đốc Minh' },
          finalizedBy: { userId: 'u3', name: 'Kế toán trưởng Hà' },
        }),
        runOf({ id: 'run-2', runNo: 2, runKind: 'ADJUSTMENT', status: 'CALCULATED' }),
      ]),
    );
    render(<PayrollRunsScreen />);
    const table = await screen.findByTestId('payroll-periods');
    expect(await within(table).findByText('Tháng 12/2026')).toBeTruthy();
    expect(within(table).getByText('Đang điều chỉnh: đã tính')).toBeTruthy();
    expect(within(table).getByText(/10\.000\.000/)).toBeTruthy();
    expect(within(table).getByText('Tính: Kế toán Lan · Duyệt: Giám đốc Minh · Chốt: Kế toán trưởng Hà')).toBeTruthy();
    expect(within(table).getByText('1 lần')).toBeTruthy();
    expect(within(table).queryByText('KL-2026-12')).toBeNull();
    expect(screen.getByRole('button', { name: /Lập bảng lương tháng/ })).toBeTruthy();
  });

  it('chỉ có quyền xem: không có nút lập bảng lương', async () => {
    mockAllowed = new Set(['hrm.payroll.read']);
    setup({ scope: 'company', periods: [] });
    render(<PayrollRunsScreen />);
    expect(await screen.findByText('Chưa có bảng lương nào')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Lập bảng lương tháng/ })).toBeNull();
  });

  it('trong trang Tiền lương, tab Bảng lương (tab mặc định) vẫn hiện thanh tab đủ để vào Thiết lập', async () => {
    mockAllowed = new Set([...ALL, 'hrm.payroll.configure']);
    setup({ scope: 'company', periods: [] });
    const tabs = HRM_HUBS['/payroll'].map((tab) => ({ ...tab, Screen: tab.id === 'runs' ? PayrollRunsScreen : () => null }));
    render(<HrmTabHub tabs={tabs} tabsInHeader />);
    expect(await screen.findByText('Chưa có bảng lương nào')).toBeTruthy();
    const tablist = screen.getByRole('tablist');
    expect(within(tablist).getByRole('tab', { name: 'Thiết lập' }).getAttribute('href')).toBe('/payroll?view=setup');
  });

  it('lập bảng lương tháng: chỉ chọn tháng công đã khoá, tạo kỳ và lần tính trong một thao tác', async () => {
    setup({ scope: 'company', periods: [] }, {
      'GET /payroll-periods/eligible-timesheets': [{ id: 'ts-12', periodCode: 'BC-12', fromDate: '2026-12-01', toDate: '2026-12-31' }],
      'POST /payroll-periods': { id: 'period-12' },
      'POST /payroll-periods/period-12/runs': { id: 'run-1' },
    });
    render(<PayrollRunsScreen />);
    fireEvent.click((await screen.findAllByRole('button', { name: /Lập bảng lương tháng/ }))[0]);
    const dialog = await screen.findByRole('dialog');
    const month = await within(dialog).findByRole('combobox', { name: 'Chọn tháng' });
    await waitFor(() => expect(within(month).getByText('Tháng 12/2026')).toBeTruthy());
    fireEvent.change(month, { target: { value: 'ts-12' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lập bảng lương' }));
    await waitFor(() => expect(posted('/payroll-periods/period-12/runs')).toHaveLength(1));
    expect(posted('/payroll-periods')[0].body).toEqual({
      periodCode: 'KL-2026-12',
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      paymentDate: '2027-01-10',
      timesheetPeriodId: 'ts-12',
    });
  });
});

describe('Bảng lương: các bước của một kỳ', () => {
  it('bước Kiểm tra nhóm theo mức, có lối sửa nhanh: mở hồ sơ lương, sang bước Nhập phát sinh', async () => {
    setup(overviewOf([runOf()]));
    render(<PayrollRunsScreen />);
    await openPeriod();
    const check = await screen.findByTestId('payroll-step-check');
    expect(await within(check).findByText('Lỗi (phải sửa trước khi tính) (1)')).toBeTruthy();
    expect(within(check).getByText('Cảnh báo (nên xem lại) (2)')).toBeTruthy();
    expect(within(check).getByRole('link', { name: 'Mở Chính sách lương' }).getAttribute('href')).toBe('/payroll?view=policies');
    fireEvent.click(within(check).getByRole('button', { name: 'Mở hồ sơ lương' }));
    expect(await screen.findByTestId('salary-record')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(screen.queryByTestId('salary-record')).toBeNull());
    fireEvent.click(within(check).getByRole('button', { name: 'Nhập phát sinh' }));
    await waitFor(() => expect(screen.getByTestId('payroll-step-inputs').closest('[hidden]')).toBeNull());
  });

  it('bảng nhập: ô tiền định dạng 10.000 khi gõ, lưu theo lô chỉ ô đã đổi', async () => {
    setup(overviewOf([runOf()]), {
      'PUT /payroll-variable-inputs': { month: '2026-12', saved: 2, deleted: 0, invalidatedRuns: 0 },
    });
    render(<PayrollRunsScreen />);
    await openPeriod();
    goStep('Nhập phát sinh');
    const fuel = (await screen.findByLabelText('Xăng xe của Nguyễn Văn An')) as HTMLInputElement;
    fireEvent.change(fuel, { target: { value: '1200000' } });
    expect(fuel.value).toBe('1.200.000');
    fireEvent.change(screen.getByLabelText('Thưởng KPI của Nguyễn Văn An'), { target: { value: '85' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu (2)' }));
    await waitFor(() => expect(posted('/payroll-variable-inputs')).toHaveLength(1));
    expect(posted('/payroll-variable-inputs')[0].body).toEqual({
      month: '2026-12',
      rows: [
        { employeeId: 'emp-1', payItemId: 'fuel', value: 1200000 },
        { employeeId: 'emp-1', payItemId: 'kpi', value: 85 },
      ],
    });
  });

  it('bảng nhập khoá khi tháng đã chốt (không có lần điều chỉnh mở): không có ô nhập, hiện lý do', async () => {
    setup(overviewOf([runOf()]), {
      'GET /payroll-variable-inputs?month=2026-12': { ...SHEET, locked: true, lockReason: 'Tháng 12/2026 đã chốt lương' },
    });
    render(<PayrollRunsScreen />);
    await openPeriod();
    goStep('Nhập phát sinh');
    expect(await screen.findByText('Tháng 12/2026 đã chốt lương')).toBeTruthy();
    expect(screen.queryByLabelText('Xăng xe của Nguyễn Văn An')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Lưu/ })).toBeNull();
  });

  it('không có quyền nhập: bảng nhập chỉ đọc', async () => {
    mockAllowed = new Set(ALL.filter((a) => a !== 'hrm.payroll.input'));
    setup(overviewOf([runOf()]));
    render(<PayrollRunsScreen />);
    await openPeriod();
    goStep('Nhập phát sinh');
    expect(await screen.findByText(/Bạn chỉ xem được số nhập/)).toBeTruthy();
    expect(screen.queryByLabelText('Xăng xe của Nguyễn Văn An')).toBeNull();
  });

  it('Tính lương: hiện lỗi gộp từng nhân viên; bấm một người mở diễn giải và hồ sơ lương', async () => {
    const aggregated = new HrmApiError('Không tính được lương cho 2 nhân viên', 400, 'HRM_PAYROLL_EMPLOYEE_ERRORS', {
      errors: [{ message: 'Nguyễn Văn An: Thiếu %KPI' }, { message: 'Trần Thị Bình: Thiếu hồ sơ lương' }],
    });
    setup(overviewOf([runOf({ status: 'CALCULATED', calculatedAt: '2026-12-02T00:00:00Z' })]), {
      'POST /payroll-runs/run-1/calculate': () => aggregated,
      'GET /payroll-runs/run-1/items': [
        {
          id: 'i1',
          tenantId: 't',
          payrollRunId: 'run-1',
          employeeId: 'emp-1',
          itemCode: 'BASE',
          itemType: 'EARNING',
          description: 'Lương theo công',
          quantity: 1,
          rate: 0,
          amount: 11_000_000,
          sourceType: 'FORMULA',
          calculationSnapshot: { explanation: 'Mức hồ sơ lương × công hưởng lương / công chuẩn', inputs: { WORKDAY_UNITS: 22 } },
          createdAt: '',
          updatedAt: '',
        },
      ],
    });
    render(<PayrollRunsScreen />);
    await openPeriod();
    goStep('Tính lương');
    const step = await screen.findByTestId('payroll-step-calculate');
    fireEvent.click(within(step).getByRole('button', { name: 'Tính lại' }));
    expect(await screen.findByText('Không tính được lương cho 2 nhân viên:')).toBeTruthy();
    expect(screen.getByText('Trần Thị Bình: Thiếu hồ sơ lương')).toBeTruthy();
    const results = within(step).getByTestId('payroll-results');
    expect(within(results).getByText('22')).toBeTruthy();
    fireEvent.click(within(results).getByText('Nguyễn Văn An'));
    const explain = await screen.findByTestId('payroll-explain');
    expect(within(explain).getByText('Mức hồ sơ lương × công hưởng lương / công chuẩn')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Hồ sơ lương' }));
    expect(await screen.findByTestId('salary-record')).toBeTruthy();
  });

  it('không có quyền tính: không có nút Tính lương', async () => {
    mockAllowed = new Set(['hrm.payroll.read']);
    setup(overviewOf([runOf({ status: 'CALCULATED' })]));
    render(<PayrollRunsScreen />);
    await openPeriod();
    goStep('Tính lương');
    const step = await screen.findByTestId('payroll-step-calculate');
    expect(within(step).queryByRole('button', { name: /Tính lại|Tính lương/ })).toBeNull();
  });

  it('Duyệt: đã tính thì Gửi duyệt (quyền submit); chờ duyệt thì Duyệt / Từ chối kèm lý do (quyền approve)', async () => {
    setup(overviewOf([runOf({ status: 'CALCULATED', calculatedBy: { userId: 'u1', name: 'Kế toán Lan' }, calculatedAt: '2026-12-02T00:00:00Z' })]), {
      'POST /payroll-runs/run-1/submit': runOf({ status: 'IN_REVIEW' }),
    });
    const { unmount } = render(<PayrollRunsScreen />);
    await openPeriod();
    const review = await screen.findByTestId('payroll-step-review');
    expect(within(review).getByTestId('payroll-review-trail').textContent).toContain('Kế toán Lan');
    expect(within(review).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    fireEvent.click(within(review).getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(posted('/payroll-runs/run-1/submit')).toHaveLength(1));
    unmount();

    setup(overviewOf([runOf({ status: 'IN_REVIEW' })]), { 'POST /payroll-runs/run-1/reject': runOf({ status: 'REJECTED' }) });
    render(<PayrollRunsScreen />);
    await openPeriod();
    const inReview = await screen.findByTestId('payroll-step-review');
    expect(within(inReview).queryByRole('button', { name: 'Gửi duyệt' })).toBeNull();
    expect(within(inReview).getByRole('button', { name: 'Duyệt' })).toBeTruthy();
    fireEvent.click(within(inReview).getByRole('button', { name: 'Từ chối' }));
    const reason = await screen.findByLabelText(/Lý do trả lại/);
    const confirm = screen.getByRole('button', { name: 'Trả lại' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(reason, { target: { value: 'Thiếu thưởng tháng' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(posted('/payroll-runs/run-1/reject')).toHaveLength(1));
    expect(posted('/payroll-runs/run-1/reject')[0].body).toMatchObject({ reason: 'Thiếu thưởng tháng' });
  });

  it('người chỉ có quyền gửi duyệt không thấy Duyệt/Từ chối khi bảng đang chờ duyệt', async () => {
    mockAllowed = new Set(['hrm.payroll.read', 'hrm.payroll.submit']);
    setup(overviewOf([runOf({ status: 'IN_REVIEW' })]));
    render(<PayrollRunsScreen />);
    await openPeriod();
    const review = await screen.findByTestId('payroll-step-review');
    expect(within(review).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(within(review).queryByRole('button', { name: 'Từ chối' })).toBeNull();
    expect(within(review).getByText('Đang chờ người có quyền duyệt bảng lương.')).toBeTruthy();
  });

  it('Chốt: đã duyệt thì chốt được; đã chốt thì phát hành, xuất, ghi nhận chi trả từng người và mở điều chỉnh', async () => {
    setup(overviewOf([runOf({ status: 'APPROVED' })]), { 'POST /payroll-runs/run-1/finalize': runOf({ status: 'FINALIZED' }) });
    const { unmount } = render(<PayrollRunsScreen />);
    await openPeriod();
    const step = await screen.findByTestId('payroll-step-finalize');
    fireEvent.click(within(step).getByRole('button', { name: 'Chốt bảng lương' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chốt' }));
    await waitFor(() => expect(posted('/payroll-runs/run-1/finalize')).toHaveLength(1));
    unmount();

    setup(overviewOf([runOf({ status: 'FINALIZED', finalizedAt: '2026-12-05T00:00:00Z' })]), {
      'POST /payroll-totals/total-1/record-payment': { id: 'total-1' },
      'POST /payroll-runs/run-1/adjustment-runs': runOf({ id: 'run-2', runNo: 2, runKind: 'ADJUSTMENT' }),
    });
    render(<PayrollRunsScreen />);
    await openPeriod();
    const done = await screen.findByTestId('payroll-step-finalize');
    expect(within(done).getByRole('button', { name: 'Phát hành phiếu lương' })).toBeTruthy();
    expect(within(done).getByRole('button', { name: 'Xuất chi trả' })).toBeTruthy();
    expect(within(done).queryByRole('button', { name: 'Chốt bảng lương' })).toBeNull();
    fireEvent.click(await within(done).findByRole('button', { name: 'Ghi nhận chi trả cho Nguyễn Văn An' }));
    fireEvent.change(await screen.findByLabelText(/Mã chứng từ chi trả/), { target: { value: 'UNC-001' } });
    const confirmPay = screen.getAllByRole('button', { name: 'Ghi nhận' });
    fireEvent.click(confirmPay[confirmPay.length - 1]);
    await waitFor(() => expect(posted('/payroll-totals/total-1/record-payment')[0]?.body).toEqual({ reference: 'UNC-001' }));

    await waitFor(() => expect((screen.getByRole('button', { name: 'Mở điều chỉnh' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Mở điều chỉnh' }));
    fireEvent.change(await screen.findByLabelText(/Lý do điều chỉnh/), { target: { value: 'Bổ sung thưởng' } });
    const reopen = screen.getAllByRole('button', { name: 'Mở điều chỉnh' });
    fireEvent.click(reopen[reopen.length - 1]);
    await waitFor(() => expect(posted('/payroll-runs/run-1/adjustment-runs')[0]?.body).toEqual({ reason: 'Bổ sung thưởng' }));
  });

  it('không có quyền chốt/phát hành/chi trả: bước 5 không có nút ghi', async () => {
    mockAllowed = new Set(['hrm.payroll.read']);
    setup(overviewOf([runOf({ status: 'FINALIZED', finalizedAt: '2026-12-05T00:00:00Z' })]));
    render(<PayrollRunsScreen />);
    await openPeriod();
    const step = await screen.findByTestId('payroll-step-finalize');
    for (const name of ['Phát hành phiếu lương', 'Xuất chi trả', 'Mở điều chỉnh']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(within(step).queryByRole('button', { name: /Ghi nhận/ })).toBeNull();
  });

  it('lần điều chỉnh: bảng kết quả có cột Chênh lệch so với bản chốt trước', async () => {
    setup(
      overviewOf([
        runOf({ status: 'FINALIZED', finalizedAt: '2026-12-05T00:00:00Z' }),
        runOf({ id: 'run-2', runNo: 2, runKind: 'ADJUSTMENT', adjustsRunId: 'run-1', status: 'CALCULATED' }),
      ]),
      {
        'GET /payroll-runs/run-2/totals': [{ ...TOTAL, id: 'total-2', net_salary: '10200000' }],
        'GET /payroll-runs/run-2/items': [],
      },
    );
    render(<PayrollRunsScreen />);
    await openPeriod();
    goStep('Tính lương');
    const results = await screen.findByTestId('payroll-results');
    expect(within(results).getByText('Chênh lệch')).toBeTruthy();
    await waitFor(() => expect(within(results).getByText(/\+200\.000/)).toBeTruthy());
  });
});

describe('Bảng lương: xem theo đơn vị (hrm.payroll.read.unit)', () => {
  it('chỉ xem kết quả đã chốt, không có thanh bước và nút ghi', async () => {
    mockAllowed = new Set(['hrm.payroll.read.unit']);
    setup(overviewOf([runOf({ status: 'FINALIZED', finalizedAt: '2026-12-05T00:00:00Z' })], 'unit'));
    render(<PayrollRunsScreen />);
    expect(screen.queryByText(/Mỗi tháng đi lần lượt/)).toBeNull();
    await openPeriod();
    expect(await screen.findByTestId('payroll-unit-results')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Các bước lập bảng lương' })).toBeNull();
    for (const name of [/Tính/, /Gửi duyệt/, /Chốt/, /Phát hành/, /Ghi nhận/, /Mở điều chỉnh/, /Huỷ lần tính/])
      expect(screen.queryByRole('button', { name })).toBeNull();
    expect(calls.some((c) => c.path.includes('precheck') || c.path.includes('payroll-variable-inputs'))).toBe(false);
  });

  it('không có quyền xem nào: báo cần quyền, không gọi API', () => {
    mockAllowed = new Set(['hrm.payroll.calculate']);
    setup(overviewOf([]));
    render(<PayrollRunsScreen />);
    expect(screen.getByText(/chưa có quyền xem bảng lương/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
