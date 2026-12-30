import type { ExecutionContext } from '@nestjs/common';
import type { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { WorkspaceAccessGuard } from './workspace-access.guard';

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(async () => ({
    payload: {
      principal: {
        kind: 'tenant-user',
        userId: 'user',
        sessionId: 'session',
        tenantId: 'tenant',
        permissions: ['workspace.manage', 'workspace.document.delete'],
      },
    },
  })),
}));

describe('workspace module capabilities', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });
  function setup(
    permissions: string[],
    path: string,
    method = 'POST',
    roles: string[] = ['tenant-user'],
  ) {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        allowed: true,
        database: { tenantId: 'tenant' },
        principal: { tenantId: 'tenant', userId: 'user', displayName: 'User', roles, permissions },
      }),
    });
    const guard = new WorkspaceAccessGuard({ register: jest.fn() } as unknown as TenantDatabaseRegistry);
    const request = {
      path: '/api/workspace/v1' + path,
      method,
      headers: { authorization: 'Bearer token', 'x-csrf-token': 'csrf' },
      cookies: { ep_csrf: 'csrf' },
      workspaceActor: undefined as undefined | Record<string, boolean | string>,
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context };
  }

  it('workspace.manage bao hàm ghi công việc và tài liệu nhưng không bao hàm xóa tài liệu', async () => {
    const write = setup(['workspace.read', 'workspace.manage'], '/projects');
    await expect(write.guard.canActivate(write.context)).resolves.toBe(true);
    expect(write.request.workspaceActor).toMatchObject({
      canManage: true,
      canWriteTasks: true,
      canWriteDocuments: true,
      canDeleteDocuments: false,
    });
    const del = setup(['workspace.read', 'workspace.manage'], '/documents/1', 'DELETE');
    await expect(del.guard.canActivate(del.context)).rejects.toMatchObject({ status: 403 });
  });

  it('workspace.project.admin ghi được công việc nhưng không thành quản trị danh mục hay xóa tài liệu', async () => {
    const write = setup(['workspace.project.admin'], '/projects');
    await expect(write.guard.canActivate(write.context)).resolves.toBe(true);
    expect(write.request.workspaceActor).toMatchObject({
      canAdminProjects: true,
      canManage: false,
      isTenantAdmin: false,
      canWriteTasks: true,
      canWriteDocuments: false,
      canDeleteDocuments: false,
    });
    const del = setup(['workspace.project.admin'], '/documents/1', 'DELETE');
    await expect(del.guard.canActivate(del.context)).rejects.toMatchObject({ status: 403 });
    const plain = setup(['workspace.read'], '/projects', 'GET');
    await plain.guard.canActivate(plain.context);
    expect(plain.request.workspaceActor).toMatchObject({ canAdminProjects: false });
  });

  it('workspace.report.all chỉ mở rộng phạm vi đọc báo cáo riêng, không thành quản trị dự án hay ghi', async () => {
    const read = setup(['workspace.report.all'], '/custom-reports/savina-du-an', 'GET');
    await expect(read.guard.canActivate(read.context)).resolves.toBe(true);
    expect(read.request.workspaceActor).toMatchObject({
      canViewAllReports: true,
      canAdminProjects: false,
      canManage: false,
      canWriteTasks: false,
      isTenantAdmin: false,
    });
    const write = setup(['workspace.report.all'], '/projects');
    await expect(write.guard.canActivate(write.context)).rejects.toMatchObject({ status: 403 });
    const plain = setup(['workspace.read', 'workspace.manage'], '/custom-reports/savina-du-an', 'GET');
    await plain.guard.canActivate(plain.context);
    expect(plain.request.workspaceActor).toMatchObject({ canViewAllReports: false });
  });

  it('quyền tài chính, khách hàng, tạo dự án tách riêng: ghi công việc không kéo theo; manage kéo theo (trừ xoá khách hàng)', async () => {
    const plain = setup(['workspace.read', 'workspace.task.write'], '/projects');
    await plain.guard.canActivate(plain.context);
    expect(plain.request.workspaceActor).toMatchObject({
      canWriteTasks: true,
      canReadFinance: false,
      canWriteFinance: false,
      canCreateProjects: false,
      canWriteCustomers: false,
      canDeleteCustomers: false,
    });
    const granted = setup(
      ['workspace.read', 'workspace.task.write', 'workspace.finance.write', 'workspace.project.create', 'workspace.customer.write'],
      '/projects',
    );
    await granted.guard.canActivate(granted.context);
    expect(granted.request.workspaceActor).toMatchObject({
      canReadFinance: true,
      canWriteFinance: true,
      canCreateProjects: true,
      canWriteCustomers: true,
      canDeleteCustomers: false,
    });
    const manage = setup(['workspace.manage'], '/projects');
    await manage.guard.canActivate(manage.context);
    expect(manage.request.workspaceActor).toMatchObject({
      canWriteFinance: true,
      canCreateProjects: true,
      canWriteCustomers: true,
      canDeleteCustomers: false,
    });
  });

  it('đổi cài đặt engine* của liên kết Quy trình: workspace.manage HOẶC procedure.definition.manage đều được (sửa lùi QT-06)', async () => {
    const plain = setup(['workspace.read', 'workspace.task.write'], '/projects');
    await plain.guard.canActivate(plain.context);
    expect(plain.request.workspaceActor).toMatchObject({ canManageProcedureLink: false });
    const manage = setup(['workspace.manage'], '/projects');
    await manage.guard.canActivate(manage.context);
    expect(manage.request.workspaceActor).toMatchObject({ canManageProcedureLink: true });
    const designer = setup(['workspace.read', 'workspace.task.write', 'procedure.definition.manage'], '/projects');
    await designer.guard.canActivate(designer.context);
    expect(designer.request.workspaceActor).toMatchObject({ canManageProcedureLink: true });
  });

  it('xóa tài liệu được phép khi cấp đích danh hoặc là quản trị tenant', async () => {
    const granted = setup(['workspace.read', 'workspace.document.delete'], '/documents/1', 'DELETE');
    await expect(granted.guard.canActivate(granted.context)).resolves.toBe(true);
    const admin = setup(['workspace.read'], '/documents/1', 'DELETE', ['tenant-admin']);
    await expect(admin.guard.canActivate(admin.context)).resolves.toBe(true);
  });

  it('người chỉ đọc không ghi được và không bị nâng quyền bởi JWT cũ', async () => {
    const { guard, context } = setup(['workspace.read'], '/projects');
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });

  it('ai vào được Workspace cũng đọc được danh mục thao tác Trợ lý', async () => {
    const { guard, context } = setup(['workspace.read'], '/assistant/actions', 'GET');
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('tuỳ chọn riêng (PUT /me/settings/:key): người chỉ đọc lưu được của mình, vẫn cần CSRF; đường khác vẫn chặn', async () => {
    const own = setup(['workspace.read'], '/me/settings/project-tabs', 'PUT');
    await expect(own.guard.canActivate(own.context)).resolves.toBe(true);
    expect(own.request.workspaceActor).toMatchObject({ userId: 'user', canWriteTasks: false });
    const read = setup(['workspace.read'], '/me/settings/project-tabs', 'GET');
    await expect(read.guard.canActivate(read.context)).resolves.toBe(true);
    const noCsrf = setup(['workspace.read'], '/me/settings/project-tabs', 'PUT');
    noCsrf.request.headers = { authorization: 'Bearer token' } as typeof noCsrf.request.headers;
    await expect(noCsrf.guard.canActivate(noCsrf.context)).rejects.toMatchObject({ status: 403 });
    // Chỉ đúng PUT một khoá; xoá hay đường lồng sâu hơn vẫn đòi quyền ghi.
    const remove = setup(['workspace.read'], '/me/settings/project-tabs', 'DELETE');
    await expect(remove.guard.canActivate(remove.context)).rejects.toMatchObject({ status: 403 });
    const nested = setup(['workspace.read'], '/me/settings/project-tabs/x', 'PUT');
    await expect(nested.guard.canActivate(nested.context)).rejects.toMatchObject({ status: 403 });
  });

  it('BE-54: tạo dự án từ hợp đồng cần CSRF và quyền ghi công việc', async () => {
    const ok = setup(['workspace.task.write', 'workspace.project.create'], '/project-proposals');
    await expect(ok.guard.canActivate(ok.context)).resolves.toBe(true);
    expect(ok.request.workspaceActor).toMatchObject({ canWriteTasks: true, canCreateProjects: true });
    const noCsrf = setup(['workspace.task.write', 'workspace.project.create'], '/project-proposals');
    noCsrf.request.headers = { authorization: 'Bearer token' } as typeof noCsrf.request.headers;
    await expect(noCsrf.guard.canActivate(noCsrf.context)).rejects.toMatchObject({ status: 403 });
    const readOnly = setup(['workspace.read'], '/projects/from-proposal');
    await expect(readOnly.guard.canActivate(readOnly.context)).rejects.toMatchObject({ status: 403 });
  });
});
