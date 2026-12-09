import {
  isEmptyAdjustmentDelta,
  maskAccountNumber,
  payrollAdjustmentDelta,
  payrollFinalizeAllowed,
  payrollSettledDeductionStatus,
  payrollRunEditBlock,
  payslipLines,
  sanitizePayslipSnapshot,
} from './payroll-run-workflow';

describe('trạng thái lần tính lương', () => {
  it('được tính lại/sửa/hủy khi nháp, đã tính, bị từ chối; chặn khi chờ duyệt, đã duyệt, đã chốt, đã hủy', () => {
    for (const status of ['DRAFT', 'CALCULATED', 'REJECTED']) expect(payrollRunEditBlock(status)).toBeNull();
    expect(payrollRunEditBlock('IN_REVIEW')).toMatch(/chờ duyệt/);
    expect(payrollRunEditBlock('APPROVED')).toMatch(/đã duyệt/);
    expect(payrollRunEditBlock('FINALIZED')).toMatch(/điều chỉnh/);
    expect(payrollRunEditBlock('CANCELLED')).toMatch(/hủy/);
    expect(payrollRunEditBlock(undefined)).not.toBeNull();
  });

  it('chốt: bắt buộc duyệt thì chỉ từ APPROVED; không bắt buộc thì CALCULATED hoặc APPROVED như cũ', () => {
    expect(payrollFinalizeAllowed('APPROVED', true)).toBe(true);
    expect(payrollFinalizeAllowed('CALCULATED', true)).toBe(false);
    expect(payrollFinalizeAllowed('IN_REVIEW', true)).toBe(false);
    expect(payrollFinalizeAllowed('CALCULATED', false)).toBe(true);
    expect(payrollFinalizeAllowed('APPROVED', false)).toBe(true);
    expect(payrollFinalizeAllowed('IN_REVIEW', false)).toBe(false);
    expect(payrollFinalizeAllowed('DRAFT', false)).toBe(false);
  });
});

describe('lịch thu hồi mà lần tính đọc', () => {
  it('lần thường đọc lịch chưa trừ; lần điều chỉnh đọc khoản đã trừ ở bản chốt', () => {
    expect(payrollSettledDeductionStatus('REGULAR')).toBe('SCHEDULED');
    expect(payrollSettledDeductionStatus(null)).toBe('SCHEDULED');
    expect(payrollSettledDeductionStatus(undefined)).toBe('SCHEDULED');
    expect(payrollSettledDeductionStatus('ADJUSTMENT')).toBe('DEDUCTED');
  });
});

describe('chênh lệch của lần điều chỉnh sau chốt', () => {
  const before = {
    gross_salary: '20000000.00',
    total_allowance: '0',
    total_ot_pay: '0',
    total_statutory_deductions: '0',
    personal_income_tax: '0',
    advance_deductions: '1000000.00',
    other_deductions: '0',
    net_salary: '19000000.00',
  };
  const beforeItems = [
    { item_code: 'SALARY', item_type: 'EARNING', description: 'Lương theo công', amount: '20000000' },
    { item_code: 'ADV', item_type: 'ADVANCE_DEDUCTION', description: 'Thu hồi tạm ứng', amount: '1000000' },
    { item_code: 'NET', item_type: 'NET_PAY', description: 'Thực lĩnh', amount: '19000000' },
  ];

  it('tạm ứng đã trừ ở bản trước có ở cả hai bên nên chênh lệch bằng 0 (không trừ lần hai); chỉ phần thay đổi được ghi', () => {
    const after = { ...before, gross_salary: 20_500_000, net_salary: 19_500_000 };
    const afterItems = [
      { item_code: 'SALARY', item_type: 'EARNING', description: 'Lương theo công', amount: 20_000_000 },
      { item_code: 'ADV', item_type: 'ADVANCE_DEDUCTION', description: 'Thu hồi tạm ứng', amount: 1_000_000 },
      { item_code: 'RETRO', item_type: 'EARNING', description: 'Tăng lương hồi tố', amount: 500_000 },
      { item_code: 'NET', item_type: 'NET_PAY', description: 'Thực lĩnh', amount: 19_500_000 },
    ];
    const delta = payrollAdjustmentDelta('base', before, after, beforeItems, afterItems);
    expect(delta).toMatchObject({
      baseRunId: 'base',
      grossSalary: 500_000,
      advanceDeductions: 0,
      totalDeductions: 0,
      netSalary: 500_000,
    });
    expect(delta.items).toEqual([
      { itemCode: 'RETRO', itemType: 'EARNING', description: 'Tăng lương hồi tố', before: 0, after: 500_000, delta: 500_000 },
    ]);
    expect(isEmptyAdjustmentDelta(delta)).toBe(false);
  });

  it('giảm công: chênh lệch âm; khoản tay cùng mã được cộng dồn', () => {
    const afterItems = [
      { item_code: 'SALARY', item_type: 'EARNING', description: 'Lương theo công', amount: 19_500_000 },
      { item_code: 'ADV', item_type: 'ADVANCE_DEDUCTION', description: 'Thu hồi tạm ứng', amount: 1_000_000 },
      { item_code: 'FINE', item_type: 'OTHER_DEDUCTION', description: 'Khấu trừ 1', amount: 100_000 },
      { item_code: 'FINE', item_type: 'OTHER_DEDUCTION', description: 'Khấu trừ 2', amount: 50_000 },
    ];
    const delta = payrollAdjustmentDelta(
      'base',
      before,
      { ...before, gross_salary: 19_500_000, other_deductions: 150_000, net_salary: 18_350_000 },
      beforeItems,
      afterItems,
    );
    expect(delta).toMatchObject({ grossSalary: -500_000, otherDeductions: 150_000, totalDeductions: 150_000, netSalary: -650_000 });
    expect(delta.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ itemCode: 'SALARY', delta: -500_000 }),
        expect.objectContaining({ itemCode: 'FINE', before: 0, after: 150_000, delta: 150_000 }),
      ]),
    );
  });

  it('không đổi gì thì là phiếu rỗng; nhân viên mới có trong lần điều chỉnh thì chênh lệch là toàn bộ', () => {
    expect(isEmptyAdjustmentDelta(payrollAdjustmentDelta('base', before, before, beforeItems, beforeItems))).toBe(true);
    const fresh = payrollAdjustmentDelta('base', undefined, before, [], beforeItems);
    expect(fresh).toMatchObject({ grossSalary: 20_000_000, netSalary: 19_000_000, totalDeductions: 1_000_000 });
  });
});

describe('phiếu lương trả cho nhân viên', () => {
  const snapshot = {
    period: { periodCode: 'PAY-07', fromDate: '2026-07-01', toDate: '2026-07-31', paymentDate: '2026-08-05', runNo: 1 },
    total: {
      full_name: 'Nguyễn Văn An',
      employee_code: 'NV001',
      gross_salary: '20000000.00',
      net_salary: '19000000.00',
      beneficiary_snapshot: { bank_name: 'VCB', bank_account_number: '0123456789', bank_branch: 'HN', full_name: 'An' },
    },
    salaryProfiles: [{ baseSalary: 20_000_000, currency: 'VND', salaryType: 'GROSS', effectiveFrom: '2026-01-01', effectiveTo: null }],
    items: [
      {
        item_code: 'SALARY',
        item_type: 'EARNING',
        description: 'Lương theo công',
        amount: '20000000.00',
        calculation_snapshot: { formula: 'PRORATED_BASE_PAY', inputs: { BASE_SALARY: 20_000_000 }, explanation: '20/20 công' },
      },
      { item_code: 'ADV', item_type: 'ADVANCE_DEDUCTION', description: 'Thu hồi tạm ứng', amount: '1000000.00', calculation_snapshot: {} },
      { item_code: 'NET', item_type: 'NET_PAY', description: 'Thực lĩnh', amount: '19000000.00', calculation_snapshot: {} },
    ],
  };

  it('giữ mọi khoá web/mobile cũ đọc, bỏ công thức/đầu vào, che số tài khoản còn 4 số cuối', () => {
    const clean = sanitizePayslipSnapshot(snapshot) as any;
    expect(clean.period).toEqual(snapshot.period);
    expect(clean.salaryProfiles).toEqual(snapshot.salaryProfiles);
    expect(clean.total).toMatchObject({ full_name: 'Nguyễn Văn An', employee_code: 'NV001', gross_salary: '20000000.00', net_salary: '19000000.00' });
    expect(clean.total.beneficiary_snapshot).toEqual({ bank_name: 'VCB', bank_account_last4: '6789' });
    expect(JSON.stringify(clean)).not.toContain('0123456789');
    expect(clean.items).toEqual([
      { item_code: 'SALARY', item_type: 'EARNING', description: 'Lương theo công', amount: '20000000.00' },
      { item_code: 'ADV', item_type: 'ADVANCE_DEDUCTION', description: 'Thu hồi tạm ứng', amount: '1000000.00' },
      { item_code: 'NET', item_type: 'NET_PAY', description: 'Thực lĩnh', amount: '19000000.00' },
    ]);
    expect(JSON.stringify(clean)).not.toContain('PRORATED_BASE_PAY');
    // Người xem theo đơn vị: bỏ hẳn thông tin ngân hàng.
    expect((sanitizePayslipSnapshot(snapshot, { keepBeneficiary: false }) as any).total.beneficiary_snapshot).toBeUndefined();
    // Không sửa snapshot gốc.
    expect(snapshot.items[0].calculation_snapshot).toBeDefined();
  });

  it('lines: tên, loại, số tiền dương, diễn giải có sẵn; bỏ NET_PAY', () => {
    expect(payslipLines(snapshot)).toEqual([
      { name: 'Lương theo công', type: 'EARNING', amount: 20_000_000, explanation: '20/20 công' },
      { name: 'Thu hồi tạm ứng', type: 'ADVANCE_DEDUCTION', amount: 1_000_000, explanation: '' },
    ]);
    expect(payslipLines({})).toEqual([]);
    expect(payslipLines(null)).toEqual([]);
  });

  it('phiếu điều chỉnh: dòng là chênh lệch, số tiền luôn dương kèm tăng/giảm', () => {
    const lines = payslipLines({
      kind: 'ADJUSTMENT',
      items: [
        { item_code: 'SALARY', item_type: 'EARNING', description: 'Lương theo công', amount: -500_000 },
        { item_code: 'RETRO', item_type: 'EARNING', description: 'Tăng lương hồi tố', amount: 1_000_000 },
      ],
    });
    expect(lines).toEqual([
      { name: 'Lương theo công', type: 'EARNING', amount: 500_000, explanation: 'Giảm so với phiếu trước', change: 'DECREASE', delta: -500_000 },
      { name: 'Tăng lương hồi tố', type: 'EARNING', amount: 1_000_000, explanation: 'Tăng so với phiếu trước', change: 'INCREASE', delta: 1_000_000 },
    ]);
  });

  it('che số tài khoản', () => {
    expect(maskAccountNumber('0123 456 789')).toBe('******6789');
    expect(maskAccountNumber('12')).toBe('12');
    expect(maskAccountNumber('')).toBeNull();
  });
});
