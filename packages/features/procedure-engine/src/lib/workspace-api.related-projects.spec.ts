import { loadRelatedProjects, projectStatusLabel } from './workspace-api';

const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: (...args: unknown[]) => mockAuthFetch(...args) }));

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  mockAuthFetch.mockReset();
});

describe('danh sách dự án để chọn (mở / đổi dự án cho hồ sơ)', () => {
  it('một lượt project-options thay cho lật từng trang; chỉ dự án mình là thành viên, ghi được, còn mở', async () => {
    mockAuthFetch.mockResolvedValue(
      ok({
        items: [
          { id: 'p2', code: 'DA-002', name: 'Dự án B', status: 'active', myRole: 'member', myPermissions: ['project.update_related'] },
          { id: 'p1', code: 'DA-001', name: 'Dự án A', status: 'active', myRole: 'owner', myPermissions: ['project.update_all', 'project.manage_members'] },
          { id: 'p3', code: 'DA-003', name: 'Chỉ xem', status: 'active', myRole: 'viewer', myPermissions: [] },
          { id: 'p4', code: 'DA-004', name: 'Không thuộc', status: 'active', myPermissions: ['project.update_all'] },
        ],
      }),
    );
    const projects = await loadRelatedProjects();
    expect(projects.map((project) => project.id)).toEqual(['p1', 'p2']);
    expect(projects[0]).toMatchObject({ canAssignOthers: true, canManageMembers: true });
    expect(mockAuthFetch).toHaveBeenCalledTimes(1);
    expect(mockAuthFetch.mock.calls[0][0]).toBe('/api/workspace/v1/project-options');
  });

  it('mỗi lần mở form đều nạp lại: dự án vừa đổi trạng thái bên Workspace hiện đúng ngay', async () => {
    mockAuthFetch
      .mockResolvedValueOnce(ok({ items: [{ id: 'p1', code: 'DA-001', name: 'A', status: 'active', myRole: 'owner' }] }))
      .mockResolvedValueOnce(ok({ items: [] }));
    expect((await loadRelatedProjects()).map((project) => project.id)).toEqual(['p1']);
    expect(await loadRelatedProjects()).toEqual([]);
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
  });

  it('chỉ dự án đang thực hiện; hoàn thành, huỷ, tạm dừng, lập kế hoạch không hiện; trạng thái đi kèm để hiện cạnh tên', async () => {
    mockAuthFetch.mockResolvedValue(
      ok({
        items: ['active', 'planning', 'on_hold', 'completed', 'cancelled'].map((status, index) => ({
          id: `p${index}`,
          code: `DA-00${index}`,
          name: status,
          status,
          myRole: 'member',
        })),
      }),
    );
    const projects = await loadRelatedProjects();
    expect(projects.map((project) => project.status)).toEqual(['active']);
    expect(projectStatusLabel(projects[0]?.status)).toBe('Đang thực hiện');
    expect(projectStatusLabel('on_hold')).toBe('Tạm dừng');
    expect(projectStatusLabel(undefined)).toBeUndefined();
  });

  it('Workspace cũ chưa có project-options: quay về lật trang danh sách dự án', async () => {
    mockAuthFetch.mockImplementation(async (url: string) =>
      url.includes('project-options')
        ? { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) }
        : ok({ items: [{ id: 'p1', code: 'DA-001', name: 'A', status: 'active', myRole: 'member' }], total: 1 }),
    );
    expect((await loadRelatedProjects()).map((project) => project.id)).toEqual(['p1']);
  });
});
