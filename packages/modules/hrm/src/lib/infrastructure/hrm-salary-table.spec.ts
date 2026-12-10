import { ConflictException } from '@nestjs/common';
import { PERSONAL_POLICY_MARK } from '../domain/salary-table';
import {
  addPayPolicyVersion,
  createPayPolicy,
  createPayPolicyAssignment,
  loadEmployeePayFacts,
  updatePayPolicyVersion,
} from './hrm-pay-policies';
import { applySalaryTableAllowances, lineWithAmount } from './hrm-salary-table';

jest.mock('./hrm-pay-policies', () => ({
  addPayPolicyVersion: jest.fn(),
  createPayPolicy: jest.fn(),
  createPayPolicyAssignment: jest.fn(),
  loadEmployeePayFacts: jest.fn(),
  loadPayFactsForEmployees: jest.fn(),
  updatePayPolicyVersion: jest.fn(),
}));

const T = 't1';
const E = '11111111-1111-4111-8111-111111111111';
const PHONE = '22222222-2222-4222-8222-222222222222';
const LUNCH = '33333333-3333-4333-8333-333333333333';
const BASE = '44444444-4444-4444-8444-444444444444';
const item = (id: string, category: string) => ({ id, code: id, name: id, category, status: 'ACTIVE', taxable: true, insurable: false });
const companyAssignment = (versions: unknown[] = []) => ({
  assignmentId: 'a-company',
  policyId: 'p-company',
  policyName: 'Chung',
  scopeType: 'COMPANY',
  scopeRef: null,
  scopeLabel: 'Toàn công ty',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  versions,
});
const companyVersion = {
  id: 'v-company',
  versionNo: 1,
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  lines: [
    { payItemId: BASE, method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } },
    { payItemId: LUNCH, method: 'PER_WORKDAY', params: { amount: 30_000 } },
  ],
};

interface Setup {
  standard?: boolean;
  assignments?: unknown[];
  ownRows?: unknown[];
  latest?: { id: string; version_no: number; effective_from: string; lines: unknown[] } | null;
}
function setup(o: Setup = {}) {
  const query = jest.fn(async (sql: string) => {
    if (/SELECT id FROM hrm_schema\.pay_policies/.test(sql)) return { rows: [{ id: 'p-own' }], rowCount: 1 };
    if (/SELECT 1 FROM hrm_schema\.pay_policy_assignments/.test(sql)) return { rows: [], rowCount: o.standard === false ? 0 : 1 };
    if (/SELECT a\.id, a\.policy_id/.test(sql)) return { rows: o.ownRows ?? [], rowCount: (o.ownRows ?? []).length };
    if (/FROM hrm_schema\.pay_policy_versions/.test(sql)) return { rows: o.latest ? [o.latest] : [], rowCount: o.latest ? 1 : 0 };
    if (/employee_code FROM hrm_schema\.employee_directory/.test(sql)) return { rows: [{ employee_code: 'NV001' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  jest.mocked(loadEmployeePayFacts).mockResolvedValue({
    facts: { employeeId: E, positions: [], units: new Map(), groups: [], assignments: (o.assignments ?? [companyAssignment([companyVersion])]) as never },
    items: [item(PHONE, 'ALLOWANCE'), item(LUNCH, 'ALLOWANCE'), item(BASE, 'EARNING')] as never,
  });
  jest.mocked(createPayPolicy).mockResolvedValue({ id: 'p-new' } as never);
  return { db: { query } as never };
}
const run = (db: never, changes: { payItemId: string; amount: number | null }[], from = '2026-12-10') =>
  applySalaryTableAllowances(db, T, 'u1', E, changes, from);

beforeEach(() => {
  for (const fn of [addPayPolicyVersion, createPayPolicy, createPayPolicyAssignment, loadEmployeePayFacts, updatePayPolicyVersion])
    jest.mocked(fn).mockReset();
});

describe('lineWithAmount', () => {
  it('giữ cách tính theo công và các thông số khác, chỉ đổi số tiền; cách tính khác thành cố định theo tháng', () => {
    expect(lineWithAmount(LUNCH, 40_000, { method: 'PER_WORKDAY', params: { amount: 30_000 } })).toEqual({
      payItemId: LUNCH,
      method: 'PER_WORKDAY',
      params: { amount: 40_000 },
    });
    expect(lineWithAmount(PHONE, 1, { method: 'ATTENDANCE_RULE', params: { amount: 5, maxLateTimes: 2 } }).params).toEqual({ amount: 1, maxLateTimes: 2 });
    expect(lineWithAmount(PHONE, 300_000, { method: 'PERCENT', params: { percent: 5, base: 'BASE_SALARY' } })).toEqual({
      payItemId: PHONE,
      method: 'FIXED_MONTHLY',
      params: { amount: 300_000, prorate: 'NONE' },
    });
    expect(lineWithAmount(PHONE, 300_000, undefined).method).toBe('FIXED_MONTHLY');
  });
});

describe('applySalaryTableAllowances', () => {
  it('công ty chưa dùng chính sách lương (công thức cũ): vẫn nhập được, tạo chính sách cá nhân với dòng cố định theo tháng', async () => {
    const { db } = setup({ standard: false, assignments: [] });
    const result = await run(db, [{ payItemId: LUNCH, amount: 45_000 }]);
    expect(result.get(LUNCH)).toBe('SAVED');
    expect(jest.mocked(createPayPolicy).mock.calls[0][3].lines).toEqual([
      { payItemId: LUNCH, method: 'FIXED_MONTHLY', params: { amount: 45_000, prorate: 'NONE' } },
    ]);
    expect(createPayPolicyAssignment).toHaveBeenCalledWith(db, T, 'u1', expect.objectContaining({ scopeType: 'EMPLOYEE', scopeRef: E }));
  });

  it('công ty đã dùng chính sách nhưng nhân viên chưa có chính sách nào áp dụng: từ chối', async () => {
    const { db } = setup({ assignments: [] });
    await expect(run(db, [{ payItemId: PHONE, amount: 1 }])).rejects.toThrow(/chưa có chính sách lương nào/);
    expect(createPayPolicy).not.toHaveBeenCalled();
  });

  it('nhân viên có ngoại lệ riêng ở nâng cao: từ chối', async () => {
    const { db } = setup({
      assignments: [
        companyAssignment([companyVersion]),
        { ...companyAssignment(), assignmentId: 'a-emp', policyId: 'p-x', scopeType: 'EMPLOYEE', scopeRef: E },
      ],
    });
    await expect(run(db, [{ payItemId: PHONE, amount: 1 }])).rejects.toThrow(/ngoại lệ riêng/);
  });

  it('lần đầu: tạo chính sách cá nhân đánh dấu và một phân công cấp Nhân viên từ ngày chọn', async () => {
    const { db } = setup();
    const result = await run(db, [{ payItemId: PHONE, amount: 300_000 }]);
    expect(result.get(PHONE)).toBe('SAVED');
    expect(createPayPolicy).toHaveBeenCalledWith(
      db,
      T,
      'u1',
      expect.objectContaining({
        description: PERSONAL_POLICY_MARK,
        effectiveFrom: '2026-12-10',
        lines: [{ payItemId: PHONE, method: 'FIXED_MONTHLY', params: { amount: 300_000, prorate: 'NONE' } }],
      }),
    );
    expect(createPayPolicyAssignment).toHaveBeenCalledWith(
      db,
      T,
      'u1',
      expect.objectContaining({ policyId: 'p-new', scopeType: 'EMPLOYEE', scopeRef: E, effectiveFrom: '2026-12-10' }),
    );
  });

  it('khoản đang theo công trong chính sách chung: ghi đè giữ cách tính theo công, chỉ đổi đơn giá', async () => {
    const { db } = setup();
    await run(db, [{ payItemId: LUNCH, amount: 45_000 }]);
    expect(jest.mocked(createPayPolicy).mock.calls[0][3].lines).toEqual([
      { payItemId: LUNCH, method: 'PER_WORKDAY', params: { amount: 45_000 } },
    ]);
  });

  const own = [{ id: 'a-own', policy_id: 'p-own', description: PERSONAL_POLICY_MARK }];
  const latest = (from: string) => ({
    id: 'v-own',
    version_no: 1,
    effective_from: from,
    lines: [{ payItemId: PHONE, method: 'FIXED_MONTHLY', params: { amount: 300_000, prorate: 'NONE' } }],
  });

  it('đã có chính sách cá nhân: ngày sau phiên bản cuối thì thêm phiên bản, giữ khoản khác', async () => {
    const { db } = setup({ ownRows: own, latest: latest('2026-11-01') });
    await run(db, [{ payItemId: LUNCH, amount: 50_000 }]);
    expect(addPayPolicyVersion).toHaveBeenCalledWith(db, T, 'u1', 'p-own', {
      effectiveFrom: '2026-12-10',
      lines: [
        { payItemId: PHONE, method: 'FIXED_MONTHLY', params: { amount: 300_000, prorate: 'NONE' } },
        { payItemId: LUNCH, method: 'PER_WORKDAY', params: { amount: 50_000 } },
      ],
    });
    expect(createPayPolicy).not.toHaveBeenCalled();
  });

  it('cùng ngày với phiên bản cuối: sửa tại chỗ; sớm hơn: từ chối', async () => {
    const same = setup({ ownRows: own, latest: latest('2026-12-10') });
    await run(same.db, [{ payItemId: PHONE, amount: 350_000 }]);
    expect(updatePayPolicyVersion).toHaveBeenCalledWith(same.db, T, 'u1', 'p-own', 'v-own', {
      lines: [{ payItemId: PHONE, method: 'FIXED_MONTHLY', params: { amount: 350_000, prorate: 'NONE' } }],
    });
    const early = setup({ ownRows: own, latest: latest('2026-12-20') });
    await expect(run(early.db, [{ payItemId: PHONE, amount: 1 }])).rejects.toThrow(/Đã có thay đổi từ ngày 20\/12\/2026/);
  });

  it('bỏ phần nhập riêng (null) xoá dòng; không có gì để đổi thì UNCHANGED và không ghi', async () => {
    const removal = setup({ ownRows: own, latest: latest('2026-11-01') });
    const r = await run(removal.db, [{ payItemId: PHONE, amount: null }]);
    expect(r.get(PHONE)).toBe('SAVED');
    expect(jest.mocked(addPayPolicyVersion).mock.calls[0][4]).toEqual({ effectiveFrom: '2026-12-10', lines: [] });
    jest.mocked(addPayPolicyVersion).mockClear();
    const none = setup();
    expect((await run(none.db, [{ payItemId: PHONE, amount: null }])).get(PHONE)).toBe('UNCHANGED');
    const same = setup({ ownRows: own, latest: latest('2026-11-01') });
    expect((await run(same.db, [{ payItemId: PHONE, amount: 300_000 }])).get(PHONE)).toBe('UNCHANGED');
    expect(addPayPolicyVersion).not.toHaveBeenCalled();
    expect(createPayPolicy).not.toHaveBeenCalled();
  });

  it('khoản không phải phụ cấp hoặc số tiền âm: từ chối', async () => {
    const { db } = setup();
    await expect(run(db, [{ payItemId: '55555555-5555-4555-8555-555555555555', amount: 1 }])).rejects.toThrow(/không hợp lệ/);
    await expect(run(db, [{ payItemId: PHONE, amount: -5 }])).rejects.toThrow(/không hợp lệ/);
  });
});

describe('mẫu cột: lưu và thử công thức', () => {
  it('chưa lưu: mặc định từ khoản phụ cấp đang dùng; đã lưu: lấy phiên bản đang hiệu lực', async () => {
    const { loadSalaryColumnConfig } = await import('./hrm-salary-table');
    const items = [{ id: PHONE, code: 'DIEN_THOAI', name: 'Điện thoại', category: 'ALLOWANCE', status: 'ACTIVE' }] as never;
    const empty = await loadSalaryColumnConfig({ query: jest.fn(async () => ({ rows: [] })) } as never, T, items);
    expect(empty).toMatchObject({ version: 0, isDefault: true });
    expect(empty.columns.some((c) => c.payItemId === PHONE)).toBe(true);
    const saved = await loadSalaryColumnConfig(
      { query: jest.fn(async () => ({ rows: [{ version_no: 3, created_at: '2026-12-01T00:00:00Z', config_json: { columns: [{ key: 'A' }] } }] })) } as never,
      T,
      items,
    );
    expect(saved).toMatchObject({ version: 3, isDefault: false });
  });

  it('lưu: kiểm trước, tăng phiên bản, phiên bản cũ thành SUPERSEDED, ghi nhật ký', async () => {
    const { saveSalaryColumnConfig } = await import('./hrm-salary-table');
    const calls: string[] = [];
    const db = {
      query: jest.fn(async (sql: string) => {
        calls.push(sql.replace(/\s+/g, ' ').slice(0, 60));
        if (/INSERT INTO hrm_schema.policies/.test(sql)) return { rows: [{ id: 'pol' }] };
        if (/max\(version_no\)/.test(sql)) return { rows: [{ n: 2 }] };
        return { rows: [] };
      }),
    } as never;
    const items = [{ id: PHONE, code: 'X', name: 'Điện thoại', category: 'ALLOWANCE', status: 'ACTIVE' }] as never;
    const cols = [
      { key: 'LUONG', title: 'Lương', group: 'Lương', scope: 'EMPLOYEE', kind: 'SYSTEM', source: 'BASE_SALARY', payItemId: null, formula: null },
      { key: 'DT', title: 'Điện thoại', group: 'Phụ cấp', scope: 'EMPLOYEE', kind: 'INPUT', source: null, payItemId: PHONE, formula: null },
    ];
    const saved = await saveSalaryColumnConfig(db, T, 'u1', cols, items);
    expect(saved.version).toBe(3);
    expect(calls.some((c) => /SET status='SUPERSEDED'/.test(c))).toBe(true);
    await expect(saveSalaryColumnConfig(db, T, 'u1', [{ ...cols[0], key: 'x' }], items)).rejects.toThrow(/từ khoá/);
  });

  it('thử công thức: ra số, hoặc báo lỗi tiếng Việt (thiếu số mẫu, công thức sai)', async () => {
    const { testSalaryFormula } = await import('./hrm-salary-table');
    expect(testSalaryFormula('SUM(A, B) * 2', { A: 1, B: 2 })).toEqual({ value: 6, error: null });
    expect(testSalaryFormula('A + C', { A: 1 }).error).toMatch(/số mẫu.*"C"/);
    expect(testSalaryFormula('A +', { A: 1 }).error).toBeTruthy();
    expect(testSalaryFormula('', {}).error).toMatch(/Nhập công thức/);
  });
});
