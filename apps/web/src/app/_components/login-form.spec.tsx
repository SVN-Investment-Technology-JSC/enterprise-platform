import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LoginForm, loginDestination, safeNextPath } from './login-form';

const replace = jest.fn();
const refresh = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh }),
}));

jest.mock('./session-recovery', () => ({ SessionRecovery: () => null }));

describe('LoginForm', () => {
  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
  });

  it('submits tenant credentials without requiring a tenant slug in the URL', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: jest.fn().mockResolvedValue(JSON.stringify({ redirectTo: '/dashboard' })),
    });
    global.fetch = fetchMock;
    render(
      <LoginForm
        portal="tenant"
        eyebrow="Đăng nhập doanh nghiệp"
        title="Không gian làm việc"
        description="Đăng nhập"
      />,
    );

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'admin@savina.com' },
    });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), {
      target: { value: 'valid-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));
    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toEqual({
      email: 'admin@savina.com',
      password: 'valid-password',
      portal: 'tenant',
    });
    expect(refresh).toHaveBeenCalled();
  });

  it('displays error message when login fails', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      text: jest.fn().mockResolvedValue(JSON.stringify({ message: 'Email hoặc mật khẩu không chính xác.' })),
    });
    global.fetch = fetchMock;
    render(
      <LoginForm
        portal="tenant"
        eyebrow="Đăng nhập doanh nghiệp"
        title="Không gian làm việc"
        description="Đăng nhập"
      />,
    );

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'wrong@savina.com' },
    });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), {
      target: { value: 'wrong-pass' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Email hoặc mật khẩu không chính xác.');
    });
  });

  it.each([502, 503, 504])('shows a service error for an HTML gateway response (%s)', async (status) => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status,
      text: jest.fn().mockResolvedValue('<html><body>Bad Gateway</body></html>'),
    });
    render(<LoginForm portal="tenant" eyebrow="Đăng nhập" title="Đăng nhập" description="Đăng nhập" />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'admin@savina.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(
      'Dịch vụ đăng nhập tạm thời chưa sẵn sàng. Vui lòng thử lại sau.',
    ));
    expect(replace).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Đăng nhập' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows an invalid-response error when a successful reply is not login JSON', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue('<html><body>captive portal</body></html>'),
    });
    render(<LoginForm portal="tenant" eyebrow="Đăng nhập" title="Đăng nhập" description="Đăng nhập" />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'admin@savina.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(
      'Phản hồi đăng nhập không hợp lệ. Vui lòng thử lại sau.',
    ));
    expect(replace).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Đăng nhập' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('toggles password visibility when toggle button is clicked', () => {
    render(
      <LoginForm
        portal="tenant"
        eyebrow="Đăng nhập doanh nghiệp"
        title="Không gian làm việc"
        description="Đăng nhập"
      />,
    );

    const passwordInput = screen.getByLabelText('Mật khẩu') as HTMLInputElement;
    expect(passwordInput.type).toBe('password');

    const toggleButton = screen.getByRole('button', { name: 'Hiện mật khẩu' });
    fireEvent.click(toggleButton);

    expect(passwordInput.type).toBe('text');
    expect(screen.getByRole('button', { name: 'Ẩn mật khẩu' })).toBeDefined();
  });

  it('đăng nhập xong quay lại trang liên kết trợ lý (kèm mã) nếu có ?next=', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: jest.fn().mockResolvedValue(JSON.stringify({ redirectTo: '/dashboard' })),
    });
    window.history.pushState({}, '', '/login?next=%2Faccount%2Fdesktop-assistant%3Fcode%3DABCD-2345');
    try {
      render(<LoginForm portal="tenant" eyebrow="Đăng nhập doanh nghiệp" title="Không gian làm việc" />);
      fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@savina.com' } });
      fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'valid-password' } });
      fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/account/desktop-assistant?code=ABCD-2345'));
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('safeNextPath chỉ nhận đúng trang trợ lý, từ chối địa chỉ ngoài và trang khác', () => {
    expect(safeNextPath('/account/desktop-assistant')).toBe('/account/desktop-assistant');
    expect(safeNextPath('/account/desktop-assistant?code=ABCD-2345')).toBe('/account/desktop-assistant?code=ABCD-2345');
    for (const bad of [null, '', 'https://evil.test/account/desktop-assistant', '//evil.test', '/account', '/account/desktop-assistantx', '/account/desktop-assistant//evil', '/dashboard', '/account/desktop-assistant?x=' + 'a'.repeat(300)]) {
      expect(safeNextPath(bad)).toBeUndefined();
    }
  });

  describe('lời mời cài trợ lý ở trang đăng nhập', () => {
    const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

    beforeEach(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
      jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    });
    afterEach(() => jest.restoreAllMocks());

    it('trang đăng nhập doanh nghiệp (assistantInvite) hiện thẻ mời trên Windows, nằm cùng cột với form', async () => {
      render(<LoginForm portal="tenant" eyebrow="Đăng nhập doanh nghiệp" title="Không gian làm việc" assistantInvite />);
      const card = await screen.findByRole('complementary', { name: 'Lời mời cài trợ lý' }, { timeout: 3000 });
      expect(card.closest('section')?.contains(screen.getByLabelText('Email'))).toBe(true);
      expect(screen.getByRole('button', { name: 'Cài trợ lý' })).toBeTruthy();
    });

    it('trang quản trị nền tảng và trang không bật assistantInvite thì không có thẻ mời', async () => {
      const { unmount } = render(<LoginForm portal="platform" eyebrow="Platform Admin" title="Quản trị nền tảng" />);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(screen.queryByRole('complementary')).toBeNull();
      unmount();
      render(<LoginForm portal="tenant" eyebrow="Đăng nhập doanh nghiệp" title="Không gian làm việc" />);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(screen.queryByRole('complementary')).toBeNull();
    });

    it('không hiện trên máy không phải Windows', async () => {
      jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15');
      render(<LoginForm portal="tenant" eyebrow="Đăng nhập doanh nghiệp" title="Không gian làm việc" assistantInvite />);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(screen.queryByRole('complementary')).toBeNull();
    });
  });

  it('safeNextPath nhận trang họp bằng link /meet/<mã>, từ chối mã sai dạng và đường dẫn ngoài', () => {
    expect(safeNextPath('/meet/k7m2x9qp4t')).toBe('/meet/k7m2x9qp4t');
    expect(safeNextPath('/meet/k7m2-x9qp_4t')).toBe('/meet/k7m2-x9qp_4t');
    for (const bad of ['/meet', '/meet/', '/meet/abc', '/meet/k7m2x9qp4t/extra', '//meet/k7m2x9qp4t', '/meet/k7m2x9qp4t?x=1', '/meet/../dashboard']) {
      expect(safeNextPath(bad)).toBeUndefined();
    }
  });

  it('safeNextPath nhận trang chat và trang xử lý hồ sơ của trợ lý, từ chối biến thể lạ', () => {
    expect(safeNextPath('/desktop/chat')).toBe('/desktop/chat');
    expect(safeNextPath('/desktop/chat?tab=work&embed=1')).toBe('/desktop/chat?tab=work&embed=1');
    expect(safeNextPath('/modules/procedure/desktop/xu-ly/aaaaaaaa-0000-4000-8000-000000000001?embed=1')).toBe('/modules/procedure/desktop/xu-ly/aaaaaaaa-0000-4000-8000-000000000001?embed=1');
    expect(safeNextPath('/modules/workspace/desktop/cong-viec/aaaaaaaa-0000-4000-8000-000000000001?embed=1')).toBe('/modules/workspace/desktop/cong-viec/aaaaaaaa-0000-4000-8000-000000000001?embed=1');
    for (const bad of ['/modules/workspace/desktop/cong-viec/abc', '/modules/workspace/desktop/cong-viec/', '/modules/workspace/desktop/cong-viec/aaaaaaaa-0000-4000-8000-000000000001/x', '/desktop', '/desktop/chatx', '/desktop/chat/../dashboard', '/desktop/xu-ly/aaaaaaaa-0000-4000-8000-000000000001', '/modules/procedure/desktop/xu-ly/abc', '/modules/procedure/desktop/xu-ly/', '/modules/procedure/other', 'https://evil.test/desktop/chat', '/desktop/chat?x=//evil']) {
      expect(safeNextPath(bad)).toBeUndefined();
    }
  });

  it('đích sau đăng nhập: trang của app module Quy trình thì điều hướng hẳn qua cổng, còn lại chuyển trang mềm', () => {
    const path = '/modules/procedure/desktop/xu-ly/aaaaaaaa-0000-4000-8000-000000000001?embed=1';
    expect(loginDestination(path, '/dashboard')).toEqual({ path, hard: true });
    const work = '/modules/workspace/desktop/cong-viec/aaaaaaaa-0000-4000-8000-000000000001?embed=1';
    expect(loginDestination(work, '/dashboard')).toEqual({ path: work, hard: true });
    expect(loginDestination('/desktop/chat?embed=1', '/dashboard')).toEqual({ path: '/desktop/chat?embed=1', hard: false });
    expect(loginDestination(undefined, '/dashboard')).toEqual({ path: '/dashboard', hard: false });
  });

  it('trang đăng nhập hiện trong cửa sổ của trợ lý (next=/desktop/...): báo app session-expired để app tự đăng nhập lại', () => {
    const postMessage = jest.fn();
    (window as unknown as { chrome?: unknown }).chrome = { webview: { postMessage } };
    window.history.pushState({}, '', '/login?next=%2Fdesktop%2Fchat%3Fembed%3D1');
    try {
      render(<LoginForm portal="tenant" eyebrow="Đăng nhập doanh nghiệp" title="Không gian làm việc" />);
      expect(postMessage).toHaveBeenCalledWith({ type: 'session-expired' });
    } finally {
      delete (window as unknown as { chrome?: unknown }).chrome;
      window.history.pushState({}, '', '/');
    }
  });

  it('trang đăng nhập trong cửa sổ trợ lý với next là trang công việc của app module Dự án & Công việc: cũng báo session-expired', () => {
    const postMessage = jest.fn();
    (window as unknown as { chrome?: unknown }).chrome = { webview: { postMessage } };
    window.history.pushState({}, '', '/login?next=%2Fmodules%2Fworkspace%2Fdesktop%2Fcong-viec%2Faaaaaaaa-0000-4000-8000-000000000001%3Fembed%3D1');
    try {
      render(<LoginForm portal="tenant" eyebrow="Đăng nhập doanh nghiệp" title="Không gian làm việc" />);
      expect(postMessage).toHaveBeenCalledWith({ type: 'session-expired' });
    } finally {
      delete (window as unknown as { chrome?: unknown }).chrome;
      window.history.pushState({}, '', '/');
    }
  });

  it('trang đăng nhập thường (không có app, hoặc next khác): không gửi gì', () => {
    const postMessage = jest.fn();
    (window as unknown as { chrome?: unknown }).chrome = { webview: { postMessage } };
    window.history.pushState({}, '', '/login?next=%2Faccount%2Fdesktop-assistant');
    try {
      render(<LoginForm portal="tenant" eyebrow="Đăng nhập doanh nghiệp" title="Không gian làm việc" />);
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as { chrome?: unknown }).chrome;
      window.history.pushState({}, '', '/');
    }
  });
});

