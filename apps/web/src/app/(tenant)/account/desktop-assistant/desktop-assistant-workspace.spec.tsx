/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DesktopAssistantWorkspace } from './desktop-assistant-workspace';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
jest.mock('@/components/ui/sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const DEVICES = [
  {
    id: 'd1',
    deviceName: 'DESKTOP-AB12',
    appVersion: '0.2.0',
    os: 'windows',
    createdAt: '2026-12-01T03:00:00.000Z',
    lastSeenAt: '2026-12-03T03:00:00.000Z',
    online: true,
  },
  { id: 'd2', deviceName: 'LAPTOP-KT', appVersion: null, os: 'windows', createdAt: '2026-12-02T03:00:00.000Z', lastSeenAt: null, online: false },
];

function reply(status: number, body?: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe('trang Trợ lý SVN ERP cho Windows', () => {
  const originalFetch = globalThis.fetch;
  let routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    document.cookie = 'ep_csrf=csrf-1; path=/';
    routes = {};
    fetchMock = jest.fn(async (input: string, init?: RequestInit) => {
      const key = `${(init?.method ?? 'GET').toUpperCase()} ${String(input).split('?')[0]}`;
      const handler = routes[key];
      if (!handler) return reply(404);
      return handler(init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('có nút đồng ý cài một chạm, tên đúng chức năng mới (chat và thông báo), giải thích ba mục và chat ngay trong trợ lý', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    render(<DesktopAssistantWorkspace />);
    expect(screen.getByRole('button', { name: /Đồng ý cài trợ lý/ })).toBeTruthy();
    for (const name of ['Thông báo', 'Chat nội bộ', 'Chat công việc']) expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Trợ lý SVN ERP cho Windows: chat và thông báo');
    expect(screen.getByText(/Chat ngay trong trợ lý/)).toBeTruthy();
    expect(screen.queryByText(/không trả lời tại chỗ/)).toBeNull();
    expect(screen.getByText(/macOS: sắp có/)).toBeTruthy();
    expect(document.body.innerHTML).not.toMatch(/github\.com/);
    expect(await screen.findByText(/Chưa có máy nào liên kết/)).toBeTruthy();
  });

  it('liệt kê máy đã liên kết với trạng thái, phiên bản, ngày liên kết và lần kết nối cuối', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, DEVICES);
    render(<DesktopAssistantWorkspace />);
    expect(await screen.findByText('DESKTOP-AB12')).toBeTruthy();
    expect(screen.getByText('Đang kết nối')).toBeTruthy();
    expect(screen.getByText('Ngoại tuyến')).toBeTruthy();
    expect(screen.getByText(/Phiên bản 0\.2\.0/)).toBeTruthy();
    expect(screen.getByText(/Chưa kết nối lần nào/)).toBeTruthy();
  });

  it('không tải được danh sách thì báo lỗi rõ ràng và cho thử lại', async () => {
    let fail = true;
    routes['GET /api/auth/v1/desktop/devices'] = () => (fail ? reply(500) : reply(200, DEVICES));
    render(<DesktopAssistantWorkspace />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Không tải được danh sách máy đã liên kết/);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    expect(await screen.findByText('DESKTOP-AB12')).toBeTruthy();
  });

  it('gỡ máy có xác nhận: DELETE đúng máy rồi bỏ khỏi danh sách', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, DEVICES);
    routes['DELETE /api/auth/v1/desktop/devices/d1'] = () => reply(204);
    render(<DesktopAssistantWorkspace />);
    await screen.findByText('DESKTOP-AB12');
    fireEvent.click(screen.getAllByRole('button', { name: /^Gỡ$/ })[0] as HTMLElement);
    fireEvent.click(await screen.findByRole('button', { name: 'Gỡ máy' }));
    await waitFor(() => expect(screen.queryByText('DESKTOP-AB12')).toBeNull());
    const call = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE');
    expect(call?.[0]).toBe('/api/auth/v1/desktop/devices/d1');
    expect(screen.getByText('LAPTOP-KT')).toBeTruthy();
  });

  it('cài tự động: xin mã, thăm dò đường tải, tải bằng đường có mã (không URL ngoài), hiện 3 bước, dự phòng trong "Gặp sự cố?"', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    routes['POST /api/auth/v1/desktop/link-codes'] = () =>
      reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
    routes['HEAD /api/auth/v1/desktop/installer'] = () => reply(200);
    const clicks: string[] = [];
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.getAttribute('href') ?? '');
    });
    render(<DesktopAssistantWorkspace />);
    await screen.findByText(/Chưa có máy nào liên kết/);
    fireEvent.click(screen.getByRole('button', { name: /Đồng ý cài trợ lý/ }));
    const steps = await screen.findByRole('list', { name: 'Các bước cài trợ lý' });
    expect(clicks).toEqual(['/api/auth/v1/desktop/installer?code=dc-1']);
    expect(within(steps).getByText('Đang tải bộ cài')).toBeTruthy();
    expect(within(steps).getByText('Mở tệp vừa tải')).toBeTruthy();
    expect(within(steps).getByText('Tự liên kết')).toBeTruthy();
    expect(within(steps).getByText(/Windows đã bảo vệ PC của bạn/)).toBeTruthy();
    expect(steps.textContent).not.toMatch(/Mở trợ lý để hoàn tất/);
    const trouble = screen.getAllByText('Gặp sự cố?')[0]?.closest('details') as HTMLElement;
    expect(trouble.querySelector('a[href="svnerp-assistant://link?code=dc-1"]')).toBeTruthy();
    expect(trouble.querySelector('a[href="/api/auth/v1/desktop/installer?code=dc-1"]')).toBeTruthy();
    // Chỉ một lần xin mã; không có đường tải nào trỏ ra ngoài (GitHub).
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/link-codes'))).toHaveLength(1);
    expect(document.body.innerHTML).not.toMatch(/github\.com/);
  });

  it.each([
    [404, /Mã cài đặt đã hết hạn/],
    [503, /nhờ quản trị viên/],
  ])('đường tải trả %i: báo lỗi thân thiện và cho thử lại, không tải', async (status, message) => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    routes['POST /api/auth/v1/desktop/link-codes'] = () =>
      reply(201, { deviceCode: 'dc-1', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
    routes['HEAD /api/auth/v1/desktop/installer'] = () => reply(status);
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click');
    render(<DesktopAssistantWorkspace />);
    await screen.findByText(/Chưa có máy nào liên kết/);
    fireEvent.click(screen.getByRole('button', { name: /Đồng ý cài trợ lý/ }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((alert) => message.test(alert.textContent ?? ''))).toBe(true);
    expect(click).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
  });

  it('cài tự động: xin mã lỗi thì báo lỗi và cho thử lại', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    routes['POST /api/auth/v1/desktop/link-codes'] = () => reply(429);
    render(<DesktopAssistantWorkspace />);
    await screen.findByText(/Chưa có máy nào liên kết/);
    fireEvent.click(screen.getByRole('button', { name: /Đồng ý cài trợ lý/ }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((alert) => /quá nhiều lần/.test(alert.textContent ?? ''))).toBe(true);
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
  });

  it('phần nhập mã (dự phòng) nằm trong mục "Gặp sự cố?" khi mở trang không kèm mã', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    render(<DesktopAssistantWorkspace />);
    const summary = screen.getByText('Gặp sự cố? Liên kết bằng mã');
    expect(summary.closest('details')?.contains(screen.getByLabelText('Mã liên kết'))).toBe(true);
    await screen.findByText(/Chưa có máy nào liên kết/);
  });

  it('mở bằng ?code=: hiện mã đã chuẩn hoá và tên máy, đồng ý thì POST đúng thân và báo đã liên kết', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    routes['GET /api/auth/v1/desktop/link-requests/describe'] = () =>
      reply(200, { userCode: 'WXYZ-2345', deviceName: 'DESKTOP-AB12', appVersion: '0.2.0', expiresAt: '2026-12-03T10:10:00Z' });
    routes['POST /api/auth/v1/desktop/link-requests/approve'] = () => reply(200, { deviceName: 'DESKTOP-AB12' });
    render(<DesktopAssistantWorkspace initialCode="wxyz2345" />);
    const input = screen.getByLabelText('Mã liên kết') as HTMLInputElement;
    expect(input.value).toBe('WXYZ-2345');
    expect(await screen.findByText('DESKTOP-AB12', { selector: 'strong' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý liên kết' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/Đã liên kết máy DESKTOP-AB12/);
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/link-requests/approve'));
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({ userCode: 'WXYZ-2345', approve: true });
    expect(new Headers((call?.[1] as RequestInit).headers).get('x-csrf-token')).toBe('csrf-1');
  });

  it('mã hết hạn hoặc sai: báo lỗi rõ ràng, không báo đã liên kết; từ chối gửi approve=false', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    routes['POST /api/auth/v1/desktop/link-requests/approve'] = (init) =>
      JSON.parse(String(init?.body)).approve === false ? reply(204) : reply(404);
    render(<DesktopAssistantWorkspace initialCode="WXYZ-2345" />);
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý liên kết' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/không đúng hoặc đã hết hạn/);
    expect(screen.queryByText(/Đã liên kết máy/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Từ chối' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/Đã từ chối yêu cầu liên kết/);
    const denied = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/link-requests/approve')).at(-1);
    expect(JSON.parse(String((denied?.[1] as RequestInit).body)).approve).toBe(false);
  });

  it('nút đồng ý bị khoá khi mã chưa đủ 8 ký tự', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    render(<DesktopAssistantWorkspace />);
    const agree = screen.getByRole('button', { name: 'Đồng ý liên kết' }) as HTMLButtonElement;
    expect(agree.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Mã liên kết'), { target: { value: 'wxyz23' } });
    expect(agree.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Mã liên kết'), { target: { value: 'wxyz2345' } });
    expect(agree.disabled).toBe(false);
  });

  describe('chuyển trợ lý sang tài khoản này', () => {
    const link = () => reply(201, { deviceCode: 'dc-sw', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-sw' });

    it('có dòng phụ và giải thích: một tài khoản mỗi máy, đăng xuất web không tắt trợ lý', async () => {
      routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
      render(<DesktopAssistantWorkspace />);
      expect(screen.getByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' })).toBeTruthy();
      expect(screen.getAllByText(/chỉ nhận thông báo và chat của MỘT tài khoản trên mỗi máy/).length).toBeGreaterThan(0);
      expect(screen.getByText(/đăng xuất web không tắt trợ lý/)).toBeTruthy();
      await screen.findByText(/Chưa có máy nào liên kết/);
    });

    it('bấm chuyển: xin mã, không tải bộ cài, hiện nút mở trợ lý đúng đường dẫn giao thức; thấy máy mới thì báo đã chuyển', async () => {
      let devices: unknown[] = [];
      routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, devices);
      routes['POST /api/auth/v1/desktop/link-codes'] = link;
      const click = jest.spyOn(HTMLAnchorElement.prototype, 'click');
      render(<DesktopAssistantWorkspace />);
      await screen.findByText(/Chưa có máy nào liên kết/);
      fireEvent.click(screen.getByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' }));
      const open = await screen.findByRole('link', { name: 'Mở trợ lý để chuyển' });
      expect(open.getAttribute('href')).toBe('svnerp-assistant://link?code=dc-sw');
      expect(screen.getByText(/Đang chờ trợ lý xác nhận/)).toBeTruthy();
      expect(click).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'HEAD')).toBe(false);
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/link-codes'))).toHaveLength(1);

      devices = [{ id: 'moi', deviceName: 'DESKTOP-AB12', appVersion: '0.2.0', os: 'windows', createdAt: new Date().toISOString(), lastSeenAt: null, online: true }];
      await waitFor(() => expect(screen.getByText('Trợ lý đã chuyển sang tài khoản này.')).toBeTruthy(), { timeout: 8000 });
      fireEvent.click(screen.getByRole('button', { name: 'Xong' }));
      expect(screen.getByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' })).toBeTruthy();
    });

    it('xin mã lỗi thì báo lỗi, cho thử lại', async () => {
      routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
      routes['POST /api/auth/v1/desktop/link-codes'] = () => reply(429);
      render(<DesktopAssistantWorkspace />);
      await screen.findByText(/Chưa có máy nào liên kết/);
      fireEvent.click(screen.getByRole('button', { name: 'Chuyển trợ lý sang tài khoản này' }));
      const alerts = await screen.findAllByRole('alert');
      expect(alerts.some((alert) => /quá nhiều lần/.test(alert.textContent ?? ''))).toBe(true);
      expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    });
  });
});

