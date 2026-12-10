/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HrmApiError, hrmFetch } from '../hrm-api';
import { localToday } from '../hrm-salary-api';
import { downloadXlsx } from '../hrm-xlsx';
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

jest.mock('../hrm-xlsx', () => ({ downloadXlsx: jest.fn() }));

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

const PHONE_ITEM = 'pi-phone';
const columnConfig = {
  version: 0,
  isDefault: true,
  updatedAt: null,
  columns: [
    { key: 'LUONG_CO_BAN', title: 'Lương cơ bản', group: 'Lương', scope: 'EMPLOYEE', kind: 'SYSTEM', source: 'BASE_SALARY', payItemId: null, formula: null },
    { key: 'DIEN_THOAI', title: 'Điện thoại', group: 'Phụ cấp', scope: 'EMPLOYEE', kind: 'INPUT', source: null, payItemId: PHONE_ITEM, formula: null },
    { key: 'TONG_THU_NHAP', title: 'Tổng thu nhập cố định', group: 'Tổng', scope: 'EMPLOYEE', kind: 'FORMULA', source: null, payItemId: null, formula: 'LUONG_CO_BAN + DIEN_THOAI' },
    { key: 'SO_NGUOI_PHU_THUOC', title: 'Số người phụ thuộc', group: 'Bảo hiểm và thuế', scope: 'EMPLOYEE', kind: 'SYSTEM', source: 'DEPENDENT_COUNT', payItemId: null, formula: null },
  ],
};
const tableRow = (o: Record<string, unknown> = {}) => ({
  ...overviewRow,
  allowances: [{ payItemId: PHONE_ITEM, method: 'FIXED_MONTHLY', monthlyAmount: 300_000, rate: null, percent: null, own: false }],
  fixedAllowanceTotal: 300_000,
  insuranceBase: 12_000_000,
  dependentCount: 1,
  lastChangedAt: `${shift(-30)}T03:00:00.000Z`,
  ownLocked: false,
  values: { LUONG_CO_BAN: 12_000_000, DIEN_THOAI: 300_000, TONG_THU_NHAP: 12_300_000, SO_NGUOI_PHU_THUOC: 1 },
  ...o,
});
const EMP2 = '22222222-2222-4222-8222-222222222222';
const resignedRow = tableRow({
  employeeId: EMP2,
  employeeCode: 'NV002',
  fullName: 'Trần Thị Bình',
  employmentStatus: 'RESIGNED',
  current: { profileId: 'p9', baseSalary: 20_000_000, salaryType: 'NET', currency: 'VND', effectiveFrom: shift(-90), effectiveTo: null },
  upcoming: null,
  allowances: [],
  values: { LUONG_CO_BAN: 20_000_000, DIEN_THOAI: null, TONG_THU_NHAP: 20_000_000, SO_NGUOI_PHU_THUOC: 0 },
});
const originalColumns = [...columnConfig.columns];
let tableRows: unknown[] = [];
let policyMode = true;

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
  tableRows = [tableRow(), resignedRow];
  policyMode = true;
  columnConfig.columns = [...originalColumns];
  fetchMock.mockImplementation((async (path: string, init?: { method?: string }) => {
    if (path === '/salary-table')
      return {
        data: tableRows,
        meta: {
          total: tableRows.length,
          truncated: false,
          scope: 'company',
          asOf: localToday(),
          units: [{ id: 'd1', name: 'Phòng Kế toán' }],
          allowanceItems: [{ id: PHONE_ITEM, name: 'Điện thoại' }],
          policyMode,
          columns: columnConfig,
        },
      };
    if (path === '/salary-table/allowances')
      return { data: [{ employeeId: EMP, payItemId: PHONE_ITEM, status: 'SAVED', message: null }] };
    if (path === '/salary-table/columns/test') return { data: { value: 6, error: null } };
    if (path === '/pay-items' && init?.method === 'POST')
      return { data: { id: 'pi-new', code: 'PHU_CAP_XANG_XE', name: 'Phụ cấp xăng xe', category: 'ALLOWANCE', taxable: true, insurable: false, sortOrder: 0, status: 'ACTIVE', systemKey: null, createdAt: '', updatedAt: '' } };
    if (path === '/salary-table/columns') return { data: { ...columnConfig, version: 1, isDefault: false } };
    if (path === `/employees/${EMP}/salary-profiles` && init?.method === 'POST')
      return { data: { ...profiles[0], id: 'p-new', baseSalary: 13_000_000 } };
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

const rowOf = (table: HTMLElement, name: string) => within(table).getByText(name).closest('tr') as HTMLElement;
const tableCalls = () => fetchMock.mock.calls.filter(([p]) => p === '/salary-table');
const callsTo = (path: string, method: string) => fetchMock.mock.calls.filter(([p, init]) => p === path && init?.method === method);
const body = (call: unknown[]) => JSON.parse(String((call[1] as { body: string }).body));

describe('Mức lương nhân viên: bảng danh sách', () => {
  it('một lưới phẳng: nhóm cột gộp, lương cơ bản, phụ cấp, tổng, người phụ thuộc, loại lương, hiệu lực, thay đổi sắp tới; mã nhân viên ở dòng phụ, không có cột Mã', async () => {
    mockActions.add('hrm.salary.read');
    render(<SalaryOverviewScreen />);
    const table = await screen.findByTestId('salary-grid');
    await within(table).findByText('Nguyễn Văn An');
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(
      expect.arrayContaining(['Nhân viên', 'Lương', 'Phụ cấp', 'Tổng', 'Lương cơ bản', 'Điện thoại', expect.stringContaining('Tổng thu nhập cố định'), 'Số người phụ thuộc', 'Hiệu lực từ', 'Thay đổi sắp tới']),
    );
    expect(headers).not.toContain('Mã');
    expect(within(table).getByText('NV001')).toBeTruthy();
    expect(within(table).getByText('Gross')).toBeTruthy();
    const row = rowOf(table, 'Nguyễn Văn An');
    expect(within(row).getByText('12.000.000')).toBeTruthy();
    expect(within(row).getByText('300.000')).toBeTruthy();
    expect(within(row).getByText('12.300.000')).toBeTruthy();
    expect(within(table).getByText(/15\.000\.000 từ/)).toBeTruthy();
    expect(within(table).getByTestId('total-col:LUONG_CO_BAN').textContent).toBe('12.000.000');
    expect(tableCalls()).toHaveLength(1);
    // Người nghỉ việc ẩn theo mặc định.
    expect(within(table).queryByText('Trần Thị Bình')).toBeNull();
  });

  it('lọc: trạng thái, loại lương, phòng ban và tìm theo tên hoặc mã; tổng theo dữ liệu đang lọc', async () => {
    mockActions.add('hrm.salary.read');
    render(<SalaryOverviewScreen />);
    const table = await screen.findByTestId('salary-grid');
    await within(table).findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByDisplayValue('Đang làm việc'));
    fireEvent.click(within(await screen.findByRole('listbox')).getByText('Tất cả trạng thái'));
    await within(table).findByText('Trần Thị Bình');
    expect(within(table).getByTestId('total-col:LUONG_CO_BAN').textContent).toBe('32.000.000');
    fireEvent.change(screen.getByPlaceholderText(/Tìm tên hoặc mã/), { target: { value: 'nv002' } });
    await waitFor(() => expect(within(table).queryByText('Nguyễn Văn An')).toBeNull());
    expect(within(table).getByTestId('total-col:LUONG_CO_BAN').textContent).toBe('20.000.000');
    fireEvent.change(screen.getByPlaceholderText(/Tìm tên hoặc mã/), { target: { value: 'binh' } });
    expect(within(table).getByText('Trần Thị Bình')).toBeTruthy();
  });

  it('sắp xếp mọi cột ở phía trình duyệt; bấm dòng mở hồ sơ lương', async () => {
    mockActions.add('hrm.salary.read');
    render(<SalaryOverviewScreen />);
    const table = await screen.findByTestId('salary-grid');
    await within(table).findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByDisplayValue('Đang làm việc'));
    fireEvent.click(within(await screen.findByRole('listbox')).getByText('Tất cả trạng thái'));
    await within(table).findByText('Trần Thị Bình');
    const order = () => within(table).getAllByRole('row').map((r) => r.textContent ?? '').filter((t) => /Nguyễn Văn An|Trần Thị Bình/.test(t)).map((t) => (t.includes('Nguyễn') ? 'An' : 'Bình'));
    expect(order()).toEqual(['An', 'Bình']);
    fireEvent.click(within(table).getByRole('button', { name: /Lương cơ bản/ }));
    expect(order()).toEqual(['An', 'Bình']);
    fireEvent.click(within(table).getByRole('button', { name: /Lương cơ bản/ }));
    expect(order()).toEqual(['Bình', 'An']);
    expect(fetchMock.mock.calls.filter(([p]) => p === '/salary-table')).toHaveLength(1);
    fireEvent.click(within(table).getByText('Nguyễn Văn An'));
    expect(mockReplace).toHaveBeenCalledWith(`/payroll?view=salaries&employee=${EMP}`, { scroll: false });
  });

  it('ẩn hiện cột và nhớ lựa chọn', async () => {
    mockActions.add('hrm.salary.read');
    const view = render(<SalaryOverviewScreen />);
    const table = await screen.findByTestId('salary-grid');
    await within(table).findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByRole('button', { name: /Cột/ }));
    fireEvent.click(within(screen.getByRole('menu')).getByLabelText('Điện thoại'));
    expect(within(table).queryByRole('button', { name: /Điện thoại/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem('hrm.salaryTable.hidden.v1') ?? '[]')).toContain('col:DIEN_THOAI');
    view.unmount();
    render(<SalaryOverviewScreen />);
    const again = await screen.findByTestId('salary-grid');
    await within(again).findByText('Nguyễn Văn An');
    expect(within(again).queryByRole('button', { name: /Điện thoại/ })).toBeNull();
    localStorage.clear();
  });

  it('bố cục hẹp: vùng cuộn ngang và dọc, tiêu đề cố định, cột Nhân viên và Lương cơ bản cố định bên trái', async () => {
    mockActions.add('hrm.salary.read');
    render(<SalaryOverviewScreen />);
    const table = await screen.findByTestId('salary-grid');
    await within(table).findByText('Nguyễn Văn An');
    expect(table.parentElement?.className).toContain('overflow-auto');
    const nameCell = within(table).getByText('Nguyễn Văn An').closest('td') as HTMLElement;
    expect(nameCell.style.position).toBe('sticky');
    const baseCell = within(rowOf(table, 'Nguyễn Văn An')).getByText('12.000.000').closest('td') as HTMLElement;
    expect(baseCell.style.position).toBe('sticky');
    expect(Number(baseCell.style.left?.replace('px', ''))).toBeGreaterThanOrEqual(190);
    expect(within(table).getByRole('button', { name: /Lương cơ bản/ }).closest('th')?.className).toContain('sticky');
  });

  it('xuất Excel đúng cột đang hiển thị và dòng tổng; chỉ người có quyền xuất mới thấy nút', async () => {
    mockActions.add('hrm.salary.read');
    const viewer = render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    expect(screen.queryByRole('button', { name: /Xuất Excel/ })).toBeNull();
    viewer.unmount();
    mockActions.add('hrm.salary.export');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    const [file, data] = jest.mocked(downloadXlsx).mock.calls[0];
    expect(String(file)).toMatch(/^muc-luong-nhan-vien-/);
    const rows = data as unknown[][];
    expect(rows[0]).toEqual(expect.arrayContaining(['Nhân viên', 'Lương cơ bản', 'Điện thoại']));
    expect(rows[1][0]).toBe('Nguyễn Văn An (NV001)');
    expect(rows[1]).toEqual(expect.arrayContaining([12_000_000, 300_000, 12_300_000]));
    expect(rows.at(-1)?.[0]).toMatch(/^Tổng \(1 nhân viên\)/);
    expect(rows.at(-1)).toEqual(expect.arrayContaining([12_000_000]));
  });
});

describe('Mức lương nhân viên: nhập thẳng trong bảng', () => {
  const phoneInput = () => screen.findByLabelText('Điện thoại của Nguyễn Văn An') as Promise<HTMLInputElement>;

  it('người chỉ xem: không có ô nhập, ô chọn, nút Thay đổi lương, Cấu hình cột', async () => {
    mockActions.add('hrm.salary.read');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    expect(screen.queryByLabelText('Điện thoại của Nguyễn Văn An')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thay đổi lương' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cấu hình cột/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Xuất Excel/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Gán cho nhiều người/ })).toBeNull();
  });

  it('gõ số vào ô phụ cấp (tự thêm dấu chấm), Enter lưu: một ngoại lệ cấp nhân viên từ ngày chọn; hoàn tác trả về chính sách chung', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    const input = await phoneInput();
    expect(input.value).toBe('300.000');
    fireEvent.change(input, { target: { value: '450000' } });
    expect(input.value).toBe('450.000');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(callsTo('/salary-table/allowances', 'PUT')).toHaveLength(1));
    expect(body(callsTo('/salary-table/allowances', 'PUT')[0])).toEqual({
      effectiveFrom: localToday(),
      changes: [{ employeeId: EMP, payItemId: PHONE_ITEM, amount: 450_000 }],
    });
    const notice = await screen.findByRole('status');
    expect(notice.textContent).toContain('Đã lưu 1 ô');
    expect(tableCalls().length).toBeGreaterThanOrEqual(2);
    fireEvent.click(within(notice).getByRole('button', { name: 'Hoàn tác' }));
    await waitFor(() => expect(callsTo('/salary-table/allowances', 'PUT')).toHaveLength(2));
    expect(body(callsTo('/salary-table/allowances', 'PUT')[1]).changes).toEqual([{ employeeId: EMP, payItemId: PHONE_ITEM, amount: null }]);
  });

  it('Esc huỷ số đang gõ; nhiều ô đổi thì Lưu tất cả; ô theo chính sách chung hiện mờ', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    const input = await phoneInput();
    expect(input.className).toContain('text-slate-400');
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('300.000');
    expect(callsTo('/salary-table/allowances', 'PUT')).toHaveLength(0);
    fireEvent.change(input, { target: { value: '500000' } });
    fireEvent.change(screen.getByLabelText('Lương cơ bản của Nguyễn Văn An'), { target: { value: '13000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu tất cả (2)' }));
    await waitFor(() => expect(callsTo(`/employees/${EMP}/salary-profiles`, 'POST')).toHaveLength(1));
    expect(callsTo('/salary-table/allowances', 'PUT')).toHaveLength(1);
    expect(body(callsTo(`/employees/${EMP}/salary-profiles`, 'POST')[0])).toMatchObject({
      baseSalary: 13_000_000,
      salaryType: 'GROSS',
      effectiveFrom: localToday(),
      changeReason: 'Cập nhật trên bảng mức lương',
    });
  });

  it('lương cơ bản sửa ngay trên bảng rồi hoàn tác bằng cách huỷ lần thay đổi vừa tạo', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    const base = screen.getByLabelText('Lương cơ bản của Nguyễn Văn An');
    fireEvent.change(base, { target: { value: '13000000' } });
    fireEvent.keyDown(base, { key: 'Enter' });
    const notice = await screen.findByRole('status');
    fireEvent.click(within(notice).getByRole('button', { name: 'Hoàn tác' }));
    await waitFor(() => expect(callsTo('/salary-profiles/p-new/cancel', 'POST')).toHaveLength(1));
  });

  it('lỗi từ máy chủ hiện ở đúng ô, không mất số đang gõ', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    const input = await phoneInput();
    const impl = fetchMock.getMockImplementation() as (...a: unknown[]) => Promise<unknown>;
    fetchMock.mockImplementation(((path: string, init?: unknown) =>
      path === '/salary-table/allowances'
        ? Promise.resolve({ data: [{ employeeId: EMP, payItemId: PHONE_ITEM, status: 'FAILED', message: 'Nhân viên có ngoại lệ riêng' }] })
        : impl(path, init)) as never);
    fireEvent.change(input, { target: { value: '450000' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect((screen.getByLabelText('Điện thoại của Nguyễn Văn An') as HTMLInputElement).title).toBe('Nhân viên có ngoại lệ riêng'));
    expect((screen.getByLabelText('Điện thoại của Nguyễn Văn An') as HTMLInputElement).value).toBe('450.000');
  });

  it('công ty chưa dùng chính sách lương: vẫn nhập được phụ cấp cho từng nhân viên, kèm một dòng nói rõ cách tính', async () => {
    policyMode = false;
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    const input = await phoneInput();
    expect(await screen.findByText(/công thức cũ/)).toBeTruthy();
    expect(screen.queryByText(/Bấm Thêm khoản/)).toBeNull();
    fireEvent.change(input, { target: { value: '450000' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(callsTo('/salary-table/allowances', 'PUT')).toHaveLength(1));
    expect(body(callsTo('/salary-table/allowances', 'PUT')[0]).changes).toEqual([{ employeeId: EMP, payItemId: PHONE_ITEM, amount: 450_000 }]);
  });

  it('chưa có khoản phụ cấp trong danh mục: báo ngắn; người quản lý chính sách tạo khoản ngay trong hộp ngắn và bảng tải lại', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    mockActions.add('hrm.payroll.policy.manage');
    columnConfig.columns = columnConfig.columns.filter((c) => c.kind !== 'INPUT');
    render(<SalaryOverviewScreen />);
    expect(await screen.findByText(/Chưa có khoản phụ cấp để nhập\. Bấm Thêm khoản/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Thêm khoản/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm khoản lương' });
    fireEvent.change(within(dialog).getByPlaceholderText(/Phụ cấp xăng xe/), { target: { value: 'Phụ cấp xăng xe' } });
    const before = tableCalls().length;
    fireEvent.click(within(dialog).getByRole('button', { name: /Lưu/ }));
    await waitFor(() => expect(callsTo('/pay-items', 'POST')).toHaveLength(1));
    await waitFor(() => expect(tableCalls().length).toBeGreaterThan(before));
  });

  it('người chỉ có quyền sửa lương (không quản lý chính sách) không có nút Thêm khoản; chưa có khoản thì nhờ người quản lý', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    columnConfig.columns = columnConfig.columns.filter((c) => c.kind !== 'INPUT');
    render(<SalaryOverviewScreen />);
    expect(await screen.findByText(/nhờ người quản lý chính sách lương/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thêm khoản/ })).toBeNull();
  });

  it('nhân viên có ngoại lệ riêng ở mục nâng cao: ô phụ cấp của người đó chỉ đọc', async () => {
    tableRows = [tableRow({ ownLocked: true })];
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    expect(screen.queryByLabelText('Điện thoại của Nguyễn Văn An')).toBeNull();
  });

  it('gán cho nhiều người: chọn dòng, đặt cùng một số cho một khoản', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByLabelText('Chọn Nguyễn Văn An'));
    fireEvent.click(screen.getByRole('button', { name: /Gán cho nhiều người \(1\)/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByDisplayValue('Lương cơ bản'));
    fireEvent.click(within(await screen.findByRole('listbox')).getByText('Điện thoại'));
    fireEvent.change(within(dialog).getByLabelText('Số tiền gán'), { target: { value: '500000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Áp dụng cho 1 người' }));
    await waitFor(() => expect(callsTo('/salary-table/allowances', 'PUT')).toHaveLength(1));
    expect(body(callsTo('/salary-table/allowances', 'PUT')[0]).changes).toEqual([{ employeeId: EMP, payItemId: PHONE_ITEM, amount: 500_000 }]);
  });

  it('gán cho nhiều người: tăng % lương cơ bản, mỗi người một thay đổi lương', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByLabelText('Chọn Nguyễn Văn An'));
    fireEvent.click(screen.getByRole('button', { name: /Gán cho nhiều người/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByText('Tăng %'));
    fireEvent.change(within(dialog).getByLabelText('Tăng theo phần trăm'), { target: { value: '10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Áp dụng cho 1 người' }));
    await waitFor(() => expect(callsTo(`/employees/${EMP}/salary-profiles`, 'POST')).toHaveLength(1));
    expect(body(callsTo(`/employees/${EMP}/salary-profiles`, 'POST')[0]).baseSalary).toBe(13_200_000);
  });

  it('nút Thay đổi lương trên dòng mở hộp có ô Tăng %', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.salary.manage');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByRole('button', { name: 'Thay đổi lương' }));
    const dialog = await screen.findByRole('dialog', { name: 'Thay đổi lương' });
    expect(within(dialog).getByLabelText('Tăng theo phần trăm')).toBeTruthy();
  });
});

describe('Mức lương nhân viên: cấu hình cột', () => {
  it('chỉ người có quyền cấu hình lương thấy nút; sửa tiêu đề, thử công thức, báo lỗi, lưu', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.payroll.configure');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    fireEvent.click(screen.getByRole('button', { name: /Cấu hình cột/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cấu hình cột' });
    const list = within(dialog).getByTestId('column-list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    fireEvent.change(within(dialog).getByLabelText('Tiêu đề cột 2'), { target: { value: 'Phụ cấp điện thoại' } });
    fireEvent.click(within(dialog).getAllByText('Kiểm thử công thức')[0]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kiểm thử' }));
    expect(await within(dialog).findByText(/Kết quả: 6/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đưa cột 2 xuống' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(callsTo('/salary-table/columns', 'PUT')).toHaveLength(1));
    const saved = body(callsTo('/salary-table/columns', 'PUT')[0]).columns;
    expect(saved.map((c: { key: string }) => c.key)).toEqual(['LUONG_CO_BAN', 'TONG_THU_NHAP', 'DIEN_THOAI', 'SO_NGUOI_PHU_THUOC']);
    expect(saved[2].title).toBe('Phụ cấp điện thoại');
  });

  it('công thức lỗi: hiện thông báo tiếng Việt của máy chủ ở hộp kiểm thử', async () => {
    mockActions.add('hrm.salary.read');
    mockActions.add('hrm.payroll.configure');
    render(<SalaryOverviewScreen />);
    await screen.findByText('Nguyễn Văn An');
    const impl = fetchMock.getMockImplementation() as (...a: unknown[]) => Promise<unknown>;
    fetchMock.mockImplementation(((path: string, init?: unknown) =>
      path === '/salary-table/columns/test'
        ? Promise.resolve({ data: { value: null, error: 'Chưa có số mẫu cho từ khoá "LUONG_CO_BAN".' } })
        : impl(path, init)) as never);
    fireEvent.click(screen.getByRole('button', { name: /Cấu hình cột/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cấu hình cột' });
    fireEvent.click(within(dialog).getAllByText('Kiểm thử công thức')[0]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kiểm thử' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Chưa có số mẫu');
  });
});

describe('Mức lương nhân viên: hồ sơ lương', () => {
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
