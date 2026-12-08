import { PROJECT_PERMISSIONS, type ProjectRoleList } from '@enterprise-platform/contracts-workspace';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProjectRoleSettings } from './project-role-settings';

const listProjectRoles = jest.fn();
const updateProjectRole = jest.fn();

jest.mock('../workspace-api', () => ({
  listProjectRoles: (...args: unknown[]) => listProjectRoles(...args),
  updateProjectRole: (...args: unknown[]) => updateProjectRole(...args),
  createProjectRole: jest.fn(),
  deleteProjectRole: jest.fn(),
}));

const OPTIONAL = 'Xem tất cả công việc của dự án';

const roles = (ownerExtra: string[] = []): ProjectRoleList => ({
  canEdit: true,
  items: [
    {
      key: 'owner',
      name: 'Chủ nhiệm',
      permissions: [...PROJECT_PERMISSIONS, ...ownerExtra] as never,
      isSystem: true,
      locked: true,
      memberCount: 3,
      sortOrder: 0,
    },
  ],
});

beforeEach(() => {
  listProjectRoles.mockReset().mockResolvedValue(roles());
  updateProjectRole.mockReset().mockImplementation(async (_key: string, body: { permissions: string[] }) => roles(body.permissions.filter((p) => !(PROJECT_PERMISSIONS as readonly string[]).includes(p))));
});
afterEach(cleanup);

describe('Vai trò dự án: quyền tuỳ chọn "Xem tất cả công việc của dự án"', () => {
  it('ở vai Chủ nhiệm (khoá): quyền nền bị khoá, quyền tuỳ chọn có ô tick bật được và lưu gửi đúng', async () => {
    render(<ProjectRoleSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa vai trò Chủ nhiệm' }));

    const optional = (await screen.findByRole('checkbox', { name: OPTIONAL })) as HTMLElement;
    expect(optional.getAttribute('aria-disabled')).not.toBe('true');
    expect(optional.getAttribute('aria-checked')).toBe('false');
    // Quyền nền: đã tick và khoá. Nhãn một dòng ngắn, không có đoạn mô tả dài.
    const base = screen.getByRole('checkbox', { name: 'Xem toàn bộ dự án' }) as HTMLElement;
    expect(base.getAttribute('aria-disabled')).toBe('true');
    expect(base.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText(/mặc định tắt/)).toBeNull();

    fireEvent.click(screen.getByText(OPTIONAL));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: OPTIONAL }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(updateProjectRole).toHaveBeenCalledTimes(1));
    const [key, body] = updateProjectRole.mock.calls[0] as [string, { permissions: string[] }];
    expect(key).toBe('owner');
    expect(body.permissions).toContain('work_item.view_all_items');
    for (const permission of PROJECT_PERMISSIONS) expect(body.permissions).toContain(permission);
  });
});
