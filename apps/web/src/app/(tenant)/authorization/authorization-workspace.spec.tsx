import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  TENANT_CONFIGURABLE_PERMISSION_ACTIONS,
  TENANT_PERMISSION_ACTIONS,
  type TenantPermission,
  type TenantRole,
} from '@enterprise-platform/contracts-identity';
import { toast } from '@/components/ui/sonner';
import { AuthorizationWorkspace } from './authorization-workspace';
import { authorizationRequest } from './authorization-client';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/components/ui/sonner', () => ({
  toast: { success: jest.fn(), info: jest.fn(), error: jest.fn() },
}));
jest.mock('./authorization-client', () => ({
  ...jest.requireActual('./authorization-client'),
  authorizationRequest: jest.fn(),
}));

const request = authorizationRequest as jest.Mock;

// Form Permission dựng cả danh mục hành động nên chậm hơn mặc định khi chạy cả bộ test.
jest.setTimeout(20000);

const permission: TenantPermission = {
  id: 'p1',
  name: 'Kế toán kho',
  description: 'Xem kho',
  actionKeys: [TENANT_PERMISSION_ACTIONS[0].key],
  roleIds: ['r1'],
};
const role: TenantRole = {
  id: 'r1',
  key: 'ke-toan',
  name: 'Kế toán',
  description: '',
  isSystem: false,
  permissionIds: ['p1'],
  moduleKeys: [],
  userIds: ['u1', 'u2'],
};

function renderPage(roles: TenantRole[] = [role], permissions: TenantPermission[] = [permission]) {
  return render(
    <AuthorizationWorkspace
      initialRoles={roles}
      initialPermissions={permissions}
      modules={[]}
      users={[]}
    />,
  );
}

function openPermissionEditor() {
  fireEvent.click(screen.getByRole('tab', { name: /Permission/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
}

const nameInput = () => screen.getByRole('textbox', { name: /Tên permission/ });

beforeEach(() => {
  jest.clearAllMocks();
  request.mockImplementation(async (path: string, method = 'GET') => {
    if (method === 'PATCH' || method === 'POST') return { id: 'p1' };
    if (path === 'tenant-roles') return { roles: [role] };
    if (path === 'tenant-permissions') return { permissions: [permission] };
    return {};
  });
});

describe('AuthorizationWorkspace', () => {
  it('hiện dòng mô tả của tab đang chọn', () => {
    renderPage();
    expect(screen.getByText('Vai trò là gói Permission, gán cho người dùng.')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Permission/ }));
    expect(screen.getByText(/Permission là gói hành động đặt tên/)).toBeTruthy();
  });

  it('nút xóa của mục đang dùng hiện lý do bằng chữ', () => {
    renderPage();
    expect(screen.getByText('Đang có 2 người dùng, gỡ hết trước khi xóa')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xóa' }).hasAttribute('disabled')).toBe(true);
  });

  it('mở form trong hộp thoại, chưa đổi gì thì không lưu được', () => {
    renderPage();
    openPermissionEditor();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Chỉnh sửa permission' })).toBeTruthy();
    expect(screen.getByText('Chưa có thay đổi')).toBeTruthy();
    expect(screen.queryByText('Chưa lưu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Lưu lại' }).hasAttribute('disabled')).toBe(true);
    expect(nameInput()).toBeTruthy();
  });

  it('sửa tên thì hiện Chưa lưu, bật Lưu lại và chặn beforeunload', () => {
    renderPage();
    openPermissionEditor();
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    fireEvent.change(nameInput(), { target: { value: 'Kế toán kho 2' } });
    expect(screen.getByText('Chưa lưu')).toBeTruthy();
    expect(screen.getByText(/Thay đổi: \+0 \/ -0/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lưu lại' }).hasAttribute('disabled')).toBe(false);
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('hủy khi đang sửa thì hỏi xác nhận; tiếp tục giữ form, bỏ thay đổi trả về danh sách', async () => {
    renderPage();
    openPermissionEditor();
    fireEvent.change(nameInput(), { target: { value: 'Đổi tên' } });

    fireEvent.click(screen.getByRole('button', { name: 'Hủy bỏ' }));
    expect(await screen.findByText('Bỏ các thay đổi chưa lưu?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục chỉnh sửa' }));
    await waitFor(() => expect(screen.queryByText('Bỏ các thay đổi chưa lưu?')).toBeNull());
    expect((nameInput() as HTMLInputElement).value).toBe('Đổi tên');

    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Bỏ thay đổi' }));
    await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
    expect(screen.getByRole('region', { name: 'Danh sách phân quyền' })).toBeTruthy();
    const afterClose = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(afterClose);
    expect(afterClose.defaultPrevented).toBe(false);
  });

  it('hủy khi chưa đổi gì thì đóng ngay, không hỏi', () => {
    renderPage();
    openPermissionEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy bỏ' }));
    expect(screen.queryByText('Bỏ các thay đổi chưa lưu?')).toBeNull();
    expect(screen.getByRole('region', { name: 'Danh sách phân quyền' })).toBeTruthy();
  });

  describe('chặn thoát khi còn thay đổi chưa lưu', () => {
    const dirtyEditor = () => {
      renderPage();
      openPermissionEditor();
      fireEvent.change(nameInput(), { target: { value: 'Đổi tên' } });
    };
    const confirmTitle = 'Bỏ các thay đổi chưa lưu?';

    it('đóng hộp thoại khi đang sửa hỏi xác nhận; Tiếp tục chỉnh sửa giữ nguyên form', async () => {
      dirtyEditor();
      fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
      expect(await screen.findByText(confirmTitle)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục chỉnh sửa' }));
      await waitFor(() => expect(screen.queryByText(confirmTitle)).toBeNull());
      expect((nameInput() as HTMLInputElement).value).toBe('Đổi tên');
    });

    it('Hủy bỏ rồi Bỏ thay đổi đóng form và trả về danh sách', async () => {
      dirtyEditor();
      fireEvent.click(screen.getByRole('button', { name: 'Hủy bỏ' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Bỏ thay đổi' }));
      await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
      expect(screen.getByRole('region', { name: 'Danh sách phân quyền' })).toBeTruthy();
    });
  });

  it('lưu xong chỉ hiện thông báo lưu, không hiện thông báo làm mới', async () => {
    renderPage();
    openPermissionEditor();
    fireEvent.change(nameInput(), { target: { value: 'Kế toán kho 2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu lại' }));
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledWith('tenant-permissions/p1', 'PATCH', {
      name: 'Kế toán kho 2',
      description: 'Xem kho',
      actionKeys: permission.actionKeys,
    });
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('tenant-roles'),
    );
    expect(toast.info).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Lưu lại' })).toBeNull();
  });

  it('nút Làm mới vẫn hiện thông báo làm mới', async () => {
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Làm mới/ }));
    });
    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
  });

  it('form vai trò chưa có Permission thì có trạng thái trống dẫn tới tạo Permission', () => {
    renderPage([], []);
    fireEvent.click(screen.getByRole('button', { name: /Tạo vai trò/ }));
    expect(screen.getByText('Chưa có Permission nào để gán cho vai trò.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tạo permission/ }));
    expect(screen.getByRole('form', { name: 'Tạo mới permission' })).toBeTruthy();
    expect(screen.getByText('2. Danh mục hành động')).toBeTruthy();
  });

  describe('dữ liệu gửi đi khi lưu', () => {
    const descInput = () => screen.getByRole('textbox', { name: /Mô tả ngắn gọn/ });
    const escapeKey = (key: string) => new RegExp(key.replace(/\./g, '\\.'));
    const tickAction = (key: string) => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Tìm hành động' }), {
        target: { value: key },
      });
      fireEvent.click(screen.getByRole('checkbox', { name: escapeKey(key) }));
    };
    const save = async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Lưu lại' }));
      });
    };

    it('tạo Permission gửi POST {name, description, actionKeys}', async () => {
      renderPage();
      fireEvent.click(screen.getByRole('tab', { name: /Permission/ }));
      fireEvent.click(screen.getByRole('button', { name: /^Tạo permission$/ }));
      fireEvent.change(nameInput(), { target: { value: '  Quản lý mới ' } });
      fireEvent.change(descInput(), { target: { value: ' Mô tả mới ' } });
      expect(screen.getByRole('button', { name: 'Lưu lại' }).hasAttribute('disabled')).toBe(true);
      expect(screen.getByText('Chọn ít nhất một hành động')).toBeTruthy();
      tickAction(TENANT_PERMISSION_ACTIONS[1].key);
      expect(screen.queryByText('Chọn ít nhất một hành động')).toBeNull();
      await save();
      expect(request).toHaveBeenCalledWith('tenant-permissions', 'POST', {
        name: 'Quản lý mới',
        description: 'Mô tả mới',
        actionKeys: [TENANT_PERMISSION_ACTIONS[1].key],
      });
    });

    it('thanh lưu hiện lý do Nhập tên, gắn aria-describedby với nút Lưu lại', () => {
      renderPage();
      fireEvent.click(screen.getByRole('tab', { name: /Permission/ }));
      fireEvent.click(screen.getByRole('button', { name: /^Tạo permission$/ }));
      const hint = screen.getByText('Nhập tên');
      const button = screen.getByRole('button', { name: 'Lưu lại' });
      expect(button.getAttribute('aria-describedby')).toBe(hint.id);
    });

    it('sau khi tích hành động, thanh lưu hiện +1 / -0', () => {
      renderPage();
      openPermissionEditor();
      tickAction(TENANT_PERMISSION_ACTIONS[1].key);
      expect(screen.getByText(/Thay đổi: \+1 \/ -0/)).toBeTruthy();
    });

    it('Permission giữ khóa không còn trong danh mục: hiện dòng, gỡ được, lưu đúng mảng values', async () => {
      const legacy = 'hrm.device.manage';
      const keep = TENANT_PERMISSION_ACTIONS[0].key;
      renderPage([role], [{ ...permission, actionKeys: [keep, legacy] }]);
      openPermissionEditor();
      const total = TENANT_CONFIGURABLE_PERMISSION_ACTIONS.length + 1;
      expect(screen.getByText(`Đã chọn 2 / ${total}`)).toBeTruthy();
      fireEvent.click(screen.getByRole('checkbox', { name: escapeKey(legacy) }));
      expect(screen.getByText(`Đã chọn 1 / ${total}`)).toBeTruthy();
      expect(screen.getByText(/Thay đổi: \+0 \/ -1/)).toBeTruthy();
      await save();
      expect(request).toHaveBeenCalledWith('tenant-permissions/p1', 'PATCH', {
        name: 'Kế toán kho',
        description: 'Xem kho',
        actionKeys: [keep],
      });
    });

    it('khoá cũ đã ngưng (core.calendar.fleet.dispatch): không có trong danh mục cấu hình; Permission đang giữ thì vẫn hiện để quản trị gỡ được', async () => {
      const retired = 'core.calendar.fleet.dispatch';
      const keep = TENANT_PERMISSION_ACTIONS[0].key;
      renderPage([role], [permission]);
      openPermissionEditor();
      expect(screen.queryByRole('checkbox', { name: escapeKey(retired) })).toBeNull();
      expect(screen.queryByText(/Điều xe \(cũ/)).toBeNull();
      cleanup();
      renderPage([role], [{ ...permission, actionKeys: [keep, retired] }]);
      openPermissionEditor();
      fireEvent.click(screen.getByRole('checkbox', { name: escapeKey(retired) }));
      await save();
      expect(request).toHaveBeenCalledWith('tenant-permissions/p1', 'PATCH', expect.objectContaining({ actionKeys: [keep] }));
    });

    it('sửa vai trò gửi PATCH {name, description, permissionIds}', async () => {
      renderPage();
      fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
      fireEvent.change(screen.getByRole('textbox', { name: /Tên vai trò/ }), {
        target: { value: 'Kế toán trưởng' },
      });
      await save();
      expect(request).toHaveBeenCalledWith('tenant-roles/r1', 'PATCH', {
        name: 'Kế toán trưởng',
        description: '',
        permissionIds: ['p1'],
      });
    });

    it('tạo vai trò gửi POST {name, description, permissionIds}', async () => {
      renderPage();
      fireEvent.click(screen.getByRole('button', { name: /Tạo vai trò/ }));
      fireEvent.change(screen.getByRole('textbox', { name: /Tên vai trò/ }), {
        target: { value: 'Vai trò mới' },
      });
      fireEvent.change(descInput(), { target: { value: 'Ghi chú' } });
      fireEvent.click(screen.getByRole('checkbox', { name: /Kế toán kho/ }));
      await save();
      expect(request).toHaveBeenCalledWith('tenant-roles', 'POST', {
        name: 'Vai trò mới',
        description: 'Ghi chú',
        permissionIds: ['p1'],
      });
    });
  });

  it('xóa chọn mục liền kề, chỉ một thông báo thành công và tải lại ngầm', async () => {
    const mk = (id: string, name: string): TenantRole => ({
      ...role,
      id,
      key: id,
      name,
      permissionIds: [],
      userIds: [],
    });
    const [a, b, c] = [mk('ra', 'Vai trò A'), mk('rb', 'Vai trò B'), mk('rc', 'Vai trò C')];
    request.mockImplementation(async (path: string, method = 'GET') => {
      if (method === 'DELETE') return {};
      if (path === 'tenant-roles') return { roles: [a, c] };
      if (path === 'tenant-permissions') return { permissions: [] };
      return {};
    });
    renderPage([a, b, c], []);
    fireEvent.click(screen.getByRole('button', { name: /Vai trò B/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Xóa' }));
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Xóa mục này' }));
    });
    await waitFor(() => expect(request).toHaveBeenCalledWith('tenant-roles/rb', 'DELETE'));
    await waitFor(() => expect(request).toHaveBeenCalledWith('tenant-roles'));
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Vai trò C/ }).getAttribute('aria-pressed'),
      ).toBe('true'),
    );
  });
});
