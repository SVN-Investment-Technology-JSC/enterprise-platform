/** @jest-environment jsdom */
import type { MyProfile } from '@enterprise-platform/contracts-chat';
import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { ChatProvider, externalUnread, freshExternalItems, useChat, type ChatContextValue } from './chat-context';
import { registerChatListSource, resetChatListSourceForTest, type ChatListItem, type ChatListSource } from './chat-list-source';
import { notifyChat } from './desktop-notify';

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: Object.assign(jest.fn(), { error: jest.fn(), dismiss: jest.fn(), info: jest.fn() }),
  useRealtimeStatus: () => true,
  useRealtimeEvent: () => undefined,
}));
jest.mock('./chat-api', () => ({
  ChatApiError: class extends Error {},
  chatApi: { conversations: jest.fn(async () => ({ items: [], unreadTotal: 0 })) },
}));
jest.mock('./work-chat-api', () => ({
  workChatApi: { inbox: jest.fn(async () => ({ items: [], hasMore: false, nextBefore: null })), unread: jest.fn(async () => ({ total: 0, mentions: 0, channels: 0 })) },
}));
jest.mock('./people-directory', () => ({ ensurePeople: jest.fn(async () => undefined), usePeople: () => ({ byId: new Map() }) }));
jest.mock('./contact-aliases', () => ({ ensureAliases: jest.fn(async () => undefined) }));
jest.mock('./push-client', () => ({ syncPushSubscription: jest.fn(async () => 'off'), disablePushSubscription: jest.fn(async () => undefined) }));
jest.mock('./desktop-notify', () => ({
  isLookingAtPage: () => true,
  notifyChat: jest.fn(async () => 'in-app'),
  refreshDesktopPermission: jest.fn(),
  retractChatNotice: jest.fn(),
  setChatHostQuiet: jest.fn(),
  useChatSettings: () => ({ settings: { desktop: false }, permission: 'default' }),
}));

const ME: MyProfile = { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Tôi', email: 't@test.local', avatarVersion: null };
const item = (id: string, over: Partial<ChatListItem> = {}): ChatListItem => ({ id, title: `Khách ${id}`, preview: 'Báo giá giúp em', lastMessageAt: '2026-12-20T08:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z', unreadCount: 0, tag: 'Khách', ...over });

/** Nguồn giả: Loader đẩy danh sách đang có trong `feed` mỗi khi được dựng / khi test gọi `push` (và danh sách theo bộ lọc qua `view`). */
function fakeSource() {
  const mounted: number[] = [];
  let emit: ((items: readonly ChatListItem[]) => void) | undefined;
  let emitView: ((items: readonly ChatListItem[] | null) => void) | undefined;
  const Loader: ChatListSource['Loader'] = ({ onItems, onView, version }) => {
    useEffect(() => {
      mounted.push(version);
      emit = onItems;
      emitView = onView;
    }, [onItems, onView, version]);
    return null;
  };
  return {
    source: { key: 'connect', Loader, Thread: () => null } as ChatListSource,
    mounted,
    push: (items: readonly ChatListItem[]) => act(() => emit?.(items)),
    view: (items: readonly ChatListItem[] | null) => act(() => emitView?.(items)),
  };
}

function mount() {
  const ref: { current?: ChatContextValue } = {};
  const Probe = () => {
    ref.current = useChat();
    return null;
  };
  render(
    <ChatProvider me={ME}>
      <Probe />
    </ChatProvider>,
  );
  return ref;
}

describe('biểu tượng chat đếm cả tin khách chưa đọc (ERP Connect)', () => {
  beforeEach(() => {
    resetChatListSourceForTest();
    (notifyChat as jest.Mock).mockClear();
  });

  it('hàm đếm: bỏ mục đã tắt thông báo; mục mới chưa đọc chỉ tính khi số chưa đọc tăng so với lần trước (lần đầu chỉ ghi mốc)', () => {
    expect(externalUnread([item('a', { unreadCount: 3 }), item('b', { unreadCount: 2, muted: true }), item('c', { unreadCount: -1 })])).toBe(3);
    // Cùng luật với cuộc nội bộ: đánh dấu chưa đọc tính 1; tắt có hạn đã hết hạn là tính lại; đang tắt thì chỉ tính tin nhắc tên.
    expect(externalUnread([item('a', { unreadCount: 0, markedUnread: true }), item('b', { unreadCount: 2, muted: true, mutedUntil: '2000-01-01T00:00:00Z' })])).toBe(3);
    expect(externalUnread([item('a', { unreadCount: 4, muted: true, mentionCount: 1 })])).toBe(1);
    expect(freshExternalItems(null, [item('a', { unreadCount: 3 })])).toEqual([]);
    const seen = new Map([['a', { unread: 1, mentions: 0 }], ['e', { unread: 1, mentions: 1 }]]);
    expect(freshExternalItems(seen, [item('a', { unreadCount: 2 }), item('b', { unreadCount: 1 }), item('c', { unreadCount: 4, muted: true })]).map((i) => i.id)).toEqual(['a', 'b']);
    expect(freshExternalItems(seen, [item('a', { unreadCount: 1 })])).toEqual([]);
    expect(freshExternalItems(seen, [item('d', { unreadCount: 2, muted: true, mutedUntil: '2000-01-01T00:00:00Z' })]).map((i) => i.id)).toEqual(['d']);
    // Như cuộc nội bộ: đang tắt thông báo mà tin mới nhắc tên mình (số @nhắc tăng) thì vẫn báo; số @nhắc không tăng thì không.
    expect(freshExternalItems(seen, [item('c', { unreadCount: 4, muted: true, mentionCount: 1 })]).map((i) => i.id)).toEqual(['c']);
    expect(freshExternalItems(seen, [item('e', { unreadCount: 2, muted: true, mentionCount: 1 })])).toEqual([]);
  });

  it('provider tải nguồn khách SUỐT (khung chat đóng vẫn tải); chấm đỏ = nội bộ + khách chưa đọc (trừ đã tắt); tin khách mới báo toast/thông báo, lần tải đầu không báo', async () => {
    const fake = fakeSource();
    const ref = mount();
    await act(async () => undefined);
    expect(ref.current?.unreadTotal).toBe(0);
    act(() => {
      registerChatListSource(fake.source);
    });
    // Khung chat chưa mở mà Loader đã chạy.
    expect(ref.current?.open).toBe(false);
    expect(fake.mounted).toEqual([0]);
    fake.push([item('k1', { unreadCount: 2 }), item('k2', { unreadCount: 5, muted: true })]);
    expect(ref.current?.unreadTotal).toBe(2);
    expect(ref.current?.unreadMessages).toBe(2);
    expect(ref.current?.external.unread).toBe(2);
    expect(notifyChat).not.toHaveBeenCalled();
    // Khách nhắn thêm: số tăng, báo một lần với thẻ chung của máy chủ (Web Push cùng thẻ không hiện trùng).
    fake.push([item('k1', { unreadCount: 3, lastMessageAt: '2026-12-20T08:05:00.000Z', preview: 'Gửi em giá mới' }), item('k2', { unreadCount: 6, muted: true })]);
    expect(ref.current?.unreadTotal).toBe(3);
    expect(notifyChat).toHaveBeenCalledTimes(1);
    expect((notifyChat as jest.Mock).mock.calls[0][0]).toMatchObject({ title: 'Khách k1 · Khách', body: 'Gửi em giá mới', tag: 'ep-chat-x:connect:k1', id: 'x:connect:k1:2026-12-20T08:05:00.000Z' });
    // Đọc xong (số về 0): chấm đỏ giảm, không báo.
    fake.push([item('k1', { unreadCount: 0 }), item('k2', { unreadCount: 6, muted: true })]);
    expect(ref.current?.unreadTotal).toBe(0);
    expect(notifyChat).toHaveBeenCalledTimes(1);
    // Mở một mục khách theo mã (thông báo, `#chat/<id>`): thành mục ngoài đang mở, không phải cuộc nội bộ.
    act(() => ref.current?.setActiveId('k1'));
    expect(ref.current?.external.activeId).toBe('k1');
    expect(ref.current?.activeId).toBeNull();
    // Gỡ nguồn: số khách không còn tính.
    fake.push([item('k1', { unreadCount: 4 })]);
    act(() => resetChatListSourceForTest());
    expect(ref.current?.unreadTotal).toBe(0);
    expect(ref.current?.external.items).toEqual([]);
  });

  it('cuộc đang tắt thông báo: tin nhắc tên mình vẫn báo, tiêu đề ghi "nhắc đến bạn"', async () => {
    const fake = fakeSource();
    mount();
    act(() => {
      registerChatListSource(fake.source);
    });
    fake.push([item('k1', { unreadCount: 1, muted: true })]);
    fake.push([item('k1', { unreadCount: 2, muted: true })]);
    expect(notifyChat).not.toHaveBeenCalled();
    fake.push([item('k1', { unreadCount: 3, muted: true, mentionCount: 1, lastMessageAt: '2026-12-20T09:00:00.000Z' })]);
    expect(notifyChat).toHaveBeenCalledTimes(1);
    expect((notifyChat as jest.Mock).mock.calls[0][0]).toMatchObject({ title: 'Khách k1 · Khách nhắc đến bạn', tag: 'ep-chat-x:connect:k1' });
  });

  it('nguồn tự xin báo (Chờ nhận, cuộc gọi nhỡ): báo như tin khách, bấm mở đúng mục; đang nhìn đúng mục thì không báo', async () => {
    let notice: ((value: { item: ChatListItem; id: string; title?: string; body?: string }) => void) | undefined;
    const Loader: ChatListSource['Loader'] = ({ onNotice }) => {
      useEffect(() => {
        notice = onNotice;
      }, [onNotice]);
      return null;
    };
    const ref = mount();
    act(() => {
      registerChatListSource({ key: 'connect', Loader, Thread: () => null } as ChatListSource);
    });
    act(() => notice?.({ item: item('w1', { preview: 'Cho em hỏi giá' }), id: 'w1:m1' }));
    expect(notifyChat).toHaveBeenCalledTimes(1);
    const first = (notifyChat as jest.Mock).mock.calls[0][0] as { title: string; body: string; id: string; tag: string; onClick: () => void };
    expect(first).toMatchObject({ title: 'Khách w1 · Khách', body: 'Cho em hỏi giá', id: 'x:connect:w1:m1', tag: 'ep-chat-x:connect:w1' });
    act(() => first.onClick());
    expect(ref.current?.external.activeId).toBe('w1');
    expect(ref.current?.open).toBe(true);
    act(() => notice?.({ item: item('w1'), id: 'w1:call', title: 'Cuộc gọi nhỡ · Khách w1', body: 'Cuộc gọi thoại' }));
    expect(notifyChat).toHaveBeenCalledTimes(1);
    act(() => notice?.({ item: item('w2'), id: 'w2:call', title: 'Cuộc gọi nhỡ · Khách w2', body: 'Cuộc gọi thoại' }));
    expect((notifyChat as jest.Mock).mock.calls[1][0]).toMatchObject({ title: 'Cuộc gọi nhỡ · Khách w2', body: 'Cuộc gọi thoại' });
  });

  it('mở theo mã không có ở danh sách nào: hỏi nguồn (claims); nguồn nhận thì mở như mục ngoài, không nhận thì để nguyên', async () => {
    const claims = jest.fn(async (id: string) => id === 'cho-nhan');
    const fake = fakeSource();
    const ref = mount();
    await act(async () => undefined);
    act(() => {
      registerChatListSource({ ...fake.source, claims });
    });
    fake.push([]);
    await act(async () => {
      ref.current?.setActiveId('cho-nhan');
    });
    expect(claims).toHaveBeenCalledWith('cho-nhan');
    expect(ref.current?.external.activeId).toBe('cho-nhan');
    expect(ref.current?.activeId).toBeNull();
    await act(async () => {
      ref.current?.setActiveId('noi-bo-chua-tai');
    });
    expect(claims).toHaveBeenCalledWith('noi-bo-chua-tai');
    expect(ref.current?.activeId).toBe('noi-bo-chua-tai');
    expect(ref.current?.external.activeId).toBeNull();
  });

  it('đang nhìn đúng hội thoại khách đó thì không báo', async () => {
    const fake = fakeSource();
    const ref = mount();
    act(() => {
      registerChatListSource(fake.source);
    });
    fake.push([item('k1', { unreadCount: 0 })]);
    act(() => {
      ref.current?.setOpen(true);
      ref.current?.external.open('k1');
    });
    fake.push([item('k1', { unreadCount: 1 })]);
    expect(notifyChat).not.toHaveBeenCalled();
  });
});

describe('tab Khách hàng: bộ lọc của nguồn và liên kết #chat/khach (thay trang /customers)', () => {
  const K9 = '3f2a9c1e-0000-4000-8000-000000000009';
  beforeEach(() => {
    resetChatListSourceForTest();
    (notifyChat as jest.Mock).mockClear();
    window.localStorage.clear();
  });

  it('danh sách theo bộ lọc (Chờ nhận/Tất cả) hiện ở listItems nhưng KHÔNG cộng chấm đỏ, không báo tin; null thì về khách của mình', async () => {
    const fake = fakeSource();
    const ref = mount();
    act(() => {
      registerChatListSource(fake.source);
    });
    fake.push([item('k1', { unreadCount: 1 })]);
    fake.view([item('k1', { unreadCount: 1 }), item('k9', { unreadCount: 7 })]);
    expect(ref.current?.external.listItems.map((i) => i.id)).toEqual(['k1', 'k9']);
    expect(ref.current?.external.items.map((i) => i.id)).toEqual(['k1']);
    expect(ref.current?.unreadTotal).toBe(1);
    expect(notifyChat).not.toHaveBeenCalled();
    // Mở một mục chỉ có trong danh sách theo bộ lọc: vẫn là mục ngoài.
    act(() => ref.current?.setActiveId('k9'));
    expect(ref.current?.external.activeId).toBe('k9');
    fake.view(null);
    expect(ref.current?.external.listItems.map((i) => i.id)).toEqual(['k1']);
  });

  it('#chat/khach/<id>: mở khung ở tab Khách hàng đúng hội thoại khách (cả khi không có trong danh sách); #chat/khach: chỉ chọn tab con', async () => {
    const fake = fakeSource();
    window.history.replaceState(null, '', `/dashboard#chat/khach/${K9}`);
    const ref = mount();
    act(() => {
      registerChatListSource(fake.source);
    });
    await act(async () => undefined);
    expect(ref.current?.open).toBe(true);
    expect(ref.current?.tab).toBe('messages');
    expect(ref.current?.external.activeId).toBe(K9);
    expect(window.location.hash).toBe('');
    expect(window.localStorage.getItem('ep.chat.listSegment')).toBe('customers');
    window.localStorage.clear();
    act(() => {
      window.location.hash = '#chat/khach';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(window.localStorage.getItem('ep.chat.listSegment')).toBe('customers');
  });
});
