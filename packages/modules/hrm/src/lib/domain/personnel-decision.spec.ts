import {
  type DecisionShape,
  decisionNumberYear,
  decisionShapeErrors,
  isAssigningType,
  isDecisionDue,
  needsCoreAction,
  nextDecisionNumber,
  replacesPrimaryPosition,
  salaryStartDate,
} from './personnel-decision.js';

const base: DecisionShape = {
  decisionType: 'APPOINT',
  employeeId: 'emp-1',
  toPositionNodeId: 'pos-1',
  salaryChanged: false,
};

describe('personnel-decision: loại quyết định', () => {
  it('chỉ bổ nhiệm, thăng chức, điều chuyển, kiêm nhiệm giao chức danh mới', () => {
    expect(isAssigningType('APPOINT')).toBe(true);
    expect(isAssigningType('CONCURRENT')).toBe(true);
    expect(isAssigningType('DISMISS')).toBe(false);
    expect(isAssigningType('CHANGE_MANAGER')).toBe(false);
  });

  it('miễn nhiệm gọi Core nhưng loại đổi người quản lý cũ thì không', () => {
    expect(needsCoreAction('DISMISS')).toBe(true);
    expect(needsCoreAction('CHANGE_MANAGER')).toBe(false);
  });

  it('kiêm nhiệm không thay thế chức danh chính', () => {
    expect(replacesPrimaryPosition('TRANSFER')).toBe(true);
    expect(replacesPrimaryPosition('CONCURRENT')).toBe(false);
  });
});

describe('personnel-decision: decisionShapeErrors', () => {
  it('bổ nhiệm hợp lệ không có lỗi', () => {
    expect(decisionShapeErrors(base)).toEqual([]);
  });

  it('bổ nhiệm thiếu chức danh', () => {
    expect(
      decisionShapeErrors({ ...base, toPositionNodeId: null })[0],
    ).toMatch(/chức danh/i);
  });

  it('miễn nhiệm không được kèm chức danh mới', () => {
    expect(
      decisionShapeErrors({ ...base, decisionType: 'DISMISS' }),
    ).toContain('Loại quyết định này không đổi chức danh.');
  });

  it('thay đổi lương cần mức lương hợp lệ', () => {
    const salary: DecisionShape = { ...base, salaryChanged: true };
    expect(decisionShapeErrors(salary)).toEqual(['Mức lương mới không hợp lệ.']);
    expect(decisionShapeErrors({ ...salary, toBaseSalary: 25_000_000 })).toEqual([]);
    expect(decisionShapeErrors({ ...salary, toBaseSalary: -1 })[0]).toBe('Mức lương mới không hợp lệ.');
  });

  it('điều chỉnh lương: không đổi chức danh, bắt buộc có mức lương mới', () => {
    const adjust: DecisionShape = { ...base, decisionType: 'SALARY_ADJUST', toPositionNodeId: null, salaryChanged: false };
    expect(decisionShapeErrors(adjust)).toContain('Cần nhập mức lương hoặc phụ cấp mới.');
    expect(decisionShapeErrors({ ...adjust, salaryChanged: true, toBaseSalary: 20_000_000 })).toEqual([]);
    expect(decisionShapeErrors({ ...adjust, salaryChanged: true, toBaseSalary: 20_000_000, toPositionNodeId: 'node' })).toContain(
      'Loại quyết định này không đổi chức danh.',
    );
  });

  it('không nhập lương khi chưa bật thay đổi lương', () => {
    expect(decisionShapeErrors({ ...base, toBaseSalary: 5 })).toContain(
      'Cần bật "Thay đổi lương" để nhập thông tin lương mới.',
    );
  });
});

describe('personnel-decision: số quyết định', () => {
  it('cấp số tiếp theo trong năm, bỏ qua năm khác và giá trị lạ', () => {
    expect(nextDecisionNumber(2026, [])).toBe('QDNS-2026-0001');
    expect(
      nextDecisionNumber(2026, [
        'QDNS-2026-0003',
        'QDNS-2026-0009',
        'QDNS-2025-0100',
        'QD-TAY-5',
      ]),
    ).toBe('QDNS-2026-0010');
  });
});

describe('personnel-decision: các mốc ngày (ban hành, hiệu lực từ/đến, áp dụng lương)', () => {
  const dated: DecisionShape = { ...base, effectiveDate: '2026-12-16' };

  it('hiệu lực đến không được trước hiệu lực từ; bằng hoặc sau thì hợp lệ', () => {
    expect(decisionShapeErrors({ ...dated, effectiveTo: '2026-12-15' })).toEqual([
      'Ngày hiệu lực đến không được trước ngày hiệu lực.',
    ]);
    expect(decisionShapeErrors({ ...dated, effectiveTo: '2026-12-16' })).toEqual([]);
    expect(decisionShapeErrors({ ...dated, effectiveTo: null })).toEqual([]);
  });

  it('ngày áp dụng lương chỉ dùng khi đổi lương và không trước hiệu lực từ', () => {
    expect(decisionShapeErrors({ ...dated, salaryEffectiveDate: '2027-01-01' })).toEqual([
      'Ngày áp dụng lương chỉ dùng khi có thay đổi lương.',
    ]);
    const salary = { ...dated, salaryChanged: true, toBaseSalary: 20_000_000, toSalaryType: 'GROSS' as const };
    expect(decisionShapeErrors({ ...salary, salaryEffectiveDate: '2026-12-01' })).toEqual([
      'Ngày áp dụng lương mới không được trước ngày hiệu lực.',
    ]);
    expect(decisionShapeErrors({ ...salary, salaryEffectiveDate: '2027-01-01' })).toEqual([]);
  });

  it('lương mới bắt đầu từ ngày áp dụng lương, không có thì từ ngày hiệu lực', () => {
    expect(salaryStartDate({ effectiveDate: '2026-12-16' })).toBe('2026-12-16');
    expect(salaryStartDate({ effectiveDate: '2026-12-16', salaryEffectiveDate: null })).toBe('2026-12-16');
    expect(salaryStartDate({ effectiveDate: '2026-12-16', salaryEffectiveDate: '2027-01-01' })).toBe('2027-01-01');
  });

  it('số quyết định cấp theo năm ban hành, chưa có ngày ban hành thì theo năm hiệu lực', () => {
    expect(decisionNumberYear({ effectiveDate: '2027-01-05', issueDate: '2026-12-20' })).toBe(2026);
    expect(decisionNumberYear({ effectiveDate: '2027-01-05', issueDate: null })).toBe(2027);
  });

  it('quyết định hẹn ngày chỉ đến hạn khi tới ngày hiệu lực', () => {
    expect(isDecisionDue('2027-01-01', '2026-12-10')).toBe(false);
    expect(isDecisionDue('2026-12-10', '2026-12-10')).toBe(true);
  });
});
