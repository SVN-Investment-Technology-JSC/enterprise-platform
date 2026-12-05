/** @jest-environment jsdom */
import { setUserGestureCheckForTest } from '@enterprise-platform/shared-ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { DesktopCasePage } from './desktop-case-page';

const ID = 'dddddddd-0000-4000-8000-000000000001';

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  NotificationProvider: ({ children, realtimeClient }: { children: ReactNode; realtimeClient?: string }) => (
    <div data-testid="realtime" data-client={realtimeClient ?? ''}>
      {children}
    </div>
  ),
  SessionKeepAlive: () => null,
}));

// Khung xử lý thật đã có test riêng: ở đây chỉ cần gọi được onLoaded/onDone và có liên kết để bấm.
interface DrawerProps {
  readonly variant?: string;
  readonly actor: { readonly id: string };
  readonly onLoaded: (result: unknown) => void;
  readonly onDone: (action: string) => void;
  readonly onClose: () => void;
}
const mockDrawer: { props?: DrawerProps } = {};
jest.mock('./procedure-instance-drawer', () => ({
  ProcedureInstanceDrawer: (props: DrawerProps) => {
    mockDrawer.props = props;
    return (
      <section data-testid="drawer" data-variant={props.variant} data-actor={props.actor.id}>
        <a href="/modules/procedure#workspace/x">mở trên web</a>
        <a href="https://example.com/hop-dong.pdf">tài liệu ngoài</a>
        <a href={`/dashboard#chat/aaaaaaaa-0000-4000-8000-00000000000c`}>đoạn chat</a>
      </section>
    );
  },
}));

function installHost() {
  const posted: Array<Record<string, unknown>> = [];
  (window as unknown as { chrome?: unknown }).chrome = {
    webview: {
      postMessage: (message: Record<string, unknown>) => posted.push(message),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  };
  return { posted, ofType: (type: string) => posted.filter((message) => message['type'] === type) };
}

const me = (status = 200, body: unknown = { kind: 'tenant-user', userId: 'u1', displayName: 'Hồ Thọ' }) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe('trang /modules/procedure/desktop/xu-ly/<id>', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    delete (window as unknown as { chrome?: unknown }).chrome;
    mockDrawer.props = undefined;
    fetchMock = jest.fn(async () => me());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    setUserGestureCheckForTest(() => true);
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    setUserGestureCheckForTest();
  });

  it('mở bằng trình duyệt: dùng khung xử lý dạng trang với người đang đăng nhập; có nút Quay lại và tiêu đề hồ sơ', async () => {
    render(<DesktopCasePage instanceId={ID} search="" />);
    const drawer = await screen.findByTestId('drawer');
    expect(drawer.dataset['variant']).toBe('page');
    expect(drawer.dataset['actor']).toBe('u1');
    expect(screen.getByTestId('realtime').dataset['client']).toBe('');
    act(() => mockDrawer.props?.onLoaded({ instance: { id: ID, code: 'PROC-7', title: 'Mua vật tư' } }));
    expect(screen.getByText('PROC-7')).toBeTruthy();
    expect(screen.getByText(/Mua vật tư/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quay lại' })).toBeTruthy();
  });

  it('trợ lý + embed: ready khi hồ sơ mở xong, tiêu đề gọn (chỉ mã), realtime mang nhãn desktop-chat', async () => {
    const host = installHost();
    render(<DesktopCasePage instanceId={ID} search="?embed=1" />);
    await screen.findByTestId('drawer');
    expect(host.ofType('ready')).toHaveLength(0);
    act(() => mockDrawer.props?.onLoaded({ instance: { id: ID, code: 'PROC-7', title: 'Mua vật tư' } }));
    expect(host.ofType('ready')).toHaveLength(1);
    expect(screen.getByText('PROC-7')).toBeTruthy();
    expect(screen.queryByText(/Mua vật tư/)).toBeNull();
    expect(screen.getByTestId('realtime').dataset['client']).toBe('desktop-chat');
  });

  it('không mở được hồ sơ vẫn gửi ready (để app bỏ màn chờ), một lần', async () => {
    const host = installHost();
    render(<DesktopCasePage instanceId={ID} search="?embed=1" />);
    await screen.findByTestId('drawer');
    act(() => mockDrawer.props?.onLoaded({ error: 'Không tìm thấy hồ sơ.' }));
    act(() => mockDrawer.props?.onLoaded({ error: 'Không tìm thấy hồ sơ.' }));
    expect(host.ofType('ready')).toHaveLength(1);
  });

  it.each([
    ['approve', 'Đã duyệt hồ sơ'],
    ['reject', 'Đã từ chối hồ sơ'],
    ['return', 'Đã trả về hồ sơ'],
    ['delete', 'Đã xoá hồ sơ'],
  ])('xử lý xong "%s": gửi case-done {instanceId, action} và hiện "%s"', async (action, label) => {
    const host = installHost();
    render(<DesktopCasePage instanceId={ID} search="?embed=1" />);
    await screen.findByTestId('drawer');
    act(() => mockDrawer.props?.onLoaded({ instance: { id: ID, code: 'PROC-7', title: 'T' } }));
    act(() => mockDrawer.props?.onDone(action));
    expect(host.ofType('case-done')).toEqual([{ type: 'case-done', instanceId: ID, action }]);
    expect(screen.getByRole('status').textContent).toContain(`${label} PROC-7.`);
    fireEvent.click(screen.getByRole('button', { name: /Quay lại danh sách/ }));
    expect(host.ofType('back')).toHaveLength(1);
  });

  it('trợ lý: nút Quay lại gửi back (không điều hướng); đóng từ khung xử lý cũng vậy', async () => {
    const host = installHost();
    render(<DesktopCasePage instanceId={ID} search="" />);
    await screen.findByTestId('drawer');
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    act(() => mockDrawer.props?.onClose());
    expect(host.ofType('back')).toHaveLength(2);
  });

  it('trợ lý nhúng (embed=1): thanh tiêu đề của app đã có Quay lại nên trang không lặp nút; đóng từ khung xử lý vẫn gửi back', async () => {
    const host = installHost();
    render(<DesktopCasePage instanceId={ID} search="?embed=1" />);
    await screen.findByTestId('drawer');
    expect(screen.queryByRole('button', { name: 'Quay lại' })).toBeNull();
    act(() => mockDrawer.props?.onClose());
    expect(host.ofType('back')).toHaveLength(1);
  });

  it('trợ lý: liên kết ra ngoài gửi open-external; liên kết chat đưa app dạng /dashboard#chat/<id>', async () => {
    const host = installHost();
    render(<DesktopCasePage instanceId={ID} search="?embed=1" />);
    await screen.findByTestId('drawer');
    expect(fireEvent.click(screen.getByRole('link', { name: 'mở trên web' }))).toBe(false);
    expect(fireEvent.click(screen.getByRole('link', { name: 'tài liệu ngoài' }))).toBe(false);
    expect(fireEvent.click(screen.getByRole('link', { name: 'đoạn chat' }))).toBe(false);
    expect(host.ofType('open-external').map((message) => message['url'])).toEqual([
      '/modules/procedure#workspace/x',
      'https://example.com/hop-dong.pdf',
      '/dashboard#chat/aaaaaaaa-0000-4000-8000-00000000000c',
    ]);
  });

  it('?expired=1: báo session-expired một lần, không gọi API', async () => {
    const host = installHost();
    render(<DesktopCasePage instanceId={ID} search="?expired=1&embed=1" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Phiên đăng nhập đã hết hạn/);
    expect(host.ofType('session-expired')).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('phiên hết hạn (401 mà làm mới bị từ chối): báo session-expired; trình duyệt thường thì có nút đăng nhập lại giữ đường dẫn', async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url).includes('/refresh') ? me(401) : me(401)));
    const host = installHost();
    const { unmount } = render(<DesktopCasePage instanceId={ID} search="?embed=1" />);
    await waitFor(() => expect(host.ofType('session-expired')).toHaveLength(1));
    unmount();
    delete (window as unknown as { chrome?: unknown }).chrome;
    render(<DesktopCasePage instanceId={ID} search="?embed=1" />);
    const link = await screen.findByRole('link', { name: 'Đăng nhập lại' });
    expect(link.getAttribute('href')).toBe(`/login?next=${encodeURIComponent(`/modules/procedure/desktop/xu-ly/${ID}?embed=1`)}`);
  });

  it('không phải người dùng doanh nghiệp: báo rõ, không dựng khung xử lý', async () => {
    fetchMock.mockResolvedValue(me(200, { kind: 'platform-admin', userId: 'p1' }));
    render(<DesktopCasePage instanceId={ID} search="" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/người dùng doanh nghiệp/);
    expect(screen.queryByTestId('drawer')).toBeNull();
  });

  it('lỗi mạng: báo lỗi và cho thử lại', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Mất mạng'));
    render(<DesktopCasePage instanceId={ID} search="" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Mất mạng/);
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    expect(await screen.findByTestId('drawer')).toBeTruthy();
  });
});
