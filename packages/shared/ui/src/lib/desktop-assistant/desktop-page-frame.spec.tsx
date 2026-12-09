/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DesktopPageFrame } from './desktop-page-frame';

const mockAuthFetch = jest.fn();
jest.mock('../auth-fetch', () => ({ authFetch: (...args: unknown[]) => mockAuthFetch(...args) }));

const reply = (status: number, body?: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const posted: Array<Record<string, unknown>> = [];

function installHost() {
  (window as unknown as { chrome?: unknown }).chrome = {
    webview: { postMessage: (message: Record<string, unknown>) => posted.push(message), addEventListener: jest.fn(), removeEventListener: jest.fn() },
  };
}

beforeEach(() => {
  mockAuthFetch.mockReset();
  posted.length = 0;
});
afterEach(() => {
  delete (window as unknown as { chrome?: unknown }).chrome;
  document.documentElement.removeAttribute('data-ep-desktop');
});

const frame = (props: Partial<Parameters<typeof DesktopPageFrame>[0]> = {}) =>
  render(
    <DesktopPageFrame path="/desktop/lich" search="?embed=1" title="Lịch" {...props}>
      {({ principal }) => <p>Xin chào {principal.userId}</p>}
    </DesktopPageFrame>,
  );

describe('DesktopPageFrame', () => {
  it('trong trợ lý: gắn dấu nhúng, mở màn con khi phiên hợp lệ và báo ready đúng một lần', async () => {
    installHost();
    mockAuthFetch.mockResolvedValue(reply(200, { kind: 'tenant-user', userId: 'u-1', permissions: [] }));
    frame();
    expect(await screen.findByText('Xin chào u-1')).toBeTruthy();
    expect(document.documentElement.getAttribute('data-ep-desktop')).toBe('1');
    expect(posted.filter((message) => message['type'] === 'ready')).toHaveLength(1);
  });

  it('trình duyệt thường: dùng được, không gắn dấu nhúng, không gửi gì cho app', async () => {
    mockAuthFetch.mockResolvedValue(reply(200, { kind: 'tenant-user', userId: 'u-2' }));
    frame();
    expect(await screen.findByText('Xin chào u-2')).toBeTruthy();
    expect(document.documentElement.getAttribute('data-ep-desktop')).toBeNull();
    expect(posted).toEqual([]);
  });

  it('401: trong trợ lý báo session-expired một lần, không có nút đăng nhập; trình duyệt có nút quay về đúng trang', async () => {
    installHost();
    mockAuthFetch.mockResolvedValue(reply(401));
    const first = frame();
    expect(await screen.findByText('Phiên đăng nhập đã hết hạn')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Đăng nhập lại' })).toBeNull();
    expect(posted.filter((message) => message['type'] === 'session-expired')).toHaveLength(1);
    first.unmount();
    delete (window as unknown as { chrome?: unknown }).chrome;
    frame();
    const link = await screen.findByRole('link', { name: 'Đăng nhập lại' });
    expect(link.getAttribute('href')).toBe(`/login?next=${encodeURIComponent('/desktop/lich?embed=1')}`);
  });

  it('không phải người dùng doanh nghiệp hoặc không được phép: báo câu tiếng Việt, có nút thử lại', async () => {
    mockAuthFetch.mockResolvedValue(reply(200, { kind: 'platform-admin' }));
    frame();
    expect(await screen.findByText('Khu này dành cho người dùng doanh nghiệp.')).toBeTruthy();
    mockAuthFetch.mockResolvedValue(reply(200, { kind: 'tenant-user', userId: 'u-3' }));
    frame({ allow: () => 'Bạn không có quyền xem Lịch biểu.' });
    expect(await screen.findByText('Bạn không có quyền xem Lịch biểu.')).toBeTruthy();
  });

  it('lỗi máy chủ: hiện lỗi và thử lại được', async () => {
    mockAuthFetch.mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(200, { kind: 'tenant-user', userId: 'u-4' }));
    frame();
    expect(await screen.findByText('Không tải được thông tin đăng nhập.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    });
    await waitFor(() => expect(screen.getByText('Xin chào u-4')).toBeTruthy());
  });

  it('màn con có khung phân hệ riêng (ownsBridge=false): frame không báo ready trùng', async () => {
    installHost();
    mockAuthFetch.mockResolvedValue(reply(200, { kind: 'tenant-user', userId: 'u-5' }));
    frame({ ownsBridge: false, flush: true });
    expect(await screen.findByText('Xin chào u-5')).toBeTruthy();
    expect(posted.filter((message) => message['type'] === 'ready')).toHaveLength(0);
  });
});
