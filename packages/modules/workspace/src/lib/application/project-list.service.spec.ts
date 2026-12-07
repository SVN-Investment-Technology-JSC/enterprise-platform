import type { Project, ProjectPermission, ProjectRole } from '@enterprise-platform/contracts-workspace';
import { ProjectRoleService } from './project-role.service.js';
import { MAX_PAGE_SIZE, ownerCapabilities, ProjectService } from './project.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const actor = (overrides: Partial<WorkspaceActor> = {}): WorkspaceActor => ({
  tenantId: 't1',
  userId: 'u1',
  displayName: 'u1',
  isTenantAdmin: false,
  canManage: false,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: false,
  ...overrides,
});

/** Store giả cho danh sách dự án: `count` dự án, người gọi giữ vai theo `roles`. */
function makeStore(count: number, roles: ReadonlyMap<string, ProjectRole>) {
  const projects = Array.from({ length: count }, (_, index) => ({ id: `p${index + 1}`, name: `Dự án ${index + 1}` }) as Project);
  const calls = { list: [] as { page: number; pageSize: number; userId?: string }[], rolesIn: 0, roleOf: 0, rollup: 0, roleDefinitions: 0 };
  const store = {
    project: {
      list: async (_tenant: string, options: { page: number; pageSize: number; userId?: string }) => {
        calls.list.push({ page: options.page, pageSize: options.pageSize, userId: options.userId });
        const start = (options.page - 1) * options.pageSize;
        return { items: projects.slice(start, start + options.pageSize), total: projects.length };
      },
      rollup: async (_tenant: string, ids: readonly string[]) => {
        calls.rollup += 1;
        return ids.map((projectId) => ({ projectId, totalItems: 3, closedItems: 1, overdueItems: 0 }));
      },
    },
    member: {
      rolesIn: async (_tenant: string, _user: string, ids: readonly string[]) => {
        calls.rolesIn += 1;
        return new Map(ids.flatMap((id) => (roles.has(id) ? [[id, roles.get(id) as ProjectRole]] : [])));
      },
      roleOf: async () => {
        calls.roleOf += 1;
        return undefined;
      },
    },
    roleDefinition: {
      list: async () => {
        calls.roleDefinitions += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return [
          { key: 'manager', permissions: ['project.view_all', 'project.update_all'] as ProjectPermission[] },
          { key: 'viewer', permissions: ['project.view_all'] as ProjectPermission[] },
        ];
      },
    },
  } as unknown as WorkspaceStore;
  return { store, calls };
}

describe('ProjectService.list — danh sách dự án theo lô', () => {
  it('trang lớn tới MAX_PAGE_SIZE (500); xin quá thì kẹp lại, xin bậy thì về mặc định', async () => {
    expect(MAX_PAGE_SIZE).toBe(500);
    const { store, calls } = makeStore(3, new Map());
    const service = new ProjectService(store);
    expect((await service.list(actor(), { pageSize: 500 })).pageSize).toBe(500);
    expect((await service.list(actor(), { pageSize: 10_000 })).pageSize).toBe(500);
    expect((await service.list(actor(), { pageSize: 'abc' })).pageSize).toBe(30);
    expect((await service.list(actor(), { pageSize: -5 })).pageSize).toBe(1);
    expect(calls.list.map((call) => call.pageSize)).toEqual([500, 500, 30, 1]);
  });

  it('vai của người gọi lấy MỘT lượt cho cả trang (không roleOf từng dự án); quyền theo vai', async () => {
    const roles = new Map<string, ProjectRole>([
      ['p1', 'manager'],
      ['p2', 'viewer'],
      ['p3', 'manager'],
    ]);
    const { store, calls } = makeStore(3, roles);
    const service = new ProjectService(store, undefined, new ProjectRoleService(store));
    const page = await service.list(actor(), { pageSize: 500 });
    expect(calls.rolesIn).toBe(1);
    expect(calls.roleOf).toBe(0);
    expect(calls.rollup).toBe(1);
    // Bảng vai đọc một lần dù cả trang cần quyền cùng lúc.
    expect(calls.roleDefinitions).toBe(1);
    expect(page.items.map((item) => item.myRole)).toEqual(['manager', 'viewer', 'manager']);
    expect(page.items[0]?.myPermissions).toContain('project.update_all');
    expect(page.items[1]?.myPermissions).not.toContain('project.update_all');
    expect(page.items[0]).toMatchObject({ totalItems: 3, closedItems: 1, overdueItems: 0 });
    // Người thường chỉ thấy dự án mình là thành viên (store lọc theo userId).
    expect(calls.list[0]?.userId).toBe('u1');
  });

  it('quản trị tenant: thấy mọi dự án, dự án không tham gia vẫn có quyền quản trị, không có vai', async () => {
    const { store, calls } = makeStore(2, new Map([['p1', 'viewer' as ProjectRole]]));
    const service = new ProjectService(store, undefined, new ProjectRoleService(store));
    const page = await service.list(actor({ isTenantAdmin: true }), {});
    expect(calls.list[0]?.userId).toBeUndefined();
    expect(page.items[0]?.myRole).toBe('viewer');
    expect(page.items[1]?.myRole).toBeUndefined();
    expect(page.items[1]?.myPermissions).toContain('project.update_all');
  });

  it('người thường không có vai trong dự án (dữ liệu lệch) thì dòng đó không có quyền nào', async () => {
    const { store } = makeStore(2, new Map([['p1', 'manager' as ProjectRole]]));
    const page = await new ProjectService(store).list(actor(), {});
    expect(page.items[1]?.myRole).toBeUndefined();
    expect(page.items[1]?.myPermissions).toBeUndefined();
  });

  it('trang rỗng không hỏi vai hay số liệu', async () => {
    const { store, calls } = makeStore(0, new Map());
    const page = await new ProjectService(store).list(actor(), {});
    expect(page.items).toEqual([]);
    expect(calls.rolesIn).toBe(0);
  });
});

describe('ProjectRoleService — bộ nhớ đệm vai khi nhiều lời gọi cùng lúc', () => {
  it('bộ nhớ đệm nguội: 50 lời gọi song song dùng chung MỘT lần đọc bảng vai', async () => {
    const { store, calls } = makeStore(0, new Map());
    const roles = new ProjectRoleService(store);
    const results = await Promise.all(Array.from({ length: 50 }, () => roles.permissionsOf('t1', 'manager')));
    expect(calls.roleDefinitions).toBe(1);
    expect(results.every((permissions) => permissions.includes('project.update_all'))).toBe(true);
    await roles.permissionsOf('t1', 'viewer');
    expect(calls.roleDefinitions).toBe(1);
  });

  it('đọc bảng vai lỗi (kể cả ném đồng bộ): rơi về quyền mặc định, lần sau đọc lại', async () => {
    let attempts = 0;
    const store = {
      roleDefinition: {
        list: () => {
          attempts += 1;
          throw new Error('mất kết nối');
        },
      },
    } as unknown as WorkspaceStore;
    const roles = new ProjectRoleService(store);
    const [first, second] = await Promise.all([roles.permissionsOf('t1', 'member'), roles.permissionsOf('t1', 'member')]);
    expect(first).toEqual(second);
    expect(attempts).toBe(1);
    await roles.permissionsOf('t1', 'member');
    expect(attempts).toBe(2);
  });
});

describe('Cờ năng lực chủ nhiệm do server tính (myCanOwn / myCanCancel)', () => {
  const roles = new Map<string, ProjectRole>([
    ['p1', 'owner'],
    ['p2', 'manager'],
    ['p3', 'member'],
  ]);
  const flags = async (who: Partial<WorkspaceActor>) => {
    const { store } = makeStore(4, roles);
    const page = await new ProjectService(store, undefined, new ProjectRoleService(store)).list(actor(who), {});
    return page.items.map((item) => [item.myCanOwn, item.myCanCancel]);
  };

  it('chủ nhiệm: có cờ ở dự án mình làm chủ; huỷ cần thêm quyền huỷ dự án', async () => {
    expect((await flags({ canCancelProjects: true }))[0]).toEqual([true, true]);
    expect((await flags({ canCancelProjects: false }))[0]).toEqual([true, false]);
  });

  it('thành viên thường (quản lý, thành viên): không có cờ nào', () => {
    expect(ownerCapabilities(actor({ canCancelProjects: true }), 'manager')).toEqual({ myCanOwn: false, myCanCancel: false });
    expect(ownerCapabilities(actor({ canCancelProjects: true }), 'member')).toEqual({ myCanOwn: false, myCanCancel: false });
  });

  it('quản trị tenant làm thành viên vai khác, hoặc không là thành viên: vẫn đủ cờ', async () => {
    expect(await flags({ isTenantAdmin: true })).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [true, true],
    ]);
  });

  it('quản trị dự án: có myCanOwn, chỉ huỷ được khi giữ quyền huỷ dự án', () => {
    expect(ownerCapabilities(actor({ canAdminProjects: true }), 'viewer')).toEqual({ myCanOwn: true, myCanCancel: false });
    expect(ownerCapabilities(actor({ canAdminProjects: true, canCancelProjects: true }), undefined)).toEqual({
      myCanOwn: true,
      myCanCancel: true,
    });
  });
});
