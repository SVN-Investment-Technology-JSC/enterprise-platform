/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomerPortalApp } from './customer-app';

jest.mock('./customer-notify', () => ({ NotifyPrefs: () => null, NotifyPrompt: () => null }));
jest.mock('./connect-api', () => ({
  ConnectApiError: class extends Error {},
  createBackend: jest.fn(),
  customerApi: { portal: jest.fn(), startGuest: jest.fn() },
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { customerApi } = require('./connect-api') as { customerApi: { portal: jest.Mock; startGuest: jest.Mock } };

const info = (over: Record<string, unknown> = {}) => ({
  tenantCode: 'cty-a', tenantName: 'Công ty A', logoUrl: null, channels: { zalo: false }, captchaSiteKey: null,
  invitation: { kind: 'tenant', label: 'Anh Nam', inviteeName: 'Anh Nam', prepared: true },
  app: { name: 'SVN ERP', iosUrl: 'https://apps.apple.com/vn/app/svn-erp/id1', androidUrl: 'https://play.google.com/store/apps/details?id=x', androidPackage: null },
  ...over,
});

describe('Trang đích của khách (link/QR)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete (window as unknown as { turnstile?: unknown }).turnstile;
  });

  it('không cấu hình Turnstile: "Bắt đầu chat" dùng được ngay và không gửi token; hiện nút cửa hàng ở máy tính', async () => {
    customerApi.portal.mockResolvedValue(info());
    customerApi.startGuest.mockResolvedValue({});
    const navigate = jest.fn();
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={navigate} />);
    const start = await screen.findByRole('button', { name: 'Bắt đầu chat' });
    expect(screen.queryByTestId('turnstile')).toBeNull();
    expect(screen.getByText('CH Play')).toBeTruthy();
    expect(screen.getByText('App Store')).toBeTruthy();
    expect(screen.getByText(/mở lại link hoặc quét lại QR/)).toBeTruthy();
    fireEvent.click(start);
    await waitFor(() => expect(customerApi.startGuest).toHaveBeenCalledWith({ tenantCode: 'cty-a', invitationCode: 'code', displayName: 'Anh Nam' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cty-a'));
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
