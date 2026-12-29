import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resolveLoginTheme } from '@enterprise-platform/contracts-identity';
import { browserNavigation, CUSTOMER_FORGOT_HINT, CUSTOMER_LOGIN_URL, LoginForm, loginDestination, safeHandoffUrl, safeNextPath } from './login-form';

const replace = jest.fn();
const refresh = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh }),
}));

jest.mock('./session-recovery', () => ({ SessionRecovery: () => null }));

/** Ô Turnstile giả: có mã ngay khi vẽ, và mỗi lần làm mới thì cấp mã mới (`token-1`, `token-2`...). */
const mockTurnstileResets = jest.fn();
let mockTokenSeq = 0;
jest.mock('./login/turnstile-widget', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  type Props = { onToken: (token: string | undefined) => void };
  return {
    TurnstileWidget: React.forwardRef<{ reset(): void }, Props>(function FakeTurnstile({ onToken }, ref) {
      React.useImperativeHandle(ref, () => ({
        reset() {
          mockTurnstileResets();
          onToken(undefined);
          onToken(`token-${++mockTokenSeq}`);
        },
      }));
      React.useEffect(() => onToken(`token-${++mockTokenSeq}`), []);
      return null;
    }),
  };
});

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

    fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), {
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

    fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), {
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
    fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), { target: { value: 'admin@savina.com' } });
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
    fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), { target: { value: 'admin@savina.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(
      'Phản hồi đăng nhập không hợp lệ. Vui lòng thử lại sau.',
    ));
    expect(replace).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Đăng nhập' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('ô Turnstile: gửi kèm mã; đăng nhập lỗi thì xin mã mới và lần gửi sau dùng mã mới (mã chỉ dùng một lần)', async () => {
    mockTokenSeq = 0;
    mockTurnstileResets.mockReset();
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: jest.fn().mockResolvedValue(JSON.stringify({ message: 'Email hoặc mật khẩu không đúng.' })),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({ redirectTo: '/dashboard' })),
      });
    global.fetch = fetchMock;
    render(<LoginForm portal="tenant" captcha={{ provider: 'turnstile', siteKey: 'site-key', action: 'login' }} />);

    fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), { target: { value: 'admin@savina.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Email hoặc mật khẩu không đúng.'));
    expect(mockTurnstileResets).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'valid-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(bodies[0]).toMatchObject({ email: 'admin@savina.com', portal: 'tenant', captchaToken: 'token-1' });
    expect(bodies[1]).toMatchObject({ password: 'valid-password', captchaToken: 'token-2' });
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
      fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), { target: { value: 'a@savina.com' } });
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

  it('safeNextPath nhận trang nhận lời mời ERP Connect bằng tài khoản ERP (lời mời giữ ở sessionStorage, không trong đường dẫn)', () => {
    expect(safeNextPath('/connect/nhan-loi-moi')).toBe('/connect/nhan-loi-moi');
    for (const bad of ['/connect/nhan-loi-moi?code=x', '/connect/nhan-loi-moi/abc', '/connect/khac', '//evil.test/connect/nhan-loi-moi']) expect(safeNextPath(bad)).toBeUndefined();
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
      expect(card.closest('section')?.contains(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'))).toBe(true);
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

  it('safeNextPath nhận liên kết Kho NAS dài (tiếng Việt mã hoá %), từ chối địa chỉ ngoài, ký tự lạ, "//", "\\"', () => {
    const link = `/modules/shared/nas?share=SAVINA&path=${'01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG/'.repeat(8)}HD.pdf`;
    expect(link.length).toBeGreaterThan(200);
    expect(safeNextPath(link)).toBe(link);
    expect(loginDestination(link, '/dashboard')).toEqual({ path: link, hard: true });
    for (const bad of [
      'https://evil.test/modules/shared/nas?share=SAVINA',
      '//evil.test/modules/shared/nas?share=SAVINA',
      '/modules/shared/nas?share=SAVINA&path=HỢP ĐỒNG',
      '/modules/shared/nas?share=SAVINA&path=a//b',
      '/modules/shared/nas?share=SAVINA&path=a\\b',
      '/modules/shared/nasx?share=SAVINA',
      '/modules/shared?share=SAVINA',
      `/modules/shared/nas?share=SAVINA&path=${'a'.repeat(2500)}`,
    ]) {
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
  describe('giao diện đăng nhập chung của nền tảng', () => {
    it('không truyền theme thì dùng mặc định: nhãn, tiêu đề, dòng cuối và ba điểm mạnh theo mẫu; biến màu có trên khung', () => {
      const { container } = render(<LoginForm portal="tenant" />);
      expect(screen.getByText('ĐĂNG NHẬP DOANH NGHIỆP')).toBeTruthy();
      expect(screen.getByRole('heading', { level: 1, name: 'Không gian làm việc số' })).toBeTruthy();
      // Dòng cuối thẻ mặc định trống: không còn "Chưa có tài khoản? Liên hệ quản trị viên doanh nghiệp.".
      expect(screen.queryByText(/Liên hệ quản trị viên/)).toBeNull();
      expect(screen.getByText('Triển khai nhanh')).toBeTruthy();
      expect(screen.getByText('Kho & Tài sản')).toBeTruthy();
      const root = container.querySelector('main > div') as HTMLElement;
      expect(root.style.getPropertyValue('--ept-login-accent-from')).toMatch(/^#[0-9a-f]{6}$/);
      expect(root.style.getPropertyValue('--ept-login-radius')).toBe('28px');
    });

    it('theme đã cấu hình: màu, chữ, ẩn lưới phân hệ và ba điểm mạnh áp ngay từ lần vẽ đầu', () => {
      const theme = resolveLoginTheme({ wave: '#123456', radius: '12', eyebrow: 'ĐĂNG NHẬP ACME', titleText: 'Chào Acme', showModules: '0', showStrengths: '0', brandName: 'Acme Corp' });
      const { container } = render(<LoginForm portal="tenant" theme={theme} />);
      const root = container.querySelector('main > div') as HTMLElement;
      expect(root.style.getPropertyValue('--ept-login-wave')).toBe('#123456');
      expect(root.style.getPropertyValue('--ept-login-radius')).toBe('12px');
      expect(screen.getByText('ĐĂNG NHẬP ACME')).toBeTruthy();
      expect(screen.getByRole('heading', { level: 1, name: 'Chào Acme' })).toBeTruthy();
      expect(screen.queryByText('Nhân sự')).toBeNull();
      expect(screen.queryByText('Triển khai nhanh')).toBeNull();
      expect(screen.getAllByText('Corp').length).toBeGreaterThan(0);
    });

    it('cổng quản trị dùng nhãn và tiêu đề riêng, không có lưới phân hệ và không có dòng "Chưa có tài khoản"', () => {
      render(<LoginForm portal="platform" />);
      expect(screen.getByText('QUẢN TRỊ NỀN TẢNG')).toBeTruthy();
      expect(screen.getByRole('heading', { level: 1, name: 'Cổng quản trị hệ thống' })).toBeTruthy();
      expect(screen.queryByText('Nhân sự')).toBeNull();
      expect(screen.queryByText(/Chưa có tài khoản/)).toBeNull();
    });

    it('trợ năng: mỗi ô nhập có nhãn, con mắt có aria-label và trạng thái; "Quên mật khẩu?" mở thẳng luồng gửi mã, không còn dòng nhắc liên hệ quản trị', () => {
      render(<LoginForm portal="tenant" />);
      expect((screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại') as HTMLInputElement).autocomplete).toBe('username');
      expect((screen.getByLabelText('Mật khẩu') as HTMLInputElement).autocomplete).toBe('current-password');
      expect(screen.getByRole('button', { name: 'Hiện mật khẩu' }).getAttribute('aria-pressed')).toBe('false');
      expect(screen.getByRole('checkbox', { name: 'Ghi nhớ đăng nhập' })).toBeTruthy();
      expect(screen.queryByRole('status')).toBeNull();
      fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), { target: { value: 'an@savina.com' } });
      fireEvent.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }));
      expect(screen.getByRole('heading', { level: 2, name: 'Quên mật khẩu' })).toBeTruthy();
      expect((screen.getByLabelText('Email đăng nhập') as HTMLInputElement).value).toBe('an@savina.com');
      expect(screen.queryByText(/quản trị viên doanh nghiệp để được cấp/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Quay lại đăng nhập' }));
      expect(screen.getByRole('button', { name: 'Đăng nhập' })).toBeTruthy();
    });

    it('quên mật khẩu: gửi mã tới email cá nhân (ẩn bớt), nhập mã, báo đã gửi mật khẩu mới rồi quay lại đăng nhập', async () => {
      const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, text: jest.fn().mockResolvedValue(JSON.stringify(body)) });
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(reply(200, { requestId: '11111111-1111-4111-8111-111111111111', maskedEmail: 'an***@gmail.com', expiresInSeconds: 600, resendAfterSeconds: 60 }))
        .mockResolvedValueOnce(reply(400, { code: 'CODE_INVALID', message: 'Mã không đúng hoặc đã hết hạn.' }))
        .mockResolvedValueOnce(reply(200, { sent: true }));
      global.fetch = fetchMock;
      render(<LoginForm portal="tenant" />);
      fireEvent.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }));
      fireEvent.change(screen.getByLabelText('Email đăng nhập'), { target: { value: ' an@savina.com ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi mã' }));
      expect((await screen.findByRole('status')).textContent).toBe('Đã gửi mã tới an***@gmail.com.');
      expect(screen.getByRole('button', { name: 'Gửi lại mã (60s)' }).hasAttribute('disabled')).toBe(true);
      fireEvent.change(screen.getByLabelText('Mã xác nhận'), { target: { value: '12a3456' } });
      expect((screen.getByLabelText('Mã xác nhận') as HTMLInputElement).value).toBe('123456');
      fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
      expect((await screen.findByRole('alert')).textContent).toContain('Mã không đúng hoặc đã hết hạn.');
      fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Đã gửi mật khẩu mới tới email cá nhân.'));
      const calls = fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), body: JSON.parse(String((init as RequestInit).body)) }));
      expect(calls).toEqual([
        { url: '/api/auth/v1/password/forgot', body: { email: 'an@savina.com' } },
        { url: '/api/auth/v1/password/forgot/verify', body: { requestId: '11111111-1111-4111-8111-111111111111', code: '123456' } },
        { url: '/api/auth/v1/password/forgot/verify', body: { requestId: '11111111-1111-4111-8111-111111111111', code: '123456' } },
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
      expect((screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại') as HTMLInputElement).value).toBe('an@savina.com');
    });

    it('quên mật khẩu: tài khoản không có email cá nhân đã xác nhận thì chỉ báo chung; hệ thống chưa cấu hình email thì báo lỗi của máy chủ', async () => {
      const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, text: jest.fn().mockResolvedValue(JSON.stringify(body)) });
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(reply(409, { code: 'MAIL_NOT_CONFIGURED', message: 'Hệ thống chưa cấu hình email.' }))
        .mockResolvedValueOnce(reply(200, { requestId: '22222222-2222-4222-8222-222222222222', maskedEmail: null, expiresInSeconds: 600, resendAfterSeconds: 60 }));
      render(<LoginForm portal="tenant" />);
      fireEvent.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }));
      fireEvent.change(screen.getByLabelText('Email đăng nhập'), { target: { value: 'x@savina.com' } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi mã' }));
      expect((await screen.findByRole('alert')).textContent).toContain('Hệ thống chưa cấu hình email.');
      fireEvent.click(screen.getByRole('button', { name: 'Gửi mã' }));
      expect((await screen.findByRole('status')).textContent).toBe('Nếu tài khoản có email cá nhân đã xác nhận, mã đã được gửi tới email đó.');
    });

    it('cổng quản trị nền tảng không có "Quên mật khẩu?"', () => {
      render(<LoginForm portal="platform" />);
      expect(screen.queryByRole('button', { name: 'Quên mật khẩu?' })).toBeNull();
    });

    it('Enter trong ô mật khẩu gửi biểu mẫu (nút gửi là submit của form)', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, text: jest.fn().mockResolvedValue(JSON.stringify({ redirectTo: '/dashboard' })) });
      render(<LoginForm portal="tenant" />);
      fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), { target: { value: 'a@savina.com' } });
      fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'valid-password' } });
      const form = screen.getByLabelText('Mật khẩu').closest('form') as HTMLFormElement;
      expect((screen.getByRole('button', { name: 'Đăng nhập' }) as HTMLButtonElement).type).toBe('submit');
      fireEvent.submit(form);
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));
    });

    it.each(['tenant', 'platform'] as const)('có liên kết tới trang công khai Chính sách riêng tư (/privacy) và Điều khoản sử dụng (/terms) — %s', (portal) => {
      render(<LoginForm portal={portal} />);
      expect(screen.getByRole('link', { name: 'Chính sách riêng tư' }).getAttribute('href')).toBe('/privacy');
      expect(screen.getByRole('link', { name: 'Điều khoản sử dụng' }).getAttribute('href')).toBe('/terms');
    });

    it('bản xem trước: không thao tác được, không gửi đăng nhập, không phục hồi phiên', () => {
      global.fetch = jest.fn();
      const { container } = render(<LoginForm portal="tenant" assistantInvite previewHeight={720} />);
      const main = container.querySelector('main') as HTMLElement;
      expect(main.hasAttribute('inert')).toBe(true);
      fireEvent.submit(main.querySelector('form') as HTMLFormElement);
      expect(global.fetch).not.toHaveBeenCalled();
      expect(screen.queryByRole('complementary')).toBeNull();
    });
  });
});


describe('LoginForm: khách hàng đăng nhập ở CÙNG ô với nhân viên (số điện thoại + mật khẩu)', () => {
  const HANDOFF = 'https://connect.svndts.com/dang-nhap#ma-mot-lan';
  const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, text: jest.fn().mockResolvedValue(JSON.stringify(body)) });
  const fill = (identifier: string, password = 'matkhau-1') => {
    fireEvent.change(screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại'), { target: { value: identifier } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: password } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
  };
  const calls = (fetchMock: jest.Mock) => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), body: JSON.parse(String((init as RequestInit).body)) }));
  let assign: jest.SpyInstance;

  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
    assign = jest.spyOn(browserNavigation, 'assign').mockImplementation(() => undefined);
  });
  afterEach(() => assign.mockRestore());

  it('gõ số điện thoại: gọi đăng nhập của khách (handoff) và chuyển sang cổng khách; không gọi đăng nhập nhân viên', async () => {
    const fetchMock = jest.fn().mockResolvedValue(reply(200, { handoffUrl: HANDOFF }));
    global.fetch = fetchMock;
    render(<LoginForm portal="tenant" />);
    expect((screen.getByLabelText('Tên đăng nhập, email hoặc số điện thoại') as HTMLInputElement).placeholder).toBe('Email, tên đăng nhập hoặc số điện thoại (khách hàng)');
    fill(' 0901 234 567 ');
    await waitFor(() => expect(assign).toHaveBeenCalledWith(HANDOFF));
    expect(calls(fetchMock)).toEqual([{ url: CUSTOMER_LOGIN_URL, body: { phone: '0901 234 567', password: 'matkhau-1', handoff: true } }]);
    expect(replace).not.toHaveBeenCalled();
  });

  it('một tài khoản cho mọi doanh nghiệp: không hỏi chọn doanh nghiệp ở trang ERP; gửi kèm mã Turnstile, phản hồi không có link hợp lệ thì báo lỗi', async () => {
    mockTokenSeq = 0;
    const fetchMock = jest.fn().mockResolvedValueOnce(reply(200, { handoffUrl: 'javascript:alert(1)' })).mockResolvedValueOnce(reply(200, { handoffUrl: HANDOFF }));
    global.fetch = fetchMock;
    render(<LoginForm portal="tenant" captcha={{ provider: 'turnstile', siteKey: 'site-key', action: 'login' }} />);
    fill('+84901234567');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Phản hồi đăng nhập không hợp lệ'));
    expect(screen.queryByRole('group', { name: 'Chọn doanh nghiệp' })).toBeNull();
    expect(calls(fetchMock)[0]).toEqual({ url: CUSTOMER_LOGIN_URL, body: { phone: '+84901234567', password: 'matkhau-1', handoff: true, captchaToken: 'token-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(HANDOFF));
  });

  it('sai mật khẩu: thử thêm như tài khoản nhân viên, vẫn sai thì báo lỗi của khách ở ô lỗi và dòng "Quên mật khẩu?" cho khách', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(reply(401, { message: 'Số điện thoại hoặc mật khẩu không đúng.' }))
      .mockResolvedValueOnce(reply(401, { message: 'Email hoặc mật khẩu không chính xác.' }));
    global.fetch = fetchMock;
    render(<LoginForm portal="tenant" />);
    fill('0901234567', 'sai-mat-khau');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Số điện thoại hoặc mật khẩu không đúng.'));
    expect(screen.getByText(CUSTOMER_FORGOT_HINT)).toBeTruthy();
    expect(calls(fetchMock).map((call) => call.url)).toEqual([CUSTOMER_LOGIN_URL, '/api/auth/v1/login']);
    expect(calls(fetchMock)[1].body).toMatchObject({ email: '0901234567', password: 'sai-mat-khau', portal: 'tenant' });
    expect(assign).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }));
    expect(screen.getByRole('status').textContent).toContain('link vào lại');
  });

  it('tên đăng nhập nhân viên toàn chữ số vẫn đăng nhập như cũ (đường khách 401 thì thử nhân viên)', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(reply(401, { message: 'Số điện thoại hoặc mật khẩu không đúng.' })).mockResolvedValueOnce(reply(200, { redirectTo: '/dashboard' }));
    global.fetch = fetchMock;
    render(<LoginForm portal="tenant" />);
    fill('123456789');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('khách bị giới hạn/khoá (429): báo đúng câu của máy chủ, không thử đăng nhập nhân viên', async () => {
    const fetchMock = jest.fn().mockResolvedValue(reply(429, { message: 'Bạn thử quá nhiều lần, vui lòng đợi ít phút.' }));
    global.fetch = fetchMock;
    render(<LoginForm portal="tenant" />);
    fill('0901234567');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Bạn thử quá nhiều lần'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('email và trang quản trị nền tảng: đường đăng nhập nhân viên như cũ', async () => {
    const fetchMock = jest.fn().mockResolvedValue(reply(200, { redirectTo: '/platform' }));
    global.fetch = fetchMock;
    render(<LoginForm portal="platform" />);
    fireEvent.change(screen.getByLabelText('Tên đăng nhập hoặc email'), { target: { value: '0901234567' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/platform'));
    expect(calls(fetchMock).map((call) => call.url)).toEqual(['/api/auth/v1/login']);
  });

  it('chỉ chuyển tới link http(s) hợp lệ', () => {
    expect(safeHandoffUrl(HANDOFF)).toBe(HANDOFF);
    expect(safeHandoffUrl('javascript:alert(1)')).toBeNull();
    expect(safeHandoffUrl('/dang-nhap#x')).toBeNull();
    expect(safeHandoffUrl(undefined)).toBeNull();
  });
});
