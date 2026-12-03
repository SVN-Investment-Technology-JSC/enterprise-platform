import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DesktopAssistantLoginInvite } from './desktop-assistant-login-invite';
import { GUEST_INVITE_ID, inviteSuppressed, markBrowserLinked, readInviteState } from './assistant-invite-model';

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
const DAY = 24 * 60 * 60 * 1000;

function reply(status: number): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => ({}) } as Response;
}

describe('DesktopAssistantLoginInvite (trang đăng nhập)', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    fetchMock = jest.fn().mockResolvedValue(reply(200));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const mount = (props: Partial<React.ComponentProps<typeof DesktopAssistantLoginInvite>> = {}) =>
    render(<DesktopAssistantLoginInvite userAgent={WINDOWS} delayMs={0} {...props} />);

  it('hiện trên Windows máy tính, nằm trong luồng (không nổi), mô tả đúng và không gọi máy chủ khi chưa bấm', async () => {
    mount();
    const card = await screen.findByRole('complementary', { name: 'Lời mời cài trợ lý thông báo' });
    expect(card.className).toMatch(/inline/);
    expect(card.textContent).toMatch(/Khi bạn không mở trình duyệt hay ERP, trợ lý vẫn báo ngay trên màn hình Windows/);
    expect(screen.getByRole('button', { name: 'Đồng ý cài trợ lý' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Để sau' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Không cần' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('không hiện trên macOS/điện thoại hay khi trình duyệt này đã có người liên kết', async () => {
    const { unmount } = mount({ userAgent: MAC });
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    unmount();

    markBrowserLinked(true);
    const second = mount();
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    second.unmount();
    markBrowserLinked(false);
  });

  it('"Đồng ý cài trợ lý": HEAD đường tải chung (không mã) rồi tải đúng đường đó; hiện 3 bước, bước 3 là xác nhận trong trình duyệt, không dò thiết bị', async () => {
    const startDownload = jest.fn();
    mount({ startDownload });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    const steps = await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    expect(steps.querySelectorAll('li')).toHaveLength(3);
    expect(startDownload).toHaveBeenCalledTimes(1);
    expect(startDownload).toHaveBeenCalledWith('/api/auth/v1/desktop/installer');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/v1/desktop/installer');
    expect(init.method).toBe('HEAD');
    expect(url).not.toMatch(/code=/);
    expect(screen.getByText(/bấm "Giữ"/)).toBeTruthy();
    expect(screen.getByText(/Windows đã bảo vệ PC của bạn/)).toBeTruthy();
    expect(screen.getByText(/Trợ lý sẽ tự mở trang xác nhận trong trình duyệt/)).toBeTruthy();
    expect(screen.getByText(/Đăng nhập \(nếu được hỏi\) rồi bấm "Đồng ý"/)).toBeTruthy();
    const trouble = screen.getByText('Gặp sự cố?').closest('details') as HTMLElement;
    expect(trouble.querySelector('a[href="/api/auth/v1/desktop/installer"]')).toBeTruthy();
    expect(trouble.querySelector('a[href^="svnerp-assistant"]')).toBeNull();
    // Không có bước dò thiết bị (chưa đăng nhập): chỉ đúng một lần gọi mạng (HEAD).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('đã bấm "Đồng ý cài" thì ẩn 7 ngày: tải lại trang không hiện', async () => {
    const { unmount } = mount({ startDownload: jest.fn() });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    const state = readInviteState(GUEST_INVITE_ID);
    expect(inviteSuppressed(state, Date.now() + 6 * DAY)).toBe(true);
    expect(inviteSuppressed(state, Date.now() + 7 * DAY + 1000)).toBe(false);
    unmount();
    mount();
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it.each([
    [404, /Không tìm thấy bộ cài/],
    [503, /quản trị viên/],
    [429, /quá nhiều lần/],
  ])('đường tải trả %i: báo lỗi thân thiện, không tải, không ẩn 7 ngày, cho thử lại', async (status, message) => {
    fetchMock.mockResolvedValue(reply(status));
    const startDownload = jest.fn();
    mount({ startDownload });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
    expect(startDownload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    expect(inviteSuppressed(readInviteState(GUEST_INVITE_ID), Date.now() + 2 * DAY)).toBe(false);
  });

  it('mạng đứt: báo lỗi mạng, không tải', async () => {
    fetchMock.mockRejectedValue(new Error('mạng'));
    const startDownload = jest.fn();
    mount({ startDownload });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Kiểm tra mạng/);
    expect(startDownload).not.toHaveBeenCalled();
  });

  it('"Để sau" ẩn 3 ngày, "Không cần" ẩn 7 ngày; mỗi lần hiện dòng chỉ chỗ cài lại (không có menu Tài khoản ở trang đăng nhập)', async () => {
    const { unmount } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Để sau' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/hỏi lại sau 3 ngày/);
    expect(screen.getByRole('status').textContent).toMatch(/đăng nhập rồi vào Tài khoản → Trợ lý thông báo cho Windows/);
    let state = readInviteState(GUEST_INVITE_ID);
    expect(inviteSuppressed(state, Date.now() + 2 * DAY)).toBe(true);
    expect(inviteSuppressed(state, Date.now() + 3 * DAY + 1000)).toBe(false);
    unmount();

    window.localStorage.clear();
    const second = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Không cần' }));
    expect(screen.getByRole('status').textContent).toMatch(/hỏi lại sau 7 ngày/);
    state = readInviteState(GUEST_INVITE_ID);
    expect(inviteSuppressed(state, Date.now() + 6 * DAY)).toBe(true);
    expect(inviteSuppressed(state, Date.now() + 7 * DAY + 1000)).toBe(false);
    second.unmount();
  });

  it('không bấm gì thì chỉ hiện lại sau 24 giờ; lựa chọn của khách không dính sang người dùng đã đăng nhập', async () => {
    const { unmount } = mount();
    await screen.findByRole('complementary');
    unmount();
    mount();
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    const state = readInviteState(GUEST_INVITE_ID);
    expect(inviteSuppressed(state, Date.now() + 23 * 60 * 60 * 1000)).toBe(true);
    expect(inviteSuppressed(state, Date.now() + DAY + 1000)).toBe(false);
    expect(window.localStorage.getItem('ep-desktop-assistant-invite:u1')).toBeNull();
    await waitFor(() => undefined);
  });
});
