import {
  DECISION_TYPES,
  applyStepLabels,
  buildDecisionPayload,
  decisionRowActions,
  decisionTargetText,
  decisionToForm,
  decisionValidityLabel,
  emptyDecisionForm,
  isPositionChanging,
  validateDecisionForm,
} from './personnel-decision-rules';

const base = {
  ...emptyDecisionForm('e1'),
  effectiveDate: '2026-11-01',
  reason: 'Điều động',
};

describe('personnel decision rules', () => {
  it('requires a target position only for position-changing types', () => {
    expect(isPositionChanging('DISMISS')).toBe(false);
    expect(isPositionChanging('CHANGE_MANAGER')).toBe(false);
    expect(DECISION_TYPES).not.toContain('CHANGE_MANAGER');
    expect(validateDecisionForm(base, { hasAccount: true })).toContain(
      'Chọn chức danh mới.',
    );
    expect(
      validateDecisionForm(
        { ...base, decisionType: 'DISMISS' },
        { hasAccount: true },
      ),
    ).toEqual([]);
  });

  it('blocks position changes when the employee has no linked account', () => {
    const errors = validateDecisionForm(
      { ...base, toPositionNodeId: 'p1' },
      { hasAccount: false },
    );
    expect(errors.some((e) => e.includes('tài khoản'))).toBe(true);
    expect(
      validateDecisionForm(
        { ...base, decisionType: 'DISMISS' },
        { hasAccount: false },
      ),
    ).toEqual([]);
  });

  it('requires a new salary when salary changes; salary is just the amount (no grade or step)', () => {
    const changed = { ...base, decisionType: 'DISMISS' as const, salaryChanged: true };
    expect(validateDecisionForm(changed, { hasAccount: true })).toEqual(['Nhập lương cơ bản hợp lệ.']);
    expect(validateDecisionForm({ ...changed, toBaseSalary: '20000000' }, { hasAccount: true })).toEqual([]);
  });

  it('điều chỉnh lương: chỉ nhập mức mới, không cần chức danh, phải lập để duyệt', () => {
    const adjust = { ...base, decisionType: 'SALARY_ADJUST' as const, salaryChanged: true, mode: 'APPLY' as const };
    expect(DECISION_TYPES).toContain('SALARY_ADJUST');
    expect(validateDecisionForm(adjust, { hasAccount: false })).toEqual(['Nhập lương cơ bản hợp lệ.']);
    expect(validateDecisionForm({ ...adjust, toBaseSalary: '20000000' }, { hasAccount: false })).toEqual([]);
    expect(validateDecisionForm({ ...adjust, toBaseSalary: '20000000', mode: 'RECORD' })).toEqual(['Điều chỉnh lương phải lập để duyệt và áp dụng.']);
    expect(validateDecisionForm({ ...adjust, toBaseSalary: '20000000', salaryChanged: false })).toContain('Nhập mức lương hoặc phụ cấp mới.');
    const payload = buildDecisionPayload({ ...adjust, toBaseSalary: '20000000' });
    expect(payload).toMatchObject({ decisionType: 'SALARY_ADJUST', salaryChanged: true, toBaseSalary: 20_000_000, toPositionNodeId: null });
    expect(payload).not.toHaveProperty('toSalaryType');
    expect(applyStepLabels({ decisionType: 'SALARY_ADJUST', managerMode: 'KEEP', subordinateMode: 'KEEP' })).toEqual([['salary', 'Lương']]);
  });

  it('salary payload carries only the amount: no grade or step keys', () => {
    const payload = buildDecisionPayload({ ...base, decisionType: 'DISMISS', salaryChanged: true, toBaseSalary: '20000000' });
    expect(payload.toBaseSalary).toBe(20_000_000);
    expect(payload).not.toHaveProperty('toSalaryGradeId');
    expect(payload).not.toHaveProperty('toSalaryStepId');
  });

  it('builds a payload without any manager or subordinate fields', () => {
    const payload = buildDecisionPayload({
      ...base,
      decisionType: 'DISMISS',
      toPositionNodeId: 'stale',
    });
    expect(payload.toPositionNodeId).toBeNull();
    expect(payload.toBaseSalary).toBeNull();
    expect(payload).not.toHaveProperty('managerMode');
    expect(payload).not.toHaveProperty('toManagerEmployeeId');
    expect(payload).not.toHaveProperty('subordinateMode');
    expect(payload).not.toHaveProperty('subordinateTargetEmployeeId');
  });

  it('shows manager and subordinate apply steps only for legacy decisions', () => {
    const keys = (d: Parameters<typeof applyStepLabels>[0]) => applyStepLabels(d).map(([k]) => k);
    expect(keys({ managerMode: 'KEEP', subordinateMode: 'KEEP' })).toEqual(['core', 'salary']);
    expect(keys({ managerMode: 'SET', subordinateMode: 'REASSIGN' })).toEqual([
      'core',
      'manager',
      'subordinates',
      'salary',
    ]);
  });

  it('derives row actions from status and permissions', () => {
    const all = { manage: true, approve: true };
    expect(decisionRowActions('DRAFT', all)).toMatchObject({
      edit: true,
      approve: true,
      reject: true,
      cancel: true,
      retry: false,
    });
    expect(decisionRowActions('APPLY_PENDING', all).retry).toBe(true);
    expect(
      decisionRowActions('DRAFT', { manage: false, approve: false }),
    ).toMatchObject({ edit: false, approve: false });
    expect(decisionRowActions('APPLIED', all).approve).toBe(false);
  });
});

import {
  NO_UNIT_LABEL,
  decisionStats,
  decisionUnitOf,
  groupDecisionsByUnit,
} from './personnel-decision-rules';

describe('nhóm quyết định theo phòng ban', () => {
  const d = (over: Record<string, unknown>) =>
    ({
      id: String(over.decisionNo),
      decisionNo: 'QD-1',
      decisionType: 'TRANSFER',
      status: 'APPLIED',
      effectiveDate: '2026-10-01',
      ...over,
    }) as never;

  it('đơn vị lấy đơn vị sau quyết định, không có thì đơn vị trước, không có nữa thì "Chưa xác định"', () => {
    expect(decisionUnitOf({ toUnitName: 'Phòng A', fromUnitName: 'Phòng B' })).toBe('Phòng A');
    expect(decisionUnitOf({ toUnitName: null, fromUnitName: 'Phòng B' })).toBe('Phòng B');
    expect(decisionUnitOf({ toUnitName: ' ', fromUnitName: undefined })).toBe(NO_UNIT_LABEL);
  });

  it('nhóm sắp theo tên tiếng Việt, "Chưa xác định" cuối cùng; quyết định mới lên trước trong nhóm', () => {
    const groups = groupDecisionsByUnit([
      d({ decisionNo: 'QD-1', toUnitName: 'Phòng Kỹ thuật', effectiveDate: '2026-01-01' }),
      d({ decisionNo: 'QD-2', toUnitName: 'Ban Tổng Giám đốc', effectiveDate: '2026-03-01', status: 'DRAFT' }),
      d({ decisionNo: 'QD-3', toUnitName: 'Phòng Kỹ thuật', effectiveDate: '2026-09-01', status: 'APPLY_PENDING' }),
      d({ decisionNo: 'QD-4', effectiveDate: '2026-02-01', status: 'REJECTED' }),
    ]);
    expect(groups.map((g) => g.unit)).toEqual(['Ban Tổng Giám đốc', 'Phòng Kỹ thuật', NO_UNIT_LABEL]);
    const tech = groups[1];
    expect(tech.rows.map((r) => r.decisionNo)).toEqual(['QD-3', 'QD-1']);
    expect(tech.open).toBe(1);
    expect(tech.applied).toBe(1);
  });

  it('số liệu tổng quan', () => {
    const stats = decisionStats([
      d({ decisionNo: 'a', status: 'DRAFT', toUnitName: 'X' }),
      d({ decisionNo: 'b', status: 'APPROVED', toUnitName: 'X' }),
      d({ decisionNo: 'c', status: 'APPLIED', toUnitName: 'Y' }),
      d({ decisionNo: 'd', status: 'REJECTED', toUnitName: 'Y' }),
      d({ decisionNo: 'e', status: 'CANCELLED', toUnitName: 'Z' }),
    ]);
    expect(stats).toEqual({ total: 5, open: 2, applied: 1, closed: 2, units: 3 });
  });
});

describe('mốc ngày, lương và cách lưu của quyết định', () => {
  const form = { ...base, decisionType: 'DISMISS' as const };

  it('mặc định chỉ ghi nhận lịch sử, giữ nguyên lương, ngày ban hành điền sẵn', () => {
    const empty = emptyDecisionForm('e1', '2026-12-10');
    expect(empty).toMatchObject({ mode: 'RECORD', salaryChanged: false, issueDate: '2026-12-10', effectiveTo: '' });
    const payload = buildDecisionPayload({ ...form, issueDate: '2026-12-10' });
    expect(payload).toMatchObject({ mode: 'RECORD', salaryChanged: false, issueDate: '2026-12-10', effectiveTo: null });
    expect(payload.salaryEffectiveDate).toBeNull();
  });

  it('hiệu lực đến không được trước hiệu lực từ', () => {
    expect(validateDecisionForm({ ...form, effectiveTo: '2026-10-31' })).toContain(
      'Hiệu lực đến không được trước hiệu lực từ.',
    );
    expect(validateDecisionForm({ ...form, effectiveTo: '2026-11-01' })).toEqual([]);
  });

  it('ngày áp dụng lương mặc định bằng hiệu lực từ; chỉ gửi khi khác và không được sớm hơn', () => {
    const salary = { ...form, salaryChanged: true, toBaseSalary: '20000000' };
    expect(buildDecisionPayload(salary).salaryEffectiveDate).toBeNull();
    expect(buildDecisionPayload({ ...salary, salaryEffectiveDate: '2026-11-01' }).salaryEffectiveDate).toBeNull();
    expect(buildDecisionPayload({ ...salary, salaryEffectiveDate: '2026-12-01' }).salaryEffectiveDate).toBe('2026-12-01');
    expect(validateDecisionForm({ ...salary, salaryEffectiveDate: '2026-10-01' })).toContain(
      'Ngày áp dụng lương không được trước hiệu lực từ.',
    );
    // Không xem được lương: không gửi phần lương nào, kể cả ngày áp dụng lương.
    expect(buildDecisionPayload({ ...salary, salaryEffectiveDate: '2026-12-01' }, false)).not.toHaveProperty(
      'salaryEffectiveDate',
    );
  });

  it('bãi nhiệm chỉ ghi nhận; áp dụng được chọn cho các loại khác', () => {
    expect(validateDecisionForm({ ...form, decisionType: 'REVOKE', replacesDecisionId: 'c1', mode: 'APPLY' })).toContain(
      'Bãi nhiệm chỉ ghi nhận vào lịch sử công tác.',
    );
    expect(buildDecisionPayload({ ...form, mode: 'APPLY' }).mode).toBe('APPLY');
  });

  it('mở lại quyết định để sửa: giữ cách lưu theo trạng thái và các mốc ngày', () => {
    const d = {
      decisionType: 'PROMOTE',
      employeeId: 'e1',
      status: 'DRAFT',
      effectiveDate: '2027-01-01',
      issueDate: '2026-12-10',
      effectiveTo: null,
      salaryEffectiveDate: '2027-02-01',
      reason: 'x',
      salaryChanged: true,
    } as never;
    expect(decisionToForm(d)).toMatchObject({
      mode: 'APPLY',
      issueDate: '2026-12-10',
      effectiveTo: '',
      salaryEffectiveDate: '2027-02-01',
    });
    expect(decisionToForm({ ...(d as object), status: 'RECORDED', issueDate: null } as never)).toMatchObject({
      mode: 'RECORD',
      issueDate: '',
    });
  });

  it('nhãn hiệu lực: chờ hiệu lực khi đã duyệt chưa áp dụng; hết hiệu lực khi quá hiệu lực đến', () => {
    expect(decisionValidityLabel({ status: 'APPROVED', expired: false })).toBe('Chờ hiệu lực');
    expect(decisionValidityLabel({ status: 'APPLIED', expired: true })).toBe('Đã hết hiệu lực');
    expect(decisionValidityLabel({ status: 'RECORDED', expired: true })).toBe('Đã hết hiệu lực');
    expect(decisionValidityLabel({ status: 'APPLIED', expired: false })).toBeNull();
    expect(decisionValidityLabel({ status: 'CANCELLED', expired: true })).toBeNull();
  });

  it('chức vụ và đơn vị mới cho danh sách', () => {
    expect(
      decisionTargetText({ decisionType: 'PROMOTE', toPositionName: 'Trưởng phòng', toUnitName: 'Kỹ thuật', fromPositionName: null }),
    ).toBe('Trưởng phòng · Kỹ thuật');
    expect(
      decisionTargetText({ decisionType: 'DISMISS', toPositionName: null, toUnitName: null, fromPositionName: 'Tổ trưởng' }),
    ).toBe('Miễn nhiệm: Tổ trưởng');
  });
});
