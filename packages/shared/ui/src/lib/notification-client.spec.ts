import { io } from 'socket.io-client';
import { authFetch, refreshSession } from './auth-fetch';
import { BrowserNotificationClient, LOOKING_HEARTBEAT_MS, startLookingReport } from './notification-client';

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
      emit: jest.fn(),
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
      emit: jest.Mock;
      connect: jest.Mock;
      disconnect: jest.Mock;
    } = {
      connected: false,
      on: jest.fn(),
      emit: jest.fn(),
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

  it('đang chờ nhịp lùi của socket.io (connect() không làm gì): đóng hẳn rồi mở lại để nối NGAY', async () => {
    const { socket } = fakeSocket();
    const order: string[] = [];
    socket.disconnect.mockImplementation(() => void order.push('disconnect'));
    socket.connect.mockImplementation(() => {
      order.push('connect');
      socket.connected = true;
    });
    jest.mocked(io).mockReturnValue(socket as never);
    new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() });
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(10);
    expect(order).toEqual(['disconnect', 'connect']);
  });

  it('có mạng lại khi trang đang ẩn (khung chat trợ lý ẩn) vẫn nối ngay; focus/hiện trang khi đang ẩn thì không', async () => {
    const hidden = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const { socket } = fakeSocket();
      jest.mocked(io).mockReturnValue(socket as never);
      new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() });
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(10);
      expect(socket.connect).not.toHaveBeenCalled();
      window.dispatchEvent(new Event('online'));
      await jest.advanceTimersByTimeAsync(10);
      expect(socket.connect).toHaveBeenCalledTimes(1);
    } finally {
      hidden.mockRestore();
    }
  });

  it('trợ lý máy tính gửi {type:"wake"}: socket đứt thì nối lại ngay; socket đang nối tốt (đang gọi) thì không đụng; đóng kết nối thì thôi nghe', async () => {
    const listeners = new Set<(event: { data: unknown }) => void>();
    const webview = {
      postMessage: jest.fn(),
      addEventListener: jest.fn((_type: string, listener: (event: { data: unknown }) => void) => void listeners.add(listener)),
      removeEventListener: jest.fn((_type: string, listener: (event: { data: unknown }) => void) => void listeners.delete(listener)),
    };
    const win = window as unknown as { chrome?: unknown };
    win.chrome = { webview };
    try {
      const { socket } = fakeSocket();
      jest.mocked(io).mockReturnValue(socket as never);
      const connection = new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() });
      const send = (data: unknown) => listeners.forEach((listener) => listener({ data }));
      send({ type: 'visibility', visible: true });
      await jest.advanceTimersByTimeAsync(10);
      expect(socket.connect).not.toHaveBeenCalled();
      send({ type: 'wake', reason: 'resume' });
      await jest.advanceTimersByTimeAsync(10);
      expect(socket.disconnect).toHaveBeenCalledTimes(1);
      expect(socket.connect).toHaveBeenCalledTimes(1);
      // Đã nối tốt: tin wake tiếp theo không ngắt socket đang dùng.
      send('{"type":"wake","reason":"network"}');
      await jest.advanceTimersByTimeAsync(10);
      expect(socket.disconnect).toHaveBeenCalledTimes(1);
      connection.disconnect();
      expect(listeners.size).toBe(0);
    } finally {
      delete win.chrome;
    }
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

describe('báo "đang nhìn trang" cho máy chủ realtime (trợ lý máy tính chỉ im khi người dùng THỰC SỰ nhìn)', () => {
  function look(visible: boolean, focused: boolean) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') });
    jest.spyOn(document, 'hasFocus').mockReturnValue(focused);
  }
  function fake(connected = true) {
    const listeners = new Map<string, () => void>();
    const socket = {
      connected,
      emit: jest.fn(),
      on: jest.fn((event: string, listener: () => void) => void listeners.set(event, listener)),
    };
    return { socket, listeners };
  }
  const sent = (socket: { emit: jest.Mock }) => socket.emit.mock.calls.map(([event, payload]) => [event, (payload as { looking: boolean }).looking]);

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('khi nối: báo trạng thái hiện tại; đổi tab/mất focus báo `false` sau khi gom; quay lại báo `true`; không đổi thì không gửi lại', () => {
    look(true, true);
    const { socket, listeners } = fake(true);
    const stop = startLookingReport(socket);
    listeners.get('connect')?.();
    expect(sent(socket)).toEqual([['presence.looking', true]]);
    look(true, false);
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('blur'));
    jest.advanceTimersByTime(400);
    expect(sent(socket)).toEqual([['presence.looking', true], ['presence.looking', false]]);
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(400);
    expect(sent(socket)).toHaveLength(2);
    look(true, true);
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(400);
    expect(sent(socket)).toEqual([['presence.looking', true], ['presence.looking', false], ['presence.looking', true]]);
    stop();
  });

  it('tab ẩn dù cửa sổ còn focus thì không tính là nhìn; còn nhìn thì nhắc lại mỗi 30 giây để gia hạn, không nhìn thì im', () => {
    look(false, true);
    const { socket, listeners } = fake(true);
    const stop = startLookingReport(socket);
    listeners.get('connect')?.();
    expect(sent(socket)).toEqual([['presence.looking', false]]);
    jest.advanceTimersByTime(LOOKING_HEARTBEAT_MS * 3);
    expect(socket.emit).toHaveBeenCalledTimes(1);
    look(true, true);
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(400);
    socket.emit.mockClear();
    jest.advanceTimersByTime(LOOKING_HEARTBEAT_MS * 2);
    expect(sent(socket)).toEqual([['presence.looking', true], ['presence.looking', true]]);
    stop();
    socket.emit.mockClear();
    jest.advanceTimersByTime(LOOKING_HEARTBEAT_MS * 2);
    expect(socket.emit).not.toHaveBeenCalled();
  });

  it('chưa kết nối thì không gửi; nối lại (connect lần nữa) gửi lại trạng thái dù không đổi', () => {
    look(true, true);
    const { socket, listeners } = fake(false);
    startLookingReport(socket);
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(400);
    expect(socket.emit).not.toHaveBeenCalled();
    socket.connected = true;
    listeners.get('connect')?.();
    listeners.get('connect')?.();
    expect(socket.emit).toHaveBeenCalledTimes(2);
  });

  it('trang thường báo, cửa sổ của trợ lý (clientKind) thì không', () => {
    look(true, true);
    const handlers = new Map<string, ((...args: unknown[]) => void)[]>();
    const socket: { connected: boolean; emit: jest.Mock; on: jest.Mock; connect: jest.Mock; disconnect: jest.Mock } = {
      connected: true,
      emit: jest.fn(),
      on: jest.fn((event: string, handler: (...args: unknown[]) => void) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        return socket;
      }),
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
    const fire = (event: string) => handlers.get(event)?.forEach((handler) => handler());
    jest.mocked(io).mockReturnValue(socket as never);
    const web = new BrowserNotificationClient().connect({ onConnected: jest.fn(), onEvent: jest.fn() });
    fire('connect');
    expect(socket.emit).toHaveBeenCalledWith('presence.looking', { looking: true });
    web.disconnect();
    socket.emit.mockClear();
    handlers.clear();
    const desk = new BrowserNotificationClient(undefined, 'desktop-chat').connect({ onConnected: jest.fn(), onEvent: jest.fn() });
    fire('connect');
    expect(socket.emit).not.toHaveBeenCalled();
    desk.disconnect();
  });
});
