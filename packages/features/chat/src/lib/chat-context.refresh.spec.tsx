/** @jest-environment jsdom */
import type { ChatConversationView, MyProfile } from '@enterprise-platform/contracts-chat';
import { act, render } from '@testing-library/react';
import { ChatProvider, useChat, type ChatContextValue } from './chat-context';

type Handler = (event: { data: unknown }) => void;
const realtime: { handler?: Handler; onStatus?: (connected: boolean) => void } = {};

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: Object.assign(jest.fn(), { error: jest.fn(), dismiss: jest.fn() }),
  useRealtimeStatus: () => true,
  useRealtimeEvent: (event: string, handler: Handler, onStatus?: (connected: boolean) => void) => {
    if (event === 'core.chat.changed') {
      realtime.handler = handler;
      realtime.onStatus = onStatus;
    }
  },
}));

const mockApi = {
  conversations: jest.fn(),
  conversation: jest.fn(),
  update: jest.fn(),
  markRead: jest.fn(),
  readAll: jest.fn(),
};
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
jest.mock('./work-chat-api', () => ({
  workChatApi: { inbox: jest.fn(async () => ({ items: [], hasMore: false, nextBefore: null })), unread: jest.fn(async () => ({ total: 0, mentions: 0, channels: 0 })) },
}));
jest.mock('./people-directory', () => ({ ensurePeople: jest.fn(async () => undefined), usePeople: () => ({ byId: new Map() }) }));
jest.mock('./contact-aliases', () => ({ ensureAliases: jest.fn(async () => undefined) }));
jest.mock('./push-client', () => ({ syncPushSubscription: jest.fn(async () => 'off'), disablePushSubscription: jest.fn(async () => undefined) }));
jest.mock('./desktop-notify', () => ({
  isLookingAtPage: () => false,
  notifyChat: jest.fn(async () => 'none'),
  refreshDesktopPermission: jest.fn(),
  retractChatNotice: jest.fn(),
  useChatSettings: () => ({ settings: { desktop: false }, permission: 'default' }),
}));

const ME: MyProfile = { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Tôi', email: 't@test.local', avatarVersion: null };
const A = 'bbbbbbbb-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';

function view(id: string, over: Partial<ChatConversationView> = {}): ChatConversationView {
  return {
    id, kind: 'group', title: `Nhóm ${id.slice(-1)}`, peerUserId: null, memberIds: [ME.userId], memberCount: 2, myRole: 'member',
    muted: false, mutedUntil: null, pinnedAt: null, markedUnread: false, unreadCount: 0, unreadMentionCount: 0,
    lastMessage: null, lastMessageAt: '2026-12-02T08:00:00.000Z', createdAt: '2026-12-01T08:00:00.000Z', avatarVersion: null, ...over,
  } as ChatConversationView;
}

const signal = (change: string, conversationId: string) => ({
  data: { conversationId, messageId: 'm1', change, actorUserId: 'cccccccc-0000-4000-8000-00000000000c', audience: 'members', recipientUserIds: [ME.userId] },
});

async function flush(ms = 400) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('ChatProvider: làm mới theo tín hiệu realtime', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-02T09:00:00.000Z'));
    realtime.handler = undefined;
    mockApi.conversations.mockReset().mockResolvedValue({ items: [view(A), view(B)], unreadTotal: 0 });
    mockApi.conversation.mockReset().mockImplementation(async (id: string) => view(id, { unreadCount: 1 }));
  });
  afterEach(() => jest.useRealTimers());

  async function mount() {
    render(
      <ChatProvider me={ME}>
        <span />
      </ChatProvider>,
    );
    await flush(0);
    expect(mockApi.conversations).toHaveBeenCalledTimes(1);
  }

  it('đã đọc, đã nhận, cảm xúc của người khác: không gọi API nào', async () => {
    await mount();
    for (const change of ['read', 'delivered', 'reaction.changed']) act(() => realtime.handler?.(signal(change, A)));
    await flush();
    expect(mockApi.conversations).toHaveBeenCalledTimes(1);
    expect(mockApi.conversation).not.toHaveBeenCalled();
  });

  it('tin mới: chỉ làm mới đúng cuộc đó, không tải lại cả danh sách; nhiều tín hiệu liền nhau của một cuộc gộp thành một lần', async () => {
    await mount();
    act(() => {
      realtime.handler?.(signal('message.created', A));
      realtime.handler?.(signal('message.created', A));
      realtime.handler?.(signal('delivered', A));
    });
    await flush();
    expect(mockApi.conversation).toHaveBeenCalledTimes(1);
    expect(mockApi.conversation).toHaveBeenCalledWith(A);
    expect(mockApi.conversations).toHaveBeenCalledTimes(1);
  });

  it('tin mới ở nhiều cuộc: mỗi cuộc một lần; quá nhiều cuộc thì tải cả danh sách một lần', async () => {
    await mount();
    act(() => {
      realtime.handler?.(signal('message.created', A));
      realtime.handler?.(signal('message.created', B));
    });
    await flush();
    expect(mockApi.conversation).toHaveBeenCalledTimes(2);
    mockApi.conversation.mockClear();
    act(() => {
      for (let index = 0; index < 8; index += 1) realtime.handler?.(signal('message.created', `dddddddd-0000-4000-8000-00000000000${index}`));
    });
    await flush();
    expect(mockApi.conversation).not.toHaveBeenCalled();
    expect(mockApi.conversations).toHaveBeenCalledTimes(2);
  });

  it('tuỳ chọn riêng đổi hoặc cuộc lạ (có thể đang ẩn) bị sửa/xoá tin: tải cả danh sách', async () => {
    await mount();
    act(() => realtime.handler?.(signal('prefs.changed', A)));
    await flush();
    expect(mockApi.conversations).toHaveBeenCalledTimes(2);
    act(() => realtime.handler?.(signal('message.edited', 'eeeeeeee-0000-4000-8000-00000000000e')));
    await flush();
    expect(mockApi.conversations).toHaveBeenCalledTimes(3);
    expect(mockApi.conversation).not.toHaveBeenCalled();
  });

  it('có lại kết nối: bỏ qua nếu vừa tải xong, còn không thì tải cả danh sách sau một khoảng rải đều', async () => {
    await mount();
    act(() => realtime.onStatus?.(true));
    await flush(3_000);
    expect(mockApi.conversations).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    act(() => realtime.onStatus?.(true));
    await flush(300);
    // Chưa tới hạn rải đều (0-2 giây) hoặc đã tới: sau tối đa 2,3 giây chắc chắn đã gọi.
    await flush(2_100);
    expect(mockApi.conversations).toHaveBeenCalledTimes(2);
  });

  it('cuộc không còn truy cập được (bị mời ra khỏi nhóm): bỏ khỏi danh sách thay vì tải lại tất cả', async () => {
    const { ChatApiError } = jest.requireMock('./chat-api') as { ChatApiError: new (message: string, status: number) => Error };
    await mount();
    mockApi.conversation.mockRejectedValueOnce(new ChatApiError('Không tìm thấy', 404));
    act(() => realtime.handler?.(signal('members.changed', A)));
    await flush();
    expect(mockApi.conversation).toHaveBeenCalledWith(A);
    expect(mockApi.conversations).toHaveBeenCalledTimes(1);
  });
});

describe('ChatProvider: Đánh dấu đã đọc tất cả', () => {
  let ctx: ChatContextValue | undefined;
  function Probe() {
    ctx = useChat();
    return null;
  }
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-02T09:00:00.000Z'));
    ctx = undefined;
    realtime.handler = undefined;
    mockApi.conversations.mockReset().mockResolvedValue({
      items: [view(A, { unreadCount: 3, unreadMentionCount: 1 }), view(B, { markedUnread: true }), view('ffffffff-0000-4000-8000-00000000000f', { muted: true, unreadCount: 5 })],
      unreadTotal: 9,
    });
    mockApi.readAll.mockReset().mockResolvedValue({ count: 3 });
  });
  afterEach(() => jest.useRealTimers());

  it('đặt mọi cuộc về đã đọc ngay (kể cả cuộc tắt thông báo và dấu chưa đọc tay), gọi máy chủ một lần và trả số cuộc; tiếng vọng prefs.changed của chính mình không tải lại', async () => {
    render(
      <ChatProvider me={ME}>
        <Probe />
      </ChatProvider>,
    );
    await flush(0);
    expect(ctx?.unreadTotal).toBeGreaterThan(0);
    let count = -1;
    await act(async () => {
      count = (await ctx?.markAllRead()) ?? -1;
    });
    expect(count).toBe(3);
    expect(mockApi.readAll).toHaveBeenCalledTimes(1);
    for (const item of ctx?.conversations ?? []) {
      expect(item.unreadCount).toBe(0);
      expect(item.unreadMentionCount).toBe(0);
      expect(item.markedUnread).toBe(false);
    }
    expect(ctx?.unreadTotal).toBe(0);
    act(() => realtime.handler?.(signal('prefs.changed', A)));
    await flush();
    expect(mockApi.conversations).toHaveBeenCalledTimes(1);
  });

  it('máy chủ lỗi: báo lỗi, tải lại danh sách thật và trả 0', async () => {
    mockApi.readAll.mockRejectedValueOnce(new Error('Mạng chập chờn'));
    render(
      <ChatProvider me={ME}>
        <Probe />
      </ChatProvider>,
    );
    await flush(0);
    let count = -1;
    await act(async () => {
      count = (await ctx?.markAllRead()) ?? -1;
    });
    await flush(0);
    expect(count).toBe(0);
    expect(mockApi.conversations).toHaveBeenCalledTimes(2);
  });
});
