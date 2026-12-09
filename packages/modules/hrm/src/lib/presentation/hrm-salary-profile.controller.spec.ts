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
  });

  it('các route hồ sơ lương cũ đã khai báo quyền', () => {
    const declared = (name: keyof HrmSalaryController) =>
      Reflect.getMetadata(HRM_REQUIRED_PERMISSION, HrmSalaryController.prototype[name]);
    expect(declared('listEmployeeSalaryProfiles')).toBe('hrm.read');
    expect(declared('getCurrentEmployeeSalaryProfile')).toBe('hrm.read');
    expect(declared('createEmployeeSalaryProfile')).toBe('hrm.salary.manage');
  });
});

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
    return { result, scopeParam: query.mock.calls[0][1][1] };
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
