import type {
  HrmPayrollItem,
  HrmPayrollPeriodOverview,
  HrmPayrollRunSummary,
  HrmPayrollVariableInputSheet,
} from '@enterprise-platform/contracts-hrm';
import {
  activeRun,
  apiErrorDetail,
  currentRunStep,
  explainItems,
  parseVariableInputImport,
  payableRows,
  payrollResultRows,
  periodListRow,
  runStepState,
  snapshotFacts,
  variableInputChanges,
  variableInputExportRows,
} from './payroll-run-model';

const runOf = (over: Partial<HrmPayrollRunSummary>): HrmPayrollRunSummary => ({
  id: 'r1',
  runNo: 1,
  runKind: 'REGULAR',
  adjustsRunId: null,
  status: 'DRAFT',
  calculationVersion: 'HRM_POLICY_V1',
  updatedAt: '2026-12-01T00:00:00.000Z',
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
  employeeCount: 0,
  totalGross: 0,
  totalNet: 0,
  totalNetDelta: null,
  paidCount: 0,
  payslipCount: 0,
  ...over,
});

const periodOf = (runs: HrmPayrollRunSummary[], status = 'OPEN'): HrmPayrollPeriodOverview => ({
  id: 'p1',
  periodCode: 'KL-2026-12',
  month: '2026-12',
  fromDate: '2026-12-01',
  toDate: '2026-12-31',
  paymentDate: '2027-01-10',
  status,
  timesheetPeriodId: 't1',
  updatedAt: '2026-12-01T00:00:00.000Z',
  runs,
});

describe('bước của lần tính', () => {
  it('bước đang làm theo trạng thái; không bắt buộc duyệt thì tính xong sang chốt', () => {
    expect(currentRunStep(undefined, true)).toBe('check');
    expect(currentRunStep('DRAFT', true)).toBe('check');
    expect(currentRunStep('REJECTED', true)).toBe('calculate');
    expect(currentRunStep('CALCULATED', true)).toBe('review');
    expect(currentRunStep('CALCULATED', false)).toBe('finalize');
    expect(currentRunStep('IN_REVIEW', true)).toBe('review');
    expect(currentRunStep('APPROVED', true)).toBe('finalize');
  });

  it('trạng thái từng bước: đã xong, đang làm, chưa tới', () => {
    expect(runStepState('calculate', 'IN_REVIEW', true)).toBe('done');
    expect(runStepState('review', 'IN_REVIEW', true)).toBe('current');
    expect(runStepState('finalize', 'IN_REVIEW', true)).toBe('todo');
    expect(runStepState('review', 'CALCULATED', false)).toBe('done');
    expect(runStepState('check', 'FINALIZED', true)).toBe('done');
  });

  it('lần đang làm: lần chưa chốt mới nhất, không có thì bản chốt mới nhất', () => {
    const finalized = runOf({ id: 'a', runNo: 1, status: 'FINALIZED', finalizedAt: '2026-12-05T00:00:00Z' });
    const adjust = runOf({ id: 'b', runNo: 2, runKind: 'ADJUSTMENT', status: 'CALCULATED' });
    expect(activeRun([finalized, adjust])?.id).toBe('b');
    expect(activeRun([finalized, runOf({ id: 'c', runNo: 3, status: 'CANCELLED' })])?.id).toBe('a');
    expect(activeRun([])).toBeNull();
  });
});

describe('dòng danh sách kỳ theo tháng', () => {
  it('chưa có lần tính: Chưa tính, không có tổng', () => {
    expect(periodListRow(periodOf([]))).toMatchObject({ statusLabel: 'Chưa tính', employeeCount: 0, totalNet: null, adjustments: 0 });
  });

  it('đã chốt và đang điều chỉnh: số liệu của bản chốt, đếm lần điều chỉnh (bỏ lần đã huỷ)', () => {
    const row = periodListRow(
      periodOf([
        runOf({ id: 'a', runNo: 1, status: 'FINALIZED', finalizedAt: '2026-12-05T00:00:00Z', employeeCount: 5, totalNet: 50_000_000 }),
        runOf({ id: 'b', runNo: 2, runKind: 'ADJUSTMENT', status: 'IN_REVIEW', employeeCount: 5, totalNet: 51_000_000 }),
        runOf({ id: 'c', runNo: 3, runKind: 'ADJUSTMENT', status: 'CANCELLED' }),
      ]),
    );
    expect(row).toMatchObject({ statusLabel: 'Đang điều chỉnh: chờ duyệt', statusTone: 'amber', employeeCount: 5, totalNet: 50_000_000, adjustments: 1 });
    expect(row.run?.id).toBe('a');
  });

  it('lần nháp không hiện tổng thực lĩnh cũ', () => {
    expect(periodListRow(periodOf([runOf({ status: 'DRAFT', employeeCount: 3, totalNet: 9 })])).totalNet).toBeNull();
    expect(periodListRow(periodOf([runOf({ status: 'CALCULATED', employeeCount: 3, totalNet: 9 })]))).toMatchObject({
      statusLabel: 'Đã tính',
      totalNet: 9,
    });
  });
});

const sheet: HrmPayrollVariableInputSheet = {
  month: '2026-12',
  locked: false,
  lockReason: null,
  items: [
    { payItemId: 'kpi', payItemName: 'Thưởng KPI', category: 'EARNING', kind: 'KPI', required: true },
    { payItemId: 'fuel', payItemName: 'Xăng xe', category: 'ALLOWANCE', kind: 'ACTUAL', required: false },
  ],
  rows: [
    {
      employeeId: 'e1',
      employeeCode: 'NV001',
      employeeName: 'Nguyễn Văn An',
      departmentName: 'Kỹ thuật',
      cells: [
        { payItemId: 'kpi', applicable: true, kind: 'KPI', required: true, value: 80, note: null, updatedAt: null },
        { payItemId: 'fuel', applicable: true, kind: 'ACTUAL', required: false, value: null, note: null, updatedAt: null },
      ],
    },
    {
      employeeId: 'e2',
      employeeCode: 'NV002',
      employeeName: 'Trần Thị Bình',
      departmentName: null,
      cells: [{ payItemId: 'kpi', applicable: true, kind: 'KPI', required: true, value: null, note: null, updatedAt: null }],
    },
  ],
};

describe('bảng nhập phát sinh', () => {
  it('chỉ gửi ô đã đổi; xoá trắng ô đã có số gửi null; gõ lại đúng số cũ không gửi', () => {
    expect(variableInputChanges(sheet, { 'e1|kpi': '80', 'e1|fuel': '', 'e2|kpi': '95.5' })).toEqual([
      { employeeId: 'e2', payItemId: 'kpi', value: 95.5 },
    ]);
    expect(variableInputChanges(sheet, { 'e1|kpi': '', 'e1|fuel': '300000' })).toEqual([
      { employeeId: 'e1', payItemId: 'kpi', value: null },
      { employeeId: 'e1', payItemId: 'fuel', value: 300000 },
    ]);
  });

  it('xuất Excel có Mã NV để nhập lại, cột khoản KPI ghi rõ %KPI, lấy số đang gõ', () => {
    const rows = variableInputExportRows(sheet, { 'e2|kpi': '90' });
    expect(rows[0]).toEqual(['Mã NV', 'Nhân viên', 'Đơn vị', 'Thưởng KPI (%KPI)', 'Xăng xe']);
    expect(rows[1]).toEqual(['NV001', 'Nguyễn Văn An', 'Kỹ thuật', 80, '']);
    expect(rows[2]).toEqual(['NV002', 'Trần Thị Bình', '', 90, '']);
  });

  it('nhập Excel: nhận người theo mã hoặc họ tên, số kiểu Việt Nam, báo ô không áp dụng / sai số / không tìm thấy', () => {
    const result = parseVariableInputImport(sheet, [
      { 'Mã NV': 'NV001', 'Nhân viên': '', 'Thưởng KPI (%KPI)': '85,5', 'Xăng xe': '1.200.000' },
      { 'Mã NV': '', 'Nhân viên': 'tran thi binh', 'Thưởng KPI (%KPI)': 100, 'Xăng xe': '50000' },
      { 'Mã NV': 'NV999', 'Nhân viên': 'Người lạ', 'Thưởng KPI (%KPI)': 70 },
      { 'Mã NV': 'NV001', 'Thưởng KPI': 'abc' },
    ]);
    expect(result.edits).toEqual({ 'e1|kpi': '85.5', 'e1|fuel': '1200000', 'e2|kpi': '100' });
    expect(result.matched).toBe(3);
    expect(result.errors).toEqual([
      expect.stringContaining('Dòng 3: khoản "Xăng xe" không áp dụng cho Trần Thị Bình'),
      expect.stringContaining('Dòng 4: không tìm thấy nhân viên'),
      expect.stringContaining('Dòng 5: "abc"'),
    ]);
  });
});

const item = (over: Partial<HrmPayrollItem>): HrmPayrollItem => ({
  id: 'i',
  tenantId: 't',
  payrollRunId: 'r',
  employeeId: 'e1',
  itemCode: 'BASE',
  itemType: 'EARNING',
  description: 'Lương theo công',
  quantity: 1,
  rate: 0,
  amount: 0,
  sourceType: 'FORMULA',
  sourceId: null,
  policyVersionId: null,
  calculationSnapshot: {},
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('bảng kết quả và diễn giải', () => {
  const totals = [
    {
      id: 't1',
      employee_id: 'e1',
      full_name: 'Nguyễn Văn An',
      department_name: 'Kỹ thuật',
      gross_salary: '12000000',
      total_allowance: '1000000',
      total_ot_pay: '500000',
      total_statutory_deductions: '1050000',
      personal_income_tax: '200000',
      advance_deductions: '0',
      other_deductions: '0',
      net_salary: '10750000',
      payment_status: 'UNPAID',
    },
    {
      id: 't2',
      employee_id: 'e2',
      full_name: 'Trần Thị Bình',
      gross_salary: 8000000,
      total_statutory_deductions: 0,
      personal_income_tax: 0,
      advance_deductions: 0,
      other_deductions: 0,
      net_salary: 8000000,
      payment_status: 'PAID',
      adjustment_delta: { netSalary: 0 },
    },
  ];
  const items = [item({ calculationSnapshot: { inputs: { WORKDAY_UNITS: 22.5, PAID_MINUTES: 10800 } } })];

  it('tách lương/phụ cấp/tăng ca, cộng khấu trừ, công hưởng lương từ snapshot', () => {
    const [a, b] = payrollResultRows(totals, items, null);
    expect(a).toMatchObject({ name: 'Nguyễn Văn An', unit: 'Kỹ thuật', workdays: 22.5, basePay: 10_500_000, deductions: 1_250_000, net: 10_750_000, delta: null });
    expect(b).toMatchObject({ workdays: null, paid: true });
  });

  it('lần điều chỉnh: chênh lệch so với bản chốt trước (chưa chốt tự tính, đã chốt dùng số máy chủ)', () => {
    const rows = payrollResultRows(totals, items, new Map([['e1', 10_000_000], ['e2', 7_000_000]]));
    expect(rows.map((r) => r.delta)).toEqual([750_000, 0]);
    expect(payableRows(rows, true).map((r) => r.employeeId)).toEqual(['e1']);
    expect(payableRows(rows, false).map((r) => r.employeeId)).toEqual(['e1']);
  });

  it('diễn giải: thu nhập trước, khấu trừ sau, thực lĩnh cuối; nguồn chính sách theo đoạn ngày', () => {
    const explained = explainItems(
      [
        item({ id: 'net', itemType: 'NET_PAY', description: 'Thực lĩnh', amount: 9 }),
        item({ id: 'pit', itemType: 'TAX_DEDUCTION', description: 'Thuế TNCN', amount: 1 }),
        item({
          id: 'base',
          amount: 10,
          calculationSnapshot: {
            explanation: 'Mức hồ sơ lương × công hưởng lương / công chuẩn',
            policySources: [{ from: '2026-12-01', to: '2026-12-15', scopeLabel: 'Toàn công ty', policyName: 'Chung', versionNo: 1 }],
          },
        }),
        item({ id: 'm', amount: 2, sourceType: 'MANUAL_ADJUSTMENT', description: 'Thưởng dự án' }),
        item({ id: 'other', employeeId: 'e2' }),
      ],
      'e1',
    );
    expect(explained.map((e) => e.id)).toEqual(['base', 'm', 'pit', 'net']);
    expect(explained[0]).toMatchObject({
      explanation: 'Mức hồ sơ lương × công hưởng lương / công chuẩn',
      sources: ['01/12–15/12: Toàn công ty · Chung (bản 1)'],
    });
    expect(explained[1]).toMatchObject({ manual: true, explanation: 'Điều chỉnh tay' });
  });

  it('số liệu công đã dùng đổi phút sang giờ', () => {
    expect(snapshotFacts(items, 'e1')).toEqual([
      { label: 'Công hưởng lương', value: '22,5' },
      { label: 'Giờ hưởng lương', value: '180 giờ' },
    ]);
  });

  it('lỗi gộp khi tính lương hiện từng nhân viên', () => {
    const error = Object.assign(new Error('Không tính được lương cho 2 nhân viên: A | B'), {
      body: { errors: [{ message: 'An: thiếu %KPI' }, { message: 'Bình: thiếu hồ sơ lương' }] },
    });
    expect(apiErrorDetail(error, 'x')).toEqual({
      message: 'Không tính được lương cho 2 nhân viên:',
      details: ['An: thiếu %KPI', 'Bình: thiếu hồ sơ lương'],
    });
    expect(apiErrorDetail(new Error('Bảng công chưa khoá'), 'x')).toEqual({ message: 'Bảng công chưa khoá', details: [] });
  });
});
