import { fireEvent, render, screen } from '@testing-library/react';
import { AuthorizationIntro, AUTHORIZATION_INTRO_STORAGE_KEY } from './authorization-intro';

function setup() {
  const onJump = jest.fn();
  render(
    <AuthorizationIntro
      actionCount={120}
      permissionCount={7}
      roleCount={4}
      activeTab="roles"
      onJump={onJump}
    />,
  );
  return { onJump };
}

describe('AuthorizationIntro', () => {
  beforeEach(() => window.localStorage.clear());

  it('hiện ba bước với số lượng thật', () => {
    setup();
    expect(screen.getByText('120')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText(/Xem hồ sơ nhân viên/)).toBeTruthy();
    expect(screen.getByText(/Kế toán kho/)).toBeTruthy();
  });

  it('bấm Permission và Vai trò chuyển tab, Hành động không bấm được', () => {
    const { onJump } = setup();
    fireEvent.click(screen.getByRole('button', { name: /Mở tab Permission/ }));
    expect(onJump).toHaveBeenLastCalledWith('permissions');
    fireEvent.click(screen.getByRole('button', { name: /Mở tab Vai trò/ }));
    expect(onJump).toHaveBeenLastCalledWith('roles');
    expect(screen.queryByRole('button', { name: /Mở tab Hành động/ })).toBeNull();
  });

  it('thu gọn và nhớ lựa chọn', () => {
    setup();
    const toggle = screen.getByRole('button', { name: /Cách phân quyền hoạt động/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/Xem hồ sơ nhân viên/)).toBeNull();
    expect(window.localStorage.getItem(AUTHORIZATION_INTRO_STORAGE_KEY)).toBe('false');
  });

  it('đọc trạng thái đã lưu khi mở lại', () => {
    window.localStorage.setItem(AUTHORIZATION_INTRO_STORAGE_KEY, 'false');
    setup();
    expect(
      screen.getByRole('button', { name: /Cách phân quyền hoạt động/ }).getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('vẫn chạy khi localStorage ném lỗi', () => {
    const get = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const set = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    setup();
    const toggle = screen.getByRole('button', { name: /Cách phân quyền hoạt động/ });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    get.mockRestore();
    set.mockRestore();
  });
});
