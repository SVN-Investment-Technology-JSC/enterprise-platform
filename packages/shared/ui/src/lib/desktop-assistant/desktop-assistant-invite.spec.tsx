import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DesktopAssistantInvite } from './desktop-assistant-invite';
import { inviteSuppressed, isBrowserLinked, markBrowserLinked, readInviteState } from './assistant-invite-model';

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';

function reply(status: number, body?: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe('DesktopAssistantInvite', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    fetchMock = jest.fn().mockResolvedValue(reply(200, []));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const mount = (props: Partial<React.ComponentProps<typeof DesktopAssistantInvite>> = {}) =>
    render(<DesktopAssistantInvite userId="u1" userAgent={WINDOWS} delayMs={0} {...props} />);

  it('hiện lời mời khi là Windows và chưa liên kết máy nào, có nút Đồng ý cài trợ lý và liên kết tìm hiểu thêm', async () => {
    mount();
    expect(await screen.findByRole('complementary', { name: 'Lời mời cài trợ lý thông báo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Đồng ý cài trợ lý' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Tìm hiểu thêm' }).getAttribute('href')).toBe('/account/desktop-assistant');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/auth/v1/desktop/devices');
  });

  it('không hiện và không gọi máy chủ khi không phải Windows hay chưa biết người dùng', async () => {
    const { unmount } = mount({ userAgent: MAC });
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    unmount();
    mount({ userId: undefined });
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('không hiện khi đã có máy liên kết, và nhớ trong phiên để không hỏi lại', async () => {
    fetchMock.mockResolvedValue(reply(200, [{ id: 'd1', createdAt: '2026-12-01T00:00:00Z' }]));
    const { unmount } = mount();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    unmount();
    mount();
    await act(async () => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('không hiện và không báo lỗi khi máy chủ lỗi hoặc chưa có API; trong phiên không hỏi lại', async () => {
    fetchMock.mockResolvedValue(reply(404));
    const { unmount } = mount();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();
    mount();
    await act(async () => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('chỉ có hai nút: Đồng ý cài trợ lý và Để sau; mô tả nói về chat và thông báo', async () => {
    mount();
    const card = await screen.findByRole('complementary');
    expect(screen.queryByRole('button', { name: 'Không cần' })).toBeNull();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Đồng ý cài trợ lý', 'Để sau', 'Chuyển trợ lý sang tài khoản này']);
    expect(card.textContent).toMatch(/biểu tượng nổi trên màn hình Windows/);
    expect(card.textContent).toMatch(/chat nội bộ và chat công việc \(đầy đủ như web: tệp, ảnh,\s+đính kèm\)/);
    expect(card.textContent).toMatch(/xem thông báo hệ thống, không cần mở trình duyệt/);
  });

  it('"Để sau" ẩn 2 ngày, hiện dòng nhắc chỗ cài ngay; lần sau không hiện và không hỏi máy chủ; qua 2 ngày thì hỏi lại', async () => {
    const { unmount } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Để sau' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/^Sẽ hỏi lại sau 2 ngày\. Muốn cài ngay: Tài khoản → Trợ lý SVN ERP\.$/);
    expect(screen.getByRole('link', { name: 'Tài khoản → Trợ lý SVN ERP' }).getAttribute('href')).toBe('/account/desktop-assistant');
    const state = readInviteState('u1');
    expect(inviteSuppressed(state, Date.now() + 47 * 60 * 60 * 1000)).toBe(true);
    expect(inviteSuppressed(state, Date.now() + 49 * 60 * 60 * 1000)).toBe(false);
    unmount();
    fetchMock.mockClear();
    mount();
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('bỏ qua thẻ (không bấm gì): trong 2 ngày không hiện lại, qua 2 ngày thì hỏi lại', async () => {
    const { unmount } = mount();
    expect(await screen.findByRole('complementary')).toBeTruthy();
    unmount();
    window.sessionStorage.clear(); // trang mới (phân hệ khác là một ứng dụng web riêng, phiên tab mới)
    fetchMock.mockClear();
    const dayLater = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    try {
      const again = mount();
      await act(async () => undefined);
      expect(screen.queryByRole('complementary')).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      again.unmount();
    } finally {
      dayLater.mockRestore();
    }

    const later = Date.now() + 49 * 60 * 60 * 1000;
    const spy = jest.spyOn(Date, 'now').mockReturnValue(later);
    try {
      mount();
      expect(await screen.findByRole('complementary')).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });

  it('không hiện ở trang cài trợ lý (đã ở đúng chỗ)', async () => {
    window.history.pushState({}, '', '/account/desktop-assistant?code=WXYZ-2345');
    mount();
    await act(async () => undefined);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    window.history.pushState({}, '', '/');
  });

  it('"Đồng ý cài trợ lý": xin mã một lần, thăm dò đường tải, tải bằng đường có mã, hiện 3 bước; dự phòng nằm trong "Gặp sự cố?"', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
      if (url.includes('/desktop/installer')) return reply(200);
      return reply(200, []);
    });
    const startDownload = jest.fn();
    mount({ install: { startDownload, pollMs: 50 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    const steps = await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    expect(startDownload).toHaveBeenCalledTimes(1);
    expect(startDownload).toHaveBeenCalledWith('/api/auth/v1/desktop/installer?code=dc-1');
    expect(steps.querySelectorAll('li')).toHaveLength(3);
    expect(screen.getByText(/Windows đã bảo vệ PC của bạn/)).toBeTruthy();
    expect(screen.getByText(/bấm "Giữ"/)).toBeTruthy();
    // Phương án dự phòng chỉ là liên kết để người dùng tự bấm, không nằm trong luồng chính.
    expect(steps.textContent).not.toMatch(/Mở trợ lý để hoàn tất/);
    const trouble = screen.getByText('Gặp sự cố?').closest('details') as HTMLElement;
    expect(trouble.querySelector('a[href="svnerp-assistant://link?code=dc-1"]')).toBeTruthy();
    expect(trouble.querySelector('a[href="/api/auth/v1/desktop/installer?code=dc-1"]')).toBeTruthy();
    expect(trouble.querySelector('a[href="/account/desktop-assistant"]')).toBeTruthy();
    const head = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'HEAD');
    expect(head).toHaveLength(1);
    const postCalls = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
    expect(postCalls).toHaveLength(1);
  });

  it.each([
    [404, /hết hạn/],
    [503, /quản trị viên/],
  ])('đường tải trả %i: báo lỗi thân thiện, không tải, không hỏi máy mới, cho thử lại', async (status, message) => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
      if (url.includes('/desktop/installer')) return reply(status);
      return reply(200, []);
    });
    const startDownload = jest.fn();
    mount({ install: { startDownload, pollMs: 20 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
    expect(startDownload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    const listCalls = fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/devices') && !(init as RequestInit | undefined)?.method).length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/devices') && !(init as RequestInit | undefined)?.method).length).toBe(listCalls);
  });

  it('mạng đứt khi thăm dò đường tải: báo lỗi mạng, không tải', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
      if (init?.method === 'HEAD') throw new Error('mạng');
      return reply(200, []);
    });
    const startDownload = jest.fn();
    mount({ install: { startDownload, pollMs: 50 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Kiểm tra mạng/);
    expect(startDownload).not.toHaveBeenCalled();
  });

  it('thấy máy mới thì báo "Đã liên kết", nhớ trong phiên để không mời lại', async () => {
    let linked = false;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
      if (url.includes('/desktop/installer')) return reply(200);
      return reply(200, linked ? [{ id: 'moi', deviceName: 'DESKTOP-AB12', createdAt: new Date().toISOString() }] : []);
    });
    mount({ install: { startDownload: jest.fn(), pollMs: 20 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    linked = true;
    expect(await screen.findByText('Đã liên kết máy DESKTOP-AB12')).toBeTruthy();
    expect(window.sessionStorage.getItem('ep-desktop-assistant-devices:u1')).toBe('yes');
  });

  it('xin mã lỗi thì báo lỗi, không tải bộ cài, cho thử lại', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/link-codes')) return reply(429);
      return reply(200, []);
    });
    const startDownload = jest.fn();
    mount({ install: { startDownload, pollMs: 50 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý cài trợ lý' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/quá nhiều lần/);
    expect(startDownload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
  });

  it('thấy đã có máy liên kết thì ghi cờ toàn trình duyệt cho thẻ ở trang đăng nhập; hết máy thì gỡ cờ', async () => {
    fetchMock.mockResolvedValue(reply(200, [{ id: 'd1', createdAt: '2026-12-01T00:00:00Z' }]));
    const { unmount } = mount();
    await waitFor(() => expect(isBrowserLinked()).toBe(true));
    unmount();

    window.sessionStorage.clear();
    fetchMock.mockResolvedValue(reply(200, []));
    mount();
    expect(await screen.findByRole('complementary')).toBeTruthy();
    expect(isBrowserLinked()).toBe(false);
    markBrowserLinked(false);
  });

  describe('chuyển trợ lý sang tài khoản này', () => {
    const linkCodes = (postCalls: unknown[]) => async (url: string, init?: RequestInit) => {
      if (url.endsWith('/link-codes')) {
        postCalls.push(init);
        return reply(201, { deviceCode: 'dc-sw', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-sw' });
      }
      return reply(200, []);
    };

    it('thẻ có dòng phụ "Máy này đã có trợ lý?" kèm giải thích một tài khoản mỗi máy', async () => {
      mount();
      const card = await screen.findByRole('complementary');
      expect(card.textContent).toMatch(/Máy này đã có trợ lý\? Chuyển trợ lý sang tài khoản này/);
      expect(card.textContent).toMatch(/chỉ nhận thông báo và chat của MỘT tài khoản trên mỗi máy/);
      expect(card.textContent).toMatch(/tài khoản cũ ngừng nhận trên máy này/);
    });

    it('bấm chuyển: xin mã, KHÔNG tải bộ cài, hiện nút mở trợ lý trỏ svnerp-assistant://link?code= (người dùng tự bấm)', async () => {
      const posts: unknown[] = [];
      fetchMock.mockImplementation(linkCodes(posts));
      const startDownload = jest.fn();
      mount({ install: { startDownload, pollMs: 50 } });
      fireEvent.click(await screen.findByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' }));
      const open = await screen.findByRole('link', { name: 'Mở trợ lý để chuyển' });
      expect(open.getAttribute('href')).toBe('svnerp-assistant://link?code=dc-sw');
      expect(screen.getByText(/Đang chờ trợ lý xác nhận/)).toBeTruthy();
      expect(startDownload).not.toHaveBeenCalled();
      expect(posts).toHaveLength(1);
      // Không có lần HEAD nào tới đường tải.
      expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'HEAD')).toBe(false);
    });

    it('thấy máy mới thì báo "Trợ lý đã chuyển sang tài khoản này" và nhớ đã liên kết', async () => {
      let linked = false;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-sw', expiresIn: 900, downloadUrl: '/x' });
        return reply(200, linked ? [{ id: 'moi', deviceName: 'DESKTOP-AB12', createdAt: new Date().toISOString() }] : []);
      });
      mount({ install: { pollMs: 20 } });
      fireEvent.click(await screen.findByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' }));
      await screen.findByRole('link', { name: 'Mở trợ lý để chuyển' });
      linked = true;
      expect(await screen.findByText('Trợ lý đã chuyển sang tài khoản này.')).toBeTruthy();
      expect(screen.getByText('Đã chuyển trợ lý')).toBeTruthy();
      expect(isBrowserLinked()).toBe(true);
    });

    it('quá 20 giây chưa thấy gì: gợi ý "Chưa thấy trợ lý trên máy này, bấm Cài trợ lý"; bấm thì tải bộ cài có mã', async () => {
      fetchMock.mockImplementation(linkCodes([]));
      const startDownload = jest.fn();
      mount({ install: { startDownload, pollMs: 20, staleMs: 60 } });
      fireEvent.click(await screen.findByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' }));
      expect(await screen.findByText(/Chưa thấy trợ lý trên máy này/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Bấm Cài trợ lý' }));
      await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));
      expect(await screen.findByRole('list', { name: 'Các bước cài trợ lý' })).toBeTruthy();
    });

    it('xin mã lỗi: báo lỗi và thử lại bằng đúng chế độ chuyển', async () => {
      let fail = true;
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith('/link-codes')) return fail ? reply(429) : reply(201, { deviceCode: 'dc-sw', expiresIn: 900, downloadUrl: '/x' });
        return reply(200, []);
      });
      mount({ install: { pollMs: 50 } });
      fireEvent.click(await screen.findByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' }));
      expect((await screen.findByRole('alert')).textContent).toMatch(/quá nhiều lần/);
      fail = false;
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findByRole('link', { name: 'Mở trợ lý để chuyển' })).toBeTruthy();
    });

    it('không tự hiện hộp chuyển khi đăng nhập: chưa bấm thì không gọi link-codes', async () => {
      const posts: unknown[] = [];
      fetchMock.mockImplementation(linkCodes(posts));
      mount();
      await screen.findByRole('complementary');
      expect(posts).toHaveLength(0);
      expect(screen.queryByRole('link', { name: 'Mở trợ lý để chuyển' })).toBeNull();
    });
  });
});

