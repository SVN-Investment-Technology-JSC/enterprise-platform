import 'reflect-metadata';
import { expandTenantActions, HRM_ROLE_TEMPLATES } from '@enterprise-platform/contracts-identity';
import { ForbiddenException } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import type { Request } from 'express';
import { HRM_REQUIRED_PERMISSION } from '../infrastructure/hrm-access.guard';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import * as policies from '../infrastructure/hrm-pay-policies.js';
import { HrmPayPolicyController } from './hrm-pay-policy.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../infrastructure/hrm-attendance-monitor.js', () => ({ loadTeamEmployeeIds: jest.fn() }));
jest.mock('../infrastructure/hrm-transaction.js', () => ({
  hrmTransaction: (_pool: unknown, work: (db: unknown) => unknown) => work({}),
}));
jest.mock('../infrastructure/hrm-pay-policies.js', () => {
  const actual = jest.requireActual('../infrastructure/hrm-pay-policies.js');
  const mocked: Record<string, unknown> = {};
  for (const key of Object.keys(actual))
    mocked[key] = typeof actual[key] === 'function' ? jest.fn(async () => ({ fn: key })) : actual[key];
  return mocked;
});

const SELF = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const req = { headers: {} } as Request;

/** Thay cho quyết định của Core: route cần đúng quyền (hrm.manage / tenant.manage gồm mọi quyền). */
function controllerFor(actions: readonly string[]) {
  const permissions = expandTenantActions([...actions]);
  const has = (_c: unknown, p: string) =>
    permissions.includes(p) || permissions.includes('hrm.manage') || permissions.includes('tenant.manage');
  const context = { pool: {}, tenantId: 't', principal: { userId: 'u1', permissions } };
  return new HrmPayPolicyController({
    getContext: jest.fn(async (_req: Request, required: string) => {
      if (!has(null, required)) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      return context;
    }),
    has,
    resolveEmployee: jest.fn(async () => ({ employeeId: SELF })),
  } as never);
}

const template = (key: string) => [...(HRM_ROLE_TEMPLATES.find((role) => role.key === key)?.actions ?? [])];

const reads: Record<string, (c: HrmPayPolicyController) => Promise<unknown>> = {
  'GET pay-items': (c) => c.items(req),
  'GET pay-policies': (c) => c.policies(req),
  'GET pay-policies/:id': (c) => c.policy(req, 'p1'),
  'GET pay-policy-assignments': (c) => c.assignments(req),
  'GET payroll-employee-groups': (c) => c.groups(req),
  'GET pay-policy-scope-options': (c) => c.scopeOptions(req),
};
const writes: Record<string, (c: HrmPayPolicyController) => Promise<unknown>> = {
  'POST pay-items': (c) => c.createItem(req, {} as never),
  'PATCH pay-items/:id': (c) => c.updateItem(req, 'i1', {}),
  'POST pay-policies': (c) => c.createPolicy(req, {} as never),
  'POST pay-policies/templates': (c) => c.createFromTemplate(req, {} as never),
  'PATCH pay-policies/:id': (c) => c.updatePolicy(req, 'p1', {}),
  'POST pay-policies/:id/versions': (c) => c.addVersion(req, 'p1', {} as never),
  'PATCH pay-policies/:id/versions/:versionId': (c) => c.updateVersion(req, 'p1', 'v1', {} as never),
  'POST pay-policy-assignments': (c) => c.assign(req, {} as never),
  'PATCH pay-policy-assignments/:id': (c) => c.updateAssignment(req, 'a1', {}),
  'POST pay-policy-assignments/:id/cancel': (c) => c.cancelAssignment(req, 'a1', {}),
  'POST payroll-employee-groups': (c) => c.createGroup(req, {} as never),
  'PATCH payroll-employee-groups/:id': (c) => c.updateGroup(req, 'g1', {}),
  'POST payroll-employee-groups/:id/members': (c) => c.addMember(req, 'g1', {} as never),
  'PATCH payroll-employee-groups/:id/members': (c) => c.updateMember(req, 'g1', {} as never),
  'DELETE payroll-employee-groups/:id/members': (c) => c.removeMember(req, 'g1', SELF, '2026-12-01'),
};

describe('HrmPayPolicyController: phân quyền', () => {
  beforeEach(() => {
    jest.mocked(loadTeamEmployeeIds).mockResolvedValue([TEAM]);
  });

  it('mọi route có @RequirePermission: đọc = policy.read, ghi = policy.manage, xem thử = hrm.read (kiểm chi tiết trong handler)', () => {
    const proto = HrmPayPolicyController.prototype as unknown as Record<string, unknown>;
    const declared: Record<string, string> = {};
    for (const key of Object.getOwnPropertyNames(proto)) {
      const handler = proto[key];
      if (typeof handler !== 'function' || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
      declared[key] = Reflect.getMetadata(HRM_REQUIRED_PERMISSION, handler);
    }
    expect(Object.keys(declared)).toHaveLength(Object.keys(reads).length + Object.keys(writes).length + 1);
    for (const [key, permission] of Object.entries(declared)) {
      if (key === 'preview') expect(permission).toBe('hrm.read');
      else if (['items', 'policies', 'policy', 'assignments', 'groups', 'scopeOptions'].includes(key))
        expect(permission).toBe('hrm.payroll.policy.read');
      else expect(permission).toBe('hrm.payroll.policy.manage');
    }
  });

  it('policy.read: đọc được, không ghi được', async () => {
    const c = controllerFor(['hrm.payroll.policy.read']);
    for (const call of Object.values(reads)) await expect(call(c)).resolves.toMatchObject({ data: expect.anything() });
    for (const call of Object.values(writes)) await expect(call(c)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('policy.manage: đọc và ghi được (ghi chạy trong transaction)', async () => {
    const c = controllerFor(['hrm.payroll.policy.manage']);
    for (const call of Object.values(reads)) await expect(call(c)).resolves.toMatchObject({ data: expect.anything() });
    for (const call of Object.values(writes)) await expect(call(c)).resolves.toMatchObject({ data: expect.anything() });
    expect(policies.createPayPolicyAssignment).toHaveBeenCalledWith({}, 't', 'u1', {});
  });

  it('quyền chính sách KHÔNG mở bảng lương toàn công ty (hrm.payroll.read)', () => {
    for (const action of ['hrm.payroll.policy.read', 'hrm.payroll.policy.manage'])
      expect(expandTenantActions([action])).not.toContain('hrm.payroll.read');
  });

  it('không có quyền chính sách (nhân viên, trưởng phòng, HR hồ sơ): không đọc, không ghi', async () => {
    for (const role of ['employee', 'department-head', 'hr-profile']) {
      const c = controllerFor(template(role));
      for (const call of [...Object.values(reads), ...Object.values(writes)])
        await expect(call(c)).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('vai trò C&B có đủ quyền đọc/ghi chính sách', async () => {
    const c = controllerFor(template('comp-ben'));
    await expect(writes['POST pay-policy-assignments'](c)).resolves.toBeDefined();
  });

  describe('xem thử chính sách (dùng cả trong hồ sơ lương của nhân viên)', () => {
    const preview = (actions: string[], employeeId: string) =>
      controllerFor(actions).preview(req, employeeId, '2026-12');

    it('policy.read xem mọi nhân viên', async () => {
      await expect(preview(['hrm.payroll.policy.read'], OTHER)).resolves.toMatchObject({ data: { fn: 'previewPayPolicy' } });
      expect(policies.previewPayPolicy).toHaveBeenLastCalledWith({}, 't', OTHER, '2026-12');
    });

    it('hrm.salary.read xem mọi nhân viên (không cần quyền chính sách)', async () => {
      await expect(preview(['hrm.salary.read'], OTHER)).resolves.toBeDefined();
    });

    it('hrm.salary.read.unit chỉ xem chính mình và nhân viên thuộc cấp', async () => {
      await expect(preview(['hrm.salary.read.unit'], TEAM)).resolves.toBeDefined();
      await expect(preview(['hrm.salary.read.unit'], SELF)).resolves.toBeDefined();
      await expect(preview(['hrm.salary.read.unit'], OTHER)).rejects.toMatchObject({
        response: { message: 'Nhân viên này không thuộc phạm vi của bạn' },
      });
    });

    it('chỉ có quyền HRM cơ bản (nhân viên thường): 403', async () => {
      await expect(preview(template('employee'), SELF)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(preview(['hrm.payroll.read'], OTHER)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('mã nhân viên sai định dạng: 400', async () => {
      await expect(preview(['hrm.payroll.policy.read'], 'abc')).rejects.toMatchObject({ status: 400 });
    });
  });
});
