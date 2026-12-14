import 'reflect-metadata';
import { HRM_ROLE_TEMPLATES, expandTenantActions } from '@enterprise-platform/contracts-identity';
import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { HRM_REQUIRED_PERMISSION } from '../infrastructure/hrm-access.guard';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { HrmSalaryProfileController } from './hrm-salary-profile.controller';
import { HrmSalaryController } from './hrm-salary.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('../infrastructure/hrm-procedure-bridge.service.js', () => ({ HrmProcedureBridgeService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../infrastructure/hrm-attendance-monitor.js', () => ({ loadTeamEmployeeIds: jest.fn() }));

const ME = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const req = { headers: {}, method: 'GET' } as Request;

const template = (key: string) =>
  expandTenantActions([...(HRM_ROLE_TEMPLATES.find((role) => role.key === key)?.actions ?? [])]);

function setup(permissions: readonly string[]) {
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM core_schema.employees')) return { rows: params[2] === ME ? [{ id: ME }] : [], rowCount: params[2] === ME ? 1 : 0 };
    return { rows: [], rowCount: 0 };
  });
  const context = { pool: { query }, tenantId: 't', principal: { userId: 'u-me', permissions } };
  const ctx = {
    getContext: jest.fn(async (_req: unknown, permission: string) => {
      if (permission !== 'hrm.read' && !permissions.includes(permission))
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Không có quyền' });
      return context;
    }),
    has: (_c: unknown, permission: string) => permissions.includes(permission),
    resolveEmployee: jest.fn(async () => ({ employeeId: ME, fullName: 'Tôi' })),
    getRequestContext: jest.fn(async (_req: unknown, employeeId: string, other: string, self: string) => {
      const needed = employeeId === ME ? self : other;
      if (!permissions.includes(needed)) throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Không có quyền' });
      return { ...context, employeeId };
    }),
  };
  return { ctx, query };
}

beforeEach(() => {
  jest.mocked(loadTeamEmployeeIds).mockReset().mockResolvedValue([TEAM]);
});

describe('HrmSalaryProfileController – khai báo quyền', () => {
  it('mọi route mới có @RequirePermission đúng quyền', () => {
    const declared = (name: keyof HrmSalaryProfileController) =>
      Reflect.getMetadata(HRM_REQUIRED_PERMISSION, HrmSalaryProfileController.prototype[name]);
    expect(declared('mySalary')).toBe('hrm.self.salary');
    expect(declared('overview')).toBe('hrm.read');
    expect(declared('cancel')).toBe('hrm.salary.manage');
    expect(declared('table')).toBe('hrm.read');
    expect(declared('saveAllowances')).toBe('hrm.salary.manage');
    expect(declared('columns')).toBe('hrm.read');
    expect(declared('saveColumns')).toBe('hrm.payroll.configure');
    expect(declared('testColumn')).toBe('hrm.payroll.configure');
  });

  it('các route hồ sơ lương cũ đã khai báo quyền', () => {
    const declared = (name: keyof HrmSalaryController) =>
      Reflect.getMetadata(HRM_REQUIRED_PERMISSION, HrmSalaryController.prototype[name]);
    expect(declared('listEmployeeSalaryProfiles')).toBe('hrm.read');
    expect(declared('getCurrentEmployeeSalaryProfile')).toBe('hrm.read');
    expect(declared('createEmployeeSalaryProfile')).toBe('hrm.salary.manage');
  });
});

/** Bỏ câu kiểm tra bảng cài đặt phiếu lương (luật thứ tự chức vụ, 0110) để lấy truy vấn dữ liệu chính. */
const dataCalls = (query: jest.Mock) =>
  query.mock.calls.filter(([sql]: unknown[]) => !String(sql).includes('payroll_policy_settings'));

describe('GET my-salary', () => {
  it('chỉ đọc lương của nhân viên gắn với tài khoản đăng nhập', async () => {
    const { ctx, query } = setup(template('employee'));
    const result = await new HrmSalaryProfileController(ctx as never).mySalary(req);
    expect(ctx.getContext).toHaveBeenCalledWith(req, 'hrm.self.salary');
    expect(query.mock.calls[0][1]).toEqual(['t', ME]);
    expect(result.data).toMatchObject({ current: null, upcoming: null, history: [] });
  });

  it('không có hrm.self.salary thì bị từ chối', async () => {
    const { ctx, query } = setup(expandTenantActions(['hrm.self.read']));
    await expect(new HrmSalaryProfileController(ctx as never).mySalary(req)).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('GET salary-overview theo phạm vi', () => {
  const run = async (permissions: readonly string[]) => {
    const { ctx, query } = setup(permissions);
    const result = await new HrmSalaryProfileController(ctx as never).overview(req);
    return { result, scopeParam: dataCalls(query)[0][1][1] };
  };

  it('hrm.salary.read (C&B, trưởng phòng nhân sự) xem toàn công ty', async () => {
    for (const key of ['comp-ben', 'hr-head']) {
      const { result, scopeParam } = await run(template(key));
      expect(scopeParam).toBeNull();
      expect(result.meta.scope).toBe('company');
    }
    expect(loadTeamEmployeeIds).not.toHaveBeenCalled();
  });

  it('hrm.salary.read.unit chỉ xem nhân viên thuộc cấp', async () => {
    const { result, scopeParam } = await run(expandTenantActions(['hrm.self.read', 'hrm.salary.read.unit']));
    expect(scopeParam).toEqual([TEAM]);
    expect(result.meta.scope).toBe('unit');
  });

  it('không có quyền xem lương thì 403 (kể cả trưởng bộ phận và người chốt lương mẫu)', async () => {
    for (const permissions of [template('employee'), template('department-head'), template('payroll-approver')]) {
      const { ctx, query } = setup(permissions);
      const error = await new HrmSalaryProfileController(ctx as never).overview(req).catch((e) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect(error.getResponse()).toMatchObject({ statusCode: 403, code: 'PERMISSION_DENIED' });
      expect(query).not.toHaveBeenCalled();
    }
  });
});

describe('bảng mức lương: salary-table và cấu hình cột', () => {
  const UID = '33333333-3333-4333-8333-333333333333';
  const PHONE = '44444444-4444-4444-8444-444444444444';
  const make = (permissions: readonly string[]) => {
    const { ctx, query } = setup(permissions);
    return { controller: new HrmSalaryProfileController(ctx as never), query };
  };
  const forbidden = async (promise: Promise<unknown>) => {
    const error = await promise.catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
  };

  it('xem bảng theo phạm vi: toàn công ty với salary.read, nhân viên thuộc cấp với salary.read.unit, còn lại 403', async () => {
    const company = make(template('comp-ben'));
    const result = await company.controller.table(req);
    expect(result.meta.scope).toBe('company');
    expect(result.meta.columns.isDefault).toBe(true);
    expect(dataCalls(company.query)[0][1][1]).toBeNull();
    const unit = make(expandTenantActions(['hrm.self.read', 'hrm.salary.read.unit']));
    expect((await unit.controller.table(req)).meta.scope).toBe('unit');
    expect(dataCalls(unit.query)[0][1][1]).toEqual([TEAM]);
    for (const permissions of [template('employee'), template('department-head'), template('payroll-approver'), expandTenantActions(['hrm.salary.export'])])
      if (!permissions.includes('hrm.salary.read.unit')) {
        const denied = make(permissions);
        await forbidden(denied.controller.table(req));
        expect(denied.query).not.toHaveBeenCalled();
      }
  });

  it('nhập phụ cấp trong bảng: chỉ hrm.salary.manage; người chỉ xem lương hoặc chỉ xuất Excel bị 403 và không chạm CSDL', async () => {
    const payload = { effectiveFrom: '2026-12-10', changes: [{ employeeId: UID, payItemId: PHONE, amount: 300_000 }] };
    for (const permissions of [expandTenantActions(['hrm.salary.read']), expandTenantActions(['hrm.salary.export']), template('hr-head'), template('payroll-accountant')]) {
      const denied = make(permissions);
      await forbidden(denied.controller.saveAllowances(req, payload));
      expect(denied.query).not.toHaveBeenCalled();
    }
  });

  it('nhập phụ cấp: kiểm dữ liệu vào (ngày, số thay đổi, mã) trước khi ghi', async () => {
    const manager = make(expandTenantActions(['hrm.salary.manage']));
    await expect(manager.controller.saveAllowances(req, { effectiveFrom: 'abc', changes: [] } as never)).rejects.toBeDefined();
    await expect(manager.controller.saveAllowances(req, { effectiveFrom: '2026-12-10', changes: [] })).rejects.toMatchObject({ response: { code: 'HRM_INVALID_INPUT' } });
    await expect(
      manager.controller.saveAllowances(req, { effectiveFrom: '2026-12-10', changes: [{ employeeId: 'x', payItemId: PHONE, amount: 1 }] }),
    ).rejects.toMatchObject({ response: { code: 'HRM_INVALID_INPUT' } });
  });

  it('cấu hình cột: xem cùng quyền xem lương; lưu và thử công thức chỉ hrm.payroll.configure', async () => {
    const viewer = make(expandTenantActions(['hrm.self.read', 'hrm.salary.read.unit']));
    expect((await viewer.controller.columns(req)).data.isDefault).toBe(true);
    for (const permissions of [expandTenantActions(['hrm.salary.manage']), template('hr-head'), template('payroll-accountant'), template('employee')]) {
      const denied = make(permissions);
      await forbidden(denied.controller.saveColumns(req, { columns: [] }));
      await forbidden(denied.controller.testColumn(req, { formula: '1+1', variables: {} }));
    }
    await forbidden(make(template('employee')).controller.columns(req));
    const configurer = make(template('comp-ben'));
    expect((await configurer.controller.testColumn(req, { formula: 'SUM(A, B)', variables: { A: 1, B: 2 } })).data).toEqual({ value: 3, error: null });
  });
});

describe('POST salary-profiles/:id/cancel', () => {
  it('cần hrm.salary.manage và mã hợp lệ', async () => {
    const { ctx } = setup(expandTenantActions(['hrm.salary.read']));
    await expect(
      new HrmSalaryProfileController(ctx as never).cancel(req, TEAM, { reason: 'Sai' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const manager = setup(expandTenantActions(['hrm.salary.manage']));
    await expect(
      new HrmSalaryProfileController(manager.ctx as never).cancel(req, 'khong-phai-uuid', { reason: 'Sai' }),
    ).rejects.toMatchObject({ response: { code: 'HRM_INVALID_INPUT' } });
  });
});

describe('GET employees/:id/salary-profiles (giữ đường cũ, thêm thuộc cấp)', () => {
  const list = (permissions: readonly string[], employeeId: string) => {
    const { ctx, query } = setup(permissions);
    return { call: new HrmSalaryController(ctx as never, {} as never).listEmployeeSalaryProfiles(req, employeeId), query };
  };

  it('nhân viên tự xem lương của mình như trước (hrm.self.read), không thấy trường nội bộ', async () => {
    const { call, query } = list(template('employee'), ME);
    await expect(call).resolves.toMatchObject({ data: [] });
    expect(query.mock.calls.at(-1)?.[1]).toEqual(['t', ME]);
  });

  it('hrm.salary.read.unit xem được nhân viên thuộc cấp, không xem được người ngoài phạm vi', async () => {
    const unit = expandTenantActions(['hrm.self.read', 'hrm.salary.read.unit']);
    await expect(list(unit, TEAM).call).resolves.toMatchObject({ data: [] });
    await expect(list(unit, OTHER).call).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hrm.salary.read xem mọi nhân viên; không quyền lương thì không xem được người khác', async () => {
    await expect(list(template('hr-head'), OTHER).call).resolves.toMatchObject({ data: [] });
    await expect(list(template('department-head'), TEAM).call).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('GET employees/:id/salary-profiles/current (chọn theo ngày)', () => {
  it('lấy hồ sơ chưa huỷ có khoảng hiệu lực chứa hôm nay, không lọc status ACTIVE', async () => {
    const { ctx, query } = setup(template('hr-head'));
    query.mockImplementation(async (sql: string) =>
      sql.includes('employee_salary_profiles')
        ? {
            rows: [
              {
                id: 'p1',
                tenant_id: 't',
                employee_id: OTHER,
                salary_type: 'GROSS',
                base_salary: '10000000',
                currency: 'VND',
                effective_from: '2026-01-01',
                effective_to: '2026-12-31',
                status: 'SUPERSEDED',
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-01T00:00:00Z',
              },
            ],
            rowCount: 1,
          }
        : { rows: [], rowCount: 0 },
    );
    const result = await new HrmSalaryController(ctx as never, {} as never).getCurrentEmployeeSalaryProfile(req, OTHER);
    const [sql, params] = query.mock.calls.at(-1) as unknown as [string, unknown[]];
    expect(sql).toContain("status <> 'CANCELLED'");
    expect(sql).not.toContain("status = 'ACTIVE'");
    expect(sql).toContain('effective_from <= $3::date');
    expect(params[2]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.data).toMatchObject({ id: 'p1', baseSalary: 10_000_000, status: 'SUPERSEDED' });
  });
});

describe('GET employees/:id/payroll-history', () => {
  const history = (permissions: readonly string[], employeeId: string) => {
    const { ctx, query } = setup(permissions);
    return { call: new HrmSalaryProfileController(ctx as never).payrollHistory(req, employeeId), query };
  };
  const totalsCall = (query: jest.Mock) =>
    query.mock.calls.find(([sql]) => String(sql).includes('payroll_employee_totals')) as unknown as [string, unknown[]];

  it('hrm.payroll.read (C&B, người chốt lương, kế toán) xem mọi nhân viên, mọi trạng thái lần tính', async () => {
    for (const key of ['comp-ben', 'payroll-approver', 'payroll-accountant']) {
      const { call, query } = history(template(key), OTHER);
      await expect(call).resolves.toMatchObject({ data: { scope: 'company', months: [] } });
      expect(totalsCall(query)[1]).toEqual(['t', OTHER, false]);
    }
  });

  it('hrm.payroll.read.unit chỉ xem nhân viên thuộc cấp và chỉ lần tính đã chốt', async () => {
    const unit = expandTenantActions(['hrm.self.read', 'hrm.payroll.read.unit']);
    const team = history(unit, TEAM);
    await expect(team.call).resolves.toMatchObject({ data: { scope: 'unit' } });
    expect(totalsCall(team.query)[1]).toEqual(['t', TEAM, true]);
    const other = history(unit, OTHER);
    await expect(other.call).rejects.toBeInstanceOf(ForbiddenException);
    expect(totalsCall(other.query)).toBeUndefined();
  });

  it('tự xem lương của mình không đi đường này; không có quyền bảng lương thì 403', async () => {
    const self = history(expandTenantActions(['hrm.self.read', 'hrm.payroll.read.unit']), ME);
    const error = await self.call.catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse().message).toContain('Phiếu lương');
    for (const key of ['employee', 'department-head', 'hr-head']) {
      const { call, query } = history(template(key), TEAM);
      await expect(call).rejects.toBeInstanceOf(ForbiddenException);
      expect(totalsCall(query)).toBeUndefined();
    }
  });

  it('khai báo @RequirePermission', () => {
    expect(Reflect.getMetadata(HRM_REQUIRED_PERMISSION, HrmSalaryProfileController.prototype.payrollHistory)).toBe('hrm.read');
  });
});
