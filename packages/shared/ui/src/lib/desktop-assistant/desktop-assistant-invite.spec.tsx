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

  it('hiện lời mời khi là Windows và chưa liên kết máy nào: tiêu đề, một dòng, Cài trợ lý, Để sau, liên kết chuyển tài khoản', async () => {
    mount();
    const card = await screen.findByRole('complementary', { name: 'Lời mời cài trợ lý' });
    expect(screen.getByRole('button', { name: 'Cài trợ lý' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Để sau' })).toBeTruthy();
    expect(card.textContent).toContain('Trợ lý desktop ERP');
    expect(card.textContent).toContain('Chat và nhận thông báo ngay trên màn hình, không cần mở trình duyệt.');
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

  it('"Để sau" ẩn 2 ngày, chỉ hiện "Sẽ hỏi lại sau 2 ngày."; lần sau không hiện và không hỏi máy chủ', async () => {
    const { unmount } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Để sau' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Sẽ hỏi lại sau 2 ngày.');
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
    const installButton = await screen.findByRole('button', { name: 'Cài trợ lý' });
    // Mã chuyển tài khoản được xin sẵn khi thẻ hiện; đếm riêng lượt xin mã do bấm Cài.
    await screen.findByRole('link', { name: 'Chuyển sang tài khoản này' });
    const postsBefore = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/link-codes')).length;
    fireEvent.click(installButton);
    const steps = await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    // Bấm cài dùng ĐÚNG mã đã xin sẵn (mã đó cũng là mã của liên kết chuyển tài khoản): không xin mã thứ hai.
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/link-codes')).length).toBe(postsBefore);
    expect(startDownload).toHaveBeenCalledTimes(1);
    expect(startDownload).toHaveBeenCalledWith('/api/auth/v1/desktop/installer?code=dc-1');
    expect(steps.querySelectorAll('li')).toHaveLength(3);
    expect(screen.getByText(/Thông tin thêm → Vẫn chạy/)).toBeTruthy();
    expect(screen.getByText(/bấm Giữ/)).toBeTruthy();
    // Phương án dự phòng chỉ là liên kết để người dùng tự bấm, không nằm trong luồng chính.
    expect(steps.textContent).not.toMatch(/Mở trợ lý để hoàn tất/);
    const trouble = screen.getByText('Gặp sự cố?').closest('details') as HTMLElement;
    expect(trouble.querySelector('a[href="svnerp-assistant://link?code=dc-1"]')).toBeTruthy();
    expect(trouble.querySelector('a[href="/api/auth/v1/desktop/installer?code=dc-1"]')).toBeTruthy();
    expect(trouble.querySelector('a[href="/account/desktop-assistant"]')).toBeTruthy();
    const head = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'HEAD');
    expect(head).toHaveLength(1);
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
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
    expect(startDownload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    const listCalls = fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/devices') && !(init as RequestInit | undefined)?.method).length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/devices') && !(init as RequestInit | undefined)?.method).length).toBe(listCalls);
  });

  it('lượt kiểm đường tải bị huỷ hoặc mất mạng: vẫn tải thẳng (không chặn người dùng vì bước kiểm trước)', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
      if (init?.method === 'HEAD') throw new DOMException('Đã huỷ', 'AbortError');
      return reply(200, []);
    });
    const startDownload = jest.fn();
    mount({ install: { startDownload, pollMs: 50 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
    await waitFor(() => expect(startDownload).toHaveBeenCalledWith('/api/auth/v1/desktop/installer?code=dc-1'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('thấy máy mới thì báo "Đã liên kết", nhớ trong phiên để không mời lại', async () => {
    let linked = false;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
      if (url.includes('/desktop/installer')) return reply(200);
      return reply(200, linked ? [{ id: 'moi', deviceName: 'DESKTOP-AB12', createdAt: new Date().toISOString() }] : []);
    });
    mount({ install: { startDownload: jest.fn(), pollMs: 20 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
    await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    linked = true;
    expect(await screen.findByText('Đã liên kết máy DESKTOP-AB12')).toBeTruthy();
    expect(window.sessionStorage.getItem('ep-desktop-assistant-devices:u1')).toMatch(/^yes:/);
  });

  it('xin mã lỗi thì báo lỗi, không tải bộ cài, cho thử lại', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/link-codes')) return reply(429);
      return reply(200, []);
    });
    const startDownload = jest.fn();
    mount({ install: { startDownload, pollMs: 50 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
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

  describe('chuyển trợ lý sang tài khoản này (một cú bấm)', () => {
    const codes = (posts: string[]) => async (url: string) => {
      if (url.endsWith('/link-codes')) {
        const code = `dc-${posts.length + 1}`;
        posts.push(code);
        return reply(201, { deviceCode: code, expiresIn: 900, downloadUrl: `/api/auth/v1/desktop/installer?code=${code}` });
      }
      if (url.includes('/desktop/installer')) return reply(200);
      return reply(200, []);
    };

    it('mã xin sẵn khi thẻ hiện; liên kết là thẻ <a> thật trỏ svnerp-assistant://link?code= (bấm là mở app, không chờ gì)', async () => {
      const posts: string[] = [];
      fetchMock.mockImplementation(codes(posts));
      const startDownload = jest.fn();
      mount({ install: { startDownload } });
      const link = await screen.findByRole('link', { name: 'Chuyển sang tài khoản này' });
      expect(link.getAttribute('href')).toBe('svnerp-assistant://link?code=dc-1');
      expect(link.getAttribute('title')).toMatch(/Tài khoản cũ sẽ ngừng nhận trên máy này/);
      expect(posts).toEqual(['dc-1']);
      expect(startDownload).not.toHaveBeenCalled();
      // Bấm không chặn mở liên kết (không preventDefault).
      expect(fireEvent.click(link)).toBe(true);
      expect(screen.getByText('Đang chờ trợ lý…')).toBeTruthy();
      expect(startDownload).not.toHaveBeenCalled();
    });

    it('chưa có mã thì ở trạng thái đang chuẩn bị; xin lỗi thì có Thử lại', async () => {
      let fail = true;
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith('/link-codes')) return fail ? reply(429) : reply(201, { deviceCode: 'dc-ok', expiresIn: 900, downloadUrl: '/x' });
        return reply(200, []);
      });
      mount();
      const retry = await screen.findByRole('button', { name: 'Thử lại' });
      fail = false;
      fireEvent.click(retry);
      expect((await screen.findByRole('link', { name: 'Chuyển sang tài khoản này' })).getAttribute('href')).toBe('svnerp-assistant://link?code=dc-ok');
    });

    it('thấy máy mới thì báo đã chuyển, nhớ đã liên kết và tự đóng thẻ sau 3 giây', async () => {
      let linked = false;
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-sw', expiresIn: 900, downloadUrl: '/x' });
        return reply(200, linked ? [{ id: 'moi', deviceName: 'DESKTOP-AB12', createdAt: new Date().toISOString() }] : []);
      });
      mount({ switchOptions: { pollFastMs: 20 } });
      fireEvent.click(await screen.findByRole('link', { name: 'Chuyển sang tài khoản này' }));
      linked = true;
      expect(await screen.findByText('Đã chuyển sang tài khoản này.')).toBeTruthy();
      expect(isBrowserLinked()).toBe(true);
      await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull(), { timeout: 4000 });
    });

    it('quá 15 giây chưa thấy: một dòng "Chưa thấy trợ lý? Cài trợ lý"; bấm thì tải bộ cài có mã', async () => {
      fetchMock.mockImplementation(codes([]));
      const startDownload = jest.fn();
      mount({ install: { startDownload, pollMs: 50 }, switchOptions: { pollFastMs: 20, staleMs: 40 } });
      fireEvent.click(await screen.findByRole('link', { name: 'Chuyển sang tài khoản này' }));
      expect(await screen.findByText(/Chưa thấy trợ lý\?/)).toBeTruthy();
      const install = screen.getAllByRole('button', { name: 'Cài trợ lý' }).at(-1) as HTMLElement;
      fireEvent.click(install);
      await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));
    });
  });

  describe('lỗi production: bấm cài cùng lúc với lượt xin sẵn mã', () => {
    it('chỉ MỘT link-codes, HEAD đúng mã đó không bị huỷ, tải đúng mã; bấm lần nữa khi đang chuẩn bị thì bỏ qua', async () => {
      let releaseCode!: () => void;
      let releaseHead!: () => void;
      const headSignals: Array<AbortSignal | null | undefined> = [];
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        if (url.endsWith('/link-codes')) {
          return new Promise((resolve) => {
            releaseCode = () => resolve(reply(201, { deviceCode: 'dc-A', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-A' }));
          });
        }
        if (init?.method === 'HEAD') {
          headSignals.push(init.signal);
          return new Promise((resolve) => {
            releaseHead = () => resolve(reply(200));
          });
        }
        return Promise.resolve(reply(200, []));
      });
      const startDownload = jest.fn();
      mount({ install: { startDownload, pollMs: 50 } });
      const install = await screen.findByRole('button', { name: 'Cài trợ lý' });
      // Lượt xin sẵn đang dở (mã chưa về) thì người dùng bấm cài, rồi bấm thêm lần nữa.
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/link-codes'))).toBe(true));
      fireEvent.click(install);
      await act(async () => {
        releaseCode();
      });
      await waitFor(() => expect(headSignals).toHaveLength(1));
      expect(screen.getByRole('status').textContent).toBe('Đang chuẩn bị…');
      await act(async () => {
        releaseHead();
      });
      await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/link-codes'))).toHaveLength(1);
      expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'HEAD')).toHaveLength(1);
      expect(headSignals[0]?.aborted ?? false).toBe(false);
      expect(startDownload).toHaveBeenCalledWith('/api/auth/v1/desktop/installer?code=dc-A');
      // Liên kết gỡ rối "Mở trợ lý" trong các bước cũng là mã đó.
      const trouble = screen.getByText('Gặp sự cố?').closest('details') as HTMLElement;
      expect(trouble.querySelector('a[href="svnerp-assistant://link?code=dc-A"]')).toBeTruthy();
    });
  });

  describe('lỗi production: máy đã gỡ hết thì mời lại', () => {
    it('đang trong 2 ngày ẩn nhưng trước đó có máy (cờ trình duyệt): hỏi lại, thấy 0 máy thì xoá cờ, xoá mốc ẩn và hiện thẻ ngay', async () => {
      window.localStorage.setItem('ep-desktop-assistant-invite:u1', JSON.stringify({ snoozedUntil: Date.now() + 86_400_000, lastShownAt: Date.now() }));
      markBrowserLinked(true);
      fetchMock.mockResolvedValue(reply(200, []));
      mount();
      expect(await screen.findByRole('complementary', { name: 'Lời mời cài trợ lý' })).toBeTruthy();
      expect(isBrowserLinked()).toBe(false);
      const state = readInviteState('u1');
      expect(state.snoozedUntil).toBeUndefined();
      expect(state.hadDevice).toBeUndefined();
    });

    it('trước đó tài khoản có máy (ghi nhận của tài khoản, không có cờ trình duyệt) và giờ 0 máy: cũng mời lại ngay, chỉ một lần', async () => {
      window.localStorage.setItem('ep-desktop-assistant-invite:u1', JSON.stringify({ hadDevice: true, lastShownAt: Date.now() }));
      fetchMock.mockResolvedValue(reply(200, []));
      const { unmount } = mount();
      expect(await screen.findByRole('complementary')).toBeTruthy();
      unmount();
      window.sessionStorage.clear();
      // Lần sau trong 2 ngày: luật thường (đã hiện rồi thì chờ).
      mount();
      await act(async () => undefined);
      expect(screen.queryByRole('complementary')).toBeNull();
    });

    it('đang ẩn và chưa từng có máy: không hỏi máy chủ', async () => {
      window.localStorage.setItem('ep-desktop-assistant-invite:u1', JSON.stringify({ snoozedUntil: Date.now() + 86_400_000 }));
      mount();
      await act(async () => undefined);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('vẫn còn máy: ghi nhận đã có máy và không hiện', async () => {
      fetchMock.mockResolvedValue(reply(200, [{ id: 'd1', createdAt: '2026-12-01T00:00:00Z' }]));
      mount();
      await waitFor(() => expect(readInviteState('u1').hadDevice).toBe(true));
      expect(screen.queryByRole('complementary')).toBeNull();
    });

    it('bấm Cài trợ lý không tính là ẩn 2 ngày: chỉ ẩn 30 phút, quá đó mà chưa có máy thì mời lại', async () => {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith('/link-codes')) return reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
        if (url.includes('/desktop/installer')) return reply(200);
        return reply(200, []);
      });
      const { unmount } = mount({ install: { startDownload: jest.fn(), pollMs: 5_000 } });
      fireEvent.click(await screen.findByRole('button', { name: 'Cài trợ lý' }));
      await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
      unmount();
      const state = readInviteState('u1');
      expect(inviteSuppressed(state, Date.now() + 10 * 60_000)).toBe(true);
      expect(inviteSuppressed(state, Date.now() + 31 * 60_000)).toBe(false);
    });
  });
});

