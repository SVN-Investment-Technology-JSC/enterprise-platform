import {
  allowanceChangesOf,
  applyStepLabels,
  buildDecisionPayload,
  decisionPeopleText,
  decisionRowActions,
  decisionTargetText,
  emptyDecisionForm,
  memberAmount,
  membersTotal,
  validateDecisionForm,
  type DecisionFormState,
} from './personnel-decision-rules';

const reward: DecisionFormState = {
  ...emptyDecisionForm('', '2026-12-14'),
  decisionType: 'REWARD',
  reason: 'Hoàn thành dự án',
  decisionForm: 'CASH',
  payrollMode: 'PAYROLL',
  mode: 'APPLY',
  commonAmount: '1000000',
  members: [
    { employeeId: 'a', amount: '' },
    { employeeId: 'b', amount: '1500000' },
  ],
};

describe('quyết định chuẩn 1Office trên form', () => {
  it('ngày ban hành và hiệu lực mặc định là hôm nay', () => {
    expect(emptyDecisionForm('e1', '2026-12-14')).toMatchObject({ issueDate: '2026-12-14', effectiveDate: '2026-12-14' });
  });

  it('khen thưởng: mức chung cho mọi người, sửa riêng người cần khác', () => {
    expect(memberAmount(reward, reward.members[0])).toBe(1_000_000);
    expect(memberAmount(reward, reward.members[1])).toBe(1_500_000);
    expect(membersTotal(reward)).toBe(2_500_000);
    expect(validateDecisionForm(reward)).toEqual([]);
    const payload = buildDecisionPayload(reward);
    expect(payload).toMatchObject({
      decisionType: 'REWARD',
      employeeId: 'a',
      decisionForm: 'CASH',
      payrollMode: 'PAYROLL',
      members: [
        { employeeId: 'a', amount: 1_000_000 },
        { employeeId: 'b', amount: 1_500_000 },
      ],
    });
    expect(payload).not.toHaveProperty('salaryChanged');
  });

  it('khen thưởng: thiếu người, thiếu tiền khi vào lương, chỉ ghi nhận mà vào lương đều bị chặn', () => {
    expect(validateDecisionForm({ ...reward, members: [] })).toContain('Chọn người được khen thưởng.');
    expect(validateDecisionForm({ ...reward, commonAmount: '' })).toContain('Nhập số tiền cho từng người (hoặc mức chung).');
    expect(validateDecisionForm({ ...reward, mode: 'RECORD' })).toContain('Tiền vào kỳ lương phải lập để duyệt và áp dụng.');
    // Bằng khen không có tiền: không hỏi số tiền, không gửi tiền.
    const certificate = { ...reward, decisionForm: 'CERTIFICATE', commonAmount: '', mode: 'RECORD' as const };
    expect(validateDecisionForm(certificate)).toEqual([]);
    expect(buildDecisionPayload(certificate)).toMatchObject({ payrollMode: null, members: [{ employeeId: 'a', amount: null }, { employeeId: 'b', amount: null }] });
  });

  it('người không xem được lương không gửi cách thanh toán hay phụ cấp', () => {
    const payload = buildDecisionPayload({ ...reward, decisionForm: 'CERTIFICATE' }, false);
    expect(payload).not.toHaveProperty('payrollMode');
    expect(payload).not.toHaveProperty('allowanceChanges');
  });

  it('chấm dứt HĐLĐ phải lập để duyệt, gửi kiểu chấm dứt, không gửi lương', () => {
    const form: DecisionFormState = {
      ...emptyDecisionForm('e1', '2026-12-14'),
      decisionType: 'TERMINATION',
      decisionForm: 'MUTUAL',
      reason: 'Thoả thuận',
      mode: 'RECORD',
    };
    expect(validateDecisionForm(form)).toContain('Chấm dứt HĐLĐ phải lập để duyệt và áp dụng.');
    const payload = buildDecisionPayload({ ...form, mode: 'APPLY' });
    expect(payload).toMatchObject({ decisionType: 'TERMINATION', employeeId: 'e1', decisionForm: 'MUTUAL' });
    expect(payload).not.toHaveProperty('salaryChanged');
    expect(applyStepLabels({ decisionType: 'TERMINATION', managerMode: 'KEEP', subordinateMode: 'KEEP' }).map(([k]) => k)).toEqual([
      'core',
      'contract',
      'employee',
    ]);
  });

  it('phụ cấp: chỉ gửi khoản đổi mức, bỏ khoản hoặc thêm mới; trống là giữ nguyên', () => {
    const current = [
      { payItemId: 'lunch', name: 'Ăn trưa', amount: 800_000 },
      { payItemId: 'phone', name: 'Điện thoại', amount: 300_000 },
      { payItemId: 'fuel', name: 'Xăng xe', amount: 500_000 },
    ];
    const edits: DecisionFormState['allowanceEdits'] = {
      lunch: { amount: '900000', remove: false },
      phone: { amount: '', remove: true },
      fuel: { amount: '500000', remove: false },
      house: { amount: '2000000', remove: false },
      other: { amount: '', remove: false },
    };
    expect(allowanceChangesOf({ allowanceEdits: edits }, current)).toEqual([
      { payItemId: 'lunch', amount: 900_000 },
      { payItemId: 'phone', amount: null },
      { payItemId: 'house', amount: 2_000_000 },
    ]);
    const adjust: DecisionFormState = {
      ...emptyDecisionForm('e1', '2026-12-14'),
      decisionType: 'SALARY_ADJUST',
      reason: 'Tăng phụ cấp',
      mode: 'APPLY',
      salaryChanged: false,
      allowanceEdits: edits,
    };
    expect(validateDecisionForm(adjust, { allowances: current })).toEqual([]);
    expect(validateDecisionForm({ ...adjust, allowanceEdits: {} }, { allowances: current })).toContain(
      'Nhập mức lương hoặc phụ cấp mới.',
    );
    expect(buildDecisionPayload(adjust, true, current).allowanceChanges).toHaveLength(3);
    expect(applyStepLabels({ decisionType: 'SALARY_ADJUST', managerMode: 'KEEP', subordinateMode: 'KEEP', salaryChanged: false, allowanceChanges: [{ payItemId: 'lunch', toAmount: 1 }] })).toEqual([
      ['allowance', 'Phụ cấp'],
    ]);
  });

  it('danh sách: nhiều người hiện gọn, nội dung có hình thức và tổng tiền; hủy được khen thưởng đã áp dụng khi có quyền duyệt', () => {
    expect(
      decisionPeopleText({
        employeeId: 'a',
        employeeName: 'An',
        members: [
          { employeeId: 'a', employeeName: 'An', amount: 1 },
          { employeeId: 'b', employeeName: 'Bình', amount: 1 },
          { employeeId: 'c', employeeName: 'Chi', amount: 1 },
        ],
      }),
    ).toBe('An và 2 người khác');
    expect(
      decisionTargetText({ decisionType: 'REWARD', decisionForm: 'CASH', totalAmount: 2_500_000, payrollMode: 'PAYROLL' }),
    ).toBe(`Tiền mặt · ${(2_500_000).toLocaleString('vi-VN')} đ · Cộng vào kỳ lương`);
    expect(decisionRowActions('APPLIED', { manage: true, approve: false }, 'REWARD').cancel).toBe(false);
    expect(decisionRowActions('APPLIED', { manage: false, approve: true }, 'REWARD').cancel).toBe(true);
    expect(decisionRowActions('APPLIED', { manage: true, approve: true }, 'TRANSFER').cancel).toBe(false);
  });
});
