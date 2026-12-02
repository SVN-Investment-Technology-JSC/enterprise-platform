import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LoginLockNotice, lockRemainingLabel } from './login-lock-notice';

const unlockMock = jest.fn();
let lockData: Record<string, unknown> | undefined;

jest.mock('@/store/tenant-api', () => ({
  useGetUserLoginLockQuery: () => ({ data: lockData }),
  useUnlockUserLoginMutation: () => [(id: string) => ({ unwrap: () => unlockMock(id) }), { isLoading: false }],
}));
jest.mock('@/components/ui/sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('../../authorization/user-permission-grants-dialog', () => ({
  errorMessage: (cause: unknown, fallback: string) => (cause as { message?: string })?.message ?? fallback,
}));

const { toast } = jest.requireMock('@/components/ui/sonner') as { toast: { success: jest.Mock; error: jest.Mock } };

describe('LoginLockNotice', () => {
  beforeEach(() => {
    unlockMock.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
    lockData = undefined;
  });

  it('không bị chặn: vẫn hiện mục Đăng nhập kèm nút mở khoá dù không thấy bị chặn; mở khoá được', async () => {
    lockData = { enabled: true, blocked: false, failures: 1, maxFailures: 5, retryAfterSeconds: 0, lastFailureAt: null, lockedUntil: null };
    unlockMock.mockResolvedValue({ unlocked: false, clearedKeys: 0 });
    render(<LoginLockNotice userId="u1" userName="Quỳnh" />);
    expect(screen.getByTestId('login-lock-clear').textContent).toContain('không bị chặn');
    expect(screen.queryByTestId('login-lock-notice')).toBeNull();
    fireEvent.click(screen.getByTestId('open-unlock-login-anyway'));
    fireEvent.click(await screen.findByTestId('confirm-unlock-login'));
    await waitFor(() => expect(unlockMock).toHaveBeenCalledWith('u1'));
  });

  it('chưa tải được trạng thái thì không hiện gì', () => {
    lockData = undefined;
    const { container } = render(<LoginLockNotice userId="u1" userName="Quỳnh" />);
    expect(container.textContent).toBe('');
  });

  it('hiện nhãn chặn kèm số lần sai và thời gian còn lại; xác nhận rồi mở khoá', async () => {
    lockData = { enabled: true, blocked: true, failures: 5, maxFailures: 5, retryAfterSeconds: 600, lastFailureAt: '2026-12-02T10:10:00.000Z', lockedUntil: '2026-12-02T10:25:00.000Z' };
    unlockMock.mockResolvedValue({ unlocked: true, clearedKeys: 1 });
    render(<LoginLockNotice userId="u1" userName="Quỳnh" />);
    expect(screen.getByTestId('login-lock-notice').textContent).toContain('Đang bị chặn đăng nhập');
    expect(screen.getByTestId('login-lock-notice').textContent).toContain('5 lần');
    expect(screen.getByTestId('login-lock-notice').textContent).toContain('khoảng 10 phút');
    fireEvent.click(screen.getByTestId('open-unlock-login'));
    expect(unlockMock).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('confirm-unlock-login'));
    await waitFor(() => expect(unlockMock).toHaveBeenCalledWith('u1'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Đã mở khoá đăng nhập cho "Quỳnh".'));
  });

  it('lỗi từ máy chủ hiện ngay bằng toast và giữ hộp xác nhận', async () => {
    lockData = { enabled: true, blocked: true, failures: 5, maxFailures: 5, retryAfterSeconds: 30, lastFailureAt: null, lockedUntil: null };
    unlockMock.mockRejectedValue({ message: 'Bạn không có quyền thực hiện thao tác này.' });
    render(<LoginLockNotice userId="u1" userName="Quỳnh" />);
    fireEvent.click(screen.getByTestId('open-unlock-login'));
    fireEvent.click(await screen.findByTestId('confirm-unlock-login'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Bạn không có quyền thực hiện thao tác này.'));
    expect(screen.getByTestId('unlock-login-dialog')).toBeTruthy();
  });

  it('lockRemainingLabel làm tròn lên theo phút', () => {
    expect(lockRemainingLabel(20)).toBe('dưới 1 phút');
    expect(lockRemainingLabel(61)).toBe('khoảng 2 phút');
    expect(lockRemainingLabel(900)).toBe('khoảng 15 phút');
  });
});
