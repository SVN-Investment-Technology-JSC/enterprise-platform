import { defaultLoginTheme } from '@enterprise-platform/contracts-identity';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ResetPasswordForm } from './reset-password-form';

const theme = defaultLoginTheme();

function fill(password: string, confirmation = password) {
  fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: confirmation } });
  fireEvent.click(screen.getByRole('button', { name: 'Đặt lại mật khẩu' }));
}

describe('ResetPasswordForm', () => {
  afterEach(() => jest.restoreAllMocks());

  it('liên kết thiếu mã: báo liên kết không hợp lệ, không gửi được', () => {
    global.fetch = jest.fn();
    render(<ResetPasswordForm token="" theme={theme} />);
    expect(screen.getByRole('alert').textContent).toContain('Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.');
    expect((screen.getByRole('button', { name: 'Đặt lại mật khẩu' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('mật khẩu quá ngắn hoặc hai lần nhập khác nhau: báo lỗi, không gọi API', () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    render(<ResetPasswordForm token="tok" theme={theme} />);
    fill('12345');
    expect(screen.getByRole('alert').textContent).toContain('Mật khẩu cần từ 6 đến 128 ký tự.');
    fill('mat-khau-moi', 'mat-khau-khac');
    expect(screen.getByRole('alert').textContent).toContain('Hai lần nhập mật khẩu không khớp.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('đặt lại thành công: gửi mã và mật khẩu mới, hiện trạng thái và nút đăng nhập', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 204, json: async () => null });
    global.fetch = fetchMock;
    render(<ResetPasswordForm token="tok-123" theme={theme} />);
    fill('mat-khau-moi');
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Đã đặt lại mật khẩu.'));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/v1/tenant-password-reset');
    expect(JSON.parse(String(init.body))).toEqual({ token: 'tok-123', password: 'mat-khau-moi' });
    expect(screen.getByRole('link', { name: 'Đăng nhập' }).getAttribute('href')).toBe('/login');
  });

  it('máy chủ báo liên kết hết hạn: hiện đúng thông báo của máy chủ', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: 'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.' }),
    });
    render(<ResetPasswordForm token="tok-het-han" theme={theme} />);
    fill('mat-khau-moi');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('đã hết hạn'));
    expect(screen.queryByRole('link', { name: 'Đăng nhập' })).toBeNull();
  });
});
