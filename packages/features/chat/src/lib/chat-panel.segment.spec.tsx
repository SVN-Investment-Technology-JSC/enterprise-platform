/** @jest-environment jsdom */
import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatPanel } from './chat-panel';
import type { ChatListSegment } from './chat-list-segment';
import type { ChatListItem, ChatListSource } from './chat-list-source';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const mockChat = { value: {} as Record<string, unknown> };
jest.mock('./chat-context', () => ({ useChat: () => mockChat.value }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: () => null,
  AssistantAvatar: ({ fallback }: { fallback: unknown }) => fallback,
  useAssistantIdentity: () => ({ name: 'ERP AI', avatarUrl: null }),
  useBrandSlot: () => ({ hasCustom: false }),
  useRealtimeStatus: () => true,
}));
jest.mock('./people-directory', () => ({ usePeople: () => ({ people: [], byId: new Map() }) }));
jest.mock('./desktop-notify', () => ({
  requestDesktopPermission: jest.fn(),
  updateChatSettings: jest.fn(),
  useChatSettings: () => ({ settings: { desktop: false, sound: true }, permission: 'default' }),
}));
jest.mock('./group-dialog', () => ({ CreateGroupDialog: () => null }));
jest.mock('./work-inbox-list', () => ({ WorkInboxList: () => <aside data-testid="work-list" /> }));
jest.mock('./assistant-pane', () => ({ useAssistantAvailable: () => false, AssistantPane: () => null }));
jest.mock('./work-thread-view', () => ({ WorkThreadView: () => null }));
jest.mock('./thread-view', () => ({ ThreadView: ({ conversation }: { conversation: { id: string } }) => <section data-testid="thread" data-id={conversation.id} /> }));
// Danh sách giả: in tab con đang chọn, số chưa đọc từng tab và nút đổi tab (phần vẽ thật đã kiểm ở conversation-list.spec).
jest.mock('./conversation-list', () => ({
  ConversationList: ({ segments }: { segments?: { active: ChatListSegment; onChange: (segment: ChatListSegment) => void; unread: Record<ChatListSegment, number> } }) => (
    <aside data-testid="conversation-list" data-segment={segments?.active ?? 'none'} data-unread={segments ? `${segments.unread.internal}/${segments.unread.customers}` : ''}>
      {segments ? (
        <>
          <button type="button" onClick={() => segments.onChange('internal')}>
            sang Nội bộ
          </button>
          <button type="button" onClick={() => segments.onChange('customers')}>
            sang Khách hàng
          </button>
        </>
      ) : null}
    </aside>
  ),
}));

const conv = (id: string, over: Partial<ChatConversationView> = {}): ChatConversationView =>
  ({ id, kind: 'direct', title: null, peerUserId: null, memberIds: [], memberCount: 2, myRole: 'member', muted: false, unreadCount: 0, unreadMentionCount: 0, lastMessage: null, lastMessageAt: null, createdAt: '2026-12-01T00:00:00.000Z', avatarVersion: null, ...over }) as ChatConversationView;
const item = (id: string): ChatListItem => ({ id, title: `Khách ${id}`, preview: '', lastMessageAt: null, createdAt: '2026-12-01T00:00:00.000Z', unreadCount: 1, tag: 'Khách' });
const source: ChatListSource = {
  key: 'connect',
  Loader: () => null,
  Thread: ({ id }) => <section data-testid="external-thread" data-id={id} />,
};

function chat(over: Record<string, unknown> = {}, external: Record<string, unknown> = {}) {
  return {
    me: { userId: ME, fullName: 'Tôi' },
    conversations: [conv('company', { kind: 'company' }), conv('noi-bo')],
    activeId: null,
    setActiveId: jest.fn(),
    setOpen: jest.fn(),
    open: true,
    upsert: jest.fn(),
    tab: 'messages',
    setTab: jest.fn(),
    work: { available: false, loaded: true, items: [], find: () => undefined },
    activeWorkId: null,
    setActiveWorkId: jest.fn(),
    // Provider đã cộng: 4 nội bộ + 3 khách.
    unreadMessages: 7,
    unreadWork: 0,
    unreadTotal: 7,
    external: { source, items: [item('k1')], unread: 3, activeId: null, open: jest.fn(), close: jest.fn(), reload: jest.fn(), viewer: { userId: ME, name: 'Tôi' }, ...external },
    ...over,
  };
}

/** Màn rộng (hai cột): khung tự mở cuộc chung khi chưa chọn cuộc nào. */
function wide() {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn(), addListener: jest.fn(), removeListener: jest.fn(), onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
}

const list = () => screen.getByTestId('conversation-list');

describe('ChatPanel: tab con "Nội bộ | Khách hàng" của cột danh sách', () => {
  beforeEach(() => {
    window.localStorage.clear();
    wide();
  });

  it('không có nguồn khách: không có tab con, khung tự mở cuộc chung như cũ', () => {
    mockChat.value = chat({}, { source: null, items: [], unread: 0 });
    render(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('none');
    expect(mockChat.value.setActiveId as jest.Mock).toHaveBeenCalledWith('company');
  });

  it('có nguồn khách: mặc định Nội bộ; số chưa đọc tách riêng cho từng tab (tổng của provider trừ phần khách)', () => {
    mockChat.value = chat();
    render(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('internal');
    expect(list().getAttribute('data-unread')).toBe('4/3');
  });

  it('đổi tab con được nhớ (localStorage); tab Khách hàng chưa chọn khách thì khung phải là lời nhắc chọn khách, không tự mở cuộc chung', () => {
    mockChat.value = chat();
    const first = render(<ChatPanel variant="floating" />);
    fireEvent.click(screen.getByRole('button', { name: 'sang Khách hàng' }));
    expect(list().getAttribute('data-segment')).toBe('customers');
    expect(window.localStorage.getItem('ep.chat.listSegment')).toBe('customers');
    first.unmount();
    mockChat.value = chat();
    render(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('customers');
    expect(screen.getByText('Chọn một khách hàng')).toBeTruthy();
    expect(mockChat.value.setActiveId as jest.Mock).not.toHaveBeenCalled();
  });

  it('mở hội thoại khách từ thông báo/liên kết: tự sang tab Khách hàng; mở cuộc nội bộ: tự về Nội bộ', () => {
    mockChat.value = chat({ activeId: 'noi-bo' });
    const view = render(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('internal');
    mockChat.value = chat({ activeId: null }, { activeId: 'k1' });
    view.rerender(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('customers');
    expect(screen.getByTestId('external-thread').getAttribute('data-id')).toBe('k1');
    mockChat.value = chat({ activeId: 'noi-bo' });
    view.rerender(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('internal');
    expect(screen.getByTestId('thread').getAttribute('data-id')).toBe('noi-bo');
  });

  it('tự bấm đổi tab con khi một cuộc đang mở: không bị kéo ngược lại, khung phải giữ nguyên cuộc đang mở', () => {
    mockChat.value = chat({ activeId: 'noi-bo' });
    const view = render(<ChatPanel variant="page" />);
    fireEvent.click(screen.getByRole('button', { name: 'sang Khách hàng' }));
    view.rerender(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('customers');
    expect(screen.getByTestId('thread').getAttribute('data-id')).toBe('noi-bo');
  });

  it('nguồn khách nạp SAU (kiểm quyền chậm): tab đã nhớ là Khách hàng vẫn giữ, không lỡ mở cuộc chung rồi kéo về Nội bộ', () => {
    window.localStorage.setItem('ep.chat.listSegment', 'customers');
    mockChat.value = chat({}, { source: null, items: [], unread: 0 });
    const view = render(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('none');
    expect(mockChat.value.setActiveId as jest.Mock).not.toHaveBeenCalled();
    mockChat.value = chat();
    view.rerender(<ChatPanel variant="page" />);
    expect(list().getAttribute('data-segment')).toBe('customers');
  });

  it('localStorage hỏng (chế độ riêng tư): vẫn chạy, mặc định Nội bộ', () => {
    const spy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const set = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    try {
      mockChat.value = chat();
      render(<ChatPanel variant="page" />);
      expect(list().getAttribute('data-segment')).toBe('internal');
      fireEvent.click(screen.getByRole('button', { name: 'sang Khách hàng' }));
      expect(list().getAttribute('data-segment')).toBe('customers');
    } finally {
      spy.mockRestore();
      set.mockRestore();
    }
  });
});
