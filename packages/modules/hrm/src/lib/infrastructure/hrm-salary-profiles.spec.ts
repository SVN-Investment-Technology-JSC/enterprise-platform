import { ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import {
  cancelSalaryProfile,
  listSalaryOverview,
  loadMySalary,
  salaryToday,
} from './hrm-salary-profiles';

const TENANT = 't1';
const EMP = '11111111-1111-4111-8111-111111111111';

interface Profile {
  id: string;
  employee_id: string;
  base_salary: string;
  salary_type: string;
  currency: string;
  effective_from: string;
  effective_to: string | null;
  status: string;
  change_reason: string | null;
  created_at: string;
  cancelled_by?: string | null;
  cancel_reason?: string | null;
}

const profile = (id: string, from: string, to: string | null, status: string, salary: number): Profile => ({
  id,
  employee_id: EMP,
  base_salary: String(salary),
  salary_type: 'GROSS',
  currency: 'VND',
  effective_from: from,
  effective_to: to,
  status,
  change_reason: `Căn cứ ${id}`,
  created_at: `${from}T00:00:00Z`,
});

/** CSDL giả cho luồng huỷ: đủ các câu lệnh mà cancelSalaryProfile, lockEmployee, invalidatePayrollRange và lifecycleAudit chạy. */
function fakeDb(
  profiles: Profile[],
  periods: { id: string; status: string; from_date: string; to_date: string }[] = [],
  runs: { id: string; period: string; status: string }[] = [],
) {
  const audits: { action: string; entity: string; detail: any }[] = [];
  const drafted: string[] = [];
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    if (/FROM hrm_schema\.employee_salary_profiles WHERE tenant_id=\$1 AND id=\$2/.test(sql)) {
      const rows = profiles.filter((p) => p.id === params[1]).map((p) => ({ ...p }));
      return { rows, rowCount: rows.length };
    }
    if (/FROM hrm_schema\.employee_profiles/.test(sql)) return { rows: [{ employee_id: params[1] }], rowCount: 1 };
    if (/pg_advisory_xact_lock/.test(sql)) return { rows: [], rowCount: 0 };
    if (/status<>'CANCELLED'\s+ORDER BY effective_from DESC/.test(sql)) {
      const rows = profiles
        .filter((p) => p.employee_id === params[1] && p.status !== 'CANCELLED')
        .sort((a, b) => b.effective_from.localeCompare(a.effective_from))
        .map((p) => ({ ...p }));
      return { rows, rowCount: rows.length };
    }
    if (/FROM hrm_schema\.payroll_periods/.test(sql)) {
      const [, from, to] = params;
      const rows = periods.filter((p) => p.to_date >= from && (to == null || p.from_date <= to));
      return { rows, rowCount: rows.length };
    }
    if (/FROM hrm_schema\.payroll_runs WHERE/.test(sql)) {
      const rows = runs.filter((r) => (params[1] as string[]).includes(r.period));
      return { rows, rowCount: rows.length };
    }
    if (/UPDATE hrm_schema\.payroll_runs SET status='DRAFT'/.test(sql)) {
      drafted.push(...(params[1] as string[]));
      return { rows: [], rowCount: 0 };
    }
    if (/SET status='CANCELLED'/.test(sql)) {
      const p = profiles.find((x) => x.id === params[1])!;
      Object.assign(p, { status: 'CANCELLED', cancelled_by: params[2], cancel_reason: params[3] });
      return { rows: [{ ...p }], rowCount: 1 };
    }
    if (/SET status='ACTIVE', effective_to=NULL/.test(sql)) {
      const p = profiles.find((x) => x.id === params[1])!;
      Object.assign(p, { status: 'ACTIVE', effective_to: null });
      return { rows: [{ ...p }], rowCount: 1 };
    }
    if (/INSERT INTO hrm_schema\.audit_log/.test(sql)) {
      audits.push({ action: params[2], entity: params[3], detail: JSON.parse(params[4]) });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Câu lệnh chưa giả lập: ${sql}`);
  });
  return { db: { query } as any, audits, drafted, profiles };
}

describe('cancelSalaryProfile', () => {
  const history = () => [
    profile('p1', '2026-01-01', '2026-11-30', 'SUPERSEDED', 10_000_000),
    profile('p2', '2026-12-01', null, 'ACTIVE', 12_000_000),
  ];

  it('huỷ bản mới nhất, mở lại hồ sơ liền trước, đưa lần tính chưa chốt về nháp và ghi nhật ký trước/sau', async () => {
    const { db, audits, drafted, profiles } = fakeDb(
      history(),
      [{ id: 'k12', status: 'OPEN', from_date: '2026-12-01', to_date: '2026-12-31' }],
      [{ id: 'r1', period: 'k12', status: 'CALCULATED' }],
    );
    const result = await cancelSalaryProfile(db, TENANT, 'u-admin', 'p2', '  Nhập sai mức lương  ');
    expect(result).toEqual({ cancelledId: 'p2', reopenedId: 'p1' });
    expect(profiles.find((p) => p.id === 'p2')).toMatchObject({
      status: 'CANCELLED',
      cancelled_by: 'u-admin',
      cancel_reason: 'Nhập sai mức lương',
    });
    expect(profiles.find((p) => p.id === 'p1')).toMatchObject({ status: 'ACTIVE', effective_to: null });
    expect(drafted).toEqual(['r1']);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: 'SALARY_PROFILE_CANCELLED',
      entity: 'p2',
      detail: {
        reason: 'Nhập sai mức lương',
        before: { id: 'p2', status: 'ACTIVE', base_salary: 12_000_000 },
        after: { id: 'p2', status: 'CANCELLED' },
        reopened: { before: { id: 'p1', effective_to: '2026-11-30' }, after: { id: 'p1', effective_to: null, status: 'ACTIVE' } },
      },
    });
  });

  it('bắt buộc lý do', async () => {
    const { db, profiles } = fakeDb(history());
    await expect(cancelSalaryProfile(db, TENANT, 'u', 'p2', ' ')).rejects.toBeInstanceOf(BadRequestException);
    await expect(cancelSalaryProfile(db, TENANT, 'u', 'p2', undefined)).rejects.toMatchObject({
      response: { code: 'HRM_SALARY_CANCEL_REASON_REQUIRED' },
    });
    expect(profiles.every((p) => p.status !== 'CANCELLED')).toBe(true);
  });

  it('chỉ huỷ được bản mới nhất chưa huỷ', async () => {
    const { db, profiles } = fakeDb(history());
    await expect(cancelSalaryProfile(db, TENANT, 'u', 'p1', 'Sai')).rejects.toMatchObject({
      response: { code: 'HRM_SALARY_PROFILE_NOT_LATEST' },
    });
    expect(profiles.map((p) => p.status)).toEqual(['SUPERSEDED', 'ACTIVE']);
  });

  it('không huỷ lại hồ sơ đã huỷ; hồ sơ không tồn tại trả 404', async () => {
    const rows = history();
    rows[1].status = 'CANCELLED';
    const { db } = fakeDb(rows);
    await expect(cancelSalaryProfile(db, TENANT, 'u', 'p2', 'Sai')).rejects.toMatchObject({
      response: { code: 'HRM_SALARY_PROFILE_ALREADY_CANCELLED' },
    });
    await expect(cancelSalaryProfile(db, TENANT, 'u', 'nope', 'Sai')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('chặn khi khoảng hiệu lực chạm kỳ lương đã khoá hoặc lần tính đã chốt', async () => {
    for (const [periods, runs] of [
      [[{ id: 'k12', status: 'LOCKED', from_date: '2026-12-01', to_date: '2026-12-31' }], []],
      [[{ id: 'k12', status: 'PAID', from_date: '2026-12-01', to_date: '2026-12-31' }], []],
      [[{ id: 'k12', status: 'OPEN', from_date: '2026-12-01', to_date: '2026-12-31' }], [{ id: 'r1', period: 'k12', status: 'FINALIZED' }]],
    ] as const) {
      const { db, profiles, audits } = fakeDb(history(), [...periods], [...runs]);
      const error = await cancelSalaryProfile(db, TENANT, 'u', 'p2', 'Sai').catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error.response).toMatchObject({ statusCode: 409, code: 'HRM_SALARY_PROFILE_PAYROLL_LOCKED' });
      expect(error.response.message).toContain('kỳ lương đã chốt');
      expect(profiles.find((p) => p.id === 'p2')?.status).toBe('ACTIVE');
      expect(audits).toEqual([]);
    }
  });

  it('kỳ đã khoá trước ngày áp dụng không chặn việc huỷ', async () => {
    const { db } = fakeDb(history(), [
      { id: 'k11', status: 'LOCKED', from_date: '2026-11-01', to_date: '2026-11-30' },
    ]);
    await expect(cancelSalaryProfile(db, TENANT, 'u', 'p2', 'Sai')).resolves.toEqual({ cancelledId: 'p2', reopenedId: 'p1' });
  });

  it('không mở lại hồ sơ trước khi nó không liền kề (đã có ngày kết thúc riêng)', async () => {
    const rows = [
      profile('p1', '2026-01-01', '2026-06-30', 'ACTIVE', 10_000_000),
      profile('p2', '2026-12-01', null, 'ACTIVE', 12_000_000),
    ];
    const { db, profiles } = fakeDb(rows);
    await expect(cancelSalaryProfile(db, TENANT, 'u', 'p2', 'Sai')).resolves.toEqual({ cancelledId: 'p2', reopenedId: null });
    expect(profiles[0]).toMatchObject({ effective_to: '2026-06-30' });
  });
});

describe('loadMySalary', () => {
  const rows = [
    profile('p3', '2026-12-16', null, 'ACTIVE', 15_000_000),
    profile('p2', '2026-12-01', '2026-12-15', 'SUPERSEDED', 12_000_000),
    profile('p1', '2026-01-01', '2026-11-30', 'SUPERSEDED', 10_000_000),
  ];

  it('lấy mức áp dụng theo ngày hôm nay (không phải bản ACTIVE mới nhất) và thay đổi sắp tới', async () => {
    const query = jest.fn(async () => ({ rows }));
    const result = await loadMySalary({ query } as any, TENANT, EMP, '2026-12-10');
    expect(result.current).toMatchObject({ baseSalary: 12_000_000, effectiveFrom: '2026-12-01', effectiveTo: '2026-12-15' });
    expect(result.upcoming).toMatchObject({ baseSalary: 15_000_000, effectiveFrom: '2026-12-16' });
    expect(result.history.map((h) => h.baseSalary)).toEqual([15_000_000, 12_000_000, 10_000_000]);
    expect(result.asOf).toBe('2026-12-10');
  });

  it('chỉ đọc hồ sơ của đúng nhân viên, bỏ hồ sơ đã huỷ và không trả trường nội bộ', async () => {
    const query = jest.fn(async () => ({ rows: [{ ...rows[1], created_by: 'u-x', cancel_reason: 'x', grade_name: 'Ngạch A', step_no: 2 }] }));
    const result = await loadMySalary({ query } as any, TENANT, EMP, '2026-12-10');
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params).toEqual([TENANT, EMP]);
    expect(sql).toContain("p.status <> 'CANCELLED'");
    expect(Object.keys(result.current ?? {}).sort()).toEqual(
      ['baseSalary', 'changeReason', 'currency', 'effectiveFrom', 'effectiveTo', 'gradeName', 'salaryType', 'stepNo'].sort(),
    );
    expect(result.current).toMatchObject({ gradeName: 'Ngạch A', stepNo: 2 });
  });

  it('chưa có hồ sơ lương thì trả rỗng', async () => {
    const result = await loadMySalary({ query: jest.fn(async () => ({ rows: [] })) } as any, TENANT, EMP, '2026-12-10');
    expect(result).toEqual({ current: null, upcoming: null, history: [], asOf: '2026-12-10' });
  });
});

describe('listSalaryOverview', () => {
  const row = {
    employee_id: EMP,
    employee_code: 'NV01',
    full_name: 'Nguyễn Văn A',
    department_id: 'd1',
    department_name: 'Kế toán',
    position_name: 'Kế toán viên',
    employment_status: 'OFFICIAL',
    cur_id: 'p2',
    cur_base_salary: '12000000',
    cur_salary_type: 'NET',
    cur_currency: 'VND',
    cur_effective_from: '2026-12-01',
    cur_effective_to: null,
    nxt_id: null,
    total: 7,
  };

  it('truyền phạm vi, tìm kiếm, lọc đơn vị, ngày và phân trang; sắp xếp theo danh sách cho phép', async () => {
    const query = jest.fn(async (sql: string) =>
      sql.includes('DISTINCT') ? { rows: [{ id: 'd1', name: 'Kế toán' }] } : { rows: [row] },
    );
    const result = await listSalaryOverview({ query } as any, TENANT, {
      employeeIds: [EMP],
      search: ' An ',
      unitId: '22222222-2222-4222-8222-222222222222',
      sort: 'salary',
      direction: 'desc',
      page: 2,
      pageSize: 20,
      today: '2026-12-10',
    });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params).toEqual([TENANT, [EMP], false, 'An', '22222222-2222-4222-8222-222222222222', '2026-12-10', 20, 20]);
    expect(sql).toContain('ORDER BY cur.base_salary DESC NULLS LAST');
    expect(result.rows[0]).toMatchObject({
      fullName: 'Nguyễn Văn A',
      current: { profileId: 'p2', baseSalary: 12_000_000, salaryType: 'NET', effectiveFrom: '2026-12-01' },
      upcoming: null,
    });
    expect(result.meta).toMatchObject({ page: 2, pageSize: 20, total: 7, units: [{ id: 'd1', name: 'Kế toán' }] });
  });

  it('toàn công ty truyền phạm vi null; khoá sắp xếp lạ và trang lạ dùng mặc định, không chèn SQL', async () => {
    const query = jest.fn(async () => ({ rows: [] }));
    await listSalaryOverview({ query } as any, TENANT, {
      employeeIds: null,
      sort: 'full_name; DROP TABLE x',
      unitId: "x' OR 1=1",
      pageSize: 100000,
      today: '2026-12-10',
    });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params[1]).toBeNull();
    expect(params[4]).toBeNull();
    expect(params[6]).toBe(500);
    expect(sql).toContain('ORDER BY d.full_name ASC');
    expect(sql).not.toContain('DROP');
  });
});

describe('salaryToday', () => {
  it('tính theo giờ Việt Nam', () => {
    expect(salaryToday(new Date('2026-12-09T18:30:00Z'))).toBe('2026-12-10');
  });
});
