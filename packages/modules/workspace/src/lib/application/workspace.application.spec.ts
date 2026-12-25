import { WorkspaceApplication, type WorkspaceActor } from './workspace.application.js';

const store = { diagnostics: { schemaStatus: async () => ({ schemaExists: true, tablesReady: true }) } } as never;
const actor = (extra: Partial<WorkspaceActor> = {}): WorkspaceActor =>
  ({ tenantId: 't', userId: 'u', displayName: 'A', isTenantAdmin: false, canManage: false, canWriteTasks: true, canWriteDocuments: false, canDeleteDocuments: false, canCreateProjects: true, ...extra }) as WorkspaceActor;

describe('WorkspaceApplication.status: canProposeProjectFromContract (BE-53)', () => {
  it('chỉ bật khi có quyền tạo dự án và máy chủ đã cấu hình mô hình', async () => {
    const on = new WorkspaceApplication(store, undefined, { enabled: true });
    const off = new WorkspaceApplication(store, undefined, { enabled: false });
    expect((await on.status(actor())).capabilities.canProposeProjectFromContract).toBe(true);
    expect((await off.status(actor())).capabilities.canProposeProjectFromContract).toBe(false);
    expect((await on.status(actor({ canCreateProjects: false }))).capabilities.canProposeProjectFromContract).toBe(false);
    expect((await on.status(actor({ canWriteTasks: false }))).capabilities.canProposeProjectFromContract).toBe(false);
    expect((await new WorkspaceApplication(store).status(actor())).capabilities.canProposeProjectFromContract).toBe(false);
  });
});
