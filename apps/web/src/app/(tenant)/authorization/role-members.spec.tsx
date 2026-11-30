import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TenantRole } from '@enterprise-platform/contracts-identity';
import { toast } from '@/components/ui/sonner';
import { RoleMembers, type RoleMemberUser } from './role-members';
import { authorizationRequest } from './authorization-client';

jest.mock('@/components/ui/sonner', () => ({
  toast: { success: jest.fn(), info: jest.fn(), error: jest.fn() },
}));
jest.mock('./authorization-client', () => ({
  ...jest.requireActual('./authorization-client'),
  authorizationRequest: jest.fn(),
}));

const request = authorizationRequest as jest.Mock;

const users: RoleMemberUser[] = [
  { id: 'u1', fullName: 'An Nguyễn', email: 'an@example.com', status: 'active' },
  { id: 'u2', fullName: 'Bình Trần', email: 'binh@example.com', status: 'active' },
];
const role: TenantRole = {
  id: 'r1',
  key: 'ke-toan',
  name: 'Kế toán',
  description: '',
  isSystem: false,
  permissionIds: [],
  moduleKeys: [],
  userIds: ['u1', 'u2'],
};

beforeEach(() => {
  jest.clearAllMocks();
  request.mockImplementation(async (path: string, method = 'GET') => {
    if (method === 'PUT') return {};
    if (path === 'tenant-users/u1/roles') return { roleIds: ['r1', 'r9'] };
    return { roleIds: ['r1'] };
  });
});

describe('RoleMembers', () => {
  it('ô lọc luôn hiện, kể cả khi vai trò chưa có người giữ', () => {
    const { unmount } = render(
      <RoleMembers role={{ ...role, userIds: [] }} users={users} onChanged={jest.fn()} />,
    );
    expect(screen.getByRole('textbox', { name: 'Lọc người đang giữ vai trò' })).toBeTruthy();
    expect(screen.getByText('Chưa có người dùng nào giữ vai trò này.')).toBeTruthy();
    unmount();
    render(<RoleMembers role={role} users={users} onChanged={jest.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Lọc người đang giữ vai trò' })).toBeTruthy();
  });

  it('gỡ thành viên đọc lại roleIds rồi PUT danh sách đã bỏ vai trò này', async () => {
    const onChanged = jest.fn().mockResolvedValue(undefined);
    render(<RoleMembers role={role} users={users} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ vai trò khỏi An Nguyễn' }));
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Gỡ vai trò' }));
    });
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('tenant-users/u1/roles', 'PUT', {
        roleIds: ['r9'],
      }),
    );
    expect(request).toHaveBeenNthCalledWith(1, 'tenant-users/u1/roles');
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});
