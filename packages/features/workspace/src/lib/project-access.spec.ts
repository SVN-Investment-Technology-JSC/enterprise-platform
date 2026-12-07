import { PROJECT_PERMISSIONS, type ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { projectAccess, projectLifecycleActions } from './project-access';

type Input = Parameters<typeof projectAccess>[0];
const project = (extra: Partial<ProjectSummary>): Input => ({ archivedAt: undefined, ...extra }) as Input;

describe('projectAccess — thẩm quyền chủ nhiệm / huỷ / xoá dự án', () => {
  it('chủ nhiệm: canOwn', () => {
    expect(projectAccess(project({ myRole: 'owner', myCanOwn: true, myCanCancel: true }))).toMatchObject({
      canOwn: true,
      canCancel: true,
    });
  });

  it('quản trị là thành viên vai quản lý: server trả cờ thì vẫn canOwn và canCancel (lỗi cũ)', () => {
    const access = projectAccess(
      project({ myRole: 'manager', myPermissions: [...PROJECT_PERMISSIONS], myCanOwn: true, myCanCancel: true }),
    );
    expect(access.canOwn).toBe(true);
    expect(access.canCancel).toBe(true);
  });

  it('thành viên thường: server trả false thì không canOwn dù có quyền nhiều', () => {
    const access = projectAccess(project({ myRole: 'manager', myPermissions: ['project.update_all'], myCanOwn: false, myCanCancel: false }));
    expect(access.canOwn).toBe(false);
    expect(access.canCancel).toBe(false);
  });

  it('server cũ (chưa có cờ): quản trị không vai, hoặc vai khác nhưng đủ mọi quyền, vẫn canOwn; thành viên thường thì không', () => {
    expect(projectAccess(project({})).canOwn).toBe(true);
    expect(projectAccess(project({ myRole: 'manager', myPermissions: [...PROJECT_PERMISSIONS] })).canOwn).toBe(true);
    expect(projectAccess(project({ myRole: 'manager', myPermissions: ['project.update_all'] })).canOwn).toBe(false);
    expect(projectAccess(project({ myRole: 'manager' })).canOwn).toBe(false);
    expect(projectAccess(project({ myRole: 'manager' })).canCancel).toBeUndefined();
  });

  it('dự án đã lưu trữ: không ai canOwn / canCancel', () => {
    const archived = project({ archivedAt: '2026-01-01', myRole: 'owner', myCanOwn: true, myCanCancel: true });
    expect(projectAccess(archived)).toMatchObject({ canOwn: false, canCancel: false });
  });
});

describe('projectLifecycleActions — menu Huỷ / Xoá dự án', () => {
  it('có quyền, dự án chưa huỷ: Huỷ dùng được, Xoá hiện nhưng khoá kèm chú thích', () => {
    const [cancel, remove] = projectLifecycleActions(true, 'paused');
    expect(cancel).toMatchObject({ id: 'cancel-project', disabled: false });
    expect(remove).toMatchObject({ id: 'delete-project', disabled: 'Hãy huỷ dự án trước' });
  });

  it('có quyền, dự án đã huỷ: Xoá dùng được', () => {
    expect(projectLifecycleActions(true, 'cancelled')[1]).toMatchObject({ id: 'delete-project', disabled: false });
  });

  it('không có quyền: Huỷ khoá, không có Xoá', () => {
    const actions = projectLifecycleActions(false, 'cancelled');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ id: 'cancel-project', disabled: true });
  });
});
