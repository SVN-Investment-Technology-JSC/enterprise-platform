import {
  explainHrmPayPolicyLine,
  HRM_ATTENDANCE_PENALTY_BASES,
  HRM_PAY_POLICY_METHOD_CATEGORY,
} from '@enterprise-platform/contracts-hrm';
import {
  explainPayLine,
  MONTHLY_PAY_METHODS,
  isReservedPayItemCode,
  monthRange,
  payLinesKey,
  rangesOverlap,
  resolvePayLines,
  splitPaySegments,
  suggestPayItemCode,
  validatePayPolicyLines,
  type PayAssignmentCandidate,
  type PayItemDef,
  type PayLine,
} from './pay-policy';

const def = (id: string, name: string, category: PayItemDef['category']): PayItemDef => ({
  id,
  code: id.toUpperCase(),
  name,
  category,
  taxable: true,
  insurable: false,
});
const ITEMS = new Map(
  [
    def('base', 'Lương theo công', 'EARNING'),
    def('lunch', 'Phụ cấp ăn trưa', 'ALLOWANCE'),
    def('dil', 'Chuyên cần', 'ALLOWANCE'),
    def('ot', 'Tăng ca', 'OVERTIME'),
    def('si', 'BHXH', 'INSURANCE'),
    def('pit', 'Thuế TNCN', 'TAX'),
    def('fee', 'Công đoàn', 'DEDUCTION'),
  ].map((item) => [item.id, item]),
);
const validate = (lines: unknown) => validatePayPolicyLines(lines, ITEMS);
const one = (payItemId: string, method: string, params: Record<string, unknown> = {}) => validate([{ payItemId, method, params }])[0];

describe('FORMULA: kiểm tra thông số', () => {
  const items = new Map([
    ['a', { id: 'a', code: 'ALLOW_A', name: 'Phụ cấp A', category: 'ALLOWANCE' as const, taxable: true, insurable: false }],
    ['b', { id: 'b', code: 'DEDUCT_B', name: 'Trừ B', category: 'DEDUCTION' as const, taxable: false, insurable: false }],
  ]);
  const check = (expression: unknown) => validatePayPolicyLines([{ payItemId: 'b', method: 'FORMULA', params: { expression } }], items);
  it('chuẩn hoá khoảng trắng và nhận biến hệ thống, mã khoản khác', () => {
    expect(check('  BASE_SALARY   *  5 /100 + ALLOW_A  ')[0].params).toEqual({ expression: 'BASE_SALARY * 5 /100 + ALLOW_A' });
  });
  it('từ chối công thức rỗng, biến lạ, cú pháp sai, tự gọi chính khoản và công thức quá dài', () => {
    expect(() => check('')).toThrow(/nhập công thức/);
    expect(() => check('LUONG_LA * 2')).toThrow(/chưa có biến "LUONG_LA"/);
    expect(() => check('BASE_SALARY +')).toThrow();
    expect(() => check('DEDUCT_B + 1')).toThrow(/tự gọi chính khoản/);
    expect(() => check(`BASE_SALARY${' + 1'.repeat(200)}`)).toThrow(/tối đa/);
  });
});

describe('validatePayPolicyLines', () => {
  it('chuẩn hoá thông số từng cách tính và bỏ khoá lạ', () => {
    expect(one('base', 'SALARY_PROFILE', { prorate: 'NONE', foo: 1 }).params).toEqual({ prorate: 'NONE' });
    expect(one('base', 'SALARY_PROFILE').params).toEqual({ prorate: 'WORKED' });
    expect(one('lunch', 'FIXED_MONTHLY', { amount: '500000' }).params).toEqual({ amount: 500_000, prorate: 'NONE' });
    expect(one('lunch', 'PER_WORKDAY', { amount: 30_000 }).params).toEqual({ amount: 30_000, basis: 'WORKDAY_UNITS' });
    expect(one('lunch', 'PER_HOUR', { amount: 20_000 }).params).toEqual({ amount: 20_000, basis: 'PAID' });
    expect(one('fee', 'PERCENT', { percent: 1, base: 'base' }).params).toEqual({ percent: 1, base: 'base' });
    expect(one('dil', 'ATTENDANCE_RULE', { amount: 500_000, maxLateTimes: 3 }).params).toEqual({
      amount: 500_000,
      maxLateTimes: 3,
      maxLateMinutes: null,
      maxUnpaidLeaveDays: null,
      minWorkdays: null,
      prorate: 'NONE',
    });
    expect(one('dil', 'KPI', { amount: 1_000_000 }).params).toEqual({ amount: 1_000_000 });
    expect(one('dil', 'ACTUAL_INPUT', {}).params).toEqual({ required: false });
    expect(one('ot', 'OT_PAY', {}).params).toEqual({ hourly: 'FROM_SALARY', hourlyAmount: null });
    expect(one('ot', 'OT_PAY', { hourly: 'FIXED', hourlyAmount: 50_000 }).params).toEqual({ hourly: 'FIXED', hourlyAmount: 50_000 });
    expect(one('si', 'INSURANCE', { percent: 10.5, cap: 46_800_000 }).params).toEqual({
      percent: 10.5,
      base: 'BASE_SALARY',
      baseAmount: null,
      cap: 46_800_000,
    });
    expect(
      one('pit', 'PIT_PROGRESSIVE', {
        personalDeduction: 15_500_000,
        dependentDeduction: 6_200_000,
        brackets: [{ upTo: 10_000_000, percent: 5 }, { upTo: null, percent: 10 }],
      }).params,
    ).toEqual({
      personalDeduction: 15_500_000,
      dependentDeduction: 6_200_000,
      brackets: [{ upTo: 10_000_000, percent: 5 }, { upTo: null, percent: 10 }],
    });
    expect(one('lunch', 'NONE', { amount: 1 }).params).toEqual({});
  });

  it.each([
    [[{ payItemId: 'x', method: 'KPI' }], 'Dòng 1: chọn khoản lương'],
    [[{ payItemId: 'lunch', method: 'CUSTOM' }], 'chọn cách tính'],
    [[{ payItemId: 'lunch', method: 'PER_WORKDAY', params: { amount: -1 } }], 'Khoản "Phụ cấp ăn trưa": Số tiền phải là số tiền không âm'],
    [[{ payItemId: 'lunch', method: 'PER_WORKDAY', params: { amount: 1.234 } }], 'tối đa 2 chữ số thập phân'],
    [[{ payItemId: 'lunch', method: 'PER_HOUR', params: { amount: 1, basis: 'X' } }], 'Loại giờ không hợp lệ'],
    [[{ payItemId: 'fee', method: 'PERCENT', params: { percent: 1, base: 'fee' } }], 'không lấy tỷ lệ trên chính khoản này'],
    [[{ payItemId: 'fee', method: 'PERCENT', params: { percent: 1, base: 'nope' } }], 'chọn khoản làm cơ sở'],
    [[{ payItemId: 'fee', method: 'PERCENT', params: { percent: 1001, base: 'base' } }], 'Tỷ lệ (%) phải từ 0 đến 1000'],
    [[{ payItemId: 'dil', method: 'ATTENDANCE_RULE', params: { amount: 1 } }], 'cần ít nhất một điều kiện'],
    [[{ payItemId: 'dil', method: 'ATTENDANCE_RULE', params: { amount: 1, maxLateTimes: 1.5 } }], 'số không âm nguyên'],
    [[{ payItemId: 'dil', method: 'ACTUAL_INPUT', params: { required: 'yes' } }], 'Bắt buộc nhập'],
    [[{ payItemId: 'ot', method: 'OT_PAY', params: { hourly: 'FIXED' } }], 'Đơn giá giờ phải là số tiền'],
    [[{ payItemId: 'lunch', method: 'INSURANCE', params: { percent: 8 } }], 'chỉ dùng cho khoản loại bảo hiểm'],
    [[{ payItemId: 'si', method: 'INSURANCE', params: { percent: 101 } }], 'Tỷ lệ đóng (%) phải từ 0 đến 100'],
    [[{ payItemId: 'si', method: 'INSURANCE', params: { percent: 8, base: 'FIXED' } }], 'Mức đóng cố định'],
    [[{ payItemId: 'si', method: 'INSURANCE', params: { percent: 8, cap: 0 } }], 'trần mức đóng phải lớn hơn 0'],
    [[{ payItemId: 'lunch', method: 'PIT_PROGRESSIVE', params: {} }], 'chỉ dùng cho khoản loại thuế'],
    [[{ payItemId: 'base', method: 'OT_PAY', params: {} }], 'chỉ dùng cho khoản loại tăng ca'],
    [
      [{ payItemId: 'pit', method: 'PIT_PROGRESSIVE', params: { personalDeduction: 1, dependentDeduction: 1, brackets: [] } }],
      'biểu thuế cần từ 1 đến 10 bậc',
    ],
    [
      [
        {
          payItemId: 'pit',
          method: 'PIT_PROGRESSIVE',
          params: { personalDeduction: 1, dependentDeduction: 1, brackets: [{ upTo: 10, percent: 5 }, { upTo: 5, percent: 10 }] },
        },
      ],
      'bậc cuối của biểu thuế để trống cận trên',
    ],
    [
      [
        {
          payItemId: 'pit',
          method: 'PIT_PROGRESSIVE',
          params: {
            personalDeduction: 1,
            dependentDeduction: 1,
            brackets: [{ upTo: 10, percent: 5 }, { upTo: 5, percent: 10 }, { upTo: null, percent: 20 }],
          },
        },
      ],
      'cận trên bậc 2 phải lớn hơn bậc trước',
    ],
    [
      [
        { payItemId: 'lunch', method: 'PER_WORKDAY', params: { amount: 1 } },
        { payItemId: 'lunch', method: 'NONE' },
      ],
      'được khai hai lần',
    ],
    ['abc', 'không hợp lệ'],
  ])('từ chối dòng sai với thông báo tiếng Việt (%#)', (lines, message) => {
    expect(() => validate(lines)).toThrow(message);
  });
});

describe('explainPayLine', () => {
  const ex = (method: string, params: Record<string, unknown>) =>
    explainPayLine({ payItemId: 'x', method, params } as PayLine, ITEMS);
  it('diễn giải tiếng Việt cho từng cách tính', () => {
    expect(ex('PER_WORKDAY', { amount: 500_000 })).toBe('500.000 đ × số công hưởng lương');
    expect(ex('FIXED_MONTHLY', { amount: 1_000_000, prorate: 'NONE' })).toBe('1.000.000 đ/tháng');
    expect(ex('FIXED_MONTHLY', { amount: 1_000_000, prorate: 'WORKED' })).toBe(
      '1.000.000 đ/tháng × công hưởng lương / công chuẩn',
    );
    expect(ex('SALARY_PROFILE', { prorate: 'WORKED' })).toBe('Mức lương hồ sơ × công hưởng lương / công chuẩn');
    expect(ex('PER_HOUR', { amount: 25_000, basis: 'ACTUAL' })).toBe('25.000 đ × số giờ làm thực tế');
    expect(ex('PERCENT', { percent: 1, base: 'base' })).toBe('1% × khoản "Lương theo công"');
    expect(ex('ATTENDANCE_RULE', { amount: 500_000, maxLateTimes: 3, maxUnpaidLeaveDays: 0 })).toBe(
      '500.000 đ nếu đi muộn không quá 3 lần, nghỉ không lương không quá 0 ngày; không đạt thì 0',
    );
    expect(ex('KPI', { amount: 2_000_000 })).toContain('%KPI');
    expect(ex('ACTUAL_INPUT', { required: true })).toBe('Số tiền nhập mỗi kỳ (bắt buộc nhập)');
    expect(ex('OT_PAY', { hourly: 'FIXED', hourlyAmount: 40_000 })).toBe('40.000 đ/giờ × giờ tăng ca đã nhân hệ số');
    expect(ex('INSURANCE', { percent: 10.5, base: 'BASE_SALARY', cap: 46_800_000 })).toBe(
      '10,5% × mức lương hồ sơ (mức đóng tối đa 46.800.000 đ); tính một lần cho cả kỳ theo dòng hiệu lực ngày cuối kỳ',
    );
    expect(
      ex('PIT_PROGRESSIVE', { personalDeduction: 15_500_000, dependentDeduction: 6_200_000, brackets: [{}, {}, {}] }),
    ).toContain('Lũy tiến 3 bậc');
    expect(ex('NONE', {})).toBe('Không áp dụng');
  });
});

describe('resolvePayLines: thứ tự ưu tiên', () => {
  const ln = (payItemId: string, method: PayLine['method'], params: Record<string, unknown> = {}): PayLine => ({
    payItemId,
    method,
    params,
  });
  const candidate = (
    scopeType: PayAssignmentCandidate['scopeType'],
    label: string,
    lines: PayLine[],
    over: Partial<PayAssignmentCandidate> = {},
  ): PayAssignmentCandidate => ({
    assignmentId: `a-${label}`,
    policyId: `p-${label}`,
    policyName: `CS ${label}`,
    scopeType,
    scopeRef: scopeType === 'COMPANY' ? null : `ref-${label}`,
    scopeLabel: label,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    versions: [{ id: `v-${label}`, versionNo: 1, effectiveFrom: '2026-01-01', effectiveTo: null, lines }],
    ...over,
  });

  const company = candidate('COMPANY', 'Toàn công ty', [
    ln('base', 'SALARY_PROFILE', { prorate: 'WORKED' }),
    ln('lunch', 'PER_WORKDAY', { amount: 30_000 }),
    ln('dil', 'ATTENDANCE_RULE', { amount: 500_000, maxLateTimes: 3 }),
  ]);

  it('mỗi khoản lấy mức cụ thể nhất; mức trên chỉ ghi đè khoản nó khai', () => {
    const resolved = resolvePayLines(
      {
        COMPANY: [company],
        UNIT: [candidate('UNIT', 'Phòng Kỹ thuật', [ln('lunch', 'PER_WORKDAY', { amount: 40_000 })])],
        EMPLOYEE: [candidate('EMPLOYEE', 'NV001 · An', [ln('dil', 'FIXED_MONTHLY', { amount: 700_000, prorate: 'NONE' })])],
      },
      '2026-12-10',
    );
    const byItem = Object.fromEntries(resolved.lines.map((l) => [l.payItemId, l]));
    expect(byItem['base'].source.scopeLabel).toBe('Toàn công ty');
    expect(byItem['lunch'].params).toEqual({ amount: 40_000 });
    expect(byItem['lunch'].source).toMatchObject({ scopeType: 'UNIT', scopeLabel: 'Phòng Kỹ thuật', versionId: 'v-Phòng Kỹ thuật' });
    expect(byItem['dil'].source.scopeType).toBe('EMPLOYEE');
    expect(resolved.conflicts).toEqual([]);
  });

  it('NONE ở mức trên bỏ khoản của mức dưới', () => {
    const resolved = resolvePayLines(
      { COMPANY: [company], POSITION: [candidate('POSITION', 'Bảo vệ', [ln('dil', 'NONE')])] },
      '2026-12-10',
    );
    expect(resolved.lines.map((l) => l.payItemId)).toEqual(['base', 'lunch']);
    expect(resolved.excluded).toEqual([expect.objectContaining({ payItemId: 'dil', source: expect.objectContaining({ scopeLabel: 'Bảo vệ' }) })]);
  });

  it('thứ tự đầy đủ: Nhân viên > Chức vụ > Phòng ban > Nhóm > Toàn công ty', () => {
    const levels = {
      COMPANY: [candidate('COMPANY', 'Công ty', [ln('lunch', 'PER_WORKDAY', { amount: 1 })])],
      GROUP: [candidate('GROUP', 'Nhóm', [ln('lunch', 'PER_WORKDAY', { amount: 2 })])],
      UNIT: [candidate('UNIT', 'Phòng', [ln('lunch', 'PER_WORKDAY', { amount: 3 })])],
      POSITION: [candidate('POSITION', 'Chức vụ', [ln('lunch', 'PER_WORKDAY', { amount: 4 })])],
      EMPLOYEE: [candidate('EMPLOYEE', 'Nhân viên', [ln('lunch', 'PER_WORKDAY', { amount: 5 })])],
    };
    const order = ['EMPLOYEE', 'POSITION', 'UNIT', 'GROUP', 'COMPANY'] as const;
    order.forEach((level, index) => {
      const subset = Object.fromEntries(order.slice(index).map((l) => [l, levels[l]]));
      expect(resolvePayLines(subset, '2026-12-01').lines[0].source.scopeType).toBe(level);
    });
  });

  it('phòng ban: đơn vị gần nhất có phân công thắng đơn vị cha', () => {
    const resolved = resolvePayLines(
      {
        UNIT: [
          candidate('UNIT', 'Khối Vận hành', [ln('lunch', 'PER_WORKDAY', { amount: 20_000 })], { depth: 1 }),
          candidate('UNIT', 'Phòng Kỹ thuật', [ln('lunch', 'PER_WORKDAY', { amount: 40_000 })], { depth: 0 }),
        ],
      },
      '2026-12-01',
    );
    expect(resolved.lines[0].source.scopeLabel).toBe('Phòng Kỹ thuật');
    // Đơn vị trực tiếp hết hiệu lực: đi ngược lên đơn vị cha.
    const later = resolvePayLines(
      {
        UNIT: [
          candidate('UNIT', 'Khối Vận hành', [ln('lunch', 'PER_WORKDAY', { amount: 20_000 })], { depth: 1 }),
          candidate('UNIT', 'Phòng Kỹ thuật', [ln('lunch', 'PER_WORKDAY', { amount: 40_000 })], {
            depth: 0,
            effectiveTo: '2026-11-30',
          }),
        ],
      },
      '2026-12-01',
    );
    expect(later.lines[0].source.scopeLabel).toBe('Khối Vận hành');
  });

  it('hai nhóm cùng khai một khoản: báo xung đột, không tự đoán im lặng', () => {
    const resolved = resolvePayLines(
      {
        GROUP: [
          candidate('GROUP', 'Lái xe', [ln('lunch', 'PER_WORKDAY', { amount: 40_000 })]),
          candidate('GROUP', 'Ca đêm', [ln('lunch', 'PER_WORKDAY', { amount: 50_000 })]),
        ],
      },
      '2026-12-01',
      ITEMS,
    );
    expect(resolved.conflicts).toEqual([expect.stringContaining('Khoản "Phụ cấp ăn trưa" được khai ở cả')]);
  });

  it('lấy phiên bản theo ngày và bỏ phân công hết hiệu lực', () => {
    const versioned = candidate('COMPANY', 'Công ty', [], {
      versions: [
        { id: 'v1', versionNo: 1, effectiveFrom: '2026-01-01', effectiveTo: '2026-12-15', lines: [ln('lunch', 'PER_WORKDAY', { amount: 30_000 })] },
        { id: 'v2', versionNo: 2, effectiveFrom: '2026-12-16', effectiveTo: null, lines: [ln('lunch', 'PER_WORKDAY', { amount: 40_000 })] },
      ],
    });
    expect(resolvePayLines({ COMPANY: [versioned] }, '2026-12-15').lines[0].source.versionId).toBe('v1');
    expect(resolvePayLines({ COMPANY: [versioned] }, '2026-12-16').lines[0].params).toEqual({ amount: 40_000 });
    const ended = candidate('EMPLOYEE', 'NV', [ln('lunch', 'NONE')], { effectiveTo: '2026-11-30' });
    expect(resolvePayLines({ COMPANY: [versioned], EMPLOYEE: [ended] }, '2026-12-16').lines).toHaveLength(1);
  });

  it('đổi mức giữa kỳ chia thành hai đoạn 01–15 và 16–31', () => {
    const versioned = candidate('COMPANY', 'Công ty', [], {
      versions: [
        { id: 'v1', versionNo: 1, effectiveFrom: '2026-01-01', effectiveTo: '2026-12-15', lines: [ln('lunch', 'PER_WORKDAY', { amount: 30_000 })] },
        { id: 'v2', versionNo: 2, effectiveFrom: '2026-12-16', effectiveTo: null, lines: [ln('lunch', 'PER_WORKDAY', { amount: 40_000 })] },
      ],
    });
    const { from, to } = monthRange('2026-12');
    const days = [];
    for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      const resolved = resolvePayLines({ COMPANY: [versioned] }, date);
      days.push({ date, key: payLinesKey(resolved.lines), value: resolved });
    }
    const segments = splitPaySegments(days);
    expect(segments.map((s) => [s.from, s.to])).toEqual([
      ['2026-12-01', '2026-12-15'],
      ['2026-12-16', '2026-12-31'],
    ]);
  });
});

describe('mã khoản và tiện ích ngày', () => {
  it('sinh mã từ tên tiếng Việt, tránh trùng và tên dành riêng', () => {
    expect(suggestPayItemCode('Phụ cấp ăn trưa', new Set())).toBe('PHU_CAP_AN_TRUA');
    expect(suggestPayItemCode('Phụ cấp ăn trưa', new Set(['PHU_CAP_AN_TRUA']))).toBe('PHU_CAP_AN_TRUA_2');
    expect(suggestPayItemCode('Đi lại', new Set())).toBe('DI_LAI');
    expect(suggestPayItemCode('Base salary', new Set())).toBe('K_BASE_SALARY');
    expect(suggestPayItemCode('Lương', new Set(), 'BASE_PAY')).toBe('BASE_PAY');
    expect(suggestPayItemCode('123', new Set())).toBe('K_123');
    for (const code of ['NET_PAY', 'L_LUNCH', 'SEG1_X', 'KPI_A', 'INPUT_A', 'X_TAX', 'LUNCH_S2', 'LATE_TIMES'])
      expect(isReservedPayItemCode(code)).toBe(true);
    expect(isReservedPayItemCode('LUNCH')).toBe(false);
  });

  it('khoảng tháng và chồng ngày', () => {
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(() => monthRange('2026-13')).toThrow('Tháng không hợp lệ');
    expect(rangesOverlap('2026-01-01', null, '2027-01-01', '2027-02-01')).toBe(true);
    expect(rangesOverlap('2026-01-01', '2026-12-31', '2027-01-01', null)).toBe(false);
    expect(rangesOverlap('2026-01-01', '2026-12-31', '2026-12-31', '2026-12-31')).toBe(true);
  });
});

describe('ATTENDANCE_PENALTY: trừ theo chấm công', () => {
  it('kiểm tra thông số và chỉ hợp lệ với khoản khấu trừ khác', () => {
    expect(HRM_ATTENDANCE_PENALTY_BASES).toContain('LATE_EARLY_EXCESS_TIMES');
    expect(MONTHLY_PAY_METHODS).toContain('ATTENDANCE_PENALTY');
    expect(HRM_PAY_POLICY_METHOD_CATEGORY.ATTENDANCE_PENALTY).toBe('DEDUCTION');
    expect(explainHrmPayPolicyLine({ method: 'ATTENDANCE_PENALTY', params: { amount: 50000, basis: 'LATE_EARLY_EXCESS_TIMES' } })).toContain('vượt hạn mức');
  });
});
