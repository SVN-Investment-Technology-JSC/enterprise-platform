import { buildSegmentInputs, compilePayPolicy, persistedComponents } from './pay-policy-compiler';
import {
  eachDate,
  resolveEmployeePaySegments,
  type EmployeePayFacts,
  type EmployeePaySegmentValue,
  type PayItemDef,
  type PayLine,
  type PaySegment,
} from './pay-policy';
import { buildPolicyPaySegments, type SalaryProfileFact } from './payroll-policy-segments';
import type { PayrollTimesheetDay } from './payroll-timesheet-facts';
import { evaluatePayroll } from './payroll-formula';

const FROM = '2026-12-01';
const TO = '2026-12-31';
const ITEMS: PayItemDef[] = [
  { id: 'i-base', code: 'BASE_PAY', name: 'Lương theo công', category: 'EARNING', taxable: true, insurable: true },
  { id: 'i-lunch', code: 'LUNCH', name: 'Ăn trưa', category: 'ALLOWANCE', taxable: false, insurable: false },
];

const isWeekday = (date: string) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const workday = (date: string, over: Partial<PayrollTimesheetDay> = {}): PayrollTimesheetDay => ({
  date,
  status: 'PRESENT',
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
const offDay = (date: string) =>
  workday(date, { status: 'OFF', scheduledMinutes: 0, workedMinutes: 0, paidMinutes: 0, workdayUnits: 0 });
const DECEMBER = eachDate(FROM, TO).map((date) => (isWeekday(date) ? workday(date) : offDay(date)));
const STANDARD = DECEMBER.reduce((n, d) => n + d.scheduledMinutes, 0);

const profile = (id: string, effectiveFrom: string, effectiveTo: string | null, baseSalary: number): SalaryProfileFact => ({
  id,
  effectiveFrom,
  effectiveTo,
  baseSalary,
  currency: 'VND',
  salaryType: 'GROSS',
});

function companyFacts(lines: PayLine[], effectiveFrom = '2026-01-01'): EmployeePayFacts {
  return {
    employeeId: 'e1',
    positions: [],
    units: new Map(),
    groups: [],
    assignments: [
      {
        assignmentId: 'a1',
        policyId: 'p1',
        policyName: 'Chính sách chung',
        scopeType: 'COMPANY',
        scopeRef: null,
        scopeLabel: 'Toàn công ty',
        effectiveFrom,
        effectiveTo: null,
        versions: [{ id: 'v1', versionNo: 1, effectiveFrom, effectiveTo: null, lines }],
      },
    ],
  };
}

/** Chạy như calculatePolicyEmployee: đoạn ngày → dịch chính sách → evaluatePayroll. */
function calculate(lines: PayLine[], profiles: SalaryProfileFact[], days = DECEMBER) {
  const policySegments = resolveEmployeePaySegments(companyFacts(lines), FROM, TO);
  const result = buildPolicyPaySegments({ from: FROM, to: TO, policySegments, profiles, days, standardMinutes: STANDARD });
  expect(result.issues).toEqual([]);
  const compiled = compilePayPolicy({
    items: ITEMS,
    segments: result.segments.map((s) => ({ from: s.from, to: s.to, lines: s.lines })),
    tripAllowanceAmount: 0,
    advanceDue: 0,
  });
  const sum = (pick: (d: PayrollTimesheetDay) => number) => days.reduce((n, d) => n + pick(d), 0);
  const calculated = evaluatePayroll(compiled.components, {
    BASE_SALARY: result.weightedSalary,
    SCHEDULED_MINUTES: sum((d) => d.scheduledMinutes),
    STANDARD_PERIOD_MINUTES: STANDARD,
    WORKDAY_UNITS: sum((d) => d.workdayUnits),
    MANUAL_EARNINGS: 0,
    MANUAL_DEDUCTIONS: 0,
    ...compiled.paramInputs,
    ...buildSegmentInputs(result.segments.map((s) => s.facts)),
  });
  return { result, compiled, calculated, amount: (code: string) => calculated.find((c) => c.code === code)?.amount };
}

describe('buildPolicyPaySegments: đổi lương giữa kỳ (5.7)', () => {
  it('đổi lương từ 16/12: đoạn 01–15 theo mức cũ, 16–31 theo mức mới, tiền đúng từng đoạn', () => {
    const profiles = [profile('old', '2026-01-01', '2026-12-15', 10_000_000), profile('new', '2026-12-16', null, 12_000_000)];
    const { result, amount, calculated } = calculate([{ payItemId: 'i-base', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } }], profiles);
    expect(result.segments.map((s) => [s.from, s.to, s.salaryProfileId, s.facts.baseSalary])).toEqual([
      ['2026-12-01', '2026-12-15', 'old', 10_000_000],
      ['2026-12-16', '2026-12-31', 'new', 12_000_000],
    ]);
    const paid1 = DECEMBER.filter((d) => d.date <= '2026-12-15').reduce((n, d) => n + d.paidMinutes, 0);
    const paid2 = DECEMBER.filter((d) => d.date >= '2026-12-16').reduce((n, d) => n + d.paidMinutes, 0);
    expect(result.segments[0].facts.paidMinutes).toBe(paid1);
    expect(result.segments[1].facts.paidMinutes).toBe(paid2);
    // Mỗi đoạn làm tròn 2 chữ số rồi cộng (như engine).
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const expected = r2(r2((10_000_000 * paid1) / STANDARD) + r2((12_000_000 * paid2) / STANDARD));
    expect(amount('BASE_PAY')).toBeCloseTo(expected, 2);
    // Không dùng một mức cho cả tháng.
    expect(amount('BASE_PAY')).not.toBeCloseTo(10_000_000, 0);
    expect(amount('BASE_PAY')).not.toBeCloseTo(12_000_000, 0);
    // Phần từng đoạn là INFO (chỉ trong snapshot), khoản tổng là tổng các đoạn.
    expect(persistedComponents(calculated).map((c) => c.code)).toEqual(['BASE_PAY', 'NET_PAY']);
    expect(amount('BASE_PAY_S1')! + amount('BASE_PAY_S2')!).toBeCloseTo(amount('BASE_PAY')!, 2);
    // Lương tháng bình quân theo phút theo ca như công thức cũ.
    expect(result.weightedSalary).toBeCloseTo((10_000_000 * paid1 + 12_000_000 * paid2) / STANDARD, 2);
    expect(result.salaryProfileIds).toEqual(['old', 'new']);
  });

  it('không đổi lương: một đoạn, không có khoản theo đoạn', () => {
    const { result, amount } = calculate(
      [{ payItemId: 'i-base', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } }],
      [profile('p', '2026-01-01', null, 10_000_000)],
    );
    expect(result.segments).toHaveLength(1);
    expect(amount('BASE_PAY')).toBe(10_000_000);
    expect(amount('BASE_PAY_S1')).toBeUndefined();
  });

  it('vào làm giữa kỳ: ngày trước khi vào (không ca, không hồ sơ) không sinh đoạn rỗng, không báo lỗi', () => {
    const days = DECEMBER.filter((d) => d.date >= '2026-12-07');
    const { result } = calculate(
      [{ payItemId: 'i-base', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } }],
      [profile('p', '2026-12-07', null, 10_000_000)],
      days,
    );
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]).toMatchObject({ from: FROM, to: TO, salaryProfileId: 'p' });
  });
});

describe('buildPolicyPaySegments: không tính trùng nghỉ có lương', () => {
  it('công hưởng lương đã gồm ngày nghỉ có lương; theo ngày công và theo hồ sơ không cộng thêm ngày nghỉ', () => {
    const leaveDates = DECEMBER.filter((d) => d.scheduledMinutes > 0)
      .slice(0, 2)
      .map((d) => d.date);
    const days = DECEMBER.map((d) =>
      leaveDates.includes(d.date)
        ? workday(d.date, {
            status: 'PAID_LEAVE',
            workedMinutes: 0,
            leaves: [{ requestId: 'r1', category: 'PAID_PERSONAL', days: 1, paidMinutes: 480 }],
          })
        : d,
    );
    const workdays = days.reduce((n, d) => n + d.workdayUnits, 0);
    const { amount } = calculate(
      [
        { payItemId: 'i-base', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } },
        { payItemId: 'i-lunch', method: 'PER_WORKDAY', params: { amount: 50_000 } },
      ],
      [profile('p', '2026-01-01', null, 10_000_000)],
      days,
    );
    // Nghỉ có lương cả hai ngày: vẫn đủ lương tháng, không vượt.
    expect(amount('BASE_PAY')).toBe(10_000_000);
    expect(amount('LUNCH')).toBe(50_000 * workdays);
    expect(amount('LUNCH')).not.toBe(50_000 * (workdays + leaveDates.length));
  });
});

describe('buildPolicyPaySegments: thiếu cấu hình thì báo, không tự đoán', () => {
  const lines: PayLine[] = [{ payItemId: 'i-base', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } }];

  it('ngày có ca thiếu hồ sơ lương: lỗi nêu ngày', () => {
    const result = buildPolicyPaySegments({
      from: FROM,
      to: TO,
      policySegments: resolveEmployeePaySegments(companyFacts(lines), FROM, TO),
      profiles: [profile('p', '2026-12-10', null, 10_000_000)],
      days: DECEMBER,
      standardMinutes: STANDARD,
    });
    expect(result.issues).toEqual([
      expect.objectContaining({ code: 'MISSING_SALARY_PROFILE', message: expect.stringContaining('01/12/2026') }),
    ]);
  });

  it('hai hồ sơ lương trùng ngày: lỗi', () => {
    const result = buildPolicyPaySegments({
      from: FROM,
      to: TO,
      policySegments: resolveEmployeePaySegments(companyFacts(lines), FROM, TO),
      profiles: [profile('a', '2026-01-01', null, 10_000_000), profile('b', '2026-12-20', null, 11_000_000)],
      days: DECEMBER,
      standardMinutes: STANDARD,
    });
    expect(result.issues[0]).toMatchObject({ code: 'MISSING_SALARY_PROFILE', message: expect.stringContaining('Trùng hồ sơ lương') });
  });

  it('không có chính sách hiệu lực ở ngày có ca: lỗi nêu ngày; cả kỳ không có thì báo thiếu chính sách', () => {
    const partial = buildPolicyPaySegments({
      from: FROM,
      to: TO,
      policySegments: resolveEmployeePaySegments(companyFacts(lines, '2026-12-10'), FROM, TO),
      profiles: [profile('p', '2026-01-01', null, 10_000_000)],
      days: DECEMBER,
      standardMinutes: STANDARD,
    });
    expect(partial.issues).toEqual([
      expect.objectContaining({ code: 'MISSING_POLICY', message: expect.stringContaining('01/12/2026') }),
    ]);
    const none = buildPolicyPaySegments({
      from: FROM,
      to: TO,
      policySegments: resolveEmployeePaySegments({ ...companyFacts(lines), assignments: [] }, FROM, TO),
      profiles: [profile('p', '2026-01-01', null, 10_000_000)],
      days: DECEMBER,
      standardMinutes: STANDARD,
    });
    expect(none.issues).toEqual([{ code: 'MISSING_POLICY', message: 'Không có chính sách lương hiệu lực trong kỳ' }]);
  });

  it('xung đột cùng mức (conflicts) là lỗi, không tự chọn', () => {
    const value: EmployeePaySegmentValue = {
      lines: [],
      excluded: [],
      conflicts: ['Khoản "Ăn trưa" được khai ở cả "Nhóm A" và "Nhóm B" (cùng mức Nhóm nhân viên) ngày 2026-12-01'],
      positionId: null,
      positionName: null,
      unitId: null,
      unitName: null,
    };
    const segments: PaySegment<EmployeePaySegmentValue>[] = [{ from: FROM, to: TO, value }];
    const result = buildPolicyPaySegments({
      from: FROM,
      to: TO,
      policySegments: segments,
      profiles: [profile('p', '2026-01-01', null, 10_000_000)],
      days: DECEMBER,
      standardMinutes: STANDARD,
    });
    expect(result.issues.map((i) => i.code)).toContain('POLICY_CONFLICT');
  });

  it('hồ sơ lương không phải VND: lỗi', () => {
    const result = buildPolicyPaySegments({
      from: FROM,
      to: TO,
      policySegments: resolveEmployeePaySegments(companyFacts(lines), FROM, TO),
      profiles: [{ ...profile('p', '2026-01-01', null, 1000), currency: 'USD' }],
      days: DECEMBER,
      standardMinutes: STANDARD,
    });
    expect(result.issues).toEqual([expect.objectContaining({ code: 'POLICY_INVALID' })]);
  });
});
