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

function controllerFor(status: string, permissions: readonly string[]) {
  const query = jest.fn(async (sql: string) =>
    // Không có hợp đồng trùng hiệu lực hay phụ lục nào khác.
    sql.startsWith('SELECT id FROM') ? { rows: [], rowCount: 0 } : { rows: [row(status)], rowCount: 1 },
  );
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
  ['lập phụ lục', 'ACTIVE', (c) => c.amend(req, ID, { ...version, contractCode: 'PL-01', contractType: 'AMENDMENT', effectiveFrom: '2026-12-02', reason: 'Gia hạn' })],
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
