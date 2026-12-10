import { ConflictException } from '@nestjs/common';
import {
  addPayPolicyVersion,
  cancelPayPolicyAssignment,
  createPayPolicyAssignment,
  previewPayPolicy,
  updatePayPolicyVersion,
  type PayDb,
} from './hrm-pay-policies';

const TENANT = '00000000-0000-4000-8000-0000000000aa';
const EMP = '11111111-1111-4111-8111-111111111111';
const POLICY = '22222222-2222-4222-8222-222222222222';
const VERSION = '33333333-3333-4333-8333-333333333333';
const ASSIGNMENT = '44444444-4444-4444-8444-444444444444';
const NOW = '2026-12-01T00:00:00.000Z';

type Handler = [RegExp | string, (params: unknown[]) => Record<string, unknown>[]];

/** DB giả: trả dòng theo mẫu SQL; ghi nhận mọi câu lệnh để kiểm tra không ghi khi bị chặn. */
function fakeDb(handlers: Handler[]) {
  const calls: string[] = [];
  const db: PayDb = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push(sql);
      const found = handlers.find(([pattern]) => (typeof pattern === 'string' ? sql.includes(pattern) : pattern.test(sql)));
      const rows = found ? found[1](params) : [];
      return { rows, rowCount: rows.length };
    }) as never,
  };
  return { db, calls, wrote: () => calls.some((sql) => /^\s*(INSERT|UPDATE|DELETE)/.test(sql)) };
}

const assignmentRow = (over: Record<string, unknown> = {}) => ({
  id: ASSIGNMENT,
  policy_id: POLICY,
  policy_name: 'Chính sách chung',
  scope_type: 'COMPANY',
  scope_ref: null,
  scope_label: 'Toàn công ty',
  effective_from: '2026-01-01',
  effective_to: null,
  status: 'ACTIVE',
  note: null,
  created_at: NOW,
  updated_at: NOW,
  ...over,
});

describe('phân công chính sách lương', () => {
  const body = { policyId: POLICY, scopeType: 'COMPANY' as const, effectiveFrom: '2026-12-01' };

  it('chặn hai phân công ACTIVE cùng đối tượng chồng ngày', async () => {
    const { db, wrote } = fakeDb([
      ['FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2', () => [{ id: POLICY, status: 'ACTIVE' }]],
      ["a.status='ACTIVE' AND a.scope_type=$2", () => [assignmentRow({ effective_to: '2026-12-31' })]],
    ]);
    await expect(createPayPolicyAssignment(db, TENANT, 'u1', body)).rejects.toMatchObject({
      response: {
        code: 'HRM_PAY_POLICY_ASSIGNMENT_OVERLAP',
        message: expect.stringContaining('Toàn công ty đã có chính sách "Chính sách chung" áp dụng từ 01/01/2026 đến 31/12/2026'),
      },
    });
    expect(wrote()).toBe(false);
  });

  it('chạm kỳ lương đã khoá thì từ chối, không ghi', async () => {
    const { db, wrote } = fakeDb([
      ['FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2', () => [{ id: POLICY, status: 'ACTIVE' }]],
      ['FROM hrm_schema.payroll_periods', () => [{ id: 'pp1', status: 'LOCKED' }]],
    ]);
    await expect(createPayPolicyAssignment(db, TENANT, 'u1', body)).rejects.toBeInstanceOf(ConflictException);
    expect(wrote()).toBe(false);
  });

  it('tạo được khi không chồng ngày: đưa lần tính chưa chốt về DRAFT, ghi audit', async () => {
    const { db, calls } = fakeDb([
      ['FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2', () => [{ id: POLICY, status: 'ACTIVE' }]],
      ['FROM hrm_schema.payroll_periods', () => [{ id: 'pp1', status: 'OPEN' }]],
      ['FROM hrm_schema.payroll_runs', () => [{ id: 'r1', status: 'CALCULATED' }]],
      ['INSERT INTO hrm_schema.pay_policy_assignments', () => [{ id: ASSIGNMENT }]],
      ['WHERE a.tenant_id=$1 AND a.id=$2', () => [assignmentRow({ effective_from: '2026-12-01' })]],
    ]);
    await expect(createPayPolicyAssignment(db, TENANT, 'u1', body)).resolves.toMatchObject({
      id: ASSIGNMENT,
      scopeLabel: 'Toàn công ty',
      effectiveFrom: '2026-12-01',
    });
    expect(calls.some((sql) => sql.includes("UPDATE hrm_schema.payroll_runs SET status='DRAFT'"))).toBe(true);
    expect(calls.some((sql) => sql.includes('INSERT INTO hrm_schema.audit_log'))).toBe(true);
  });

  it('kiểm dữ liệu vào: đối tượng, ngày, Toàn công ty không chọn đối tượng', async () => {
    const { db } = fakeDb([]);
    await expect(createPayPolicyAssignment(db, TENANT, 'u1', { ...body, scopeType: 'TEAM' as never })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      createPayPolicyAssignment(db, TENANT, 'u1', { ...body, effectiveTo: '2026-11-30' }),
    ).rejects.toMatchObject({ response: { message: 'Ngày kết thúc phải từ ngày bắt đầu trở về sau' } });
    const withPolicy = fakeDb([
      ['FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2', () => [{ id: POLICY, status: 'ACTIVE' }]],
    ]);
    await expect(createPayPolicyAssignment(withPolicy.db, TENANT, 'u1', { ...body, scopeRef: EMP })).rejects.toMatchObject({
      response: { message: 'Toàn công ty không chọn đối tượng' },
    });
  });

  it('huỷ phân công chạm kỳ đã chốt bị chặn', async () => {
    const { db, wrote } = fakeDb([
      ['SELECT id FROM hrm_schema.pay_policy_assignments', () => [{ id: ASSIGNMENT }]],
      ['WHERE a.tenant_id=$1 AND a.id=$2', () => [assignmentRow()]],
      ['FROM hrm_schema.payroll_periods', () => [{ id: 'pp1', status: 'PAID' }]],
    ]);
    await expect(cancelPayPolicyAssignment(db, TENANT, 'u1', ASSIGNMENT, 'thử')).rejects.toBeInstanceOf(ConflictException);
    expect(wrote()).toBe(false);
  });
});

describe('phiên bản chính sách', () => {
  const policyRow = () => [{ id: POLICY, status: 'ACTIVE', name: 'Chính sách chung' }];
  const items = () => [
    { id: 'i-lunch', code: 'LUNCH', name: 'Ăn trưa', category: 'ALLOWANCE', taxable: true, insurable: false, sort_order: 10, status: 'ACTIVE', created_at: NOW, updated_at: NOW },
  ];
  const lines = [{ payItemId: 'i-lunch', method: 'PER_WORKDAY', params: { amount: 40_000 } }];

  it('sửa phiên bản đã áp cho kỳ đã chốt thì từ chối, hướng dẫn thêm phiên bản mới', async () => {
    const { db, wrote } = fakeDb([
      ['FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2 FOR UPDATE', policyRow],
      ['FROM hrm_schema.pay_policy_versions WHERE tenant_id=$1 AND policy_id=$2 AND id=$3', () => [
        { id: VERSION, policy_id: POLICY, effective_from: '2026-01-01', effective_to: null, lines: [] },
      ]],
      ['FROM hrm_schema.pay_items', items],
      ['FROM hrm_schema.payroll_periods', () => [{ id: 'pp1', status: 'OPEN' }]],
      ['FROM hrm_schema.payroll_runs', () => [{ id: 'r1', status: 'FINALIZED' }]],
    ]);
    await expect(updatePayPolicyVersion(db, TENANT, 'u1', POLICY, VERSION, { lines: lines as never })).rejects.toMatchObject({
      response: { message: expect.stringContaining('thêm phiên bản mới') },
    });
    expect(wrote()).toBe(false);
  });

  it('phiên bản mới phải sau ngày bắt đầu của phiên bản trước; dòng sai báo tiếng Việt', async () => {
    const handlers: Handler[] = [
      ['FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2 FOR UPDATE', policyRow],
      ['ORDER BY version_no DESC LIMIT 1', () => [{ id: VERSION, version_no: 2, effective_from: '2026-06-01', effective_to: null, lines: [] }]],
      ['FROM hrm_schema.pay_items', items],
    ];
    await expect(
      addPayPolicyVersion(fakeDb(handlers).db, TENANT, 'u1', POLICY, { effectiveFrom: '2026-06-01', lines: lines as never }),
    ).rejects.toMatchObject({ response: { message: expect.stringContaining('sau ngày bắt đầu của phiên bản 2 (01/06/2026)') } });
    await expect(
      addPayPolicyVersion(fakeDb(handlers).db, TENANT, 'u1', POLICY, {
        effectiveFrom: '2026-12-16',
        lines: [{ payItemId: 'i-lunch', method: 'PER_WORKDAY', params: { amount: -1 } }] as never,
      }),
    ).rejects.toMatchObject({ status: 400, response: { message: expect.stringContaining('Khoản "Ăn trưa"') } });
  });

  it('thêm phiên bản: đóng phiên bản đang mở ở ngày liền trước, số phiên bản tăng', async () => {
    const { db, calls } = fakeDb([
      ['FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2 FOR UPDATE', policyRow],
      ['ORDER BY version_no DESC LIMIT 1', () => [{ id: VERSION, version_no: 1, effective_from: '2026-01-01', effective_to: null, lines: [] }]],
      ['FROM hrm_schema.pay_items', items],
      ['INSERT INTO hrm_schema.pay_policy_versions', () => [{ id: 'v2' }]],
    ]);
    await addPayPolicyVersion(db, TENANT, 'u1', POLICY, { effectiveFrom: '2026-12-16', lines: lines as never }).catch(() => null);
    const close = (db.query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes("status='SUPERSEDED'"));
    expect(close?.[1]).toEqual([TENANT, VERSION, '2026-12-16']);
    const insert = (db.query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes('INSERT INTO hrm_schema.pay_policy_versions'));
    expect(insert?.[1][2]).toBe(2);
    expect(calls.some((sql) => sql.includes('FROM hrm_schema.payroll_periods'))).toBe(true);
  });
});

describe('xem thử: nguồn theo thứ tự ưu tiên', () => {
  it('khoản lấy từ mức cụ thể nhất (nhân viên > phòng ban cha gần nhất > toàn công ty), NONE bỏ khoản', async () => {
    const items = ['base', 'lunch', 'dil'].map((id, index) => ({
      id,
      code: id.toUpperCase(),
      name: { base: 'Lương theo công', lunch: 'Ăn trưa', dil: 'Chuyên cần' }[id],
      category: id === 'base' ? 'EARNING' : 'ALLOWANCE',
      taxable: true,
      insurable: false,
      sort_order: index,
      status: 'ACTIVE',
      created_at: NOW,
      updated_at: NOW,
    }));
    const version = (id: string, policy: string, lines: unknown[]) => ({
      id,
      policy_id: policy,
      version_no: 1,
      effective_from: '2026-01-01',
      effective_to: null,
      lines,
    });
    const { db } = fakeDb([
      ['FROM hrm_schema.employee_directory WHERE', () => [{ employee_code: 'NV001', full_name: 'An' }]],
      ['FROM core_schema.employees ce', () => [
        { id: 'pos', name: 'Kỹ sư', category: 'position', parent_id: 'unit-team', is_primary: true, start_date: null, end_date: null },
      ]],
      ['WITH RECURSIVE up', () => [
        { id: 'unit-team', parent_id: 'unit-dept', name: 'Tổ Bảo trì' },
        { id: 'unit-dept', parent_id: null, name: 'Phòng Kỹ thuật' },
      ]],
      ['payroll_employee_group_members m', () => []],
      ["OR (a.scope_type = 'EMPLOYEE'", () => [
        assignmentRow({ id: 'a-co', policy_id: 'p-co', policy_name: 'Chung' }),
        assignmentRow({ id: 'a-dept', policy_id: 'p-dept', policy_name: 'Kỹ thuật', scope_type: 'UNIT', scope_ref: 'unit-dept', scope_label: 'Phòng Kỹ thuật' }),
        assignmentRow({ id: 'a-emp', policy_id: 'p-emp', policy_name: 'Riêng An', scope_type: 'EMPLOYEE', scope_ref: EMP, scope_label: 'NV001 · An', effective_from: '2026-12-16' }),
      ]],
      ['FROM hrm_schema.pay_policy_versions', () => [
        version('v-co', 'p-co', [
          { payItemId: 'base', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } },
          { payItemId: 'lunch', method: 'PER_WORKDAY', params: { amount: 30_000 } },
          { payItemId: 'dil', method: 'ATTENDANCE_RULE', params: { amount: 500_000, maxLateTimes: 3 } },
        ]),
        version('v-dept', 'p-dept', [{ payItemId: 'lunch', method: 'PER_WORKDAY', params: { amount: 40_000 } }]),
        version('v-emp', 'p-emp', [{ payItemId: 'dil', method: 'NONE', params: {} }]),
      ]],
      ['FROM hrm_schema.pay_items', () => items],
    ]);
    const preview = await previewPayPolicy(db, TENANT, EMP, '2026-12');
    expect(preview).toMatchObject({ employeeName: 'NV001 · An', from: '2026-12-01', to: '2026-12-31' });
    expect(preview.segments.map((s) => [s.from, s.to])).toEqual([
      ['2026-12-01', '2026-12-15'],
      ['2026-12-16', '2026-12-31'],
    ]);
    const [first, second] = preview.segments;
    expect(first).toMatchObject({ positionName: 'Kỹ sư', unitName: 'Tổ Bảo trì' });
    const sources = (lines: typeof first.lines) => Object.fromEntries(lines.map((l) => [l.payItemId, l.source.scopeLabel]));
    expect(sources(first.lines)).toEqual({ base: 'Toàn công ty', lunch: 'Phòng Kỹ thuật', dil: 'Toàn công ty' });
    expect(first.lines.find((l) => l.payItemId === 'lunch')!.explanation).toBe('40.000 đ × số công hưởng lương');
    expect(sources(second.lines)).toEqual({ base: 'Toàn công ty', lunch: 'Phòng Kỹ thuật' });
    expect(second.excluded).toEqual([expect.objectContaining({ payItemId: 'dil', methodLabel: 'Không áp dụng' })]);
    expect(preview.warnings).toEqual([expect.stringContaining('đổi trong tháng')]);
  });

  it('không có chính sách nào: cảnh báo, không tự lấy số', async () => {
    const { db } = fakeDb([
      ['FROM hrm_schema.employee_directory WHERE', () => [{ employee_code: 'NV002', full_name: 'Bình' }]],
    ]);
    const preview = await previewPayPolicy(db, TENANT, EMP, '2026-12');
    expect(preview.segments).toHaveLength(1);
    expect(preview.segments[0].lines).toEqual([]);
    expect(preview.warnings[0]).toContain('không có chính sách lương hiệu lực');
    await expect(previewPayPolicy(db, TENANT, EMP, '12/2026')).rejects.toMatchObject({ status: 400 });
  });
});
