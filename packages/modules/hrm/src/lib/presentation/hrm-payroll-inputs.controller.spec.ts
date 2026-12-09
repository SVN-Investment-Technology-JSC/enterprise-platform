import 'reflect-metadata';
import { expandTenantActions, HRM_ROLE_TEMPLATES } from '@enterprise-platform/contracts-identity';
import { ForbiddenException } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import type { Request } from 'express';
import { HRM_REQUIRED_PERMISSION } from '../infrastructure/hrm-access.guard';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { getEmployeeVariableInputYear } from '../infrastructure/hrm-employee-variable-input-year.js';
import * as inputs from '../infrastructure/hrm-payroll-variable-inputs.js';
import { HrmPayrollInputController } from './hrm-payroll-inputs.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../infrastructure/hrm-attendance-monitor.js', () => ({ loadTeamEmployeeIds: jest.fn() }));
jest.mock('../infrastructure/hrm-transaction.js', () => ({
  hrmTransaction: (_pool: unknown, work: (db: unknown) => unknown) => work({}),
}));
jest.mock('../infrastructure/hrm-employee-variable-input-year.js', () => ({
  getEmployeeVariableInputYear: jest.fn(async () => ({ fn: 'year' })),
}));
jest.mock('../infrastructure/hrm-payroll-precheck.js', () => ({ payrollPrecheck: jest.fn(async () => ({ fn: 'precheck' })) }));
jest.mock('../infrastructure/hrm-payroll-variable-inputs.js', () => ({
  getVariableInputSheet: jest.fn(async () => ({ fn: 'sheet' })),
  saveVariableInputs: jest.fn(async () => ({ fn: 'save' })),
  listEmployeeVariableInputs: jest.fn(async () => ({ fn: 'employee' })),
}));

const SELF = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const PERIOD = '44444444-4444-4444-8444-444444444444';
const req = { headers: {} } as Request;

function controllerFor(actions: readonly string[]) {
  const permissions = expandTenantActions([...actions]);
  const has = (_c: unknown, p: string) =>
    permissions.includes(p) || permissions.includes('hrm.manage') || permissions.includes('tenant.manage');
  const context = { pool: {}, tenantId: 't', principal: { userId: 'u1', permissions } };
  return new HrmPayrollInputController({
    getContext: jest.fn(async (_req: Request, required: string) => {
      if (!has(null, required)) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      return context;
    }),
    has,
    resolveEmployee: jest.fn(async () => ({ employeeId: SELF })),
  } as never);
}
const template = (key: string) => [...(HRM_ROLE_TEMPLATES.find((role) => role.key === key)?.actions ?? [])];

const calls = {
  precheck: (c: HrmPayrollInputController) => c.precheck(req, PERIOD),
  sheet: (c: HrmPayrollInputController) => c.sheet(req, '2026-12'),
  save: (c: HrmPayrollInputController) => c.save(req, { month: '2026-12', rows: [] }),
  employee: (c: HrmPayrollInputController, id = OTHER) => c.employeeInputs(req, id, '2026'),
  year: (c: HrmPayrollInputController, id = OTHER) => c.employeeInputYear(req, id, '2026'),
};

describe('HrmPayrollInputController: phân quyền', () => {
  beforeEach(() => jest.mocked(loadTeamEmployeeIds).mockResolvedValue([TEAM]));

  it('mọi route có @RequirePermission đúng quyền tối thiểu', () => {
    const proto = HrmPayrollInputController.prototype as unknown as Record<string, unknown>;
    const declared: Record<string, string> = {};
    for (const key of Object.getOwnPropertyNames(proto)) {
      const handler = proto[key];
      if (typeof handler !== 'function' || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
      declared[key] = Reflect.getMetadata(HRM_REQUIRED_PERMISSION, handler);
    }
    expect(declared).toEqual({
      precheck: 'hrm.payroll.read',
      sheet: 'hrm.payroll.read',
      save: 'hrm.payroll.input',
      employeeInputs: 'hrm.payroll.read.unit',
      employeeInputYear: 'hrm.payroll.read.unit',
    });
  });

  it('hrm.payroll.input: xem kiểm tra, xem và ghi bảng nhập, xem số nhập mọi nhân viên', async () => {
    const c = controllerFor(['hrm.payroll.input']);
    await expect(calls.precheck(c)).resolves.toMatchObject({ data: { fn: 'precheck' } });
    await expect(calls.sheet(c)).resolves.toMatchObject({ data: { fn: 'sheet' } });
    await expect(calls.save(c)).resolves.toMatchObject({ data: { fn: 'save' } });
    expect(inputs.saveVariableInputs).toHaveBeenLastCalledWith({}, 't', 'u1', { month: '2026-12', rows: [] });
    await expect(calls.employee(c)).resolves.toMatchObject({ data: { fn: 'employee' } });
    await expect(calls.year(c)).resolves.toMatchObject({ data: { fn: 'year' } });
    expect(getEmployeeVariableInputYear).toHaveBeenLastCalledWith({}, 't', OTHER, '2026');
  });

  it('hrm.payroll.read: xem được, không ghi được', async () => {
    const c = controllerFor(['hrm.payroll.read']);
    await expect(calls.precheck(c)).resolves.toBeDefined();
    await expect(calls.sheet(c)).resolves.toBeDefined();
    await expect(calls.employee(c)).resolves.toBeDefined();
    await expect(calls.save(c)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hrm.payroll.read.unit: chỉ xem số nhập của chính mình và nhân viên thuộc cấp; không xem bảng nhập toàn công ty', async () => {
    const c = controllerFor(['hrm.payroll.read.unit']);
    await expect(calls.employee(c, TEAM)).resolves.toBeDefined();
    await expect(calls.employee(c, SELF)).resolves.toBeDefined();
    await expect(calls.employee(c, OTHER)).rejects.toMatchObject({
      response: { code: 'PERMISSION_DENIED', message: 'Nhân viên này không thuộc phạm vi của bạn' },
    });
    await expect(calls.year(c, TEAM)).resolves.toBeDefined();
    await expect(calls.year(c, OTHER)).rejects.toBeInstanceOf(ForbiddenException);
    for (const call of [calls.precheck, calls.sheet, calls.save]) await expect(call(c)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('không có quyền lương (nhân viên thường, HR hồ sơ): 403 mọi route', async () => {
    for (const role of ['employee', 'hr-profile']) {
      const c = controllerFor(template(role));
      for (const call of [
        calls.precheck,
        calls.sheet,
        calls.save,
        (x: HrmPayrollInputController) => calls.employee(x, SELF),
        (x: HrmPayrollInputController) => calls.year(x, SELF),
      ])
        await expect(call(c)).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('quyền chính sách lương không mở số nhập (policy.read không kéo theo hrm.payroll.read)', async () => {
    const c = controllerFor(['hrm.payroll.policy.manage']);
    await expect(calls.sheet(c)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(calls.save(c)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('mã sai định dạng: 400', async () => {
    const c = controllerFor(['hrm.payroll.read']);
    await expect(c.precheck(req, 'abc')).rejects.toMatchObject({ status: 400 });
    await expect(c.employeeInputs(req, 'abc', '2026')).rejects.toMatchObject({ status: 400 });
    await expect(c.employeeInputYear(req, 'abc', '2026')).rejects.toMatchObject({ status: 400 });
  });
});
