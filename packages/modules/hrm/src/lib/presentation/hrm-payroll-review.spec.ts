import 'reflect-metadata';
import { expandTenantActions } from '@enterprise-platform/contracts-identity';
import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { HRM_REQUIRED_PERMISSION } from '../infrastructure/hrm-access.guard';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { HrmPayrollController } from './hrm-payroll.controller';
import { HrmPayrollSettingsController } from './hrm-payroll-settings.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('../infrastructure/hrm-procedure-bridge.service.js', () => ({ HrmProcedureBridgeService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../infrastructure/hrm-attendance-monitor.js', () => ({ loadTeamEmployeeIds: jest.fn() }));

const ME = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const RUN = '00000000-0000-4000-8000-0000000000a1';
const req = { headers: {}, method: 'POST' } as Request;

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;

function setup(permissions: readonly string[], query: Query = async () => ({ rows: [], rowCount: 0 })) {
  const q = jest.fn(query);
  const client = { query: q, release: jest.fn() };
  const pool = { query: q, connect: jest.fn(async () => client) };
  const context = { pool, tenantId: 't', principal: { userId: 'u-me', permissions } };
  const ctx = {
    getContext: jest.fn(async (_req: unknown, permission: string) => {
      if (permission !== 'hrm.read' && !permissions.includes(permission))
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Không có quyền' });
      return context;
    }),
    has: (_c: unknown, permission: string) => permissions.includes(permission),
    resolveEmployee: jest.fn(async () => ({ employeeId: ME, fullName: 'Tôi' })),
  };
  return { ctx, query: q };
}

beforeEach(() => {
  jest.mocked(loadTeamEmployeeIds).mockReset().mockResolvedValue([TEAM]);
});

describe('khai báo quyền ở server cho route bảng lương', () => {
  const declared = (controller: { prototype: object }, name: string) =>
    Reflect.getMetadata(HRM_REQUIRED_PERMISSION, (controller.prototype as Record<string, unknown>)[name] as object);

  it('route mới có @RequirePermission đúng quyền', () => {
    expect(declared(HrmPayrollController, 'submitRun')).toBe('hrm.payroll.submit');
    expect(declared(HrmPayrollController, 'approveRun')).toBe('hrm.payroll.approve');
    expect(declared(HrmPayrollController, 'rejectRun')).toBe('hrm.payroll.approve');
    expect(declared(HrmPayrollController, 'openAdjustmentRun')).toBe('hrm.payroll.reopen');
    expect(declared(HrmPayrollController, 'markPayslipViewed')).toBe('hrm.self.payslip');
    expect(declared(HrmPayrollController, 'myPayslips')).toBe('hrm.self.payslip');
  });

  it('route xem dùng quyền hẹp nhất (theo đơn vị); route ghi dùng đúng quyền thao tác', () => {
    for (const name of ['listPeriods', 'getRun', 'listItems', 'listPayslips'])
      expect(declared(HrmPayrollController, name)).toBe('hrm.payroll.read.unit');
    for (const name of ['runs', 'totals']) expect(declared(HrmPayrollSettingsController, name)).toBe('hrm.payroll.read.unit');
    expect(declared(HrmPayrollSettingsController, 'payment')).toBe('hrm.payroll.pay');
    expect(declared(HrmPayrollController, 'createRun')).toBe('hrm.payroll.calculate');
    expect(declared(HrmPayrollController, 'addAdjustment')).toBe('hrm.payroll.adjust');
  });
});

describe('quyền từng route mới: thiếu quyền thì 403, không chạm DB', () => {
  const routes: { name: string; permission: string; run: (c: HrmPayrollController) => Promise<unknown> }[] = [
    { name: 'gửi duyệt', permission: 'hrm.payroll.submit', run: (c) => c.submitRun(req, RUN, {}) },
    { name: 'duyệt', permission: 'hrm.payroll.approve', run: (c) => c.approveRun(req, RUN, {}) },
    { name: 'từ chối', permission: 'hrm.payroll.approve', run: (c) => c.rejectRun(req, RUN, { reason: 'Sai' }) },
    { name: 'mở điều chỉnh', permission: 'hrm.payroll.reopen', run: (c) => c.openAdjustmentRun(req, RUN, { reason: 'Sai công' }) },
  ];
  for (const route of routes) {
    it(`${route.name}: chỉ ${route.permission} (không phải quyền xem hay quyền tính)`, async () => {
      const others = expandTenantActions(['hrm.payroll.read', 'hrm.payroll.read.unit', 'hrm.self.payslip']).filter(
        (p) => p !== route.permission,
      );
      const { ctx, query } = setup(others);
      await expect(route.run(new HrmPayrollController(ctx as never))).rejects.toBeInstanceOf(ForbiddenException);
      expect(query).not.toHaveBeenCalled();
    });
    it(`${route.name}: có ${route.permission} thì vào được (lỗi nghiệp vụ vì không có lần tính)`, async () => {
      const { ctx } = setup([route.permission]);
      await expect(route.run(new HrmPayrollController(ctx as never))).rejects.toMatchObject({ status: 404 });
    });
  }

  it('từ chối không có lý do: 400 trước khi đọc DB', async () => {
    const { ctx, query } = setup(['hrm.payroll.approve']);
    await expect(new HrmPayrollController(ctx as never).rejectRun(req, RUN, { reason: '  ' })).rejects.toMatchObject({ status: 400 });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('payroll_runs'))).toBe(false);
  });

  it('mở điều chỉnh không có lý do: 400', async () => {
    const { ctx } = setup(['hrm.payroll.reopen']);
    await expect(new HrmPayrollController(ctx as never).openAdjustmentRun(req, RUN, { reason: '' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('nhân viên không có quyền lương: không xem được danh sách kỳ lương', async () => {
    const { ctx } = setup(expandTenantActions(['hrm.self.payslip']));
    await expect(new HrmPayrollController(ctx as never).listPeriods(req)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('hrm.payroll.read.unit: chỉ bản đã chốt, chỉ thuộc cấp, không số tài khoản', () => {
  const rows = {
    run: (status: string) => [{ id: RUN, status }],
    totals: [{ id: 'x', employee_id: ME, net_salary: '1', beneficiary_snapshot: { bank_account_number: '0123456789' } }],
  };

  it('lần tính chưa chốt: 404 với người xem theo đơn vị', async () => {
    const { ctx } = setup(['hrm.payroll.read.unit'], async (sql) =>
      sql.includes('FROM hrm_schema.payroll_runs') ? { rows: rows.run('APPROVED'), rowCount: 1 } : { rows: [], rowCount: 0 },
    );
    await expect(new HrmPayrollController(ctx as never).listItems(req, RUN)).rejects.toMatchObject({ status: 404 });
    await expect(new HrmPayrollSettingsController(ctx as never).totals(req, RUN)).rejects.toMatchObject({ status: 404 });
    await expect(new HrmPayrollController(ctx as never).getRun(req, RUN)).rejects.toMatchObject({ status: 404 });
  });

  it('bản đã chốt: lọc theo chính mình và thuộc cấp, bỏ beneficiary_snapshot và snapshot tính toán', async () => {
    const { ctx, query } = setup(['hrm.payroll.read.unit'], async (sql) => {
      if (sql.includes('FROM hrm_schema.payroll_runs')) return { rows: rows.run('FINALIZED'), rowCount: 1 };
      if (sql.includes('payroll_employee_totals')) return { rows: rows.totals, rowCount: 1 };
      if (sql.includes('payroll_items'))
        return {
          rows: [{ id: 'i', employee_id: ME, item_code: 'SALARY', amount: '1', calculation_snapshot: { formula: 'X' }, updated_at: '2026-08-01T00:00:00Z' }],
          rowCount: 1,
        };
      return { rows: [], rowCount: 0 };
    });
    const totals = (await new HrmPayrollSettingsController(ctx as never).totals(req, RUN)).data;
    expect(totals).toEqual([{ id: 'x', employee_id: ME, net_salary: '1' }]);
    const totalsCall = query.mock.calls.find(([sql]) => String(sql).includes('payroll_employee_totals'));
    expect(totalsCall?.[0]).toContain('ANY($3::uuid[])');
    expect(totalsCall?.[1]).toEqual(['t', RUN, [ME, TEAM]]);
    const items = (await new HrmPayrollController(ctx as never).listItems(req, RUN)).data;
    expect(items[0].calculationSnapshot).toEqual({});
  });

  it('hrm.payroll.read: như cũ, không lọc nhân viên, không gọi sơ đồ tổ chức', async () => {
    const { ctx, query } = setup(expandTenantActions(['hrm.payroll.read']), async (sql) =>
      sql.includes('payroll_employee_totals') ? { rows: rows.totals, rowCount: 1 } : { rows: [], rowCount: 0 },
    );
    const totals = (await new HrmPayrollSettingsController(ctx as never).totals(req, RUN)).data;
    expect(totals[0]).toHaveProperty('beneficiary_snapshot');
    expect(query.mock.calls[0][1]).toEqual(['t', RUN]);
    expect(loadTeamEmployeeIds).not.toHaveBeenCalled();
  });
});

describe('GET my-payslips: giữ trường cũ, thêm lines, lọc dữ liệu nội bộ', () => {
  it('trả đủ trường cũ của phiếu và snapshot đã lọc', async () => {
    const { ctx } = setup(['hrm.self.payslip'], async () => ({
      rows: [
        {
          id: 'p1',
          tenant_id: 't',
          payroll_run_id: RUN,
          employee_id: ME,
          payslip_no: 'PS-1',
          status: 'PUBLISHED',
          issued_at: '2026-08-05',
          published_at: '2026-08-05',
          file_id: null,
          created_at: '2026-08-05',
          snapshot_json: {
            period: { periodCode: 'PAY-07', fromDate: '2026-07-01', toDate: '2026-07-31' },
            total: { net_salary: '100', gross_salary: '120', full_name: 'Tôi', beneficiary_snapshot: { bank_name: 'VCB', bank_account_number: '9988776655' } },
            items: [
              { item_code: 'SALARY', item_type: 'EARNING', description: 'Lương', amount: '120', calculation_snapshot: { inputs: { BASE_SALARY: 1 } } },
              { item_code: 'BHXH', item_type: 'STATUTORY_DEDUCTION', description: 'BHXH', amount: '20', calculation_snapshot: {} },
              { item_code: 'NET', item_type: 'NET_PAY', description: 'Thực lĩnh', amount: '100', calculation_snapshot: {} },
            ],
          },
        },
      ],
      rowCount: 1,
    }));
    const [slip] = (await new HrmPayrollController(ctx as never).myPayslips({ headers: {}, method: 'GET' } as Request)).data;
    expect(slip).toMatchObject({ id: 'p1', payslipNo: 'PS-1', status: 'PUBLISHED', issuedAt: '2026-08-05', kind: 'REGULAR', adjustsPayslipId: null });
    const snapshot = slip.snapshotJson as any;
    expect(snapshot.period.periodCode).toBe('PAY-07');
    expect(snapshot.total).toMatchObject({ net_salary: '100', gross_salary: '120', full_name: 'Tôi' });
    expect(snapshot.total.beneficiary_snapshot).toEqual({ bank_name: 'VCB', bank_account_last4: '6655' });
    expect(JSON.stringify(slip)).not.toContain('9988776655');
    expect(JSON.stringify(slip)).not.toContain('BASE_SALARY');
    expect(slip.lines).toEqual([
      { name: 'Lương', type: 'EARNING', amount: 120, explanation: '' },
      { name: 'BHXH', type: 'STATUTORY_DEDUCTION', amount: 20, explanation: '' },
    ]);
  });
});
