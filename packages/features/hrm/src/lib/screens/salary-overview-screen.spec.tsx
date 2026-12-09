/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hrmFetch } from '../hrm-api';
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

beforeEach(() => {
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
    if (path === '/salary-grades') return { data: [] };
    if (path.startsWith('/salary-profiles/')) return { data: { cancelledId: 'p2', reopenedId: 'p1' } };
    if (path === `/employees/${EMP}/payroll-history`) return { data: { scope: 'company', months: payrollMonths } };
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
    expect(within(table).getByText('Ngạch A · bậc 1')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/my-salary');
  });
});
