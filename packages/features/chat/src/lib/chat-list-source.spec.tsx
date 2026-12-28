/** @jest-environment jsdom */
import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatPanel } from './chat-panel';
import { mergeChatRows, resetChatListSourceForTest, type ChatListItem, type ChatListSource } from './chat-list-source';
import { resetChatExtraTabForTest } from './chat-extra-tab';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
// fullName cho người xem (nguồn ngoài nhận `me`).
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
// Danh sách giả: in các dòng (nội bộ + khách) theo thứ tự đã xếp, nút mở dòng khách và nút trên thanh công cụ của nguồn.
jest.mock('./conversation-list', () => {
  const { mergeChatRows: merge } = jest.requireActual('./chat-list-source') as typeof import('./chat-list-source');
  return {
    ConversationList: ({ external }: { external?: { items: ChatListItem[]; onOpen: (id: string) => void; toolbar?: unknown; renderToolbar?: (items: readonly unknown[]) => unknown; activeId: string | null } }) => {
      const rows = merge(mockChat.value['conversations'] as ChatConversationView[], external?.items ?? []);
      return (
        <aside data-testid="conversation-list" data-active-external={external?.activeId ?? ''}>
          {((external?.renderToolbar ? external.renderToolbar([]) : external?.toolbar) as never) ?? null}
          {rows.map((row) =>
            row.type === 'external' ? (
              <button key={row.item.id} type="button" onClick={() => external?.onOpen(row.item.id)}>
                {row.item.title} {row.item.tag}
              </button>
            ) : (
              <span key={row.conversation.id}>{row.conversation.id}</span>
            ),
          )}
        </aside>
      );
    },
  };
});

const conv = (id: string, over: Partial<ChatConversationView> = {}): ChatConversationView =>
  ({ id, kind: 'direct', title: null, peerUserId: null, memberIds: [], memberCount: 2, myRole: 'member', muted: false, unreadCount: 0, unreadMentionCount: 0, lastMessage: null, lastMessageAt: null, createdAt: '2026-12-01T00:00:00.000Z', avatarVersion: null, ...over }) as ChatConversationView;
const item = (id: string, over: Partial<ChatListItem> = {}): ChatListItem => ({ id, title: `Khách ${id}`, preview: '', lastMessageAt: null, createdAt: '2026-12-01T00:00:00.000Z', unreadCount: 0, tag: 'Khách', ...over });

function chat(over: Record<string, unknown> = {}) {
  return {
    me: { userId: ME, fullName: 'Tôi' },
    conversations: [conv('company', { kind: 'company' }), conv('noi-bo', { lastMessageAt: '2026-12-10T08:00:00.000Z' })],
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
    unreadMessages: 2,
    unreadWork: 0,
    unreadTotal: 2,
    external: { source: null, items: [], unread: 0, activeId: null, open: jest.fn(), close: jest.fn(), reload: jest.fn(), viewer: { userId: ME, name: 'Tôi' } },
    ...over,
  };
}

describe('mergeChatRows: xếp chung hội thoại nội bộ và khách theo luật danh sách chat', () => {
  it('cuộc chung đầu, rồi đã ghim, rồi mới nhất; hội thoại khách chưa có tin lấy lúc tạo (lúc mời) làm mốc', () => {
    const rows = mergeChatRows(
      [conv('company', { kind: 'company' }), conv('cu', { lastMessageAt: '2026-12-02T00:00:00.000Z' }), conv('ghim', { pinnedAt: '2026-12-01T00:00:00.000Z', lastMessageAt: '2026-11-01T00:00:00.000Z' })],
      [item('moi', { lastMessageAt: '2026-12-09T00:00:00.000Z' }), item('chua-tin', { createdAt: '2026-12-20T00:00:00.000Z' })],
    );
    expect(rows.map((r) => (r.type === 'chat' ? r.conversation.id : `k:${r.item.id}`))).toEqual(['company', 'ghim', 'k:chua-tin', 'k:moi', 'cu']);
  });

  it('tab Khách hàng: khách chưa mở link mời (chưa có tin) xếp đúng theo lúc mời giữa các hội thoại có tin, không dồn xuống cuối', () => {
    const rows = mergeChatRows(
      [],
      [
        item('tho', { lastMessageAt: '2026-12-20T05:00:00.000Z' }),
        item('moi-1619', { createdAt: '2026-12-24T09:19:00.000Z' }),
        item('demo', { lastMessageAt: '2026-12-24T09:40:00.000Z' }),
        item('moi-cu', { createdAt: '2026-12-22T03:00:00.000Z' }),
      ],
    );
    expect(rows.map((r) => (r.type === 'external' ? r.item.id : ''))).toEqual(['demo', 'moi-1619', 'moi-cu', 'tho']);
  });

  it('đang tìm (byTime = false): giữ thứ tự xếp hạng nội bộ, khách nối sau; không có khách thì trả nguyên danh sách', () => {
    const internal = [conv('b'), conv('a')];
    expect(mergeChatRows(internal, [item('x', { lastMessageAt: '2026-12-30T00:00:00.000Z' })], false).map((r) => (r.type === 'chat' ? r.conversation.id : r.item.id))).toEqual(['b', 'a', 'x']);
    expect(mergeChatRows(internal, []).map((r) => (r.type === 'chat' ? r.conversation.id : ''))).toEqual(['b', 'a']);
  });
});

describe('nguồn hội thoại ngoài (khách) trong khung chat: chưa đăng ký thì như cũ', () => {
  beforeEach(() => {
    resetChatListSourceForTest();
    resetChatExtraTabForTest();
    mockChat.value = chat();
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn(), addListener: jest.fn(), removeListener: jest.fn(), onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
  });

  it('chưa đăng ký: không có dòng khách, không có nút của nguồn', () => {
    render(<ChatPanel variant="page" />);
    expect(screen.queryByText(/Khách/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mời khách' })).toBeNull();
  });

  it('đăng ký: mục khách (từ ChatProvider) xếp chung, có nhãn; mở mục thì khung phải là Thread của nguồn; số chưa đọc của tab Tin nhắn lấy từ provider (đã gồm khách)', () => {
    const reload = jest.fn();
    let activeId: string | null = null;
    const source: ChatListSource = {
      key: 'connect',
      Loader: () => null,
      Toolbar: ({ onChanged }) => (
        <button type="button" aria-label="Mời khách" onClick={onChanged}>
          +
        </button>
      ),
      Thread: ({ id, me, onBack, onOpen }) => (
        <section data-testid="external-thread" data-id={id} data-me={me.userId}>
          <button type="button" onClick={onBack}>
            Quay lại
          </button>
          <button type="button" onClick={() => onOpen?.('nhom-moi')}>
            Mở nhóm
          </button>
        </section>
      ),
    };
    const state = () =>
      chat({
        work: { available: true, loaded: true, items: [], find: () => undefined },
        // Provider đã cộng: 2 nội bộ + 3 khách.
        unreadMessages: 5,
        external: {
          source,
          items: [item('k1', { title: 'Chị Mai', lastMessageAt: '2026-12-11T00:00:00.000Z', unreadCount: 3 })],
          unread: 3,
          activeId,
          open: (id: string) => {
            (mockChat.value.setActiveId as jest.Mock)(null);
            activeId = id;
            rerender();
          },
          close: () => {
            activeId = null;
            rerender();
          },
          reload,
          viewer: { userId: ME, name: 'Tôi' },
        },
      });
    mockChat.value = state();
    const view = render(<ChatPanel variant="page" />);
    const rerender = () => {
      const setActiveId = mockChat.value.setActiveId;
      mockChat.value = { ...state(), setActiveId };
      view.rerender(<ChatPanel variant="page" />);
    };
    const list = screen.getByTestId('conversation-list');
    expect(list.textContent).toBe('+companyChị Mai Kháchnoi-bo');
    expect(screen.getByRole('tab', { name: /^Chat \d+$/ }).textContent).toBe('Chat5');
    fireEvent.click(screen.getByRole('button', { name: 'Mời khách' }));
    expect(reload).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Chị Mai/ }));
    expect(screen.getByTestId('external-thread').getAttribute('data-id')).toBe('k1');
    expect(screen.getByTestId('external-thread').getAttribute('data-me')).toBe(ME);
    expect(screen.queryByTestId('thread')).toBeNull();
    expect((mockChat.value.setActiveId as jest.Mock)).toHaveBeenCalledWith(null);
    // Khung của nguồn chuyển sang hội thoại khác của cùng nguồn (vd. nhóm khách vừa tạo), kể cả khi không có trong danh sách.
    fireEvent.click(screen.getByRole('button', { name: 'Mở nhóm' }));
    expect(screen.getByTestId('external-thread').getAttribute('data-id')).toBe('nhom-moi');
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(screen.queryByTestId('external-thread')).toBeNull();
  });

  it('khung chat KHÔNG tự dựng Loader nữa (provider tải suốt để biểu tượng chat đếm được cả khi khung đóng)', () => {
    const Loader = jest.fn(() => null);
    const source: ChatListSource = { key: 'connect', Loader, Thread: () => null };
    mockChat.value = chat({ external: { source, items: [], unread: 0, activeId: null, open: jest.fn(), close: jest.fn(), reload: jest.fn(), viewer: { userId: ME, name: 'Tôi' } } });
    render(<ChatPanel variant="page" />);
    expect(Loader).not.toHaveBeenCalled();
  });
});
