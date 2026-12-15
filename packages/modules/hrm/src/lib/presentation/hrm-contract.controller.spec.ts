import type { Request } from 'express';
import { HrmContractController } from './hrm-contract.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));

const ID = '11111111-1111-4111-8111-111111111111';
const EMPLOYEE = '22222222-2222-4222-8222-222222222222';
const VERSION = '2026-12-01T00:00:00.000Z';
const req = { headers: {} } as Request;

/** Hợp đồng đang có lương; mọi câu đọc và ghi đều trả dòng này. */
const row = (status: string) => ({
  id: ID,
  tenant_id: 't',
  employee_id: EMPLOYEE,
  contract_code: 'HD-01',
  contract_type: 'DEFINITE',
  sign_date: '2026-12-01',
  effective_from: '2026-12-01',
  effective_to: null,
  status,
  base_salary: '22000000',
  issued_snapshot: { base_salary: '22000000' },
  created_at: VERSION,
  updated_at: VERSION,
});

function controllerFor(status: string, permissions: readonly string[], calls: { sql: string; params: unknown[] }[] = []) {
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    // Không có hợp đồng trùng hiệu lực hay phụ lục nào khác; thiết lập lương (luật chức vụ), hồ sơ lương, kỳ lương rỗng.
    const returnsRow =
      !sql.startsWith('SELECT id FROM') &&
      (sql.includes('employment_contracts') || sql.includes('employee_profiles') || sql.startsWith('INSERT') || sql.includes('advisory'));
    return returnsRow ? { rows: [row(status)], rowCount: 1 } : { rows: [], rowCount: 0 };
  });
  const pool = { connect: async () => ({ query, release: jest.fn() }) };
  return new HrmContractController({
    getContext: async () => ({ pool, tenantId: 't', principal: { userId: 'u1', permissions } }),
  } as never);
}

const version = { expectedUpdatedAt: VERSION };
/** Mọi đường trả hợp đồng sau khi ghi, kèm trạng thái hợp đồng mà đường đó nhận. */
const routes: [string, string, (c: HrmContractController) => Promise<{ data: unknown }>][] = [
  ['sửa', 'DRAFT', (c) => c.update(req, ID, version)],
  ['ban hành', 'DRAFT', (c) => c.activate(req, ID, version)],
  ['lập phụ lục', 'ACTIVE', (c) => c.amend(req, ID, { ...version, contractCode: 'PL-01', contractType: 'AMENDMENT', effectiveFrom: '2026-12-02', reason: 'Gia hạn', status: 'DRAFT' } as never)],
  ['chấm dứt', 'ACTIVE', (c) => c.terminate(req, ID, { ...version, effectiveDate: '2026-12-31', reason: 'Hết việc', evidenceReference: 'QD-01' })],
];

describe('lương trong phản hồi thao tác hợp đồng chỉ trả cho người xem được lương', () => {
  it.each(routes)('%s: người chỉ quản lý hợp đồng không nhận lương và bản chụp', async (_name, status, call) => {
    const { data } = await call(controllerFor(status, ['hrm.contract.manage']));
    expect(data).toMatchObject({ contractCode: 'HD-01', baseSalary: null, issuedSnapshot: null });
  });

  it.each(routes)('%s: người có hrm.salary.read nhận đủ', async (_name, status, call) => {
    const { data } = await call(controllerFor(status, ['hrm.contract.manage', 'hrm.salary.read']));
    expect(data).toMatchObject({ baseSalary: 22_000_000, issuedSnapshot: { base_salary: '22000000' } });
  });
});

describe('mức lương trên hợp đồng cần hrm.salary.manage (NS-05)', () => {
  const edit = { ...version, contractCode: 'HD-01', contractType: 'DEFINITE', effectiveFrom: '2026-12-01', baseSalary: 99_000_000 };
  const updateSql = (calls: { sql: string; params: unknown[] }[]) => calls.find((c) => c.sql.includes('UPDATE hrm_schema.employment_contracts'));
  const auditDetail = (calls: { sql: string; params: unknown[] }[]) =>
    calls.filter((c) => c.sql.includes('audit_log')).flatMap((c) => c.params).find((p) => typeof p === 'string' && p.includes('fields'));

  it('sửa nháp: thiếu hrm.salary.manage thì lương cũ giữ nguyên, các trường khác vẫn đổi', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    await controllerFor('DRAFT', ['hrm.contract.manage'], calls).update(req, ID, edit);
    const update = updateSql(calls);
    expect(update?.sql).not.toContain('base_salary');
    expect(update?.params).not.toContain(99_000_000);
    expect(update?.sql).toContain('contract_code');
  });

  it.each([['hrm.salary.manage'], ['hrm.manage'], ['tenant.manage']])('sửa nháp: người có %s đổi được lương và nhật ký lưu giá trị trước/sau', async (perm) => {
    const calls: { sql: string; params: unknown[] }[] = [];
    await controllerFor('DRAFT', ['hrm.contract.manage', perm], calls).update(req, ID, edit);
    const update = updateSql(calls);
    expect(update?.sql).toContain('base_salary');
    expect(update?.params).toContain(99_000_000);
    expect(String(auditDetail(calls))).toContain('"baseSalary":{"before":22000000,"after":99000000}');
  });

  it('lập phụ lục: thiếu hrm.salary.manage thì phụ lục giữ lương của hợp đồng gốc', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    await controllerFor('ACTIVE', ['hrm.contract.manage'], calls).amend(req, ID, {
      ...version, contractCode: 'PL-01', contractType: 'AMENDMENT', effectiveFrom: '2026-12-02', reason: 'Gia hạn', status: 'DRAFT', baseSalary: 99_000_000,
    });
    const insert = calls.find((c) => c.sql.includes('INSERT INTO hrm_schema.employment_contracts'));
    expect(insert?.params).toContain(22_000_000);
    expect(insert?.params).not.toContain(99_000_000);
  });

  it('lập phụ lục: có hrm.salary.manage thì đặt được mức lương mới', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    await controllerFor('ACTIVE', ['hrm.contract.manage', 'hrm.salary.manage'], calls).amend(req, ID, {
      ...version, contractCode: 'PL-01', contractType: 'AMENDMENT', effectiveFrom: '2026-12-02', reason: 'Gia hạn', status: 'DRAFT', baseSalary: 99_000_000,
    });
    const insert = calls.find((c) => c.sql.includes('INSERT INTO hrm_schema.employment_contracts'));
    expect(insert?.params).toContain(99_000_000);
  });
});
