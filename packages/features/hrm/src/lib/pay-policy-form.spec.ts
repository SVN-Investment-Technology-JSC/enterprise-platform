import {
  defaultParams,
  draftErrors,
  draftFromLine,
  explainDraft,
  lineToPayload,
  methodOptionsFor,
  sortAssignmentsByPriority,
  suggestedMethod,
  viDate,
  type LineDraft,
} from './pay-policy-form';

const items = [
  { id: 'lunch', name: 'Phụ cấp ăn trưa' },
  { id: 'base', name: 'Lương theo công' },
];
const draft = (over: Partial<LineDraft>): LineDraft => ({ key: 'k', payItemId: 'lunch', method: 'PER_WORKDAY', params: {}, ...over });

describe('pay-policy-form', () => {
  it('cách tính theo loại khoản: bảo hiểm, thuế, tăng ca chỉ cho đúng loại; luôn có "Không áp dụng"', () => {
    const allowance = methodOptionsFor('ALLOWANCE').map((o) => o.value);
    expect(allowance).toContain('PER_WORKDAY');
    expect(allowance).toContain('NONE');
    expect(allowance).not.toContain('INSURANCE');
    expect(allowance).not.toContain('PIT_PROGRESSIVE');
    expect(allowance).not.toContain('OT_PAY');
    expect(methodOptionsFor('INSURANCE').map((o) => o.value)).toContain('INSURANCE');
    expect(methodOptionsFor('TAX').find((o) => o.value === 'PIT_PROGRESSIVE')?.label).toBe('Thuế TNCN lũy tiến');
    expect(suggestedMethod('OVERTIME')).toBe('OT_PAY');
    expect(suggestedMethod('EARNING')).toBe('SALARY_PROFILE');
  });

  it('đổi thông số nháp sang payload: tiền thành số, ô trống không bắt buộc thành null, bỏ ô ẩn', () => {
    expect(lineToPayload(draft({ params: { amount: '30000' } }))).toEqual({
      payItemId: 'lunch',
      method: 'PER_WORKDAY',
      params: { amount: 30000 },
    });
    expect(
      lineToPayload(draft({ method: 'ATTENDANCE_RULE', params: { ...defaultParams('ATTENDANCE_RULE'), amount: '500000', maxLateTimes: '3' } }))
        .params,
    ).toEqual({ amount: 500000, maxLateTimes: 3, maxLateMinutes: null, maxUnpaidLeaveDays: null, minWorkdays: null, prorate: 'NONE' });
    expect(lineToPayload(draft({ method: 'OT_PAY', params: { hourly: 'FROM_SALARY', hourlyAmount: '99' } })).params).toEqual({
      hourly: 'FROM_SALARY',
    });
    expect(
      lineToPayload(
        draft({
          method: 'PIT_PROGRESSIVE',
          params: {
            personalDeduction: '15500000',
            dependentDeduction: '6200000',
            brackets: [
              { upTo: '10000000', percent: '5' },
              { upTo: '', percent: '10' },
            ],
          },
        }),
      ).params,
    ).toEqual({
      personalDeduction: 15500000,
      dependentDeduction: 6200000,
      brackets: [
        { upTo: 10000000, percent: 5 },
        { upTo: null, percent: 10 },
      ],
    });
  });

  it('công thức: chuẩn hoá khoảng trắng khi gửi, báo thiếu khi chưa nhập, diễn giải đọc được', () => {
    const item = { id: 'i1', code: 'PC_A', name: 'Phụ cấp A' };
    const draft = { key: 'k', payItemId: 'i1', method: 'FORMULA' as const, params: { expression: '  BASE_SALARY  * 5 / 100 ' } };
    expect(lineToPayload(draft)).toEqual({ payItemId: 'i1', method: 'FORMULA', params: { expression: 'BASE_SALARY * 5 / 100' } });
    expect(explainDraft({ ...draft, params: { expression: 'PC_A * 2' } }, [item])).toContain('[Phụ cấp A] × 2');
    expect(draftErrors([{ ...draft, params: { expression: ' ' } }], [item])).toEqual(['Khoản "Phụ cấp A": nhập công thức']);
  });

  it('dòng đã lưu → nháp → payload giữ nguyên', () => {
    const line = { payItemId: 'lunch', method: 'FIXED_MONTHLY' as const, params: { amount: 500000, prorate: 'WORKED' } };
    expect(lineToPayload(draftFromLine(line))).toEqual(line);
  });

  it('diễn giải tiếng Việt cập nhật theo thông số đang nhập', () => {
    expect(explainDraft(draft({ params: { amount: '500000' } }), items)).toBe('500.000 đ × số công hưởng lương');
    expect(explainDraft(draft({ params: { amount: '' } }), items)).toBe('… đ × số công hưởng lương');
    expect(explainDraft(draft({ method: 'PERCENT', params: { percent: '1', base: 'base' } }), items)).toBe(
      '1% × khoản "Lương theo công"',
    );
    expect(explainDraft(draft({ method: '' }), items)).toBe('Chọn cách tính');
    expect(explainDraft(draft({ method: 'NONE' }), items)).toBe('Không áp dụng');
  });

  it('lỗi phía giao diện: thiếu khoản, thiếu cách tính, trùng khoản, thiếu số tiền', () => {
    expect(
      draftErrors(
        [
          draft({ payItemId: '', method: '' }),
          draft({ params: { amount: '' } }),
          draft({ params: { amount: '1' } }),
        ],
        items,
      ),
    ).toEqual([
      'Dòng 1: chọn khoản lương',
      'Dòng 1: chọn cách tính',
      'Khoản "Phụ cấp ăn trưa": nhập số tiền mỗi công',
      'Khoản "Phụ cấp ăn trưa" được khai hai lần',
    ]);
  });

  it('sắp phân công theo ưu tiên Nhân viên > Chức vụ > Phòng ban > Nhóm > Toàn công ty', () => {
    const rows = [
      { scopeType: 'COMPANY' as const, effectiveFrom: '2026-01-01', scopeLabel: 'Toàn công ty' },
      { scopeType: 'GROUP' as const, effectiveFrom: '2026-01-01', scopeLabel: 'Lái xe' },
      { scopeType: 'EMPLOYEE' as const, effectiveFrom: '2026-01-01', scopeLabel: 'An' },
      { scopeType: 'UNIT' as const, effectiveFrom: '2026-01-01', scopeLabel: 'Kỹ thuật' },
      { scopeType: 'POSITION' as const, effectiveFrom: '2026-01-01', scopeLabel: 'Bảo vệ' },
    ];
    expect(sortAssignmentsByPriority(rows).map((r) => r.scopeType)).toEqual(['EMPLOYEE', 'POSITION', 'UNIT', 'GROUP', 'COMPANY']);
    expect(viDate('2026-12-16')).toBe('16/12/2026');
    expect(viDate(null)).toBe('Không thời hạn');
  });
});

describe('pay-policy-form: cách tính theo logic 1Office', () => {
  it('tăng ca mặc định theo loại ngày 150/200/300%; gửi lên dạng rates lồng nhau, đọc lại đúng', () => {
    const line = draft({ payItemId: 'ot', method: 'OT_PAY', params: defaultParams('OT_PAY') });
    const payload = lineToPayload(line);
    expect(payload.params).toEqual({ hourly: 'FROM_SALARY', rates: { weekday: 150, restDay: 200, holiday: 300 } });
    const back = draftFromLine(payload);
    expect(back.params['rateMode']).toBe('BY_DAY_TYPE');
    expect(back.params['rateHoliday']).toBe('300');
    // Dòng cũ không có hệ số theo loại ngày: giữ "theo hệ số trên đơn tăng ca".
    const old = draftFromLine({ payItemId: 'ot', method: 'OT_PAY', params: { hourly: 'FROM_SALARY', hourlyAmount: null } });
    expect(old.params['rateMode']).toBe('APPROVED');
    expect(lineToPayload(old).params).toEqual({ hourly: 'FROM_SALARY' });
  });

  it('phạt đi muộn theo khung: khung và mức theo lần thành số; ô số tiền đơn ẩn đi', () => {
    const line = draft({
      payItemId: 'late',
      method: 'ATTENDANCE_PENALTY',
      params: {
        ...defaultParams('ATTENDANCE_PENALTY'),
        tiers: [{ from: '0', to: '10', amounts: ['10000', '20000', '30000'] }],
      },
    });
    expect(lineToPayload(line).params).toEqual({
      basis: 'LATE_TIERED',
      tiers: [{ fromMinutes: 0, toMinutes: 10, amounts: [10_000, 20_000, 30_000] }],
    });
    expect(explainDraft(line, [{ id: 'late', name: 'Phạt đi muộn' }])).toMatch(/muộn 1–10 phút: 10\.000 đ → 20\.000 đ → 30\.000 đ/);
    expect(draftErrors([{ ...line, params: { ...line.params, tiers: [{ from: '0', to: '10', amounts: [''] }] } }], [{ id: 'late', name: 'Phạt đi muộn' }])).toEqual([
      'Khoản "Phạt đi muộn": nhập đủ khung phút đi muộn',
    ]);
  });

  it('quên chấm công theo lần và cơm ca theo ngày đi làm', () => {
    const punch = draft({ payItemId: 'p', method: 'ATTENDANCE_PENALTY', params: { basis: 'MISSING_PUNCH_TIERED', amounts: ['20000', '50000'] } });
    expect(lineToPayload(punch).params).toEqual({ basis: 'MISSING_PUNCH_TIERED', amounts: [20_000, 50_000] });
    const meal = draft({ params: { amount: '30000', basis: 'MEAL_DAYS' } });
    expect(lineToPayload(meal).params).toEqual({ amount: 30_000, basis: 'MEAL_DAYS' });
    expect(explainDraft(meal, items)).toBe('30.000 đ × số ngày được tính cơm ca');
  });
});
