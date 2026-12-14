/**
 * Cách tính bổ sung theo logic 1Office (bảng lương Savina): tăng ca theo loại ngày, cơm ca theo ngày đi làm, phạt đi muộn /
 * quên chấm công tăng dần theo số lần trong tháng, miễn thuế phần tăng ca trả cao hơn, hàm AND/OR/NOT/ABS và dấu %.
 */
import type { HrmBoardDayStatus } from '@enterprise-platform/contracts-hrm';
import { checkPayFormula, evaluateFormula } from '@enterprise-platform/contracts-hrm';
import { tieredPenalty } from './attendance-penalty-tiers';
import { validatePayPolicyLines, type PayItemDef } from './pay-policy';
import { buildSegmentInputs, compilePayPolicy, type PayCompileLine, type PaySegmentFacts } from './pay-policy-compiler';
import { evaluatePayroll } from './payroll-formula';
import { mealDayFraction, summarizePayrollTimesheet, type PayrollTimesheetDay } from './payroll-timesheet-facts';

const day = (date: string, status: HrmBoardDayStatus, over: Partial<PayrollTimesheetDay> = {}): PayrollTimesheetDay => ({
  date,
  status,
  scheduledMinutes: 480,
  workedMinutes: 480,
  paidMinutes: 480,
  workdayUnits: 1,
  lateMinutes: 0,
  earlyLeaveMinutes: 0,
  otMinutes: 0,
  weightedOtMinutes: 0,
  leaves: [],
  ...over,
});

describe('công thức lương: hàm và dấu % như Excel', () => {
  const calc = (expression: string, values: Record<string, number> = {}) => evaluateFormula(expression, (n) => values[n] ?? 0);

  it('AND / OR / NOT trả 1 hoặc 0, dùng được trong IF', () => {
    expect(calc('AND(1, 2 > 1)')).toBe(1);
    expect(calc('AND(1, 0)')).toBe(0);
    expect(calc('OR(0, 0, 3)')).toBe(1);
    expect(calc('NOT(0)')).toBe(1);
    expect(calc('IF(AND(TN > 5000000, TN <= 10000000), 250000 + (TN - 5000000) * 10%, 0)', { TN: 8_000_000 })).toBe(550_000);
  });

  it('ABS và % (2% lương hợp đồng như cột phí công đoàn của 1Office)', () => {
    expect(calc('ABS(0 - 12.5)')).toBe(12.5);
    expect(calc('LUONG * 2%', { LUONG: 10_000_000 })).toBe(200_000);
    expect(calc('(1 + 50%) * 100')).toBe(150);
  });

  it('kiểm tra công thức nhận hàm mới, vẫn chặn hàm lạ', () => {
    expect(checkPayFormula('IF(OR(LATE_TIMES > 3, UNPAID_LEAVE_DAYS > 0), 0, 500000)')).toBeNull();
    expect(checkPayFormula('MEAL_DAYS * 30000')).toBeNull();
    expect(checkPayFormula('SUMX(LATE_TIMES)')).toMatch(/Hàm hoặc số đối số không hợp lệ/);
  });
});

describe('số liệu công: tăng ca theo loại ngày và ngày cơm ca', () => {
  it('tách phút tăng ca ngày thường / nghỉ tuần / lễ theo trạng thái Bảng công', () => {
    const totals = summarizePayrollTimesheet([
      day('2026-11-02', 'PRESENT', { otMinutes: 120 }),
      day('2026-11-08', 'OFF', { scheduledMinutes: 0, workedMinutes: 0, paidMinutes: 0, workdayUnits: 0, otMinutes: 240 }),
      day('2026-11-09', 'NO_SCHEDULE', { scheduledMinutes: 0, otMinutes: 60 }),
      day('2026-11-20', 'HOLIDAY', { otMinutes: 480 }),
    ]);
    expect(totals.OT_WEEKDAY_MINUTES).toBe(120);
    expect(totals.OT_RESTDAY_MINUTES).toBe(300);
    expect(totals.OT_HOLIDAY_MINUTES).toBe(480);
  });

  it('cơm ca: ngày có ca và đi làm; nửa ngày phép thì 0,5; nghỉ cả ngày, công tác, ngày nghỉ không tính', () => {
    const halfLeave = day('2026-11-03', 'PRESENT', {
      leaves: [{ requestId: 'r1', category: 'ANNUAL', days: 0.5, paidMinutes: 240 }],
    });
    expect(mealDayFraction(halfLeave)).toBe(0.5);
    const totals = summarizePayrollTimesheet([
      day('2026-11-02', 'LATE', { lateMinutes: 5 }),
      halfLeave,
      day('2026-11-04', 'ANNUAL_LEAVE', { workedMinutes: 0, leaves: [{ requestId: 'r2', category: 'ANNUAL', days: 1, paidMinutes: 480 }] }),
      day('2026-11-05', 'TRIP'),
      day('2026-11-06', 'ABSENT', { workedMinutes: 0, paidMinutes: 0, workdayUnits: 0 }),
      day('2026-11-08', 'OFF', { scheduledMinutes: 0, otMinutes: 240 }),
    ]);
    expect(totals.MEAL_DAYS).toBe(1.5);
  });
});

describe('trừ theo bậc số lần trong tháng', () => {
  const SAVINA_LATE = {
    basis: 'LATE_TIERED',
    tiers: [
      { fromMinutes: 0, toMinutes: 10, amounts: [10_000, 20_000, 30_000] },
      { fromMinutes: 10, toMinutes: 30, amounts: [20_000, 30_000, 50_000] },
    ],
  };

  it('đi muộn: mỗi khung đếm lần riêng, lần sau lần cuối lấy mức cuối, muộn ngoài khung không trừ', () => {
    const days = [
      day('2026-11-02', 'LATE', { lateMinutes: 5 }), // khung 1 lần 1: 10.000
      day('2026-11-03', 'LATE', { lateMinutes: 15 }), // khung 2 lần 1: 20.000
      day('2026-11-04', 'LATE', { lateMinutes: 10 }), // khung 1 lần 2: 20.000
      day('2026-11-05', 'LATE', { lateMinutes: 45 }), // ngoài khung: 0
      day('2026-11-06', 'LATE', { lateMinutes: 1 }), // khung 1 lần 3: 30.000
      day('2026-11-09', 'LATE', { lateMinutes: 2 }), // khung 1 lần 4: vẫn 30.000
      day('2026-11-10', 'PRESENT'),
    ];
    const result = tieredPenalty(days, SAVINA_LATE);
    expect(result.amount).toBe(110_000);
    expect(result.events.map((e) => [e.date, e.occurrence, e.amount])).toEqual([
      ['2026-11-02', 1, 10_000],
      ['2026-11-03', 1, 20_000],
      ['2026-11-04', 2, 20_000],
      ['2026-11-06', 3, 30_000],
      ['2026-11-09', 4, 30_000],
    ]);
  });

  it('quên chấm công: mỗi ngày bất thường một lần, 20.000 → 50.000 → 100.000', () => {
    const days = ['01', '05', '07', '09'].map((d) => day(`2026-11-${d}`, 'ABNORMAL'));
    expect(tieredPenalty(days, { basis: 'MISSING_PUNCH_TIERED', amounts: [20_000, 50_000, 100_000] }).amount).toBe(270_000);
  });

  it('kiểm tra thông số: khung chồng nhau, thiếu mức tiền, khung giữa để trống "đến phút" đều bị chặn', () => {
    const items = new Map<string, PayItemDef>([['p', { id: 'p', code: 'PHAT_MUON', name: 'Phạt đi muộn', category: 'DEDUCTION', taxable: false, insurable: false }]]);
    const validate = (params: Record<string, unknown>) => () =>
      validatePayPolicyLines([{ payItemId: 'p', method: 'ATTENDANCE_PENALTY', params }], items);
    expect(validate(SAVINA_LATE)).not.toThrow();
    expect(validate({ basis: 'LATE_TIERED', tiers: [{ fromMinutes: 0, toMinutes: 10, amounts: [] }] })).toThrow(/mức tiền/);
    expect(
      validate({
        basis: 'LATE_TIERED',
        tiers: [
          { fromMinutes: 0, toMinutes: 20, amounts: [1] },
          { fromMinutes: 10, toMinutes: 30, amounts: [1] },
        ],
      }),
    ).toThrow(/chồng/);
    expect(
      validate({
        basis: 'LATE_TIERED',
        tiers: [
          { fromMinutes: 0, toMinutes: null, amounts: [1] },
          { fromMinutes: 10, toMinutes: 30, amounts: [1] },
        ],
      }),
    ).toThrow(/khung cuối/);
    expect(validate({ basis: 'MISSING_PUNCH_TIERED', amounts: [20_000, 50_000] })).not.toThrow();
  });
});

describe('compilePayPolicy: các cách tính mới', () => {
  const item = (id: string, code: string, category: PayItemDef['category'], taxable = true): PayItemDef => ({
    id,
    code,
    name: code,
    category,
    taxable,
    insurable: false,
  });
  const ITEMS = [
    item('base', 'TIEN_LUONG', 'EARNING'),
    item('ot', 'TANG_CA', 'OVERTIME'),
    item('meal', 'COM_CA', 'ALLOWANCE', false),
    item('late', 'PHAT_MUON', 'DEDUCTION', false),
    item('pit', 'THUE', 'TAX'),
  ];
  const STANDARD = 22 * 480;
  const facts = (over: Partial<PaySegmentFacts> = {}): PaySegmentFacts => ({
    paidMinutes: STANDARD,
    workdayUnits: 22,
    scheduledMinutes: STANDARD,
    workedMinutes: STANDARD,
    weightedOtMinutes: 0,
    baseSalary: 22_000_000,
    ...over,
  });
  const line = (payItemId: string, method: PayCompileLine['method'], params: Record<string, unknown>): PayCompileLine => ({
    payItemId,
    method,
    params,
  });
  const PIT = {
    personalDeduction: 15_500_000,
    dependentDeduction: 6_200_000,
    brackets: [
      { upTo: 10_000_000, percent: 5 },
      { upTo: null, percent: 10 },
    ],
  };
  const run = (lines: PayCompileLine[], segmentFacts: Partial<PaySegmentFacts>, inputs: Record<string, number> = {}) => {
    const compiled = compilePayPolicy({ items: ITEMS, segments: [{ from: '2026-11-01', to: '2026-11-30', lines }], tripAllowanceAmount: 0, advanceDue: 0 });
    const values = {
      BASE_SALARY: 22_000_000,
      SCHEDULED_MINUTES: STANDARD,
      STANDARD_PERIOD_MINUTES: STANDARD,
      OT_MINUTES: Number(segmentFacts.otMinutes ?? 0),
      OT_COUNTED_MINUTES: Number(segmentFacts.otMinutes ?? 0),
      LATE_MINUTES: 0,
      WORKDAY_UNITS: 22,
      REGISTERED_DEPENDENT_COUNT: 0,
      TRIP_ALLOWANCE_AMOUNT: 0,
      ADVANCE_DUE: 0,
      MANUAL_EARNINGS: 0,
      MANUAL_DEDUCTIONS: 0,
      ...buildSegmentInputs([facts(segmentFacts)]),
      ...compiled.paramInputs,
      ...inputs,
    };
    const calculated = evaluatePayroll(compiled.components, values);
    return { compiled, amount: (code: string) => calculated.find((c) => c.code === code)?.amount };
  };

  it('tăng ca theo loại ngày: lương / phút chuẩn × phút × hệ số 150/200/300 (như công thức 1Office Savina)', () => {
    // Lương 22tr, công chuẩn 22 × 8 giờ → 125.000 đ/giờ. 2 giờ thường ×1,5 + 4 giờ nghỉ ×2 + 8 giờ lễ ×3.
    const { amount } = run(
      [line('ot', 'OT_PAY', { hourly: 'FROM_SALARY', rates: { weekday: 150, restDay: 200, holiday: 300 } })],
      { otMinutes: 840, otWeekdayMinutes: 120, otRestdayMinutes: 240, otHolidayMinutes: 480 },
    );
    expect(amount('TANG_CA')).toBe(125_000 * (2 * 1.5 + 4 * 2 + 8 * 3));
  });

  it('miễn thuế phần tăng ca trả cao hơn: chỉ phần ×1 (giờ thường) bị tính thuế', () => {
    const lines = [
      line('base', 'SALARY_PROFILE', { prorate: 'WORKED' }),
      line('ot', 'OT_PAY', { hourly: 'FROM_SALARY', rates: { weekday: 150, restDay: 200, holiday: 300 } }),
    ];
    const ot = { otMinutes: 120, otWeekdayMinutes: 120 };
    const taxed = run([...lines, line('pit', 'PIT_PROGRESSIVE', PIT)], ot);
    const exempt = run([...lines, line('pit', 'PIT_PROGRESSIVE', { ...PIT, otPremiumExempt: true })], ot);
    // Tăng ca 2 giờ × 125.000 × 1,5 = 375.000; phần cao hơn giờ thường 125.000 không tính thuế.
    expect(taxed.amount('TANG_CA')).toBe(375_000);
    expect(exempt.amount('X_OTFREE_TANG_CA')).toBe(125_000);
    expect(taxed.amount('X_TAXABLE_INCOME')! - exempt.amount('X_TAXABLE_INCOME')!).toBe(125_000);
  });

  it('cơm ca theo ngày đi làm và khoản trừ theo bậc lấy số do bên tính lương cấp', () => {
    const lines = [
      line('meal', 'PER_WORKDAY', { amount: 30_000, basis: 'MEAL_DAYS' }),
      line('late', 'ATTENDANCE_PENALTY', {
        basis: 'LATE_TIERED',
        amount: null,
        tiers: [{ fromMinutes: 0, toMinutes: 10, amounts: [10_000, 20_000] }],
      }),
    ];
    const { compiled, amount } = run(lines, { mealDays: 19.5 }, { X_PEN_PHAT_MUON: 30_000 });
    expect(amount('COM_CA')).toBe(585_000);
    expect(compiled.computedInputs).toEqual([
      expect.objectContaining({ name: 'X_PEN_PHAT_MUON', payItemId: 'late', params: expect.objectContaining({ basis: 'LATE_TIERED' }) }),
    ]);
    expect(amount('PHAT_MUON')).toBe(30_000);
    expect(amount('NET_PAY')).toBe(585_000 - 30_000);
  });
});
