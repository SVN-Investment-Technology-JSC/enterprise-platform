import { payrollSystemInputs } from '../infrastructure/hrm-payroll-calculation';
import {
  buildSegmentInputs,
  compilePayPolicy,
  PAY_POLICY_INFO_TYPE,
  PAY_POLICY_SYSTEM_INPUTS,
  persistedComponents,
  TAXABLE_INCOME_CODE,
  type PayCompileInput,
  type PayCompileLine,
  type PaySegmentFacts,
} from './pay-policy-compiler';
import type { PayItemDef } from './pay-policy';
import { evaluatePayroll } from './payroll-formula';

const item = (id: string, code: string, category: PayItemDef['category'], taxable = true): PayItemDef => ({
  id,
  code,
  name: code,
  category,
  taxable,
  insurable: false,
});
const ITEMS = {
  base: item('i-base', 'BASE_PAY', 'EARNING'),
  lunch: item('i-lunch', 'LUNCH', 'ALLOWANCE', false),
  diligence: item('i-dil', 'DILIGENCE', 'ALLOWANCE'),
  hourly: item('i-hour', 'HOURLY', 'EARNING'),
  bonus: item('i-bonus', 'BONUS', 'EARNING'),
  kpi: item('i-kpi', 'SALES_KPI', 'EARNING'),
  ot: item('i-ot', 'OT_PAY', 'OVERTIME'),
  si: item('i-si', 'SOCIAL_INSURANCE', 'INSURANCE'),
  pit: item('i-pit', 'PIT', 'TAX'),
  union: item('i-union', 'UNION_FEE', 'DEDUCTION'),
  phone: item('i-phone', 'PHONE', 'ALLOWANCE'),
};
const ALL_ITEMS = Object.values(ITEMS);
const line = (payItemId: string, method: PayCompileLine['method'], params: Record<string, unknown> = {}): PayCompileLine => ({
  payItemId,
  method,
  params,
});

/** Số liệu công chuẩn 22 ngày × 480 phút. */
const STANDARD = 22 * 480;
const facts = (over: Partial<PaySegmentFacts> = {}): PaySegmentFacts => ({
  paidMinutes: STANDARD,
  workdayUnits: 22,
  scheduledMinutes: STANDARD,
  workedMinutes: STANDARD,
  weightedOtMinutes: 0,
  baseSalary: 10_000_000,
  ...over,
});
const system = (over: Record<string, number> = {}): Record<string, number> => ({
  BASE_SALARY: 10_000_000,
  SCHEDULED_MINUTES: STANDARD,
  STANDARD_PERIOD_MINUTES: STANDARD,
  OT_MINUTES: 0,
  OT_COUNTED_MINUTES: 0,
  LATE_MINUTES: 0,
  WORKDAY_UNITS: 22,
  REGISTERED_DEPENDENT_COUNT: 0,
  TRIP_ALLOWANCE_AMOUNT: 0,
  ADVANCE_DUE: 0,
  MANUAL_EARNINGS: 0,
  MANUAL_DEDUCTIONS: 0,
  ...over,
});

/**
 * Chạy như GĐ4 sẽ chạy: evaluatePayroll trên toàn bộ thành phần, rồi kiểm các ràng buộc có sẵn của calculatePayroll
 * (không âm, NET khớp gross − deduction ±0.011, ADVANCE khớp) trên các thành phần được lưu (khác INFO).
 */
function run(
  segments: { lines: PayCompileLine[]; facts?: Partial<PaySegmentFacts>; from?: string; to?: string }[],
  inputs: Record<string, number> = {},
  options: Partial<PayCompileInput> = {},
) {
  const compiled = compilePayPolicy({
    items: ALL_ITEMS,
    segments: segments.map((s, i) => ({ from: s.from ?? `2026-12-0${i + 1}`, to: s.to ?? `2026-12-0${i + 1}`, lines: s.lines })),
    ...options,
  });
  const allInputs = {
    ...system(),
    ...buildSegmentInputs(segments.map((s) => facts(s.facts))),
    ...compiled.paramInputs,
    ...inputs,
  };
  const calculated = evaluatePayroll(compiled.components, allInputs);
  const persisted = persistedComponents(calculated);
  const negatives = persisted.filter((c) => c.amount < 0);
  expect(negatives).toEqual([]);
  const total = (types: string[]) =>
    Math.round(persisted.filter((c) => types.includes(c.type)).reduce((n, c) => n + c.amount, 0) * 100) / 100;
  const gross = total(['EARNING', 'ALLOWANCE', 'OVERTIME']) + allInputs.MANUAL_EARNINGS;
  const deduction =
    total(['STATUTORY_DEDUCTION', 'TAX_DEDUCTION', 'ADVANCE_DEDUCTION', 'OTHER_DEDUCTION']) + allInputs.MANUAL_DEDUCTIONS;
  const net = total(['NET_PAY']);
  expect(Math.abs(gross - deduction - net)).toBeLessThanOrEqual(0.011);
  expect(Math.abs(total(['ADVANCE_DEDUCTION']) - allInputs.ADVANCE_DUE)).toBeLessThanOrEqual(0.011);
  const amount = (code: string) => calculated.find((c) => c.code === code)?.amount;
  return { compiled, calculated, amount, gross, deduction, net };
}

describe('compilePayPolicy: từng cách tính', () => {
  it('chỉ dùng biến hệ thống đang có của bảng lương', () => {
    for (const name of PAY_POLICY_SYSTEM_INPUTS) expect(payrollSystemInputs).toContain(name);
  });

  it('SALARY_PROFILE theo công = mức hồ sơ × phút hưởng lương / công chuẩn (như PRORATED_BASE_PAY); NONE = cả tháng', () => {
    const worked = run([{ lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'WORKED' })], facts: { paidMinutes: 20 * 480 } }]);
    expect(worked.amount('BASE_PAY')).toBe(9_090_909.09);
    expect(worked.compiled.components.find((c) => c.code === 'BASE_PAY')!.explanation).toBe(
      'Mức lương hồ sơ × công hưởng lương / công chuẩn',
    );
    const full = run([{ lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' })], facts: { paidMinutes: 20 * 480 } }]);
    expect(full.amount('BASE_PAY')).toBe(10_000_000);
  });

  it('FIXED_MONTHLY: cả tháng hoặc theo công', () => {
    const r = run([
      {
        lines: [
          line('i-phone', 'FIXED_MONTHLY', { amount: 500_000, prorate: 'NONE' }),
          line('i-bonus', 'FIXED_MONTHLY', { amount: 2_200_000, prorate: 'WORKED' }),
        ],
        facts: { paidMinutes: 11 * 480 },
      },
    ]);
    expect(r.amount('PHONE')).toBe(500_000);
    expect(r.amount('BONUS')).toBe(1_100_000);
    expect(r.compiled.paramInputs).toMatchObject({ L_PHONE_AMOUNT: 500_000, L_BONUS_AMOUNT: 2_200_000 });
  });

  it('PER_WORKDAY = số tiền × công hưởng lương; diễn giải tiếng Việt', () => {
    const r = run([{ lines: [line('i-lunch', 'PER_WORKDAY', { amount: 30_000 })], facts: { workdayUnits: 20.5 } }]);
    expect(r.amount('LUNCH')).toBe(615_000);
    expect(r.compiled.components.find((c) => c.code === 'LUNCH')!.explanation).toBe('30.000 đ × số công hưởng lương');
  });

  it('PER_HOUR theo giờ hưởng lương hoặc giờ thực tế', () => {
    const paid = run([
      { lines: [line('i-hour', 'PER_HOUR', { amount: 50_000, basis: 'PAID' })], facts: { paidMinutes: 600, workedMinutes: 540 } },
    ]);
    expect(paid.amount('HOURLY')).toBe(500_000);
    const actual = run([
      { lines: [line('i-hour', 'PER_HOUR', { amount: 50_000, basis: 'ACTUAL' })], facts: { paidMinutes: 600, workedMinutes: 540 } },
    ]);
    expect(actual.amount('HOURLY')).toBe(450_000);
  });

  it('PERCENT trên lương hồ sơ hoặc trên một khoản khác', () => {
    const r = run([
      {
        lines: [
          line('i-base', 'SALARY_PROFILE', { prorate: 'WORKED' }),
          line('i-bonus', 'PERCENT', { percent: 10, base: 'BASE_SALARY' }),
          line('i-union', 'PERCENT', { percent: 1, base: 'i-base' }),
        ],
        facts: { paidMinutes: 11 * 480 },
      },
    ]);
    expect(r.amount('BASE_PAY')).toBe(5_000_000);
    expect(r.amount('BONUS')).toBe(1_000_000);
    expect(r.amount('UNION_FEE')).toBe(50_000);
    expect(r.net).toBe(5_950_000);
  });

  it('ATTENDANCE_RULE: đạt mọi điều kiện thì hưởng, không đạt thì 0; biến GĐ4 được khai báo', () => {
    const lines = [line('i-dil', 'ATTENDANCE_RULE', { amount: 500_000, maxLateTimes: 2, maxUnpaidLeaveDays: 0, minWorkdays: 20 })];
    const pass = run([{ lines }], { LATE_TIMES: 2, UNPAID_LEAVE_DAYS: 0 });
    expect(pass.amount('DILIGENCE')).toBe(500_000);
    expect(pass.compiled.pendingInputs.sort()).toEqual(['LATE_TIMES', 'UNPAID_LEAVE_DAYS']);
    expect(run([{ lines }], { LATE_TIMES: 3, UNPAID_LEAVE_DAYS: 0 }).amount('DILIGENCE')).toBe(0);
    expect(run([{ lines }], { LATE_TIMES: 0, UNPAID_LEAVE_DAYS: 0.5 }).amount('DILIGENCE')).toBe(0);
    const fewDays = { ...system(), WORKDAY_UNITS: 19 };
    expect(run([{ lines }], { ...fewDays, LATE_TIMES: 0, UNPAID_LEAVE_DAYS: 0 }).amount('DILIGENCE')).toBe(0);
    // Thiếu biến GĐ4 thì engine báo, không tự coi là 0.
    expect(() => run([{ lines }])).toThrow('LATE_TIMES');
    // Điều kiện chỉ dùng biến đang có: không cần biến GĐ4.
    const minutes = run([{ lines: [line('i-dil', 'ATTENDANCE_RULE', { amount: 300_000, maxLateMinutes: 30 })] }], { LATE_MINUTES: 45 });
    expect(minutes.amount('DILIGENCE')).toBe(0);
    expect(minutes.compiled.pendingInputs).toEqual([]);
  });

  it('KPI = số tiền × %KPI; %KPI là biến nhập bắt buộc', () => {
    const r = run([{ lines: [line('i-kpi', 'KPI', { amount: 2_000_000 })] }], { KPI_SALES_KPI: 85 });
    expect(r.amount('SALES_KPI')).toBe(1_700_000);
    expect(r.compiled.variableInputs).toEqual([
      expect.objectContaining({ name: 'KPI_SALES_KPI', kind: 'KPI', required: true, payItemId: 'i-kpi' }),
    ]);
    expect(() => run([{ lines: [line('i-kpi', 'KPI', { amount: 2_000_000 })] }])).toThrow('KPI_SALES_KPI');
  });

  it('ACTUAL_INPUT lấy số nhập của kỳ, cờ bắt buộc chuyển cho bên gọi', () => {
    const r = run([{ lines: [line('i-bonus', 'ACTUAL_INPUT', { required: true })] }], { INPUT_BONUS: 1_234_567 });
    expect(r.amount('BONUS')).toBe(1_234_567);
    expect(r.compiled.variableInputs[0]).toMatchObject({ name: 'INPUT_BONUS', kind: 'ACTUAL', required: true });
  });

  it('ATTENDANCE_PENALTY: trừ theo số lần trễ / sớm vượt hạn mức, giờ vắng không phép, ngày vắng cả ca; không vi phạm thì 0', () => {
    const base = [line('i-base', 'FIXED_MONTHLY', { amount: 10_000_000, prorate: 'NONE' })];
    const excess = run(
      [{ lines: [...base, line('i-union', 'ATTENDANCE_PENALTY', { amount: 50_000, basis: 'LATE_EARLY_EXCESS_TIMES' })] }],
      { LATE_EARLY_EXCESS_TIMES: 3 },
    );
    expect(excess.amount('UNION_FEE')).toBe(150_000);
    const hours = run(
      [{ lines: [...base, line('i-union', 'ATTENDANCE_PENALTY', { amount: 30_000, basis: 'ABSENCE_UNAUTHORIZED_HOURS' })] }],
      { ABSENCE_UNAUTHORIZED_MINUTES: 150 },
    );
    expect(hours.amount('UNION_FEE')).toBe(75_000);
    const days = run(
      [{ lines: [...base, line('i-union', 'ATTENDANCE_PENALTY', { amount: 300_000, basis: 'ABSENT_UNAUTHORIZED_DAYS' })] }],
      { ABSENT_UNAUTHORIZED_DAYS: 1.5 },
    );
    expect(days.amount('UNION_FEE')).toBe(450_000);
    const none = run([{ lines: [...base, line('i-union', 'ATTENDANCE_PENALTY', { amount: 50_000, basis: 'LATE_EARLY_EXCESS_TIMES' })] }], {
      LATE_EARLY_EXCESS_TIMES: 0,
    });
    expect(none.amount('UNION_FEE')).toBe(0);
  });

  it('FORMULA: tính một lần cho cả kỳ từ biến chấm công, lương và khoản lương khác; khoản không áp dụng coi như 0', () => {
    const base = [line('i-base', 'FIXED_MONTHLY', { amount: 10_000_000, prorate: 'NONE' })];
    const formula = (expression: string) => line('i-union', 'FORMULA', { expression });
    // Lương hồ sơ chia công chuẩn × công hưởng lương, trừ 50.000 mỗi lần trễ / sớm vượt hạn mức.
    const r = run(
      [{ lines: [...base, formula('MAX(0, BASE_SALARY / STANDARD_WORKDAYS * WORKDAY_UNITS - 50000 * LATE_EARLY_EXCESS_TIMES)')] }],
      { STANDARD_WORKDAYS: 22, LATE_EARLY_EXCESS_TIMES: 3 },
    );
    expect(r.amount('UNION_FEE')).toBe(10_000_000 - 150_000);
    // Gọi khoản khác bằng mã: nhân viên có khoản thì lấy số của khoản, không có thì 0.
    const called = run([{ lines: [...base, formula('BASE_PAY * 5 / 100')] }]);
    expect(called.amount('UNION_FEE')).toBe(500_000);
    const missing = run([{ lines: [...base, formula('LUNCH * 5 / 100 + 7')] }]);
    expect(missing.amount('UNION_FEE')).toBe(7);
    expect(called.compiled.components.find((c) => c.code === 'UNION_FEE')?.explanation).toContain('[BASE_PAY]');
  });

  it('OT_PAY: đơn giá từ lương hồ sơ hoặc cố định, nhân phần OT được tính lương khi có trần nghỉ bù', () => {
    const fromSalary = run(
      [{ lines: [line('i-ot', 'OT_PAY', { hourly: 'FROM_SALARY' })], facts: { weightedOtMinutes: 1056 } }],
      { OT_MINUTES: 704, OT_COUNTED_MINUTES: 704 },
    );
    // 10.000.000 / 176 giờ × 17,6 giờ đã nhân hệ số = 1.000.000
    expect(fromSalary.amount('OT_PAY')).toBe(1_000_000);
    const capped = run(
      [{ lines: [line('i-ot', 'OT_PAY', { hourly: 'FIXED', hourlyAmount: 60_000 })], facts: { weightedOtMinutes: 600 } }],
      { OT_MINUTES: 400, OT_COUNTED_MINUTES: 200 },
    );
    expect(capped.amount('OT_PAY')).toBe(300_000);
    expect(run([{ lines: [line('i-ot', 'OT_PAY', { hourly: 'FROM_SALARY' })] }]).amount('OT_PAY')).toBe(0);
  });
});

describe('compilePayPolicy: khấu trừ tháng', () => {
  it('bảo hiểm có trần: dưới trần theo lương, trên trần theo trần', () => {
    const si = line('i-si', 'INSURANCE', { percent: 10.5, base: 'BASE_SALARY', cap: 46_800_000 });
    expect(run([{ lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' }), si] }]).amount('SOCIAL_INSURANCE')).toBe(1_050_000);
    const high = run(
      [{ lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' }), si], facts: { baseSalary: 60_000_000 } }],
      { BASE_SALARY: 60_000_000 },
    );
    expect(high.amount('SOCIAL_INSURANCE')).toBe(4_914_000);
    expect(high.compiled.components.find((c) => c.code === 'SOCIAL_INSURANCE')!.explanation).toContain('tính một lần cho cả kỳ');
    const fixed = run([
      { lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' }), line('i-si', 'INSURANCE', { percent: 8, base: 'FIXED', baseAmount: 5_000_000 })] },
    ]);
    expect(fixed.amount('SOCIAL_INSURANCE')).toBe(400_000);
  });

  const brackets = [
    { upTo: 10_000_000, percent: 5 },
    { upTo: 30_000_000, percent: 10 },
    { upTo: 60_000_000, percent: 20 },
    { upTo: 100_000_000, percent: 30 },
    { upTo: null, percent: 35 },
  ];
  const pit = line('i-pit', 'PIT_PROGRESSIVE', { personalDeduction: 15_500_000, dependentDeduction: 6_200_000, brackets });

  it.each([
    [0, 0],
    [5_000_000, 250_000],
    [10_000_000, 500_000],
    [25_000_000, 2_000_000],
    [30_000_000, 2_500_000],
    [60_000_000, 8_500_000],
    [100_000_000, 20_500_000],
    [150_000_000, 38_000_000],
  ])('thuế lũy tiến từng bậc: thu nhập tính thuế %d → thuế %d', (taxable, tax) => {
    const r = run([
      { lines: [line('i-bonus', 'FIXED_MONTHLY', { amount: taxable + 15_500_000, prorate: 'NONE' }), pit] },
    ]);
    expect(r.amount(TAXABLE_INCOME_CODE)).toBe(taxable);
    expect(r.amount('PIT')).toBe(tax);
    expect(r.compiled.taxableIncomeCode).toBe(TAXABLE_INCOME_CODE);
  });

  it('thu nhập tính thuế trừ bảo hiểm, giảm trừ người phụ thuộc, bỏ khoản không chịu thuế, không âm', () => {
    const r = run(
      [
        {
          lines: [
            line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' }),
            line('i-lunch', 'PER_WORKDAY', { amount: 30_000 }),
            line('i-si', 'INSURANCE', { percent: 10.5, base: 'BASE_SALARY' }),
            pit,
          ],
          facts: { baseSalary: 40_000_000 },
        },
      ],
      { BASE_SALARY: 40_000_000, REGISTERED_DEPENDENT_COUNT: 1 },
    );
    // 40.000.000 − 4.200.000 − 15.500.000 − 6.200.000 = 14.100.000 (phụ cấp ăn trưa không chịu thuế)
    expect(r.amount(TAXABLE_INCOME_CODE)).toBe(14_100_000);
    expect(r.amount('PIT')).toBe(500_000 + 410_000);
    const low = run([{ lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' }), pit] }], { REGISTERED_DEPENDENT_COUNT: 2 });
    expect(low.amount(TAXABLE_INCOME_CODE)).toBe(0);
    expect(low.amount('PIT')).toBe(0);
    // Thành phần phụ không được lưu thành payroll_items.
    expect(persistedComponents(low.compiled.components).map((c) => c.code)).not.toContain(TAXABLE_INCOME_CODE);
  });
});

describe('compilePayPolicy: đổi mức giữa kỳ, khoản tự động, thực lĩnh', () => {
  it('đổi lương từ 16/12: 01–15 mức cũ, 16–31 mức mới, khoản tổng = tổng các đoạn', () => {
    // Tháng 12/2026: 01–15 có 11 ngày công, 16–31 có 12 ngày công (23 ngày × 480 phút).
    const standard = 23 * 480;
    const r = run(
      [
        {
          from: '2026-12-01',
          to: '2026-12-15',
          lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'WORKED' }), line('i-lunch', 'PER_WORKDAY', { amount: 30_000 })],
          facts: { paidMinutes: 11 * 480, scheduledMinutes: 11 * 480, workdayUnits: 11, baseSalary: 10_000_000 },
        },
        {
          from: '2026-12-16',
          to: '2026-12-31',
          lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'WORKED' }), line('i-lunch', 'PER_WORKDAY', { amount: 40_000 })],
          facts: { paidMinutes: 12 * 480, scheduledMinutes: 12 * 480, workdayUnits: 12, baseSalary: 12_000_000 },
        },
      ],
      { SCHEDULED_MINUTES: standard, STANDARD_PERIOD_MINUTES: standard },
    );
    expect(r.amount('BASE_PAY_S1')).toBe(4_782_608.7);
    expect(r.amount('BASE_PAY_S2')).toBe(6_260_869.57);
    expect(r.amount('BASE_PAY')).toBe(11_043_478.27);
    expect(r.amount('LUNCH_S1')).toBe(330_000);
    expect(r.amount('LUNCH_S2')).toBe(480_000);
    expect(r.amount('LUNCH')).toBe(810_000);
    const segment = r.compiled.components.find((c) => c.code === 'BASE_PAY_S1')!;
    expect(segment).toMatchObject({ type: PAY_POLICY_INFO_TYPE, role: 'SEGMENT', segment: 1 });
    expect(r.compiled.paramInputs).toMatchObject({ L_LUNCH_S1_AMOUNT: 30_000, L_LUNCH_S2_AMOUNT: 40_000 });
    expect(r.compiled.segmentInputs).toEqual(
      expect.arrayContaining(['SEG1_PAID_MINUTES', 'SEG2_PAID_MINUTES', 'SEG1_WORKDAY_UNITS', 'SEG2_BASE_SALARY']),
    );
    // Thực lĩnh chỉ cộng khoản tổng, không cộng trùng phần đoạn.
    expect(r.net).toBeCloseTo(11_853_478.27, 2);
  });

  it('khoản chỉ có ở một đoạn: tổng chỉ cộng đoạn có khai', () => {
    const r = run([
      { lines: [line('i-phone', 'FIXED_MONTHLY', { amount: 600_000, prorate: 'NONE' })], facts: { scheduledMinutes: STANDARD / 2 } },
      { lines: [], facts: { scheduledMinutes: STANDARD / 2 } },
    ]);
    expect(r.amount('PHONE')).toBe(300_000);
    expect(r.compiled.components.find((c) => c.code === 'PHONE')!.formula).toBe('PHONE_S1');
  });

  it('công tác phí, thu hồi tạm ứng, điều chỉnh tay: NET và ADVANCE khớp ràng buộc của bảng lương', () => {
    const r = run(
      [{ lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' }), line('i-union', 'FIXED_MONTHLY', { amount: 100_000, prorate: 'NONE' })] }],
      { TRIP_ALLOWANCE_AMOUNT: 750_000, ADVANCE_DUE: 2_000_000, MANUAL_EARNINGS: 300_000, MANUAL_DEDUCTIONS: 50_000 },
      { tripAllowanceAmount: 750_000, advanceDue: 2_000_000 },
    );
    expect(r.amount('TRIP_ALLOWANCE')).toBe(750_000);
    expect(r.amount('ADVANCE_DEDUCTION')).toBe(2_000_000);
    expect(r.amount('NET_PAY')).toBe(10_000_000 + 750_000 + 300_000 - 100_000 - 2_000_000 - 50_000);
  });

  it('không có công tác phí / tạm ứng thì không sinh khoản tự động', () => {
    const r = run([{ lines: [line('i-base', 'SALARY_PROFILE', { prorate: 'NONE' })] }], {}, { tripAllowanceAmount: 0, advanceDue: 0 });
    expect(r.compiled.components.map((c) => c.code)).toEqual(['BASE_PAY', 'NET_PAY']);
    expect(r.compiled.components.find((c) => c.code === 'NET_PAY')!.formula).toBe('BASE_PAY + MANUAL_EARNINGS - MANUAL_DEDUCTIONS');
  });

  it('không tính trùng nghỉ có lương: công hưởng lương chỉ lấy PAID_MINUTES / WORKDAY_UNITS', () => {
    const lines = [line('i-base', 'SALARY_PROFILE', { prorate: 'WORKED' }), line('i-lunch', 'PER_WORKDAY', { amount: 30_000 })];
    // 20 ngày làm + 2 ngày phép năm: paid_minutes và workday_units của bảng công đã gồm 2 ngày phép.
    const withLeave = run([{ lines, facts: { paidMinutes: STANDARD, workdayUnits: 22, workedMinutes: 20 * 480 } }], {
      PAID_LEAVE_MINUTES: 960,
      ANNUAL_LEAVE_DAYS: 2,
    });
    expect(withLeave.amount('BASE_PAY')).toBe(10_000_000);
    expect(withLeave.amount('LUNCH')).toBe(660_000);
    const formulas = withLeave.compiled.components.map((c) => c.formula).join(' ');
    for (const name of ['PAID_LEAVE_MINUTES', 'ANNUAL_LEAVE_DAYS', 'PAID_PERSONAL_LEAVE_DAYS', 'HOLIDAY_PAID_MINUTES'])
      expect(formulas).not.toContain(name);
  });

  it('snapshot truy xuất được nguồn phân công và phiên bản của từng khoản', () => {
    const source = {
      scopeType: 'COMPANY' as const,
      scopeLabel: 'Toàn công ty',
      assignmentId: 'a1',
      policyId: 'p1',
      policyName: 'Chính sách chung',
      versionId: 'v1',
      versionNo: 1,
    };
    const compiled = compilePayPolicy({
      items: ALL_ITEMS,
      segments: [{ from: '2026-12-01', to: '2026-12-31', lines: [{ ...line('i-lunch', 'PER_WORKDAY', { amount: 1 }), source }] }],
    });
    expect(compiled.components.find((c) => c.code === 'LUNCH')!.sources).toEqual([{ ...source, segment: 1 }]);
  });
});

describe('compilePayPolicy: lỗi rõ ràng', () => {
  it('quá 100 thành phần', () => {
    const items = Array.from({ length: 40 }, (_, i) => item(`x${i}`, `ITEM_${i}`, 'ALLOWANCE'));
    const segment = (k: number) => ({
      from: `2026-12-${String(k).padStart(2, '0')}`,
      to: `2026-12-${String(k).padStart(2, '0')}`,
      lines: items.map((it) => line(it.id, 'PER_WORKDAY', { amount: k })),
    });
    expect(() => compilePayPolicy({ items, segments: [segment(1), segment(2), segment(3)] })).toThrow('vượt giới hạn 100');
  });

  it('mã khoản trùng tên dành riêng, khoản không tồn tại, kỳ không có đoạn', () => {
    expect(() =>
      compilePayPolicy({ items: [item('a', 'BASE_SALARY', 'EARNING')], segments: [{ from: 'a', to: 'b', lines: [] }] }),
    ).toThrow('dành riêng');
    expect(() =>
      compilePayPolicy({ items: ALL_ITEMS, segments: [{ from: 'a', to: 'b', lines: [line('missing', 'KPI', { amount: 1 })] }] }),
    ).toThrow('không còn tồn tại');
    expect(() => compilePayPolicy({ items: ALL_ITEMS, segments: [] })).toThrow('không có đoạn');
  });

  it('khoản cơ sở tỷ lệ là khoản tính theo tháng thì báo lỗi', () => {
    expect(() =>
      compilePayPolicy({
        items: ALL_ITEMS,
        segments: [
          {
            from: 'a',
            to: 'b',
            lines: [line('i-bonus', 'ACTUAL_INPUT', { required: false }), line('i-union', 'PERCENT', { percent: 1, base: 'i-bonus' })],
          },
        ],
      }),
    ).toThrow('tính theo đoạn ngày');
  });
});
