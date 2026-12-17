/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomerPortalApp, deviceKind, openAppHref } from './customer-app';

jest.mock('./customer-notify', () => ({ NotifyPrefs: () => null, NotifyPrompt: () => null }));
jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('./connect-api', () => ({
  ConnectApiError: class extends Error {},
  createBackend: jest.fn(),
  customerApi: { portal: jest.fn(), startGuest: jest.fn() },
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { customerApi } = require('./connect-api') as { customerApi: { portal: jest.Mock; startGuest: jest.Mock } };

const info = (over: Record<string, unknown> = {}) => ({
  tenantCode: 'cty-a', tenantName: 'Công ty A', logoUrl: null, channels: { zalo: false }, captchaSiteKey: null,
  invitation: { kind: 'tenant', label: 'Anh Nam', inviteeName: 'Anh Nam', prepared: true, inviterName: 'Hồ Thọ' },
  app: { name: 'SVN ERP', iosUrl: 'https://apps.apple.com/vn/app/svn-erp/id1', androidUrl: 'https://play.google.com/store/apps/details?id=x', androidPackage: 'com.savina.enterprise.platform' },
  ...over,
});

describe('Trang đích của khách (link/QR)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete (window as unknown as { turnstile?: unknown }).turnstile;
  });

  it('máy tính: tên doanh nghiệp + "<nhân viên> mời bạn trò chuyện", QR để quét bằng điện thoại, "Chat trên trình duyệt" mở ô Bắt đầu chat (không Turnstile thì không gửi token)', async () => {
    customerApi.portal.mockResolvedValue(info());
    customerApi.startGuest.mockResolvedValue({});
    const navigate = jest.fn();
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={navigate} />);
    expect(await screen.findByText('Hồ Thọ mời bạn trò chuyện')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Công ty A' })).toBeTruthy();
    expect(screen.getByText('App Store')).toBeTruthy();
    expect(screen.getByText('CH Play')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bắt đầu chat' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat trên trình duyệt' }));
    const start = await screen.findByRole('button', { name: 'Bắt đầu chat' });
    expect(screen.queryByTestId('turnstile')).toBeNull();
    fireEvent.click(start);
    await waitFor(() => expect(customerApi.startGuest).toHaveBeenCalledWith({ tenantCode: 'cty-a', invitationCode: 'code', displayName: 'Anh Nam' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cty-a'));
  });

  it('điện thoại: nút chính "Tải app" đúng cửa hàng theo máy, "Đã có app? Mở app" mở đúng lời mời (Android intent có gói, iOS link https), chat tạm là đường phụ', () => {
    const app = info().app as never;
    expect(deviceKind('Mozilla/5.0 (Linux; Android 14; SM-S918B)')).toBe('android');
    expect(deviceKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(deviceKind('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
    expect(openAppHref('android', 'https://connect.svndts.com/cty-a/moi/abc', app)).toBe('intent://connect.svndts.com/cty-a/moi/abc#Intent;scheme=https;package=com.savina.enterprise.platform;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dx;end');
    expect(openAppHref('ios', 'https://connect.svndts.com/cty-a/moi/abc', app)).toBe('https://connect.svndts.com/cty-a/moi/abc');
    expect(openAppHref('desktop', 'https://connect.svndts.com/cty-a/moi/abc', app)).toBeNull();
  });

  it('điện thoại Android: hiện Tải app (CH Play), Mở app, Chat tạm trên trình duyệt', async () => {
    const ua = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile');
    customerApi.portal.mockResolvedValue(info());
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={jest.fn()} />);
    const download = await screen.findByRole('link', { name: /Tải app SVN ERP/ });
    expect(download.getAttribute('href')).toBe('https://play.google.com/store/apps/details?id=x');
    expect(screen.getByRole('link', { name: /Đã có app\? Mở app/ }).getAttribute('href')).toMatch(/^intent:\/\/.+package=com\.savina\.enterprise\.platform;/);
    fireEvent.click(screen.getByRole('button', { name: 'Chat tạm trên trình duyệt' }));
    expect(await screen.findByRole('button', { name: 'Bắt đầu chat' })).toBeTruthy();
    ua.mockRestore();
  });

  it('có khoá Turnstile: nút khoá tới khi có token, rồi gửi token cho máy chủ; token hết hạn thì khoá lại', async () => {
    let callbacks: { callback: (t: string) => void; 'expired-callback': () => void } | undefined;
    (window as unknown as { turnstile: unknown }).turnstile = {
      render: (_el: HTMLElement, options: { callback: (t: string) => void; 'expired-callback': () => void }) => {
        callbacks = options;
        return 'w1';
      },
      remove: jest.fn(),
    };
    customerApi.portal.mockResolvedValue(info({ captchaSiteKey: '0xSITE' }));
    customerApi.startGuest.mockResolvedValue({});
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Chat trên trình duyệt' }));
    const start = (await screen.findByRole('button', { name: 'Bắt đầu chat' })) as HTMLButtonElement;
    await waitFor(() => expect(callbacks).toBeDefined());
    expect(start.disabled).toBe(true);
    act(() => callbacks?.callback('tok-123'));
    expect(start.disabled).toBe(false);
    act(() => callbacks?.['expired-callback']());
    expect(start.disabled).toBe(true);
    act(() => callbacks?.callback('tok-456'));
    fireEvent.click(start);
    await waitFor(() => expect(customerApi.startGuest).toHaveBeenCalledWith(expect.objectContaining({ captchaToken: 'tok-456' })));
  });

  it('link hết hạn: báo ngắn, không có nút bắt đầu', async () => {
    customerApi.portal.mockResolvedValue(info({ invitation: null }));
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="x" navigate={jest.fn()} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bắt đầu chat' })).toBeNull();
  });
});
