import type { ExecutionContext } from '@nestjs/common';
import type { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import type { ProcedureActor } from '@enterprise-platform/module-procedure-engine';
import type { TenantOrganizationContextClient } from './tenant-organization-context.client';
import { ProcedureAccessGuard } from './procedure-access.guard';

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(async () => ({ payload: { principal: {
    kind: 'tenant-user', userId: 'user', sessionId: 'session', tenantId: 'tenant', roles: ['tenant-admin'],
  } } })),
}));

describe('Procedure capability mapping', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });
  it.each([
    [[], false, false, false, false],
    [['procedure.definition.manage'], true, false, false, false],
    [['procedure.definition.publish'], false, true, false, false],
    [['procedure.instance.create'], false, false, true, false],
    [['procedure.instance.override'], false, false, false, true],
    [['procedure.definition.delete'], false, false, false, false],
  ])('maps only fresh action grants: %j', async (permissions, canDesign, canPublish, canCreateInstances, isOverride) => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
      allowed: true, database: { tenantId: 'tenant' },
      principal: { tenantId: 'tenant', userId: 'user', membershipId: 'user', permissions, roles: [] },
    }) });
    const guard = new ProcedureAccessGuard(
      { register: jest.fn() } as unknown as TenantDatabaseRegistry,
      { load: jest.fn(async () => ({ membershipSubjects: {}, units: [], members: [] })) } as unknown as TenantOrganizationContextClient,
    );
    const request = { method: 'GET', path: '/api/procedure/v1/workspace', headers: { authorization: 'Bearer token' }, procedureActor: undefined as ProcedureActor | undefined };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.procedureActor).toMatchObject({
      canDesign, canPublish, canCreateInstances, isOverride,
      canDeleteDefinitions: permissions.includes('procedure.definition.delete'),
    });
  });
});

describe('Quyền xem số tiền và tạo hồ sơ hộ', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });
  async function actorFor(permissions: string[], roles: string[] = []) {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
      allowed: true, database: { tenantId: 'tenant' },
      principal: { tenantId: 'tenant', userId: 'user', membershipId: 'user', permissions, roles },
    }) });
    const guard = new ProcedureAccessGuard(
      { register: jest.fn() } as unknown as TenantDatabaseRegistry,
      { load: jest.fn(async () => ({ membershipSubjects: {}, units: [], members: [] })) } as unknown as TenantOrganizationContextClient,
    );
    const request = { method: 'GET', path: '/api/procedure/v1/workspace', headers: { authorization: 'Bearer token' }, procedureActor: undefined as ProcedureActor | undefined };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    await guard.canActivate(context);
    return request.procedureActor;
  }

  it('read_sensitive và create_on_behalf là quyền riêng; override không kéo theo; quản trị tenant luôn có', async () => {
    expect(await actorFor(['procedure.instance.create'])).toMatchObject({ canReadSensitive: false, canCreateOnBehalf: false });
    expect(await actorFor(['procedure.instance.override'])).toMatchObject({ canReadSensitive: false, canCreateOnBehalf: false });
    expect(await actorFor(['procedure.instance.read_sensitive', 'procedure.instance.create_on_behalf'])).toMatchObject({
      canReadSensitive: true,
      canCreateOnBehalf: true,
    });
    expect(await actorFor([], ['tenant-admin'])).toMatchObject({ canReadSensitive: true, canCreateOnBehalf: true });
  });

  it('xem giá vốn, lợi nhuận trên hồ sơ Bán hàng là quyền riêng crm.quote.cost.read: lập báo giá, read_sensitive, override không kéo theo', async () => {
    expect(await actorFor(['crm.quote.write'])).toMatchObject({ canReadCost: false });
    expect(await actorFor(['procedure.instance.read_sensitive', 'procedure.instance.override'])).toMatchObject({ canReadCost: false });
    expect(await actorFor(['crm.quote.cost.read'])).toMatchObject({ canReadCost: true });
    expect(await actorFor(['crm.quote.approve'])).toMatchObject({ canReadCost: true });
    expect(await actorFor(['crm.manage'])).toMatchObject({ canReadCost: true });
    expect(await actorFor([], ['tenant-admin'])).toMatchObject({ canReadCost: true });
  });
});

describe('Route nội bộ của Quy trình', () => {
  const originalToken = process.env['INTERNAL_SERVICE_TOKEN'];
  afterEach(() => {
    if (originalToken === undefined) delete process.env['INTERNAL_SERVICE_TOKEN'];
    else process.env['INTERNAL_SERVICE_TOKEN'] = originalToken;
  });

  it('TC-TSK-03: PUT thông tin nguồn bằng phiên người dùng (không có service token) bị từ chối 401', async () => {
    process.env['INTERNAL_SERVICE_TOKEN'] = 'service-token';
    const register = jest.fn();
    const guard = new ProcedureAccessGuard(
      { register } as unknown as TenantDatabaseRegistry,
      { load: jest.fn() } as unknown as TenantOrganizationContextClient,
    );
    const request = {
      method: 'PUT',
      path: '/api/procedure/v1/internal/instances/i-1/source-summary',
      headers: { authorization: 'Bearer token', 'x-csrf-token': 'csrf', 'x-tenant-id': 'tenant' },
      cookies: { ep_csrf: 'csrf' },
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
    expect(register).not.toHaveBeenCalled();
  });
});

describe('Phạm vi xem hồ sơ theo nhánh', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });
  async function actorFor(permissions: string[], scope: unknown) {
    const calls: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).includes('/data-scopes/'))
        return { ok: true, json: async () => ({ scope }) };
      return { ok: true, json: async () => ({
        allowed: true, database: { tenantId: 'tenant' },
        principal: { tenantId: 'tenant', userId: 'user', membershipId: 'user', permissions, roles: [] },
      }) };
    }) as unknown as typeof fetch;
    const guard = new ProcedureAccessGuard(
      { register: jest.fn() } as unknown as TenantDatabaseRegistry,
      { load: jest.fn(async () => ({ membershipSubjects: {}, units: [], members: [] })) } as unknown as TenantOrganizationContextClient,
    );
    const request = { method: 'GET', path: '/api/procedure/v1/workspace', headers: { authorization: 'Bearer token' }, procedureActor: undefined as ProcedureActor | undefined };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    await guard.canActivate(context);
    return { actor: request.procedureActor, scopeCalls: calls.filter((c) => c.includes('/data-scopes/')) };
  }

  it('có phạm vi: actor mang nhánh (người, đơn vị) để lọc hồ sơ được xem', async () => {
    const { actor, scopeCalls } = await actorFor(['procedure.instance.create'], { unitIds: ['south'], userIds: ['an'], employeeIds: [] });
    expect(scopeCalls).toEqual([expect.stringContaining('/tenant/users/user?area=procedure.instance')]);
    expect([...(actor?.branchScope?.userIds ?? [])]).toEqual(['an']);
    expect([...(actor?.branchScope?.unitIds ?? [])]).toEqual(['south']);
  });

  it('không có phạm vi: không gắn nhánh; người xem toàn bộ hồ sơ thì không cần hỏi', async () => {
    expect((await actorFor(['procedure.instance.create'], null)).actor?.branchScope).toBeUndefined();
    const all = await actorFor(['procedure.instance.read_all'], { unitIds: ['south'], userIds: ['an'] });
    expect(all.scopeCalls).toEqual([]);
    expect(all.actor?.branchScope).toBeUndefined();
  });
});
