/** @jest-environment jsdom */
import type { ChatConversationView, MyProfile } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setUserGestureCheckForTest } from '@enterprise-platform/shared-ui';
import { DesktopChat } from './desktop-chat';

const mockProviderProps: { last?: { toasts?: boolean; realtimeClient?: string; onSessionRevoked?: unknown } } = {};

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  NotificationProvider: (props: { children: ReactNode; toasts?: boolean; realtimeClient?: string; onSessionRevoked?: unknown }) => {
    mockProviderProps.last = { toasts: props.toasts, realtimeClient: props.realtimeClient, onSessionRevoked: props.onSessionRevoked };
    return <>{props.children}</>;
  },
  SessionKeepAlive: () => null,
  toast: Object.assign(jest.fn(), { error: jest.fn(), dismiss: jest.fn() }),
  useRealtimeStatus: () => true,
  useRealtimeEvent: () => undefined,
}));

const ME: MyProfile = { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Tôi', email: 't@test.local', avatarVersion: null };
const C1 = 'bbbbbbbb-0000-4000-8000-00000000000a';
const C2 = 'bbbbbbbb-0000-4000-8000-00000000000b';
const W1 = 'cccccccc-0000-4000-8000-00000000000c';

function view(id: string, over: Partial<ChatConversationView> = {}): ChatConversationView {
  return {
    id, kind: 'group', title: `Nhóm ${id.slice(-1)}`, peerUserId: null, memberIds: [ME.userId], memberCount: 2, myRole: 'member',
    muted: false, mutedUntil: null, pinnedAt: null, markedUnread: false, unreadCount: 0, unreadMentionCount: 0,
    lastMessage: null, lastMessageAt: '2026-12-02T08:00:00.000Z', createdAt: '2026-12-01T08:00:00.000Z', avatarVersion: null, ...over,
  } as ChatConversationView;
}

const mockApi = {
  profile: jest.fn(),
  conversations: jest.fn(),
  conversation: jest.fn(),
  update: jest.fn(),
  markRead: jest.fn(),
};
const mockAssistant = { available: false };
jest.mock('./assistant-pane', () => ({ useAssistantAvailable: () => mockAssistant.available }));
// Cuộc gọi có spec riêng; ở đây chỉ cần khung chat đứng được khi có/không có nhà cung cấp cuộc gọi.
jest.mock('./call/call-context', () => ({ CallProvider: ({ children }: { children: unknown }) => children }));
jest.mock('./call/call-layer', () => ({ CallLayer: () => null }));
jest.mock('./chat-api', () => {
  class ChatApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return { ChatApiError, chatApi: new Proxy({}, { get: (_target, key: string) => (mockApi as Record<string, unknown>)[key] }) };
});
const P1 = 'dddddddd-0000-4000-8000-00000000000d';
// Chat chung của dự án: kênh `project`, id là id DỰ ÁN, không ứng với công việc nào.
const mockProjectChannel = { kind: 'project', workItemId: P1, unread: 0, unreadMentions: 0, markedUnread: false, muted: false, mutedUntil: null, pinnedAt: null, lastMessage: null };
const W2 = 'cccccccc-0000-4000-8000-00000000000e';
const mockWorkItem2 = { workItemId: W2, unread: 0, unreadMentions: 0, markedUnread: false, muted: false, mutedUntil: null, pinnedAt: null, lastMessage: null };
const mockWorkItem = { workItemId: W1, unread: 2, unreadMentions: 0, markedUnread: false, muted: false, mutedUntil: null, pinnedAt: null, lastMessage: null };
jest.mock('./work-chat-api', () => ({
  workChatApi: {
    inbox: jest.fn(async () => ({ items: [mockWorkItem, mockWorkItem2, mockProjectChannel], hasMore: false, nextBefore: null })),
    unread: jest.fn(async () => ({ total: 2, mentions: 0, channels: 1 })),
  },
}));
jest.mock('./work-chat-prefs-api', () => ({ workChatPrefsApi: { update: jest.fn(async () => undefined), markRead: jest.fn(async () => undefined) } }));
jest.mock('./people-directory', () => ({ ensurePeople: jest.fn(async () => undefined), usePeople: () => ({ people: [], byId: new Map() }) }));
jest.mock('./contact-aliases', () => ({ ensureAliases: jest.fn(async () => undefined) }));
const mockPushClient = { syncPushSubscription: jest.fn(async () => 'off'), disablePushSubscription: jest.fn(async () => undefined) };
jest.mock('./push-client', () => ({
  syncPushSubscription: (...args: unknown[]) => mockPushClient.syncPushSubscription(...(args as [])),
  disablePushSubscription: () => mockPushClient.disablePushSubscription(),
}));
// Cú bấm trong jsdom luôn "không thật"; thay phép kiểm để giả lập người dùng bấm.
const mockGesture = { trusted: true };
setUserGestureCheckForTest(() => mockGesture.trusted);

// Khung chat thật đã có test riêng; ở đây chỉ cần soi trạng thái và có vài liên kết để bấm.
jest.mock('./chat-panel', () => ({
  ChatPanel: ({ variant, tabs }: { variant?: string; tabs?: boolean }) => {
    const { useChat: useChatContext } = jest.requireActual('./chat-context') as typeof import('./chat-context');
    const chat = useChatContext();
    return (
      <div data-testid="panel" data-variant={variant} data-tabs={String(tabs)}>
        <output data-testid="state">{JSON.stringify({ tab: chat.tab, activeId: chat.activeId, activeWorkId: chat.activeWorkId, open: chat.open })}</output>
        <button type="button" onClick={() => chat.setTab('work')}>tab công việc</button>
        <button type="button" onClick={() => { chat.setTab('messages'); chat.setActiveId(C2); }}>mở C2</button>
        <output data-testid="detail">{JSON.stringify(chat.workDetail ? { openId: chat.workDetail.openId } : null)}</output>
        <button type="button" onClick={() => chat.workDetail?.toggle(W1)}>chi tiết W1</button>
        <button type="button" onClick={() => chat.workDetail?.toggle(W2)}>chi tiết W2</button>
        <button type="button" onClick={() => { chat.setTab('work'); chat.setActiveWorkId(W2); }}>mở chat W2</button>
        <a href="/modules/workspace/tasks/1">trang công việc</a>
        <a href="https://example.com/tai-lieu">trang ngoài</a>
        <a href={`/dashboard#chat/work/${W1}`}>đoạn chat công việc</a>
        <a href="/api/chat/v1/attachments/1/download">tải tệp</a>
        <button type="button" onClick={() => globalThis.open('/api/workspace/v1/documents/1/download?mode=preview', '_blank')}>xem trước</button>
      </div>
    );
  },
}));

type Listener = (event: { data: unknown }) => void;
function installHost() {
  const listeners = new Set<Listener>();
  const posted: Array<Record<string, unknown>> = [];
  (window as unknown as { chrome?: unknown }).chrome = {
    webview: {
      postMessage: (message: Record<string, unknown>) => posted.push(message),
      addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    },
  };
  return {
    posted,
    ofType: (type: string) => posted.filter((message) => message['type'] === type),
    send: (data: unknown) => act(() => listeners.forEach((listener) => listener({ data }))),
  };
}

const state = () => JSON.parse(screen.getByTestId('state').textContent ?? '{}') as { tab: string; activeId: string | null; activeWorkId: string | null; open: boolean };

describe('trang /desktop/chat', () => {
  beforeEach(() => {
    delete (window as unknown as { chrome?: unknown }).chrome;
    window.history.replaceState(null, '', '/desktop/chat');
    mockGesture.trusted = true;
    mockProviderProps.last = undefined;
    mockPushClient.syncPushSubscription.mockClear();
    mockPushClient.disablePushSubscription.mockClear();
    mockApi.profile.mockReset();
    mockApi.profile.mockResolvedValue(ME);
    mockApi.conversations.mockResolvedValue({ items: [view(C1, { unreadCount: 3 }), view(C2, { unreadCount: 1, muted: true })] });
    jest.spyOn(document, 'hasFocus').mockReturnValue(false);
  });
  afterEach(() => jest.restoreAllMocks());

  it('trợ lý: báo app tenant có tab Trợ lý AI (sau ready); app mở tab assistant thì khung chat chuyển sang tab đó', async () => {
    mockAssistant.available = true;
    try {
      const host = installHost();
      render(<DesktopChat search="?embed=1" />);
      await waitFor(() => expect(host.ofType('assistant')).toEqual([{ type: 'assistant', available: true }]));
      expect(host.posted.findIndex((m) => m['type'] === 'ready')).toBeLessThan(host.posted.findIndex((m) => m['type'] === 'assistant'));
      host.send({ type: 'open', tab: 'assistant' });
      await waitFor(() => expect(state().tab).toBe('assistant'));
      await waitFor(() => expect(host.ofType('active').at(-1)).toMatchObject({ type: 'active', tab: 'assistant' }));
      expect(window.location.search).toContain('tab=assistant');
    } finally {
      mockAssistant.available = false;
    }
  });

  it('mở bằng trình duyệt: dùng khung chat dạng trang có thanh tab, không nhãn realtime của trợ lý, không gửi gì cho app', async () => {
    render(<DesktopChat search="" />);
    const panel = await screen.findByTestId('panel');
    expect(panel.dataset['variant']).toBe('page');
    expect(panel.dataset['tabs']).toBe('true');
    expect(mockProviderProps.last).toMatchObject({ toasts: false, realtimeClient: undefined, onSessionRevoked: undefined });
    // Trình duyệt thường: luôn "đang mở".
    expect(state().open).toBe(true);
  });

  it('trợ lý: gửi ready rồi unread {internal, work} cùng nguồn với huy hiệu web; realtime mang nhãn desktop-chat; không Web Push', async () => {
    const host = installHost();
    render(<DesktopChat search="?embed=1" />);
    await waitFor(() => expect(host.ofType('unread').length).toBeGreaterThan(0));
    expect(host.posted[0]).toEqual({ type: 'ready' });
    // Cuộc tắt thông báo không cộng vào số chưa đọc (cùng cách tính với chấm đỏ của web).
    await waitFor(() => expect(host.ofType('unread').at(-1)).toEqual({ type: 'unread', internal: 3, work: 2 }));
    expect(mockProviderProps.last).toMatchObject({ toasts: false, realtimeClient: 'desktop-chat-calls' });
    expect(screen.getByTestId('panel').dataset['tabs']).toBe('false');
    expect(mockPushClient.syncPushSubscription).not.toHaveBeenCalled();
    expect(mockPushClient.disablePushSubscription).not.toHaveBeenCalled();
    // Chỉ gửi lại khi số đổi.
    const count = host.ofType('unread').length;
    host.send({ type: 'visibility', visible: true });
    expect(host.ofType('unread').length).toBe(count);
  });

  it('tham số trang mở đúng tab/đoạn; đổi đoạn thì thanh địa chỉ đổi theo mà không tải lại, vẫn giữ embed', async () => {
    installHost();
    render(<DesktopChat search={`?tab=work&work=${W1}&embed=1`} />);
    await waitFor(() => expect(state()).toMatchObject({ tab: 'work', activeWorkId: W1 }));
    expect(window.location.pathname + window.location.search).toBe(`/desktop/chat?tab=work&work=${W1}&embed=1`);
    fireEvent.click(screen.getByRole('button', { name: 'mở C2' }));
    await waitFor(() => expect(window.location.search).toBe(`?tab=internal&conversation=${C2}&embed=1`));
    expect(state()).toMatchObject({ tab: 'messages', activeId: C2 });
  });

  it('tin open của app đổi tab/đoạn tại chỗ; active báo đúng đoạn và trạng thái hiện', async () => {
    const host = installHost();
    render(<DesktopChat search="?embed=1" />);
    await screen.findByTestId('panel');
    // Cửa sổ tạo sẵn và ẩn: chưa "đang mở" nên không đánh dấu đã xem, KỂ CẢ khi trang đang giữ focus.
    (document.hasFocus as jest.Mock).mockReturnValue(true);
    expect(state().open).toBe(false);
    host.send({ type: 'open', tab: 'internal', conversation: C1 });
    await waitFor(() => expect(state()).toMatchObject({ tab: 'messages', activeId: C1 }));
    await waitFor(() => expect(host.ofType('active').at(-1)).toEqual({ type: 'active', tab: 'internal', conversation: C1, visible: false }));
    host.send({ type: 'visibility', visible: true });
    await waitFor(() => expect(host.ofType('active').at(-1)).toEqual({ type: 'active', tab: 'internal', conversation: C1, visible: true }));
    expect(state().open).toBe(true);
    host.send({ type: 'open', tab: 'work', work: W1 });
    await waitFor(() => expect(host.ofType('active').at(-1)).toEqual({ type: 'active', tab: 'work', work: W1, visible: true }));
    expect(window.location.search).toBe(`?tab=work&work=${W1}&embed=1`);
    // Tin lạ bị bỏ qua.
    host.send({ type: 'navigate', url: 'https://evil.example' });
    expect(state()).toMatchObject({ tab: 'work', activeWorkId: W1 });
  });

  it('trợ lý: liên kết ra ngoài chat gửi open-external và không điều hướng; liên kết tới đoạn chat mở tại chỗ; đường tải tệp để WebView tải', async () => {
    const originalOpen = window.open;
    const realOpen = jest.fn(() => null);
    window.open = realOpen as unknown as typeof window.open;
    const host = installHost();
    render(<DesktopChat search="?embed=1" />);
    await screen.findByTestId('panel');

    const internal = screen.getByRole('link', { name: 'trang công việc' });
    expect(fireEvent.click(internal)).toBe(false);
    expect(host.ofType('open-external').at(-1)).toEqual({ type: 'open-external', url: '/modules/workspace/tasks/1' });

    expect(fireEvent.click(screen.getByRole('link', { name: 'trang ngoài' }))).toBe(false);
    expect(host.ofType('open-external').at(-1)).toEqual({ type: 'open-external', url: 'https://example.com/tai-lieu' });

    expect(fireEvent.click(screen.getByRole('link', { name: 'đoạn chat công việc' }))).toBe(false);
    await waitFor(() => expect(state()).toMatchObject({ tab: 'work', activeWorkId: W1 }));

    const before = host.ofType('open-external').length;
    // Không chặn (trả true = không preventDefault): WebView tự tải.
    expect(fireEvent.click(screen.getByRole('link', { name: 'tải tệp' }))).toBe(true);
    expect(host.ofType('open-external').length).toBe(before);

    // Code tự bấm thẻ <a> để tải tệp (không phải người dùng): không đụng tới.
    mockGesture.trusted = false;
    expect(fireEvent.click(internal)).toBe(true);
    expect(host.ofType('open-external').length).toBe(before);
    mockGesture.trusted = true;

    // window.open xem trước tệp (/api): để WebView mở thật cho app quyết định (cửa sổ xem trong app), không đẩy ra trình duyệt.
    fireEvent.click(screen.getByRole('button', { name: 'xem trước' }));
    expect(host.ofType('open-external').length).toBe(before);
    expect(realOpen).toHaveBeenCalledWith('/api/workspace/v1/documents/1/download?mode=preview', '_blank', undefined);
    window.open = originalOpen;
  });

  it('mở bằng trình duyệt: không chặn liên kết và không đổi window.open', async () => {
    const originalOpen = window.open;
    render(<DesktopChat search="" />);
    await screen.findByTestId('panel');
    expect(fireEvent.click(screen.getByRole('link', { name: 'trang công việc' }))).toBe(true);
    expect(window.open).toBe(originalOpen);
  });

  it('trợ lý: thả tệp ra ngoài ô soạn không làm cửa sổ chat mở tệp đó', async () => {
    installHost();
    render(<DesktopChat search="?embed=1" />);
    await screen.findByTestId('panel');
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    window.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
  });

  it('?expired=1: báo app session-expired một lần, hiện lời chờ đăng nhập lại, không gọi API', async () => {
    const host = installHost();
    render(<DesktopChat search="?expired=1&embed=1" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Phiên đăng nhập đã hết hạn/);
    expect(screen.getByRole('alert').textContent).toMatch(/Đang đăng nhập lại…/);
    expect(host.ofType('session-expired')).toHaveLength(1);
    expect(mockApi.profile).not.toHaveBeenCalled();
  });

  it('API trả 401 mà làm mới phiên bị từ chối (sự kiện của authFetch): báo app session-expired đúng một lần', async () => {
    const host = installHost();
    render(<DesktopChat search="?embed=1" />);
    await screen.findByTestId('panel');
    act(() => {
      window.dispatchEvent(new Event('ep-auth:session-expired'));
      window.dispatchEvent(new Event('ep-auth:session-expired'));
    });
    expect(host.ofType('session-expired')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toMatch(/Phiên đăng nhập đã hết hạn/);
  });

  it('hồ sơ trả 401 ở trình duyệt: hiện nút đăng nhập lại giữ đúng đường dẫn quay về', async () => {
    const { ChatApiError } = jest.requireMock('./chat-api') as { ChatApiError: new (message: string, status: number) => Error };
    mockApi.profile.mockRejectedValue(new ChatApiError('hết hạn', 401));
    render(<DesktopChat search={`?tab=internal&conversation=${C1}`} />);
    const link = await screen.findByRole('link', { name: 'Đăng nhập lại' });
    expect(link.getAttribute('href')).toBe(`/login?next=${encodeURIComponent(`/desktop/chat?tab=internal&conversation=${C1}`)}`);
  });

  it('lỗi khác khi tải: báo lỗi và cho thử lại', async () => {
    mockApi.profile.mockRejectedValueOnce(new Error('Mất mạng'));
    render(<DesktopChat search="" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Mất mạng/);
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    expect(await screen.findByTestId('panel')).toBeTruthy();
  });

  it('trợ lý: người dùng bấm hoặc gõ trong trang thì coi là đang hiện; WebView báo trang bị ẩn thì coi là ẩn', async () => {
    installHost();
    render(<DesktopChat search="?embed=1" />);
    await screen.findByTestId('panel');
    expect(state().open).toBe(false);
    fireEvent.pointerDown(screen.getByTestId('panel'));
    expect(state().open).toBe(true);
    const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(state().open).toBe(false);
    visibility.mockRestore();
    fireEvent.keyDown(window, { key: 'a' });
    expect(state().open).toBe(true);
  });

  describe('work-detail: khung chi tiết công việc chỉ mở khi người dùng bấm nút', () => {
    const workDetails = (host: ReturnType<typeof installHost>) => host.ofType('work-detail');
    const detail = () => JSON.parse(screen.getByTestId('detail').textContent ?? 'null') as { openId: string | null } | null;

    it('chọn cuộc chat công việc KHÔNG gửi work-detail (không tự mở); bấm nút chi tiết mới gửi {type:"work-detail", workItemId}, bấm lại thì null', async () => {
      const host = installHost();
      render(<DesktopChat search="?embed=1" />);
      await screen.findByTestId('panel');
      await waitFor(() => expect(host.ofType('ready')).toHaveLength(1));
      host.send({ type: 'open', tab: 'work', work: W1 });
      await waitFor(() => expect(state()).toMatchObject({ tab: 'work', activeWorkId: W1 }));
      await act(async () => undefined);
      expect(workDetails(host)).toHaveLength(0);
      expect(detail()).toEqual({ openId: null });

      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W1' }));
      await waitFor(() => expect(workDetails(host)).toEqual([{ type: 'work-detail', workItemId: W1 }]));
      // Sau ready.
      expect(host.posted.findIndex((message) => message['type'] === 'ready')).toBeLessThan(host.posted.findIndex((message) => message['type'] === 'work-detail'));
      expect(detail()).toEqual({ openId: W1 });
      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W1' }));
      await waitFor(() => expect(workDetails(host).at(-1)).toEqual({ type: 'work-detail', workItemId: null }));
      expect(workDetails(host)).toHaveLength(2);
    });

    it('nút ở dòng của cuộc chat khác (không phải cuộc đang mở) hiện chi tiết của dòng đó, không đổi cuộc chat đang mở', async () => {
      const host = installHost();
      render(<DesktopChat search={`?tab=work&work=${W1}&embed=1`} />);
      await waitFor(() => expect(state().activeWorkId).toBe(W1));
      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W2' }));
      await waitFor(() => expect(workDetails(host)).toEqual([{ type: 'work-detail', workItemId: W2 }]));
      expect(state().activeWorkId).toBe(W1);
    });

    it('đang mở chi tiết mà đổi sang cuộc chat công việc khác: cập nhật sang công việc của cuộc mới', async () => {
      const host = installHost();
      render(<DesktopChat search={`?tab=work&work=${W1}&embed=1`} />);
      await waitFor(() => expect(state().activeWorkId).toBe(W1));
      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W1' }));
      await waitFor(() => expect(workDetails(host)).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: 'mở chat W2' }));
      await waitFor(() => expect(workDetails(host).at(-1)).toEqual({ type: 'work-detail', workItemId: W2 }));
      host.send({ type: 'open', tab: 'work', work: W1 });
      await waitFor(() => expect(workDetails(host).at(-1)).toEqual({ type: 'work-detail', workItemId: W1 }));
    });

    it('đang mở chi tiết mà sang chat nội bộ, hoặc chọn chat chung của dự án (kênh project): đóng (null)', async () => {
      const host = installHost();
      render(<DesktopChat search={`?tab=work&work=${W1}&embed=1`} />);
      await waitFor(() => expect(state().activeWorkId).toBe(W1));
      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W1' }));
      await waitFor(() => expect(workDetails(host)).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: 'mở C2' }));
      await waitFor(() => expect(workDetails(host).at(-1)).toEqual({ type: 'work-detail', workItemId: null }));

      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W1' }));
      await waitFor(() => expect(workDetails(host).at(-1)).toEqual({ type: 'work-detail', workItemId: W1 }));
      host.send({ type: 'open', tab: 'work', work: P1 });
      await waitFor(() => expect(workDetails(host).at(-1)).toEqual({ type: 'work-detail', workItemId: null }));
      expect(detail()).toEqual({ openId: null });
    });

    it('khi chi tiết đóng, đổi cuộc chat không làm mở chi tiết', async () => {
      const host = installHost();
      render(<DesktopChat search="?embed=1" />);
      await screen.findByTestId('panel');
      await waitFor(() => expect(host.ofType('ready')).toHaveLength(1));
      host.send({ type: 'open', tab: 'work', work: W1 });
      await waitFor(() => expect(state().activeWorkId).toBe(W1));
      fireEvent.click(screen.getByRole('button', { name: 'mở chat W2' }));
      await waitFor(() => expect(state().activeWorkId).toBe(W2));
      await act(async () => undefined);
      expect(workDetails(host)).toHaveLength(0);
    });

    it('cửa sổ chat bị ẩn (đổi sang tab Thông báo hay thu về biểu tượng): đóng chi tiết', async () => {
      const host = installHost();
      render(<DesktopChat search={`?tab=work&work=${W1}&embed=1`} />);
      await waitFor(() => expect(state().activeWorkId).toBe(W1));
      host.send({ type: 'visibility', visible: true });
      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W1' }));
      await waitFor(() => expect(workDetails(host)).toHaveLength(1));
      host.send({ type: 'visibility', visible: false });
      await waitFor(() => expect(workDetails(host).at(-1)).toEqual({ type: 'work-detail', workItemId: null }));
    });

    it('app báo đã đóng khung bên trái ({type:"work-detail", workItemId:null}): nút về trạng thái đóng và KHÔNG gửi lại (tránh dội qua lại)', async () => {
      const host = installHost();
      render(<DesktopChat search={`?tab=work&work=${W1}&embed=1`} />);
      await waitFor(() => expect(state().activeWorkId).toBe(W1));
      fireEvent.click(screen.getByRole('button', { name: 'chi tiết W1' }));
      await waitFor(() => expect(workDetails(host)).toHaveLength(1));
      host.send({ type: 'work-detail', workItemId: null });
      await waitFor(() => expect(detail()).toEqual({ openId: null }));
      await act(async () => undefined);
      expect(workDetails(host)).toHaveLength(1);
      // Id sai dạng từ app bị bỏ.
      host.send({ type: 'work-detail', workItemId: '../x' });
      await act(async () => undefined);
      expect(detail()).toEqual({ openId: null });
    });

    it('mở bằng trình duyệt thường: không có khung chi tiết (không có nút, không gửi gì)', async () => {
      const host = installHost();
      delete (window as unknown as { chrome?: unknown }).chrome;
      render(<DesktopChat search={`?tab=work&work=${W1}`} />);
      await waitFor(() => expect(state().activeWorkId).toBe(W1));
      expect(detail()).toBeNull();
      expect(host.posted).toHaveLength(0);
    });
  });
});
