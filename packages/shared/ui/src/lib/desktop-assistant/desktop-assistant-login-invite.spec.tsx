import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DesktopAssistantLoginInvite } from './desktop-assistant-login-invite';
import { GUEST_INVITE_ID, clearDeviceMark, inviteSuppressed, readInviteState, writeDeviceMark } from './assistant-invite-model';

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
    const card = await screen.findByRole('complementary', { name: 'Lời mời cài trợ lý' });
    expect(card.className).toMatch(/inline/);
    expect(card.textContent).toContain('Trợ lý desktop ERP');
    expect(card.textContent).toContain('Chat và nhận thông báo ngay trên màn hình, không cần mở trình duyệt.');
    // Chỉ hỏi "cài không": hai nút.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Cài trợ lý', 'Để sau']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('không hiện trên macOS/điện thoại, hay khi trình duyệt có dấu máy (máy này đã có trợ lý); cờ cũ bị xoá', async () => {
    const { unmount } = mount({ userAgent: MAC });
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    unmount();

    writeDeviceMark('dddddddd-0000-4000-8000-00000000000d');
    const second = mount();
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    second.unmount();
    clearDeviceMark();

    // Cờ cũ (xấp xỉ theo tài khoản) không còn chặn thẻ, và bị xoá.
    window.localStorage.setItem('ep-desktop-assistant-linked', '1');
    mount();
    expect(await screen.findByRole('complementary')).toBeTruthy();
    expect(window.localStorage.getItem('ep-desktop-assistant-linked')).toBeNull();
  });

  it('"Đồng ý cài trợ lý": HEAD đường tải chung (không mã) rồi tải đúng đường đó; hiện 3 bước, bước 3 là xác nhận trong trình duyệt, không dò thiết bị', async () => {
    const startDownload = jest.fn();
    mount({ startDownload });
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
    const steps = await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    expect(steps.querySelectorAll('li')).toHaveLength(3);
    expect(startDownload).toHaveBeenCalledTimes(1);
    expect(startDownload).toHaveBeenCalledWith('/api/auth/v1/desktop/installer');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/v1/desktop/installer');
    expect(init.method).toBe('HEAD');
    expect(url).not.toMatch(/code=/);
    expect(screen.getByText(/bấm Giữ/)).toBeTruthy();
    expect(screen.getByText(/Thông tin thêm → Vẫn chạy/)).toBeTruthy();
    expect(screen.getByText('Bấm Đồng ý trên trình duyệt')).toBeTruthy();
    const trouble = screen.getByText('Gặp sự cố?').closest('details') as HTMLElement;
    expect(trouble.querySelector('a[href="/api/auth/v1/desktop/installer"]')).toBeTruthy();
    expect(trouble.querySelector('a[href^="svnerp-assistant"]')).toBeNull();
    // Không có bước dò thiết bị (chưa đăng nhập): chỉ đúng một lần gọi mạng (HEAD).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bấm Cài trợ lý không tính là ẩn 2 ngày: chỉ ẩn 30 phút (đang cài), chưa có trợ lý thì sau đó mời lại', async () => {
    const { unmount } = mount({ startDownload: jest.fn() });
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
    await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    const state = readInviteState(GUEST_INVITE_ID);
    expect(inviteSuppressed(state, Date.now() + 10 * 60_000)).toBe(true);
    expect(inviteSuppressed(state, Date.now() + 31 * 60_000)).toBe(false);
    expect(inviteSuppressed(state, Date.now() + DAY)).toBe(false);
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
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
    expect(startDownload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    expect(inviteSuppressed(readInviteState(GUEST_INVITE_ID), Date.now() + 2 * DAY)).toBe(false);
  });

  it('lượt kiểm đường tải bị huỷ hoặc mất mạng: vẫn tải thẳng bộ cài chung', async () => {
    fetchMock.mockRejectedValue(new DOMException('Đã huỷ', 'AbortError'));
    const startDownload = jest.fn();
    mount({ startDownload });
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
    await waitFor(() => expect(startDownload).toHaveBeenCalledWith('/api/auth/v1/desktop/installer'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('bấm cài lần nữa trong lúc đang chuẩn bị: bỏ qua (một lượt kiểm, một lần tải)', async () => {
    let release!: () => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => { release = () => resolve(reply(200)); }));
    const startDownload = jest.fn();
    mount({ startDownload });
    const install = await screen.findByRole('button', { name: 'Cài trợ lý' });
    fireEvent.click(install);
    fireEvent.click(install);
    await act(async () => {
      release();
    });
    await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('đang trong luồng liên kết (next tới trang trợ lý): không mời cài lại', async () => {
    window.history.pushState({}, '', '/login?next=%2Faccount%2Fdesktop-assistant%3Fcode%3DABCD-2345');
    try {
      mount();
      await act(async () => undefined);
      expect(screen.queryByRole('complementary')).toBeNull();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('"Để sau" ẩn 2 ngày, hiện dòng chỉ chỗ cài ngay (trang đăng nhập không có menu Tài khoản nên nhắc đăng nhập trước)', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Để sau' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Sẽ hỏi lại sau 2 ngày.');
    const state = readInviteState(GUEST_INVITE_ID);
    expect(inviteSuppressed(state, Date.now() + DAY)).toBe(true);
    expect(inviteSuppressed(state, Date.now() + 2 * DAY + 1000)).toBe(false);
  });

  it('không bấm gì thì lần sau vẫn hiện; lựa chọn của khách không dính sang người dùng đã đăng nhập', async () => {
    const { unmount } = mount();
    await screen.findByRole('complementary');
    unmount();
    mount();
    expect(await screen.findByRole('complementary')).toBeTruthy();
    expect(window.localStorage.getItem('ep-desktop-assistant-invite:u1')).toBeNull();
    await waitFor(() => undefined);
  });
});
