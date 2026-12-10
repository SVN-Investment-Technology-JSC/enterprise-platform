/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HrmApiError, hrmFetch } from '../hrm-api';
import { localToday } from '../hrm-salary-api';
import SalaryOverviewScreen from './salary-overview-screen';
import MySalaryScreen from './my-salary-screen';

const mockActions = new Set<string>();
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: [...mockActions],
    loading: false,
    error: '',
    displayName: '',
    can: (p: string) => mockActions.has(p),
    any: (list: readonly string[]) => list.some((p) => mockActions.has(p)),
  }),
}));

jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn() };
});

let mockQuery = new URLSearchParams('view=salaries');
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
  useSearchParams: () => mockQuery,
  usePathname: () => '/payroll',
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
}));

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const EMP = '11111111-1111-4111-8111-111111111111';

const shift = (days: number) => {
  const d = new Date(`${localToday()}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
};

const overviewRow = {
  employeeId: EMP,
  employeeCode: 'NV001',
  fullName: 'Nguyễn Văn An',
  departmentId: 'd1',
  departmentName: 'Phòng Kế toán',
  positionName: 'Kế toán viên',
  employmentStatus: 'OFFICIAL',
  current: { profileId: 'p1', baseSalary: 12_000_000, salaryType: 'GROSS', currency: 'VND', effectiveFrom: shift(-30), effectiveTo: null },
  upcoming: { profileId: 'p2', baseSalary: 15_000_000, salaryType: 'GROSS', currency: 'VND', effectiveFrom: shift(10), effectiveTo: null },
};

const profiles = [
  {
    id: 'p2',
    tenantId: 't',
    employeeId: EMP,
    salaryType: 'GROSS',
    baseSalary: 15_000_000,
    currency: 'VND',
    changeReason: 'Tăng lương định kỳ',
    effectiveFrom: shift(10),
    effectiveTo: null,
    status: 'ACTIVE',
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'p1',
    tenantId: 't',
    employeeId: EMP,
    salaryType: 'GROSS',
    baseSalary: 12_000_000,
    currency: 'VND',
    changeReason: 'Hết thử việc',
    effectiveFrom: shift(-30),
    effectiveTo: shift(9),
    // Hồ sơ đang áp dụng đã bị chuyển SUPERSEDED khi tạo thay đổi tương lai: vẫn phải hiện là mức đang áp dụng.
    status: 'SUPERSEDED',
    createdAt: '',
    updatedAt: '',
  },
];

const payrollMonths = [
  {
    periodId: 'k11',
    periodCode: 'KL-2026-11',
    fromDate: '2026-11-01',
    toDate: '2026-11-30',
    paymentDate: '2026-12-05',
    periodStatus: 'OPEN',
    runId: 'r11',
    runNo: 2,
    runStatus: 'IN_REVIEW',
    paidWorkdays: 21.5,
    standardWorkdays: 22,
    grossSalary: 13_000_000,
    totalAllowance: 0,
    totalOtPay: 0,
    bonusAmount: 1_000_000,
    totalDeductions: 1_260_000,
    netSalary: 11_740_000,
    paymentStatus: 'UNPAID',
    items: [
      { itemType: 'EARNING', description: 'Lương theo công', amount: 12_000_000, manual: false },
      { itemType: 'EARNING', description: 'Thưởng doanh số', amount: 1_000_000, manual: true },
      { itemType: 'STATUTORY_DEDUCTION', description: 'Bảo hiểm bắt buộc', amount: 1_260_000, manual: false },
    ],
  },
];

const KPI_ITEM = '55555555-5555-4555-8555-555555555555';
const BONUS_ITEM = '66666666-6666-4666-8666-666666666666';
let variableYear: unknown = null;
const yearData = {
  employeeId: EMP,
  year: '2026',
  items: [
    { payItemId: KPI_ITEM, payItemName: 'Thưởng KPI', category: 'EARNING', kind: 'KPI' },
    { payItemId: BONUS_ITEM, payItemName: 'Thưởng nóng', category: 'EARNING', kind: 'ACTUAL' },
  ],
  months: [
    {
      month: '2026-10',
      locked: true,
      lockReason: 'Tháng 10/2026 đã chốt lương; số nhập đã dùng được giữ nguyên.',
      cells: [{ payItemId: BONUS_ITEM, applicable: true, kind: 'ACTUAL', required: false, value: 2_000_000, note: null, updatedAt: '' }],
    },
    {
      month: '2026-11',
      locked: false,
      lockReason: null,
      cells: [
        { payItemId: KPI_ITEM, applicable: true, kind: 'KPI', required: true, value: null, note: null, updatedAt: null },
        { payItemId: BONUS_ITEM, applicable: true, kind: 'ACTUAL', required: false, value: 500_000, note: 'Dự án A', updatedAt: '' },
      ],
    },
  ],
};

beforeEach(() => {
  variableYear = yearData;
  mockActions.clear();
  mockQuery = new URLSearchParams('view=salaries');
  mockReplace.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation((async (path: string) => {
    if (path.startsWith('/salary-overview'))
      return {
        data: [overviewRow],
        meta: { page: 1, pageSize: 30, total: 1, scope: 'company', asOf: localToday(), units: [{ id: 'd1', name: 'Phòng Kế toán' }] },
      };
    if (path === `/employees/${EMP}/salary-profiles`) return { data: profiles };
    if (path.startsWith('/salary-profiles/')) return { data: { cancelledId: 'p2', reopenedId: 'p1' } };
    if (path === `/employees/${EMP}/payroll-history`) return { data: { scope: 'company', months: payrollMonths } };
    if (path.startsWith(`/employees/${EMP}/variable-inputs/year?year=`)) {
      if (variableYear instanceof Error) throw variableYear;
      return { data: variableYear };
    }
    if (path === '/payroll-variable-inputs') return { data: { month: '2026-11', saved: 2, deleted: 0, invalidatedRuns: 1 } };
    if (path === '/my-salary')
      return {
        data: {
          asOf: localToday(),
          current: { baseSalary: 12_000_000, salaryType: 'NET', currency: 'VND', effectiveFrom: '2026-01-01', effectiveTo: null, gradeName: null, stepNo: null, changeReason: 'Hết thử việc' },
          upcoming: null,
          history: [
            { baseSalary: 12_000_000, salaryType: 'NET', currency: 'VND', effectiveFrom: '2026-01-01', effectiveTo: null, gradeName: null, stepNo: null, changeReason: 'Hết thử việc' },
            { baseSalary: 9_000_000, salaryType: 'NET', currency: 'VND', effectiveFrom: '2025-10-01', effectiveTo: '2025-12-31', gradeName: 'Ngạch A', stepNo: 1, changeReason: null },
          ],
        },
      };
    throw new Error(`Unexpected request ${path}`);
  }) as never);
});

const overviewCalls = () => fetchMock.mock.calls.map(([p]) => String(p)).filter((p) => p.startsWith('/salary-overview'));

describe('Mức lương nhân viên', () => {
  it('hiện mức đang áp dụng, loại tiếng Việt, thay đổi sắp tới; không có cột mã nhân viên', async () => {
    mockActions.add('hrm.salary.read');
    render(<SalaryOverviewScreen />);
    const table = await screen.findByTestId('salary-overview-table');
    await within(table).findByText('Nguyễn Văn An');
    expect(within(table).getByText(/12\.000\.000/)).toBeTruthy();
    expect(within(table).getByText('Gross (trước thuế)')).toBeTruthy();
    expect(within(table).getByText(/15\.000\.000/)).toBeTruthy();
    expect(within(table).queryByText('NV001')).toBeNull();
    expect(within(table).queryByText(EMP)).toBeNull();
    expect(overviewCalls()[0]).toBe('/salary-overview?page=1&pageSize=30');
  });

  it('sắp xếp theo cột gửi lên máy chủ; bấm dòng mở lịch sử lương', async () => {
    mockActions.add('hrm.salary.read');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByRole('button', { name: /Mức lương hiện hành/ }));
    await waitFor(() => expect(overviewCalls().at(-1)).toContain('sort=salary&direction=asc'));
    fireEvent.click(screen.getByText('Nguyễn Văn An'));
    expect(mockReplace).toHaveBeenCalledWith(`/payroll?view=salaries&employee=${EMP}`, { scroll: false });
  });

  it('lịch sử: mức đang áp dụng theo ngày, chỉ người quản lý lương thấy nút đổi và huỷ lần mới nhất (có lý do)', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    const history = await screen.findByTestId('salary-history');
    await within(history).findByText('Tăng lương định kỳ');
    expect(within(history).getByText('Sắp áp dụng')).toBeTruthy();
    expect(within(history).getByText('Đang áp dụng')).toBeTruthy();
    expect(within(history).getByRole('button', { name: /Thay đổi lương/ })).toBeTruthy();
    const cancelButtons = within(history).getAllByRole('button', { name: /Huỷ thay đổi/ });
    expect(cancelButtons).toHaveLength(1);
    fireEvent.click(cancelButtons[0]);
    fireEvent.change(await screen.findByLabelText(/Lý do huỷ/), { target: { value: 'Nhập sai mức lương' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Huỷ thay đổi' }).at(-1) as HTMLElement);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/salary-profiles/p2/cancel',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ reason: 'Nhập sai mức lương' }) }),
      ),
    );
  });

  it('người chỉ xem lương không có nút đổi hay huỷ', async () => {
    mockActions.add('hrm.salary.read.unit');
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    const history = await screen.findByTestId('salary-history');
    await within(history).findByText('Tăng lương định kỳ');
    expect(within(history).queryByRole('button', { name: /Thay đổi lương/ })).toBeNull();
    expect(within(history).queryByRole('button', { name: /Huỷ thay đổi/ })).toBeNull();
  });

  it('form đổi lương: ô tiền tự thêm dấu chấm, ghi rõ độc lập với quyết định, gửi đúng dữ liệu', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    const history = await screen.findByTestId('salary-history');
    await within(history).findByText('Tăng lương định kỳ');
    fireEvent.click(within(history).getByRole('button', { name: /Thay đổi lương/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thay đổi lương' });
    expect(dialog.textContent).toContain('độc lập với quyết định nhân sự');
    const amount = within(dialog).getByLabelText('Mức lương mới') as HTMLInputElement;
    fireEvent.change(amount, { target: { value: '16000000' } });
    expect(amount.value).toBe('16.000.000');
    fireEvent.change(within(dialog).getByPlaceholderText(/Tăng lương định kỳ/), { target: { value: 'Điều chỉnh theo thị trường' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi lương' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/employees/${EMP}/salary-profiles`, expect.objectContaining({ method: 'POST' })));
    const call = fetchMock.mock.calls.find(([p, init]) => p === `/employees/${EMP}/salary-profiles` && init?.method === 'POST');
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      baseSalary: 16_000_000,
      changeReason: 'Điều chỉnh theo thị trường',
      effectiveFrom: shift(1),
    });
  });
});

describe('Thay đổi lương: tăng theo %', () => {
  async function openDialog() {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    const history = await screen.findByTestId('salary-history');
    await within(history).findByText('Tăng lương định kỳ');
    fireEvent.click(within(history).getByRole('button', { name: /Thay đổi lương/ }));
    return screen.findByRole('dialog', { name: 'Thay đổi lương' });
  }

  it('không còn ô ngạch, bậc; hiện mức hiện tại, nhập % thì mức mới tự tính, gõ mức mới thì % tự cập nhật, gửi không kèm ngạch bậc', async () => {
    const dialog = await openDialog();
    expect(within(dialog).queryByText(/Ngạch|Bậc lương/)).toBeNull();
    expect(within(dialog).getByTestId('salary-current').textContent).toContain('15.000.000');
    const pct = within(dialog).getByLabelText('Tăng theo phần trăm') as HTMLInputElement;
    const delta = within(dialog).getByLabelText('Tăng thêm số tiền') as HTMLInputElement;
    const amount = within(dialog).getByLabelText('Mức lương mới') as HTMLInputElement;
    fireEvent.change(pct, { target: { value: '10' } });
    expect(amount.value).toBe('16.500.000');
    expect(delta.value).toBe('1.500.000');
    // Sửa ngược: gõ mức mới thì % và số tiền tăng tự cập nhật.
    fireEvent.change(amount, { target: { value: '15450000' } });
    expect(amount.value).toBe('15.450.000');
    expect(pct.value).toBe('3');
    expect(delta.value).toBe('450.000');
    fireEvent.change(within(dialog).getByPlaceholderText(/Tăng lương định kỳ/), { target: { value: 'Tăng 3%' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi lương' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/employees/${EMP}/salary-profiles`, expect.objectContaining({ method: 'POST' })));
    const call = fetchMock.mock.calls.find(([p, init]) => p === `/employees/${EMP}/salary-profiles` && init?.method === 'POST');
    const body = JSON.parse(String(call?.[1]?.body));
    expect(body).toMatchObject({ baseSalary: 15_450_000, changeReason: 'Tăng 3%' });
    expect(body).not.toHaveProperty('salaryGradeId');
    expect(body).not.toHaveProperty('salaryStepId');
    expect(fetchMock).not.toHaveBeenCalledWith('/salary-grades');
  });

  it('% có phần thập phân (dấu phẩy) và số âm đều tính đúng', async () => {
    const dialog = await openDialog();
    const pct = within(dialog).getByLabelText('Tăng theo phần trăm') as HTMLInputElement;
    const amount = within(dialog).getByLabelText('Mức lương mới') as HTMLInputElement;
    fireEvent.change(pct, { target: { value: '2,5' } });
    expect(amount.value).toBe('15.375.000');
    fireEvent.change(pct, { target: { value: '-10' } });
    expect(amount.value).toBe('13.500.000');
  });
});

describe('Hồ sơ lương nhân viên (dùng chung cho Tiền lương và hồ sơ nhân viên)', () => {
  it('người có quyền bảng lương thấy bảng lương theo tháng, xem chi tiết từng tháng và thưởng, phát sinh', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.payroll.read');
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    const months = await screen.findByTestId('employee-payroll-months');
    await within(months).findByText('11/2026');
    expect(within(months).getByText('21,5 / 22')).toBeTruthy();
    expect(within(months).getByText('Chờ duyệt')).toBeTruthy();
    expect(within(months).getByText(/11\.740\.000/)).toBeTruthy();
    fireEvent.click(within(months).getByText('11/2026'));
    const detail = await screen.findByTestId('employee-payroll-month-detail');
    expect(within(detail).getByText('Bảo hiểm bắt buộc')).toBeTruthy();
    const bonus = screen.getByRole('region', { name: 'Thưởng và phát sinh theo tháng' });
    expect(within(bonus).getByText('Thưởng doanh số')).toBeTruthy();
    expect(within(bonus).queryByText('Lương theo công')).toBeNull();
  });

  it('không có quyền bảng lương thì không gọi API bảng lương và không hiện mục đó', async () => {
    mockActions.add('hrm.salary.read');
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    await screen.findByTestId('salary-history');
    expect(screen.queryByTestId('employee-payroll-months')).toBeNull();
    expect(fetchMock.mock.calls.some(([p]) => String(p).includes('payroll-history'))).toBe(false);
  });
});

describe('Thưởng và phát sinh theo tháng (hồ sơ lương nhân viên)', () => {
  const open = async () => {
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    return screen.findByTestId('employee-variable-inputs');
  };

  it('người xem bảng lương: bảng tháng × khoản, chỉ đọc; tháng đã chốt có nhãn khoá và câu giải thích', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.payroll.read');
    const panel = await open();
    await within(panel).findByText('10/2026');
    expect(within(panel).getByRole('button', { name: /Thưởng KPI \(%KPI\)/ })).toBeTruthy();
    expect(within(panel).getByText('2.000.000 đ')).toBeTruthy();
    expect(within(panel).getByText('Chưa nhập')).toBeTruthy();
    expect(within(panel).getByText('Đã chốt')).toBeTruthy();
    expect(panel.textContent).toContain('Tháng đã chốt lương bị khoá');
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(within(panel).queryByRole('button', { name: /Lưu thay đổi/ })).toBeNull();
    expect(fetchMock.mock.calls.some(([p]) => String(p).startsWith(`/employees/${EMP}/variable-inputs/year?year=`))).toBe(true);
    // Khoản điều chỉnh tay trong bảng lương vẫn hiện, chỉ xem.
    expect(within(screen.getByTestId('employee-manual-adjustments')).getByText('Thưởng doanh số')).toBeTruthy();
  });

  it('người nhập phát sinh sửa từng ô tháng chưa chốt (tiền tự thêm dấu chấm, %KPI), lưu đúng nhân viên và tháng', async () => {
    mockActions.add('hrm.payroll.read');
    mockActions.add('hrm.payroll.input');
    const panel = await open();
    const kpi = (await within(panel).findByLabelText('Thưởng KPI tháng 11/2026')) as HTMLInputElement;
    const bonus = within(panel).getByLabelText('Thưởng nóng tháng 11/2026') as HTMLInputElement;
    expect(bonus.value).toBe('500.000');
    // Tháng đã chốt: không có ô sửa.
    expect(within(panel).queryByLabelText('Thưởng nóng tháng 10/2026')).toBeNull();
    fireEvent.change(kpi, { target: { value: '95.5' } });
    fireEvent.change(bonus, { target: { value: '1500000' } });
    expect(bonus.value).toBe('1.500.000');
    fireEvent.click(within(panel).getByRole('button', { name: 'Lưu thay đổi (2)' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/payroll-variable-inputs', expect.objectContaining({ method: 'PUT' })),
    );
    const call = fetchMock.mock.calls.find(([p]) => p === '/payroll-variable-inputs');
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      month: '2026-11',
      rows: [
        { employeeId: EMP, payItemId: KPI_ITEM, value: 95.5, note: null },
        { employeeId: EMP, payItemId: BONUS_ITEM, value: 1_500_000, note: 'Dự án A' },
      ],
    });
  });

  it('số âm báo lỗi và không cho lưu; xoá trắng ô gửi null để xoá số đã nhập', async () => {
    mockActions.add('hrm.payroll.input');
    const panel = await open();
    const kpi = (await within(panel).findByLabelText('Thưởng KPI tháng 11/2026')) as HTMLInputElement;
    fireEvent.change(kpi, { target: { value: '-5' } });
    expect(within(panel).getByText('%KPI phải là số không âm')).toBeTruthy();
    expect((within(panel).getByRole('button', { name: /Lưu thay đổi/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(kpi, { target: { value: '' } });
    fireEvent.change(within(panel).getByLabelText('Thưởng nóng tháng 11/2026'), { target: { value: '' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Lưu thay đổi (1)' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/payroll-variable-inputs', expect.anything()));
    const call = fetchMock.mock.calls.find(([p]) => p === '/payroll-variable-inputs');
    expect(JSON.parse(String(call?.[1]?.body)).rows).toEqual([{ employeeId: EMP, payItemId: BONUS_ITEM, value: null, note: 'Dự án A' }]);
  });

  it('tháng đã chốt bị máy chủ chặn (409): hiện thông báo của máy chủ', async () => {
    mockActions.add('hrm.payroll.input');
    const panel = await open();
    const bonus = await within(panel).findByLabelText('Thưởng nóng tháng 11/2026');
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      if (path === '/payroll-variable-inputs')
        throw new HrmApiError('Tháng 11/2026 đã chốt lương; số nhập đã dùng được giữ nguyên.', 409, 'HRM_PAYROLL_MONTH_FINALIZED');
      return base?.(path, init);
    }) as never);
    fireEvent.change(bonus, { target: { value: '700000' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Lưu thay đổi (1)' }));
    expect((await within(panel).findByRole('alert')).textContent).toContain('11/2026 đã chốt lương');
  });

  it('chưa có khoản KPI hay nhập số: câu hướng dẫn kèm liên kết tab Chính sách lương', async () => {
    mockActions.add('hrm.payroll.read');
    variableYear = { employeeId: EMP, year: '2026', items: [], months: [] };
    const panel = await open();
    const link = await within(panel).findByRole('link', { name: 'Chính sách lương' });
    expect(link.getAttribute('href')).toBe('/payroll?view=policies');
    expect(panel.textContent).toContain('chưa có khoản nào tính theo KPI');
  });

  it('403: ẩn bảng thưởng; không còn gì để xem thì ẩn cả mục', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.payroll.input');
    variableYear = new HrmApiError('Bạn không có quyền xem số nhập lương', 403, 'PERMISSION_DENIED');
    mockQuery = new URLSearchParams(`view=salaries&employee=${EMP}`);
    render(<SalaryOverviewScreen />);
    await screen.findByTestId('salary-history');
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([p]) => String(p).startsWith(`/employees/${EMP}/variable-inputs/year`))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByTestId('employee-bonus-section')).toBeNull());
    expect(screen.queryByTestId('employee-variable-inputs')).toBeNull();
  });
});

describe('Mức lương của tôi', () => {
  it('hiện mức đang áp dụng, thay đổi sắp tới và lịch sử', async () => {
    mockActions.add('hrm.self.salary');
    render(<MySalaryScreen />);
    const current = await screen.findByRole('region', { name: 'Mức lương đang áp dụng' });
    await within(current).findByText(/12\.000\.000/);
    expect(within(current).getByText(/Net \(thực nhận\)/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Thay đổi sắp tới' })).getByText(/Chưa có thay đổi/)).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Lịch sử lương của tôi' });
    expect(within(table).getByText(/9\.000\.000/)).toBeTruthy();
    // Mức lương theo số: bảng không còn cột ngạch, bậc dù hồ sơ cũ còn lưu.
    expect(within(table).queryByText(/Ngạch A/)).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: /Ngạch/ })).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith('/my-salary');
  });
});
