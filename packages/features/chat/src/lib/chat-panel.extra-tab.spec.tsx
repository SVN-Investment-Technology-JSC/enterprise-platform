/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ChatPanel } from './chat-panel';
import { registerChatExtraTab, resetChatExtraTabForTest } from './chat-extra-tab';

const C1 = 'bbbbbbbb-0000-4000-8000-00000000000a';

const mockChat = {
  value: {} as Record<string, unknown>,
};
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
jest.mock('./conversation-list', () => ({ ConversationList: () => <aside data-testid="conversation-list" /> }));
jest.mock('./work-inbox-list', () => ({ WorkInboxList: () => <aside data-testid="work-list" /> }));
// Khung đoạn chat giả có ô soạn: để kiểm đổi cỡ cửa sổ không gỡ nó (nháp còn nguyên).
let mockThreadMounts = 0;
jest.mock('./thread-view', () => {
  const { useEffect } = jest.requireActual('react') as typeof import('react');
  return {
    ThreadView: ({ conversation }: { conversation: { id: string } }) => {
      useEffect(() => {
        mockThreadMounts += 1;
      }, []);
      return (
        <section data-testid="thread" data-id={conversation.id}>
          <textarea aria-label="Soạn tin" defaultValue="" />
        </section>
      );
    },
  };
});
let mockAssistantAvailable = false;
jest.mock('./assistant-pane', () => ({
  useAssistantAvailable: () => mockAssistantAvailable,
  AssistantPane: ({ hidden }: { hidden: boolean }) => <section data-testid="assistant-pane" hidden={hidden} />,
}));
jest.mock('./work-thread-view', () => ({ WorkThreadView: ({ workItemId }: { workItemId: string }) => <section data-testid="work-thread" data-id={workItemId} /> }));

function chat(over: Record<string, unknown> = {}) {
  return {
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001' },
    conversations: [{ id: C1, kind: 'company' }],
    activeId: null,
    setActiveId: jest.fn(),
    setOpen: jest.fn(),
    open: true,
    upsert: jest.fn(),
    tab: 'messages',
    setTab: jest.fn(),
    work: { available: true, loaded: true, items: [], find: () => undefined, remember: () => undefined, unread: { total: 0 } },
    activeWorkId: null,
    setActiveWorkId: jest.fn(),
    unreadMessages: 0,
    unreadWork: 0,
    unreadTotal: 0,
    external: { source: null, items: [], unread: 0, activeId: null, open: jest.fn(), close: jest.fn(), reload: jest.fn(), viewer: { userId: 'me', name: 'Tôi' } },
    ...over,
  };
}

/** Giả `matchMedia` theo bề ngang cửa sổ (jsdom không tính media query). */
function setWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.matchMedia = ((query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    const min = /min-width:\s*(\d+)px/.exec(query);
    const matches = (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]));
    return { matches, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn(), addListener: jest.fn(), removeListener: jest.fn(), onchange: null, dispatchEvent: () => false };
  }) as typeof window.matchMedia;
}


describe('tab bổ sung của khung chat (Khách hàng): chat nội bộ KHÔNG đổi', () => {
  beforeEach(() => {
    resetChatExtraTabForTest();
    mockAssistantAvailable = false;
    mockChat.value = chat();
    setWidth(1200);
  });

  it('chưa ai đăng ký tab: thanh tab, danh sách và khung đúng như trước, không có tab Khách hàng', () => {
    render(<ChatPanel variant="page" />);
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs).toEqual(['Chat', 'Chat công việc']);
    expect(screen.getByTestId('conversation-list')).toBeTruthy();
    expect(screen.queryByText('Khách hàng')).toBeNull();
    expect(document.querySelector('[data-chat-extra-tab]')).toBeNull();
  });

  it('đăng ký tab: có thêm đúng MỘT tab ở cuối, các tab cũ giữ nguyên; chọn thì hiện nội dung, chọn lại Tin nhắn thì về như cũ', () => {
    render(<ChatPanel variant="page" />);
    act(() => {
      registerChatExtraTab({ key: 'customers', label: 'Khách hàng', unread: 3, render: ({ meId }) => <div data-testid="extra" data-me={meId} /> });
    });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Chat', 'Chat công việc', 'Khách hàng3']);
    // Chưa bấm thì khung chat nội bộ vẫn hiện, tab nội bộ vẫn đang chọn.
    expect(screen.getByTestId('conversation-list')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: /Khách hàng/ }));
    expect(screen.getByTestId('extra').getAttribute('data-me')).toBe('aaaaaaaa-0000-4000-8000-000000000001');
    expect(screen.queryByTestId('conversation-list')).toBeNull();
    expect(screen.getByRole('tab', { name: /Khách hàng/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected')).toBe('false');
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(screen.queryByTestId('extra')).toBeNull();
    expect(screen.getByTestId('conversation-list')).toBeTruthy();
    expect((mockChat.value.setTab as jest.Mock)).toHaveBeenCalledWith('messages');
  });

  it('chuyển sang tab Chat công việc từ tab Khách hàng vẫn gọi setTab như cũ; gỡ đăng ký thì tab biến mất', () => {
    render(<ChatPanel variant="page" />);
    let off: () => void = () => undefined;
    act(() => {
      off = registerChatExtraTab({ key: 'customers', label: 'Khách hàng', render: () => <div data-testid="extra" /> });
    });
    fireEvent.click(screen.getByRole('tab', { name: /Khách hàng/ }));
    fireEvent.click(screen.getByRole('tab', { name: 'Chat công việc' }));
    expect((mockChat.value.setTab as jest.Mock)).toHaveBeenCalledWith('work');
    expect(screen.queryByTestId('extra')).toBeNull();
    act(() => off());
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Chat', 'Chat công việc']);
  });
});
