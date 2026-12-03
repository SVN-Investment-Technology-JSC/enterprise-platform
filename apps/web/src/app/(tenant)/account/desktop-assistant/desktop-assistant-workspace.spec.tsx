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

describe('trang Trợ lý thông báo cho Windows', () => {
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

  it('có nút đồng ý cài một chạm, giải thích ba mục thông báo và lưu ý trợ lý chỉ báo', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    render(<DesktopAssistantWorkspace />);
    expect(screen.getByRole('button', { name: /Đồng ý cài trợ lý/ })).toBeTruthy();
    for (const name of ['Thông báo', 'Chat nội bộ', 'Chat công việc']) expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    expect(screen.getByText(/không trả lời tại chỗ/)).toBeTruthy();
    expect(screen.getByText(/macOS: sắp có/)).toBeTruthy();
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

  it('cài một chạm: xin mã, hiện các bước và nút mở trợ lý trỏ đúng đường dẫn giao thức, không tự mở', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    routes['POST /api/auth/v1/desktop/link-codes'] = () => reply(201, { deviceCode: 'dc-1', expiresIn: 900 });
    render(<DesktopAssistantWorkspace />);
    await screen.findByText(/Chưa có máy nào liên kết/);
    fireEvent.click(screen.getByRole('button', { name: /Đồng ý cài trợ lý/ }));
    const open = await screen.findByRole('link', { name: 'Mở trợ lý để hoàn tất' });
    expect(open.getAttribute('href')).toBe('svnerp-assistant://link?code=dc-1');
    const steps = screen.getByRole('list', { name: 'Các bước cài trợ lý' });
    expect(within(steps).getByText('Đã tải bộ cài')).toBeTruthy();
    expect(within(steps).getByText(/Windows đã bảo vệ máy tính của bạn/)).toBeTruthy();
    // Chỉ một lần gọi tạo mã; đường dẫn giao thức không bị gọi tự động (chỉ tải bộ cài bằng một lần bấm liên kết ẩn).
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/link-codes'))).toHaveLength(1);
  });

  it('cài một chạm: xin mã lỗi thì báo lỗi và cho thử lại', async () => {
    routes['GET /api/auth/v1/desktop/devices'] = () => reply(200, []);
    routes['POST /api/auth/v1/desktop/link-codes'] = () => reply(429);
    render(<DesktopAssistantWorkspace />);
    await screen.findByText(/Chưa có máy nào liên kết/);
    fireEvent.click(screen.getByRole('button', { name: /Đồng ý cài trợ lý/ }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((alert) => /quá nhiều lần/.test(alert.textContent ?? ''))).toBe(true);
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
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
});
