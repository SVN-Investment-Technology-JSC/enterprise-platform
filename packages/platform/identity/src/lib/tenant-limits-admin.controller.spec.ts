import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { TenantLimitsAdminController } from './tenant-limits-admin.controller';

jest.mock('./platform-identity.service', () => ({ PlatformIdentityService: class {} }));

const TENANT = '0f1e2d3c-4b5a-4987-8654-3210fedcba98';
const PLATFORM = { kind: 'platform-admin', userId: 'admin-1' };
const TENANT_ADMIN = { kind: 'tenant-user', userId: 'u1', tenantId: TENANT, roles: ['tenant-admin'] };
const TENANT_USER = { kind: 'tenant-user', userId: 'u2', tenantId: TENANT, roles: [] };

function setup(principal: unknown) {
  const identity = { verifyAccessToken: jest.fn(async () => principal) };
  const admin = {
    catalog: jest.fn(() => ({ resources: [], features: [] })),
    adminView: jest.fn(async () => ({ view: true })),
    setLimitOverride: jest.fn(async () => ({ view: true })),
    ownView: jest.fn(async () => ({ own: true })),
    clearOverrides: jest.fn(async () => ({ removedLimits: [], removedFeatures: [] })),
    setSubscription: jest.fn(async () => ({ view: true })),
  };
  const plans = { listPlans: jest.fn(async () => []), deletePlan: jest.fn(async () => ({ deleted: true })), assignPlan: jest.fn(async () => ({ assigned: [], failed: [], enabledModules: [] })) };
  const config = { defaults: jest.fn(async () => ({})), setDefaults: jest.fn(async () => ({})), effectiveContact: jest.fn(async () => ({ phone: '1' })), systemContact: jest.fn(async () => ({})), setSystemContact: jest.fn(async () => ({})) };
  const overview = { overview: jest.fn(async () => ({ periodKey: '2026-12', tenants: [] })) };
  const modules = { listModules: jest.fn(async () => []) };
  const controller = new TenantLimitsAdminController(identity as never, admin as never, plans as never, config as never, overview as never, modules as never);
  return { controller, admin, plans, config, overview, identity };
}

const request = (extra: { csrf?: boolean; token?: boolean } = {}) =>
  ({
    headers: { ...(extra.token === false ? {} : { authorization: 'Bearer t' }), ...(extra.csrf ? { 'x-csrf-token': 'c' } : {}) },
    cookies: extra.csrf ? { ep_csrf: 'c' } : {},
  }) as unknown as Request;

describe('TenantLimitsAdminController: phân quyền', () => {
  it('không có phiên thì 401', async () => {
    const { controller } = setup(PLATFORM);
    await expect(controller.view(request({ token: false }), TENANT)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('phiên không hợp lệ thì 401', async () => {
    const { controller, identity } = setup(PLATFORM);
    identity.verifyAccessToken.mockRejectedValue(new Error('bad'));
    await expect(controller.catalog(request())).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([TENANT_ADMIN, TENANT_USER])('người dùng tenant không gọi được API super admin (403)', async (principal) => {
    const { controller, admin, plans, config, overview } = setup(principal);
    await expect(controller.catalog(request())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.view(request(), TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.setOverride(request({ csrf: true }), TENANT, 'active_users', { mode: 'unlimited' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.plans(request())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.defaults(request())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.usageOverview(request())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.clearOverrides(request({ csrf: true }), TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    expect(admin.adminView).not.toHaveBeenCalled();
    expect(admin.setLimitOverride).not.toHaveBeenCalled();
    expect(plans.listPlans).not.toHaveBeenCalled();
    expect(config.defaults).not.toHaveBeenCalled();
    expect(overview.overview).not.toHaveBeenCalled();
  });

  it('super admin không dùng được API xem của tenant (403)', async () => {
    const { controller } = setup(PLATFORM);
    await expect(controller.own(request())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.ownSupportContact(request())).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ghi cần CSRF; có CSRF thì chạy và ghi người thực hiện', async () => {
    const { controller, admin } = setup(PLATFORM);
    await expect(controller.setOverride(request(), TENANT, 'active_users', { mode: 'unlimited' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.setOverride(request({ csrf: true }), TENANT, 'active_users', { mode: 'unlimited' })).resolves.toEqual({ view: true });
    expect(admin.setLimitOverride).toHaveBeenCalledWith(TENANT, 'active_users', expect.objectContaining({ mode: 'unlimited' }), 'admin-1');
  });

  it('đầu vào sai bị chặn trước khi chạm DB', async () => {
    const { controller, admin } = setup(PLATFORM);
    await expect(controller.setOverride(request({ csrf: true }), TENANT, 'khong-co', { mode: 'unlimited' })).rejects.toThrow(/danh mục/);
    await expect(controller.setOverride(request({ csrf: true }), TENANT, 'active_users', { mode: 'limited', limitValue: -3 })).rejects.toThrow(/số nguyên/);
    expect(admin.setLimitOverride).not.toHaveBeenCalled();
  });

  it('PUT subscription chuyển enableModules; gán hàng loạt chuyển cờ và người thực hiện', async () => {
    const { controller, admin, plans } = setup(PLATFORM);
    await controller.setSubscription(request({ csrf: true }), TENANT, { planKey: 'startup', enableModules: true });
    expect(admin.setSubscription).toHaveBeenCalledWith(TENANT, expect.objectContaining({ planKey: 'startup', enableModules: true }), 'admin-1');
    await controller.assignPlan(request({ csrf: true }), 'plan-1', { tenantIds: [TENANT], enableModules: true });
    expect(plans.assignPlan).toHaveBeenCalledWith('plan-1', [TENANT], null, true, 'admin-1');
  });

  it('xoá gói cần CSRF', async () => {
    const { controller, plans } = setup(PLATFORM);
    await expect(controller.deletePlan(request(), 'p')).rejects.toBeInstanceOf(ForbiddenException);
    await controller.deletePlan(request({ csrf: true }), 'p');
    expect(plans.deletePlan).toHaveBeenCalledWith('p', 'admin-1');
  });
});

describe('TenantLimitsAdminController: tenant xem của mình', () => {
  it('quản trị tenant nhận cả phần hạn mức', async () => {
    const { controller, admin } = setup(TENANT_ADMIN);
    await controller.own(request());
    expect(admin.ownView).toHaveBeenCalledWith(TENANT, true);
  });

  it('người dùng thường chỉ nhận phần tính năng (không có hạn mức)', async () => {
    const { controller, admin } = setup(TENANT_USER);
    await controller.own(request());
    expect(admin.ownView).toHaveBeenCalledWith(TENANT, false);
  });

  it('mọi người dùng tenant đọc được liên hệ quản trị (đã gộp theo tenant của mình)', async () => {
    const { controller, config } = setup(TENANT_USER);
    await expect(controller.ownSupportContact(request())).resolves.toEqual({ phone: '1' });
    expect(config.effectiveContact).toHaveBeenCalledWith(TENANT);
  });
});
