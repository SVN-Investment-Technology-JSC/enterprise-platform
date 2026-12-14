import {
  type DecisionShape,
  blocksOtherDecisions,
  carriesAllowances,
  decisionAmountIssues,
  decisionShapeErrors,
  formulasUseVariable,
  isAssigningType,
  isMemberType,
  needsCoreAction,
  replacesPrimaryPosition,
  requiresApply,
  sumDecisionPayrollAmounts,
} from './personnel-decision.js';

const reward: DecisionShape = {
  decisionType: 'REWARD',
  employeeId: 'emp-1',
  salaryChanged: false,
  decisionForm: 'CASH',
  payrollMode: 'PAYROLL',
  members: [
    { employeeId: 'emp-1', amount: 1_000_000 },
    { employeeId: 'emp-2', amount: 500_000 },
  ],
};

describe('quyết định chuẩn 1Office: loại mới', () => {
  it('khen thưởng / kỷ luật là quyết định nhiều người, không chặn quyết định khác', () => {
    expect(isMemberType('REWARD')).toBe(true);
    expect(isMemberType('DISCIPLINE')).toBe(true);
    expect(isMemberType('APPOINT')).toBe(false);
    expect(blocksOtherDecisions('REWARD')).toBe(false);
    expect(blocksOtherDecisions('TRANSFER')).toBe(true);
    expect(needsCoreAction('REWARD')).toBe(false);
  });

  it('tiếp nhận giao chức danh chính; chấm dứt HĐLĐ gọi Core để kết thúc chức danh', () => {
    expect(isAssigningType('RECEPTION')).toBe(true);
    expect(replacesPrimaryPosition('RECEPTION')).toBe(true);
    expect(needsCoreAction('TERMINATION')).toBe(true);
    expect(isAssigningType('TERMINATION')).toBe(false);
  });

  it('điều chỉnh lương và chấm dứt HĐLĐ phải duyệt để áp dụng', () => {
    expect(requiresApply('SALARY_ADJUST')).toBe(true);
    expect(requiresApply('TERMINATION')).toBe(true);
    expect(requiresApply('REWARD')).toBe(false);
  });

  it('chỉ 5 loại mang được thay đổi phụ cấp', () => {
    for (const t of ['SALARY_ADJUST', 'TRANSFER', 'APPOINT', 'PROMOTE', 'DISMISS'] as const) expect(carriesAllowances(t)).toBe(true);
    for (const t of ['CONCURRENT', 'REWARD', 'TERMINATION', 'RECEPTION'] as const) expect(carriesAllowances(t)).toBe(false);
  });
});

describe('quyết định chuẩn 1Office: kiểm tra hợp lệ', () => {
  it('khen thưởng nhiều người hợp lệ', () => {
    expect(decisionShapeErrors(reward)).toEqual([]);
  });

  it('khen thưởng cần ít nhất một người, hình thức, không trùng người', () => {
    expect(decisionShapeErrors({ ...reward, members: [] })).toContain('Chọn ít nhất một người được khen thưởng.');
    expect(decisionShapeErrors({ ...reward, decisionForm: null })).toContain('Chọn hình thức khen thưởng.');
    expect(decisionShapeErrors({ ...reward, decisionForm: 'REPRIMAND' })).toContain('Hình thức không hợp lệ.');
    expect(
      decisionShapeErrors({
        ...reward,
        members: [
          { employeeId: 'emp-1', amount: 1 },
          { employeeId: 'emp-1', amount: 2 },
        ],
      }),
    ).toContain('Một người chỉ có một dòng trong quyết định.');
  });

  it('vào kỳ lương thì mọi người phải có số tiền dương', () => {
    expect(
      decisionShapeErrors({ ...reward, members: [{ employeeId: 'emp-1', amount: 0 }] }),
    ).toContain('Cần nhập số tiền cho từng người khi cộng vào kỳ lương.');
    expect(
      decisionShapeErrors({ ...reward, decisionType: 'DISCIPLINE', decisionForm: 'FINE', members: [{ employeeId: 'emp-1', amount: null }] }),
    ).toContain('Cần nhập số tiền cho từng người khi trừ vào kỳ lương.');
  });

  it('có tiền thì phải chọn cách thanh toán; bằng khen không tiền thì không cần', () => {
    expect(decisionShapeErrors({ ...reward, payrollMode: null })).toContain(
      'Chọn cách thanh toán tiền: vào kỳ lương hoặc đã thanh toán.',
    );
    expect(
      decisionShapeErrors({ ...reward, decisionForm: 'CERTIFICATE', payrollMode: null, members: [{ employeeId: 'emp-1', amount: null }] }),
    ).toEqual([]);
  });

  it('số tiền âm hoặc quá lớn bị từ chối', () => {
    expect(decisionShapeErrors({ ...reward, members: [{ employeeId: 'emp-1', amount: -5 }] })).toContain('Số tiền không hợp lệ.');
    expect(decisionShapeErrors({ ...reward, members: [{ employeeId: 'emp-1', amount: 2e12 }] })).toContain('Số tiền không hợp lệ.');
  });

  it('khen thưởng không đổi lương hay phụ cấp; loại khác không có danh sách người', () => {
    expect(decisionShapeErrors({ ...reward, salaryChanged: true, toBaseSalary: 1 })).toContain(
      'Quyết định khen thưởng không đổi lương hay phụ cấp.',
    );
    expect(
      decisionShapeErrors({ decisionType: 'TRANSFER', employeeId: 'e', toPositionNodeId: 'p', salaryChanged: false, members: [{ employeeId: 'e', amount: 1 }] }),
    ).toContain('Chỉ khen thưởng hoặc kỷ luật mới chọn nhiều người.');
  });

  it('tiếp nhận cần chức danh; chấm dứt HĐLĐ không cần, kiểu chấm dứt phải hợp lệ', () => {
    expect(decisionShapeErrors({ decisionType: 'RECEPTION', employeeId: 'e', salaryChanged: false })[0]).toMatch(/chức danh/);
    expect(decisionShapeErrors({ decisionType: 'TERMINATION', employeeId: 'e', salaryChanged: false, decisionForm: 'MUTUAL' })).toEqual([]);
    expect(decisionShapeErrors({ decisionType: 'TERMINATION', employeeId: 'e', salaryChanged: false, decisionForm: 'CASH' })).toContain(
      'Kiểu chấm dứt hợp đồng không hợp lệ.',
    );
    expect(
      decisionShapeErrors({ decisionType: 'TERMINATION', employeeId: 'e', salaryChanged: true, toBaseSalary: 1 }),
    ).toContain('Chấm dứt HĐLĐ không đổi lương.');
    expect(
      decisionShapeErrors({ decisionType: 'TRANSFER', employeeId: 'e', toPositionNodeId: 'p', salaryChanged: false, decisionForm: 'CASH' }),
    ).toContain('Loại quyết định này không có hình thức.');
  });

  it('điều chỉnh lương chỉ đổi phụ cấp cũng hợp lệ; phụ cấp trùng hoặc âm bị từ chối', () => {
    const adjust: DecisionShape = {
      decisionType: 'SALARY_ADJUST',
      employeeId: 'e',
      salaryChanged: false,
      allowanceChanges: [{ payItemId: 'lunch', amount: 800_000 }],
    };
    expect(decisionShapeErrors(adjust)).toEqual([]);
    expect(decisionShapeErrors({ ...adjust, allowanceChanges: [] })).toContain('Cần nhập mức lương hoặc phụ cấp mới.');
    expect(decisionShapeErrors({ ...adjust, allowanceChanges: [{ payItemId: 'lunch', amount: null }] })).toEqual([]);
    expect(
      decisionShapeErrors({
        ...adjust,
        allowanceChanges: [
          { payItemId: 'lunch', amount: 1 },
          { payItemId: 'lunch', amount: 2 },
        ],
      }),
    ).toContain('Mỗi khoản phụ cấp chỉ một dòng.');
    expect(decisionShapeErrors({ ...adjust, allowanceChanges: [{ payItemId: 'lunch', amount: -1 }] })).toContain(
      'Mức phụ cấp mới không hợp lệ.',
    );
    expect(
      decisionShapeErrors({
        decisionType: 'CONCURRENT',
        employeeId: 'e',
        toPositionNodeId: 'p',
        salaryChanged: false,
        allowanceChanges: [{ payItemId: 'lunch', amount: 1 }],
      }),
    ).toContain('Loại quyết định này không đổi phụ cấp.');
  });
});

describe('quyết định chuẩn 1Office: tiền vào kỳ lương', () => {
  it('cộng dồn nhiều quyết định theo người, tách thưởng và phạt', () => {
    const sums = sumDecisionPayrollAmounts([
      { employeeId: 'a', decisionId: 'd1', decisionNo: 'QD1', type: 'REWARD', amount: 1_000_000 },
      { employeeId: 'a', decisionId: 'd2', decisionNo: 'QD2', type: 'REWARD', amount: 250_000.5 },
      { employeeId: 'a', decisionId: 'd3', decisionNo: 'QD3', type: 'DISCIPLINE', amount: 300_000 },
      { employeeId: 'b', decisionId: 'd3', decisionNo: 'QD3', type: 'DISCIPLINE', amount: 100_000 },
      { employeeId: 'b', decisionId: 'd4', decisionNo: 'QD4', type: 'REWARD', amount: null },
      { employeeId: 'c', decisionId: 'd5', decisionNo: 'QD5', type: 'TRANSFER', amount: 9 },
    ]);
    expect(sums.get('a')).toMatchObject({ bonus: 1_250_000.5, penalty: 300_000 });
    expect(sums.get('a')?.sources.map((s) => s.decisionNo)).toEqual(['QD1', 'QD2', 'QD3']);
    expect(sums.get('b')).toMatchObject({ bonus: 0, penalty: 100_000 });
    expect(sums.has('c')).toBe(false);
  });

  it('nhận đúng biến trong công thức, không nhầm tên dài hơn', () => {
    expect(formulasUseVariable(['SALARY + BONUS_AMOUNT'], 'BONUS_AMOUNT')).toBe(true);
    expect(formulasUseVariable(['BONUS_AMOUNT'], 'BONUS_AMOUNT')).toBe(true);
    expect(formulasUseVariable(['X_BONUS_AMOUNT_2 + 1'], 'BONUS_AMOUNT')).toBe(false);
    expect(formulasUseVariable([null, undefined, 'MAX(0, PENALTY_AMOUNT)'], 'PENALTY_AMOUNT')).toBe(true);
  });

  it('có tiền mà công thức chưa dùng biến thì báo lỗi nêu số quyết định', () => {
    const amount = sumDecisionPayrollAmounts([
      { employeeId: 'a', decisionId: 'd1', decisionNo: 'QDNS-2026-0001', type: 'REWARD', amount: 1_500_000 },
      { employeeId: 'a', decisionId: 'd2', decisionNo: 'QDNS-2026-0002', type: 'DISCIPLINE', amount: 200_000 },
    ]).get('a');
    const issues = decisionAmountIssues(amount, ['BASE_SALARY']);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain('1.500.000 đ');
    expect(issues[0]).toContain('QDNS-2026-0001');
    expect(issues[1]).toContain('PENALTY_AMOUNT');
    expect(decisionAmountIssues(amount, ['BASE_SALARY + BONUS_AMOUNT - PENALTY_AMOUNT'])).toEqual([]);
    expect(decisionAmountIssues(undefined, [])).toEqual([]);
  });
});
