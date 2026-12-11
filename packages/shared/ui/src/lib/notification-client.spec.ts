import { io } from 'socket.io-client';
import { authFetch, refreshSession } from './auth-fetch';
import { BrowserNotificationClient } from './notification-client';

jest.mock('socket.io-client', () => ({ io: jest.fn() }));
jest.mock('./auth-fetch', () => ({ authFetch: jest.fn(), refreshSession: jest.fn().mockResolvedValue(true) }));

describe('BrowserNotificationClient list and groups', () => {
  const json = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as Response;
  beforeEach(() => jest.mocked(authFetch).mockReset());

  it('sends the group and trimmed search filters and reads the group list', async () => {
    jest
      .mocked(authFetch)
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json([{ module: 'hrm', category: 'approval' }]));
    const client = new BrowserNotificationClient();

    await client.list({ limit: 30, unread: true, module: 'hrm', category: 'approval', query: '  phê duyệt ' });
    await expect(client.groups()).resolves.toEqual([{ module: 'hrm', category: 'approval' }]);

    const first = new URL(String(jest.mocked(authFetch).mock.calls[0][0]), 'http://localhost');
    expect(first.pathname).toBe('/api/realtime/v1/notifications');
    expect(Object.fromEntries(first.searchParams)).toEqual({
      limit: '30',
      unread: 'true',
      module: 'hrm',
      category: 'approval',
      q: 'phê duyệt',
    });
    expect(String(jest.mocked(authFetch).mock.calls[1][0])).toBe('/api/realtime/v1/notifications/groups');
  });

  it('omits an empty search from the request', async () => {
    jest.mocked(authFetch).mockResolvedValueOnce(json({ items: [] }));

    await new BrowserNotificationClient().list({ query: '   ' });

    expect(String(jest.mocked(authFetch).mock.calls[0][0])).toBe('/api/realtime/v1/notifications');
  });
});

describe('BrowserNotificationClient reconnect policy', () => {
  it('spreads reconnect attempts with explicit jittered exponential backoff', () => {
    const socket = {
      connected: true,
      on: jest.fn().mockReturnThis(),
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
    jest.mocked(io).mockReturnValue(socket as never);

    new BrowserNotificationClient().connect({
      onConnected: jest.fn(),
      onEvent: jest.fn(),
    });

    expect(io).toHaveBeenCalledWith(
      expect.objectContaining({
        reconnection: true,
        reconnectionDelay: 2_000,
        reconnectionDelayMax: 30_000,
        randomizationFactor: 1,
      }),
    );
  });
});

describe('BrowserNotificationClient: nhãn loại máy khách trong handshake realtime', () => {
  const ioMock = jest.requireMock('socket.io-client').io as jest.Mock;
  const fakeSocket = { connected: true, on: jest.fn(), io: { on: jest.fn() }, connect: jest.fn(), disconnect: jest.fn(), emit: jest.fn() };

  beforeEach(() => {
    ioMock.mockReset();
    ioMock.mockReturnValue(fakeSocket);
  });

  it('web thường: không gửi auth (giữ nguyên như cũ)', () => {
    new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() } as never);
    expect(ioMock.mock.calls[0]?.[0]).not.toHaveProperty('auth');
  });

  it('cửa sổ chat của trợ lý: gửi auth.client = desktop-chat, vẫn dùng cookie phiên', () => {
    new BrowserNotificationClient(undefined, 'desktop-chat').connect({ onConnected: jest.fn(), onEvent: jest.fn() } as never);
    expect(ioMock.mock.calls[0]?.[0]).toMatchObject({ auth: { client: 'desktop-chat' }, withCredentials: true, path: '/realtime/socket.io' });
    expect((ioMock.mock.calls[0]?.[0] as { auth: Record<string, unknown> }).auth).not.toHaveProperty('calls');
  });

  it('trang chat của trợ lý có đổ chuông cuộc gọi: vẫn là desktop-chat, thêm auth.calls = true', () => {
    new BrowserNotificationClient(undefined, 'desktop-chat-calls').connect({ onConnected: jest.fn(), onEvent: jest.fn() } as never);
    expect(ioMock.mock.calls[0]?.[0]).toMatchObject({ auth: { client: 'desktop-chat', calls: true }, withCredentials: true });
  });
});

describe('BrowserNotificationClient: nối lại khi máy chủ ngắt vì phiên (cookie bắt tay hết hạn)', () => {
  function fakeSocket() {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const socket: {
      connected: boolean;
      on: jest.Mock;
      connect: jest.Mock;
      disconnect: jest.Mock;
    } = {
      connected: false,
      on: jest.fn(),
      connect: jest.fn(() => {
        socket.connected = true;
      }),
      disconnect: jest.fn(),
    };
    socket.on.mockImplementation((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler);
      return socket;
    });
    return { socket, handlers };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(refreshSession).mockClear();
  });
  afterEach(() => jest.useRealTimers());

  it('"io server disconnect": làm mới phiên rồi gọi connect() để bắt tay mang cookie mới', async () => {
    const { socket, handlers } = fakeSocket();
    jest.mocked(io).mockReturnValue(socket as never);
    const onDisconnected = jest.fn();
    new BrowserNotificationClient().connect({ onConnected: jest.fn(), onDisconnected, onEvent: jest.fn() });
    handlers.get('disconnect')?.('io server disconnect');
    expect(onDisconnected).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(3_500);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it('mất kết nối kiểu khác (socket.io tự nối lại) thì không can thiệp thêm', async () => {
    const { socket, handlers } = fakeSocket();
    jest.mocked(io).mockReturnValue(socket as never);
    new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() });
    handlers.get('disconnect')?.('transport close');
    await jest.advanceTimersByTimeAsync(5_000);
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('cửa sổ hiện lên / có mạng lại mà socket đang đứt thì nối lại ngay; đã nối rồi hoặc đã đóng thì không', async () => {
    const { socket } = fakeSocket();
    jest.mocked(io).mockReturnValue(socket as never);
    const connection = new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() });
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(10);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(10);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    socket.connected = false;
    connection.disconnect();
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(10);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it('chủ động ngắt (đóng trang) rồi máy chủ báo "io server disconnect" thì không nối lại', async () => {
    const { socket, handlers } = fakeSocket();
    jest.mocked(io).mockReturnValue(socket as never);
    const connection = new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() });
    connection.disconnect();
    handlers.get('disconnect')?.('io server disconnect');
    await jest.advanceTimersByTimeAsync(5_000);
    expect(socket.connect).not.toHaveBeenCalled();
  });
});
