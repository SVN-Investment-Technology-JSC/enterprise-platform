import { hasProjectRole } from './application/project.service.js';
import type { WorkspaceStore } from './application/workspace-store.port.js';
import { wireWorkspaceProcedureEvents } from './procedure-link-events.factory.js';

const T = 'tenant-a';

/** Kho giả: một dự án, một thành viên vai "member"; tenant cấu hình vai "member" có `project.update_all` (như tenant thật). */
function fakeStore(memberPermissions: readonly string[]): WorkspaceStore {
  return {
    project: { findById: async (_t: string, id: string) => ({ id, code: 'DA-1', name: 'Dự án', status: 'active' }) },
    member: { roleOf: async () => 'member' },
    roleDefinition: {
      list: async () => [
        { key: 'owner', name: 'Chủ nhiệm', permissions: [], isSystem: true, sortOrder: 0, memberCount: 1 },
        { key: 'member', name: 'Thành viên', permissions: memberPermissions, isSystem: true, sortOrder: 2, memberCount: 3 },
      ],
    },
  } as unknown as WorkspaceStore;
}

const actor = { tenantId: T, userId: 'u1', displayName: 'u1', isTenantAdmin: false, canManage: false, canWriteTasks: true, canWriteDocuments: false, canDeleteDocuments: false };

describe('worker nối service Workspace cho sự kiện Quy trình', () => {
  it('quyền của vai đọc từ cấu hình tenant (không rơi về quyền mặc định trong code): thành viên có update_all giao việc cho người khác được', async () => {
    const { projects } = wireWorkspaceProcedureEvents(fakeStore(['project.view_related', 'project.update_related', 'project.update_all']), {} as never);
    const access = await projects.access(actor, 'p1');
    expect(access.permissions).toContain('project.update_all');
    // Giao việc cho người khác đòi mức "manager" (= update_all); phải cùng kết quả với API.
    expect(hasProjectRole(access, 'manager')).toBe(true);
  });

  it('vai không có update_all thì vẫn không giao được việc cho người khác', async () => {
    const { projects } = wireWorkspaceProcedureEvents(fakeStore(['project.view_related', 'project.update_related']), {} as never);
    const access = await projects.access(actor, 'p1');
    expect(hasProjectRole(access, 'member')).toBe(true);
    expect(hasProjectRole(access, 'manager')).toBe(false);
  });
});
