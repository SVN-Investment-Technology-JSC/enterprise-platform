import type { Request } from 'express';
import { expandTenantActions, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { PlatformAccessController } from './platform-access.controller.js';
import type { PlatformIdentityService } from './platform-identity.service.js';
jest.mock('./platform-identity.service.js', () => ({
  PlatformIdentityService: class {},
}));

describe('Tenant authorization API gates', () => {
  const request = {
    headers: { 'x-csrf-token': 'csrf' },
    cookies: { ep_access: 'token', ep_csrf: 'csrf' },
  } as unknown as Request;
  let principal: TenantUserPrincipal;
  let identity: {
    verifyAccessToken: jest.Mock;
    coreUsers: jest.Mock;
    coreUser: jest.Mock;
    createCoreUser: jest.Mock;
    mutateCoreOrganization: jest.Mock;
    tenantModuleCatalog: jest.Mock;
    tenantModules: jest.Mock;
    authorization: {
      assignRoles: jest.Mock;
      savePermission: jest.Mock;
      listRoles: jest.Mock;
      userPermissionGrants: jest.Mock;
      userAuthorizationHistory: jest.Mock;
      setUserPermissionGrants: jest.Mock;
    };
  };
  let controller: PlatformAccessController;
  beforeEach(() => {
    principal = {
      kind: 'tenant-user',
      tenantId: 'tenant-a',
      tenantSlug: 'a',
      userId: 'user',
      sessionId: 'session',
      membershipId: 'user',
      email: 'a@example.test',
      displayName: 'A',
      roles: ['tenant-user'],
      permissions: ['core.users.read'],
      moduleKeys: ['procedure-engine'],
    };
    identity = {
      verifyAccessToken: jest.fn(async () => principal),
      coreUsers: jest.fn(async () => []),
      coreUser: jest.fn(async () => ({ id: 'u1' })),
      createCoreUser: jest.fn(),
      mutateCoreOrganization: jest.fn(),
      tenantModuleCatalog: jest.fn(async () => [
        { key: 'procedure-engine' },
        { key: 'inventory' },
      ]),
      tenantModules: jest.fn(async () => [
        { key: 'procedure-engine' },
        { key: 'inventory' },
      ]),
      authorization: {
        assignRoles: jest.fn(),
        savePermission: jest.fn(),
        listRoles: jest.fn(),
        userPermissionGrants: jest.fn(),
        userAuthorizationHistory: jest.fn(async () => []),
        setUserPermissionGrants: jest.fn(async () => ({ actionKeys: [], grants: [] })),
      },
    };
    controller = new PlatformAccessController(
      identity as unknown as PlatformIdentityService,
    );
  });
  it('scopes reads to the authenticated tenant', async () => {
    await controller.coreUsers(request);
    expect(identity.coreUsers).toHaveBeenCalledWith('tenant-a');
  });
  it('does not confuse read permission with create permission', async () => {
    await expect(
      controller.createCoreUser(request, { fullName: 'B' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(identity.createCoreUser).not.toHaveBeenCalled();
  });
  it('reserves role/permission management for the built-in admin', async () => {
    principal = { ...principal, permissions: ['tenant.manage'] };
    await expect(controller.roles(request)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      controller.setUserRoles(request, 'victim', { roleIds: [] }),
    ).rejects.toMatchObject({ status: 403 });
  });
  it('reserves user permission grants for the built-in admin and enforces CSRF', async () => {
    principal = { ...principal, permissions: ['tenant.manage', 'core.users.update'] };
    await expect(controller.userPermissionGrants(request, 'victim')).rejects.toMatchObject({ status: 403 });
    await expect(
      controller.setUserPermissionGrants(request, 'victim', { actionKeys: ['core.users.read'] }),
    ).rejects.toMatchObject({ status: 403 });
    principal = { ...principal, roles: ['tenant-admin'] };
    await expect(
      controller.setUserPermissionGrants({ ...request, headers: {} } as Request, 'u1', { actionKeys: [] }),
    ).rejects.toMatchObject({ status: 403 });
    expect(identity.authorization.setUserPermissionGrants).not.toHaveBeenCalled();
    await controller.setUserPermissionGrants(request, 'u1', { actionKeys: ['core.users.read'] });
    expect(identity.authorization.setUserPermissionGrants).toHaveBeenCalledWith('tenant-a', 'user', 'u1', ['core.users.read'], undefined);
    await controller.userPermissionGrants(request, 'u1');
    expect(identity.authorization.userPermissionGrants).toHaveBeenCalledWith('tenant-a', 'u1');
  });
  it('đọc chi tiết người dùng theo tenant của người gọi và cần core.users.read', async () => {
    expect(await controller.coreUser(request, 'u1')).toEqual({ user: { id: 'u1' } });
    expect(identity.coreUser).toHaveBeenCalledWith('tenant-a', 'u1');
    principal = { ...principal, permissions: ['core.users.create'] };
    await expect(controller.coreUser(request, 'u1')).rejects.toMatchObject({ status: 403 });
  });
  it('chỉ quản trị tenant được xem lịch sử phân quyền của người dùng', async () => {
    principal = { ...principal, permissions: ['tenant.manage', 'core.users.read'] };
    await expect(controller.userAuthorizationHistory(request, 'u1')).rejects.toMatchObject({ status: 403 });
    expect(identity.authorization.userAuthorizationHistory).not.toHaveBeenCalled();
    principal = { ...principal, roles: ['tenant-admin'] };
    identity.authorization.userAuthorizationHistory.mockResolvedValueOnce([{ id: 'e1' }]);
    expect(await controller.userAuthorizationHistory(request, 'u1')).toEqual({ entries: [{ id: 'e1' }] });
    expect(identity.authorization.userAuthorizationHistory).toHaveBeenCalledWith('tenant-a', 'u1');
  });
  it('enforces CSRF on authorization writes', async () => {
    principal = { ...principal, roles: ['tenant-admin'] };
    await expect(
      controller.createPermission({ ...request, headers: {} } as Request, {
        name: 'Read',
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(identity.authorization.savePermission).not.toHaveBeenCalled();
  });
  it('does not take a target tenant from the submitted body', async () => {
    principal = { ...principal, roles: ['tenant-admin'] };
    await controller.createPermission(request, {
      tenantId: 'tenant-b',
      name: 'Read',
      actionKeys: ['core.users.read'],
    });
    expect(
      identity.authorization.savePermission.mock.calls[0].slice(0, 2),
    ).toEqual(['tenant-a', 'user']);
  });
  it('gates legacy organization update and assignment independently', async () => {
    // Quyền hiệu lực của người thật đã bung bao hàm: `create` gồm `assign` (gán người), nhưng không gồm `update`.
    principal = { ...principal, permissions: expandTenantActions(['core.organization.create']) };
    await expect(
      controller.createOrganizationResource(request, 'core', {
        action: 'update-node',
      }),
    ).rejects.toMatchObject({ status: 403 });
    await controller.createOrganizationResource(request, 'core', {
      action: 'assign-user',
    });
    expect(identity.mutateCoreOrganization).toHaveBeenCalledTimes(1);
  });
  it('disables the legacy platform membership role assignment endpoint', async () => {
    principal = { ...principal, roles: ['tenant-admin'] };
    await expect(controller.assignRole(request)).rejects.toMatchObject({
      status: 403,
    });
  });
  it('filters module launch and catalog by the user roles', async () => {
    expect(await controller.modules(request)).toEqual([
      { key: 'procedure-engine' },
    ]);
    expect(await controller.moduleCatalog(request)).toEqual({
      modules: [{ key: 'procedure-engine' }],
    });
  });

  describe('sửa người dùng theo quyền từng trường', () => {
    const update = (body: Record<string, unknown>) => controller.updateCoreUser(request, 'u1', body);
    beforeEach(() => {
      (identity as unknown as { updateCoreUser: jest.Mock }).updateCoreUser = jest.fn(async () => ({ id: 'u1' }));
    });
    const as = (...keys: string[]) => {
      principal = { ...principal, permissions: expandTenantActions(keys) };
    };

    it('quyền cũ core.users.update vẫn sửa được tên, mật khẩu và trạng thái (đã bao hàm hai quyền con)', async () => {
      as('core.users.update');
      await update({ fullName: 'B' });
      await update({ password: 'mat-khau-moi' });
      await update({ status: 'disabled' });
      await update({ fullName: 'B', password: 'mat-khau-moi', status: 'active' });
      expect((identity as unknown as { updateCoreUser: jest.Mock }).updateCoreUser).toHaveBeenCalledTimes(4);
    });

    it('chỉ có password.reset: đặt lại mật khẩu được, nhưng không sửa tên hay khoá tài khoản', async () => {
      as('core.users.password.reset');
      await update({ password: 'mat-khau-moi' });
      await expect(update({ fullName: 'B' })).rejects.toMatchObject({ status: 403 });
      await expect(update({ status: 'disabled' })).rejects.toMatchObject({ status: 403 });
      await expect(update({ password: 'x-y-z-123', status: 'disabled' })).rejects.toMatchObject({ status: 403 });
    });

    it('chỉ có status.manage: khoá/mở khoá được, nhưng không đổi mật khẩu', async () => {
      as('core.users.status.manage');
      await update({ status: 'disabled' });
      await expect(update({ password: 'mat-khau-moi' })).rejects.toMatchObject({ status: 403 });
      await expect(update({ email: 'x@y.test' })).rejects.toMatchObject({ status: 403 });
    });

    it('không có quyền sửa người dùng (chỉ xem hoặc chỉ tạo/xoá) thì 403 và không gọi service', async () => {
      for (const keys of [['core.users.read'], ['core.users.create'], ['core.users.delete']]) {
        as(...keys);
        await expect(update({ password: 'mat-khau-moi' })).rejects.toMatchObject({ status: 403 });
        await expect(update({ fullName: 'B' })).rejects.toMatchObject({ status: 403 });
      }
      expect((identity as unknown as { updateCoreUser: jest.Mock }).updateCoreUser).not.toHaveBeenCalled();
    });

    it('quản trị tenant luôn được', async () => {
      principal = { ...principal, roles: ['tenant-admin'], permissions: [] };
      await update({ password: 'mat-khau-moi', status: 'disabled', fullName: 'B' });
      expect((identity as unknown as { updateCoreUser: jest.Mock }).updateCoreUser).toHaveBeenCalledTimes(1);
    });
  });

  describe('gán người vào chức danh', () => {
    const assign = () => controller.createOrganizationResource(request, 'core', { action: 'assign-user' });
    const endAssignment = () => controller.createOrganizationResource(request, 'core', { action: 'delete-assignment' });
    const as = (...keys: string[]) => {
      principal = { ...principal, permissions: expandTenantActions(keys) };
    };

    it('create và update cũ vẫn gán được (đã bao hàm core.organization.assign); chỉ delete hoặc chỉ read thì không gán', async () => {
      as('core.organization.create');
      await assign();
      as('core.organization.update');
      await assign();
      as('core.organization.assign');
      await assign();
      as('core.organization.delete');
      await expect(assign()).rejects.toMatchObject({ status: 403 });
      as('core.organization.read');
      await expect(assign()).rejects.toMatchObject({ status: 403 });
      expect(identity.mutateCoreOrganization).toHaveBeenCalledTimes(3);
    });

    it('kết thúc phân công nhận quyền xoá như trước hoặc quyền gán người', async () => {
      as('core.organization.delete');
      await endAssignment();
      as('core.organization.assign');
      await endAssignment();
      as('core.organization.create');
      await endAssignment();
      as('core.organization.read');
      await expect(endAssignment()).rejects.toMatchObject({ status: 403 });
    });

    it('truyền id người thao tác cho nhật ký', async () => {
      as('core.organization.assign');
      await assign();
      expect(identity.mutateCoreOrganization).toHaveBeenCalledWith('tenant-a', { action: 'assign-user' }, 'user');
    });
  });
});
