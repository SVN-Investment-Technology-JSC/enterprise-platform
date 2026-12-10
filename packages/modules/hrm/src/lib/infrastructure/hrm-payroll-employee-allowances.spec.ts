import { PERSONAL_POLICY_MARK } from '../domain/salary-table';
import { PAYROLL_TIMESHEET_INPUT_NAMES } from '../domain/payroll-timesheet-facts';
import { calculatePayroll } from './hrm-payroll-calculation';
import { payrollPolicyModeEnabled } from './hrm-payroll-policy-calculation';
import { resolvePolicy } from './hrm-time';
import { loadPayrollTimesheetFactsBatch } from './hrm-payroll-timesheet-facts';

jest.mock('./hrm-time', () => ({
  ...jest.requireActual('./hrm-time'),
  resolvePolicy: jest.fn(),
}));
jest.mock('./hrm-payroll-timesheet-facts', () => ({ loadPayrollTimesheetFactsBatch: jest.fn() }));

const T = 't1';
const RUN = 'run1';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const PHONE = '33333333-3333-4333-8333-333333333333';
const LUNCH = '44444444-4444-4444-8444-444444444444';

/** Công thức cũ của tenant (mẫu rút gọn): lương theo công, phụ cấp cố định theo tham số, bảo hiểm, thuế phẳng, thực lĩnh. */
const components = [
  { code: 'SALARY', name: 'Lương theo công', type: 'EARNING', formula: 'PRORATED_BASE_PAY' },
  { code: 'ALLOWANCE_PAY', name: 'Phụ cấp', type: 'ALLOWANCE', formula: 'ALLOWANCE_FIXED' },
  { code: 'BHXH', name: 'BHXH', type: 'STATUTORY_DEDUCTION', formula: 'ROUND(PRORATED_BASE_PAY * 0.08, 0)' },
  { code: 'PIT', name: 'Thuế TNCN', type: 'TAX_DEDUCTION', formula: 'ROUND((SALARY + ALLOWANCE_PAY + MANUAL_EARNINGS) * 0.05, 0)' },
  { code: 'ADVANCE', name: 'Thu hồi ứng', type: 'ADVANCE_DEDUCTION', formula: 'ADVANCE_DUE' },
  { code: 'NET', name: 'Thực lĩnh', type: 'NET_PAY', formula: 'SALARY + ALLOWANCE_PAY + MANUAL_EARNINGS - BHXH - PIT - ADVANCE - MANUAL_DEDUCTIONS' },
];

interface World {
  /** Phân công chính sách chung ACTIVE (không tính chính sách cá nhân). */
  standardAssignments: number;
  /** Chính sách cá nhân của từng nhân viên: danh sách { itemId, amount, from, to }. */
  personal: Record<string, { itemId: string; amount: number; from?: string }[]>;
  /** Phụ cấp cố định theo tham số công thức cũ của từng người (payroll_employee_inputs). */
  fixedInput: Record<string, number>;
}

const days = [
  { work_date: '2026-11-02', scheduled_minutes: 480, paid_minutes: 480, worked_minutes: 480, ot_minutes: 0, late_minutes: 0, early_leave_minutes: 0, workday_units: 1, calculation_snapshot: {} },
  { work_date: '2026-11-03', scheduled_minutes: 480, paid_minutes: 480, worked_minutes: 480, ot_minutes: 0, late_minutes: 0, early_leave_minutes: 0, workday_units: 1, calculation_snapshot: {} },
  { work_date: '2026-11-04', scheduled_minutes: 480, paid_minutes: 480, worked_minutes: 480, ot_minutes: 0, late_minutes: 0, early_leave_minutes: 0, workday_units: 1, calculation_snapshot: {} },
  { work_date: '2026-11-05', scheduled_minutes: 480, paid_minutes: 480, worked_minutes: 480, ot_minutes: 0, late_minutes: 0, early_leave_minutes: 0, workday_units: 1, calculation_snapshot: {} },
];

function run(world: World) {
  const items: { employee: string; code: string; type: string; amount: number; source: string }[] = [];
  const totals: Record<string, { gross: number; allowance: number; ot: number; statutory: number; tax: number; net: number }> = {};
  const queries: string[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    queries.push(sql);
    if (/FROM hrm_schema\.payroll_runs r JOIN/.test(sql))
      return { rows: [{ id: RUN, status: 'DRAFT', payroll_period_id: 'pp', timesheet_period_id: 'tp', from_date: '2026-11-01', to_date: '2026-11-30', timesheet_status: 'LOCKED', overtime_snapshot: null }], rowCount: 1 };
    if (/SELECT DISTINCT t\.employee_id/.test(sql))
      return { rows: [A, B].map((id) => ({ employee_id: id, join_date: '2025-01-01', inactive_from: null })), rowCount: 2 };
    if (/^DELETE/.test(sql.trim())) return { rows: [], rowCount: 0 };
    if (/max\(total\)|COALESCE\(max\(total\)/.test(sql)) return { rows: [{ standard: 1920 }], rowCount: 1 };
    if (/to_regclass\('hrm_schema\.pay_policy_assignments'\)/.test(sql)) return { rows: [{ ready: true }], rowCount: 1 };
    if (/FROM hrm_schema\.pay_policy_assignments a JOIN hrm_schema\.pay_policies p ON p\.id=a\.policy_id AND p\.tenant_id=a\.tenant_id\s+WHERE a\.tenant_id=\$1 AND a\.status='ACTIVE' AND p\.description IS DISTINCT/.test(sql))
      return { rows: [], rowCount: world.standardAssignments };
    if (/FROM hrm_schema\.payroll_employee_inputs/.test(sql)) {
      const fixed = world.fixedInput[String(params[1])];
      return { rows: fixed === undefined ? [] : [{ inputs: { ALLOWANCE_FIXED: fixed } }], rowCount: fixed === undefined ? 0 : 1 };
    }
    if (/FROM hrm_schema\.timesheets WHERE tenant_id=\$1 AND period_id=\$2 AND employee_id=\$3/.test(sql)) return { rows: days, rowCount: days.length };
    if (/FROM hrm_schema\.employee_salary_profiles/.test(sql))
      return { rows: [{ id: 'sp', base_salary: '10000000', salary_type: 'GROSS', currency: 'VND', effective_from: '2025-01-01', effective_to: null }], rowCount: 1 };
    if (/salary_advance_deductions/.test(sql)) return { rows: [{ due: 0 }], rowCount: 1 };
    if (/source_type='MANUAL_ADJUSTMENT'/.test(sql)) return { rows: [], rowCount: 0 };
    if (/FROM hrm_schema\.leave_settlements/.test(sql)) return { rows: [], rowCount: 0 };
    if (/FROM hrm_schema\.employee_dependents/.test(sql)) return { rows: [], rowCount: 0 };
    if (/FROM hrm_schema\.employee_directory/.test(sql)) return { rows: [{ employee_code: 'NV', full_name: 'X' }], rowCount: 1 };
    // Phụ cấp riêng của một nhân viên (chính sách cá nhân + phân công cấp Nhân viên).
    if (/p\.description = \$3/.test(sql)) {
      const mine = world.personal[String(params[1])] ?? [];
      const rows = mine.length
        ? [{ a_from: mine[0].from ?? '2026-01-01', a_to: null, v_from: mine[0].from ?? '2026-01-01', v_to: null, lines: mine.map((m) => ({ payItemId: m.itemId, method: 'FIXED_MONTHLY', params: { amount: m.amount, prorate: 'NONE' } })) }]
        : [];
      return { rows, rowCount: rows.length };
    }
    if (/FROM hrm_schema\.pay_items/.test(sql))
      return {
        rows: [
          { id: PHONE, code: 'DIEN_THOAI', name: 'Điện thoại', category: 'ALLOWANCE' },
          { id: LUNCH, code: 'AN_TRUA', name: 'Ăn trưa', category: 'ALLOWANCE' },
        ].filter((i) => (params[1] as string[]).includes(i.id)),
        rowCount: 1,
      };
    if (/INSERT INTO hrm_schema\.payroll_items/.test(sql)) {
      const source = /'FORMULA'/.test(sql) ? 'FORMULA' : /'EMPLOYEE_ALLOWANCE'/.test(sql) ? 'EMPLOYEE_ALLOWANCE' : 'OTHER';
      items.push({ employee: String(params[2]), code: String(params[3]), type: /,'ALLOWANCE',/.test(sql) ? 'ALLOWANCE' : String(params[4]), amount: Number(source === 'EMPLOYEE_ALLOWANCE' ? params[5] : params[6]), source });
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO hrm_schema\.payroll_employee_totals/.test(sql)) {
      totals[String(params[2])] = { gross: Number(params[3]), allowance: Number(params[4]), ot: Number(params[5]), statutory: Number(params[6]), tax: Number(params[7]), net: Number(params[10]) };
      return { rows: [], rowCount: 1 };
    }
    if (/UPDATE hrm_schema\.payroll_runs SET status='CALCULATED'/.test(sql)) return { rows: [{ id: RUN, status: 'CALCULATED' }], rowCount: 1 };
    if (/timesheet_periods p WHERE/.test(sql)) return { rows: [], rowCount: 0 };
    if (/count\(\*\)|last_update/.test(sql)) return { rows: [{ n: 1, last_update: 'x', paid: 1, worked: 1, ot: 0, trip: 0 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  return {
    db: { query } as never,
    items,
    totals,
    queries,
    calc: () => calculatePayroll({ query } as never, T, RUN),
  };
}

const totalsOf = (result: Awaited<ReturnType<typeof run>>) => result.totals;

beforeEach(() => {
  jest.mocked(resolvePolicy).mockReset().mockResolvedValue({
    id: 'pv1',
    config_json: { salaryType: 'GROSS', components, inputs: { ALLOWANCE_FIXED: 0 } },
  } as never);
  const zero = Object.fromEntries(PAYROLL_TIMESHEET_INPUT_NAMES.map((n) => [n, 0]));
  jest.mocked(loadPayrollTimesheetFactsBatch).mockReset().mockResolvedValue(
    new Map([A, B].map((id) => [id, { totals: zero, days: [] }])) as never,
  );
});

describe('phụ cấp riêng của nhân viên khi công ty chưa dùng chính sách lương (công thức cũ)', () => {
  it('chính sách cá nhân KHÔNG bật chế độ chính sách của cả công ty; chính sách chung thì có', async () => {
    const legacy = run({ standardAssignments: 0, personal: { [A]: [{ itemId: PHONE, amount: 300_000 }] }, fixedInput: {} });
    expect(await payrollPolicyModeEnabled(legacy.db, T)).toBe(false);
    const policy = run({ standardAssignments: 1, personal: {}, fixedInput: {} });
    expect(await payrollPolicyModeEnabled(policy.db, T)).toBe(true);
    // Câu hỏi chế độ loại trừ đúng chính sách cá nhân theo dấu nhận biết.
    expect(legacy.queries.at(-1)).toContain('p.description IS DISTINCT FROM');
    expect(PERSONAL_POLICY_MARK).toBe('SALARY_TABLE_PERSONAL');
  });

  it('hồi quy: nhân viên A có phụ cấp riêng, B không có — B giống hệt trước; A chỉ khác đúng bằng phụ cấp (thu nhập và thực lĩnh +, thuế/bảo hiểm/công thức không đổi)', async () => {
    const before = run({ standardAssignments: 0, personal: {}, fixedInput: { [A]: 200_000 } });
    await before.calc();
    const after = run({ standardAssignments: 0, personal: { [A]: [{ itemId: PHONE, amount: 300_000 }, { itemId: LUNCH, amount: 150_000 }] }, fixedInput: { [A]: 200_000 } });
    await after.calc();
    const b0 = totalsOf(before);
    const b1 = totalsOf(after);
    expect(b1[B]).toEqual(b0[B]);
    expect(b1[A]).toEqual({
      ...b0[A],
      gross: b0[A].gross + 450_000,
      allowance: b0[A].allowance + 450_000,
      net: b0[A].net + 450_000,
    });
    // Các dòng lương của công thức giống nhau; chỉ thêm hai dòng phụ cấp riêng cho A.
    const formulaItems = (w: typeof before, id: string) => w.items.filter((i) => i.employee === id && i.source === 'FORMULA');
    expect(formulaItems(after, A)).toEqual(formulaItems(before, A));
    expect(formulaItems(after, B)).toEqual(formulaItems(before, B));
    const extra = after.items.filter((i) => i.source === 'EMPLOYEE_ALLOWANCE');
    expect(extra.map((i) => [i.employee, i.code, i.type, i.amount])).toEqual([
      [A, 'AN_TRUA', 'ALLOWANCE', 150_000],
      [A, 'DIEN_THOAI', 'ALLOWANCE', 300_000],
    ]);
    expect(before.items.some((i) => i.source === 'EMPLOYEE_ALLOWANCE')).toBe(false);
  });

  it('không nhập gì thì kết quả y như trước (không dòng thêm, tổng không đổi) và không báo thiếu chính sách', async () => {
    const plain = run({ standardAssignments: 0, personal: {}, fixedInput: {} });
    await expect(plain.calc()).resolves.toMatchObject({ status: 'CALCULATED' });
    expect(Object.keys(plain.totals).sort()).toEqual([A, B].sort());
    expect(plain.totals[A]).toEqual(plain.totals[B]);
    expect(plain.items.every((i) => i.source === 'FORMULA')).toBe(true);
  });

  it('phụ cấp bắt đầu giữa kỳ chỉ tính phần ngày có hiệu lực (theo phút theo ca)', async () => {
    const half = run({ standardAssignments: 0, personal: { [A]: [{ itemId: PHONE, amount: 400_000, from: '2026-11-04' }] }, fixedInput: {} });
    await half.calc();
    const extra = half.items.find((i) => i.source === 'EMPLOYEE_ALLOWANCE');
    expect(extra?.amount).toBe(200_000);
    const base = run({ standardAssignments: 0, personal: {}, fixedInput: {} });
    await base.calc();
    expect(half.totals[A].net).toBe(base.totals[A].net + 200_000);
  });

  it('chế độ chính sách đang bật: đường công thức cũ không chạy nên không cộng thêm lần hai', async () => {
    const policyMode = run({ standardAssignments: 1, personal: { [A]: [{ itemId: PHONE, amount: 300_000 }] }, fixedInput: {} });
    await policyMode.calc().catch(() => undefined);
    expect(policyMode.queries.some((q) => /p\.description = \$3/.test(q))).toBe(false);
    expect(policyMode.items.some((i) => i.source === 'EMPLOYEE_ALLOWANCE')).toBe(false);
  });
});
