/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChatPanel } from './chat-panel';

const C1 = 'bbbbbbbb-0000-4000-8000-00000000000a';
const W1 = 'cccccccc-0000-4000-8000-00000000000c';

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

describe('ChatPanel dạng trang (/desktop/chat)', () => {
  beforeEach(() => {
    mockThreadMounts = 0;
    setWidth(800);
  });

  it('không có tiêu đề nổi, nút đóng hay thanh xin quyền thông báo; hai tab mang tên Chat / Chat công việc kèm số chưa đọc', () => {
    mockChat.value = chat({ unreadMessages: 4, unreadWork: 120 });
    render(<ChatPanel variant="page" />);
    expect(screen.queryByRole('button', { name: 'Đóng khung chat' })).toBeNull();
    expect(screen.queryByText(/Nhận thông báo Windows/)).toBeNull();
    expect(screen.getByRole('main', { name: 'Chat' })).toBeTruthy();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Chat4', 'Chat công việc99+']);
    fireEvent.click(tabs[1] as HTMLElement);
    expect(mockChat.value['setTab']).toHaveBeenCalledWith('work');
  });

  it('Esc không đóng trang chat', () => {
    mockChat.value = chat();
    render(<ChatPanel variant="page" />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mockChat.value['setOpen']).not.toHaveBeenCalled();
  });

  it('embed (tabs=false): ẩn thanh tab, chỉ còn nội dung của tab đang chọn', () => {
    mockChat.value = chat({ tab: 'work' });
    render(<ChatPanel variant="page" tabs={false} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByTestId('work-list')).toBeTruthy();
    expect(screen.queryByTestId('conversation-list')).toBeNull();
  });

  it('tab Chat công việc khi tài khoản không có chat công việc: báo rõ, không lặng lẽ hiện chat nội bộ', () => {
    mockChat.value = chat({ tab: 'work', work: { available: false, loaded: true, items: [], find: () => undefined, remember: () => undefined, unread: { total: 0 } } });
    render(<ChatPanel variant="page" tabs={false} />);
    expect(screen.getByRole('status').textContent).toMatch(/Chưa có chat công việc/);
    expect(screen.queryByTestId('conversation-list')).toBeNull();
  });

  it('khung nổi trên web giữ nguyên: tiêu đề, nút đóng, nhãn tab cũ', () => {
    mockChat.value = chat({ unreadMessages: 1 });
    render(<ChatPanel hidden={false} />);
    expect(screen.getByRole('dialog', { name: 'Chat' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Đóng khung chat' })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Chat1', 'Dự án & Công việc']);
  });

  it('khung nổi cũng có thanh kéo giữa hai cột (đặt bề rộng qua biến CSS), bố cục hai cột chỉ khi màn hình đủ rộng', () => {
    mockChat.value = chat();
    render(<ChatPanel hidden={false} />);
    expect(screen.getByRole('separator', { name: /Kéo để đổi bề rộng danh sách/ })).toBeTruthy();
    const scss = readFileSync(join(__dirname, 'chat.module.scss'), 'utf8');
    expect(scss).toMatch(/@media \(min-width: 721px\)[\s\S]*\.panel:not\(\.panelPage\) \.body\.bodyResizable[\s\S]*clamp\(200px, var\(--chat-list-w, 312px\), calc\(100% - 280px\)\)/);
  });

  it.each([
    [400, false],
    [559, false],
    [560, true],
    [800, true],
    [1400, true],
  ])('rộng %ipx: tự mở cuộc chung công ty = %s (dưới 560px để danh sách hiện trước)', (width, opens) => {
    setWidth(width);
    mockChat.value = chat();
    render(<ChatPanel variant="page" />);
    if (opens) expect(mockChat.value['setActiveId']).toHaveBeenCalledWith(C1);
    else expect(mockChat.value['setActiveId']).not.toHaveBeenCalled();
  });

  it('cửa sổ đang ẩn (trợ lý chạy nền) thì không tự mở cuộc nào (tránh đánh dấu đã xem)', () => {
    mockChat.value = chat({ open: false });
    render(<ChatPanel variant="page" />);
    expect(mockChat.value['setActiveId']).not.toHaveBeenCalled();
  });

  it('đổi cỡ cửa sổ qua lại một cột / hai cột: đoạn đang mở và bản nháp giữ nguyên (không gỡ khung)', () => {
    setWidth(420);
    mockChat.value = chat({ activeId: C1 });
    const { rerender } = render(<ChatPanel variant="page" tabs={false} />);
    fireEvent.change(screen.getByLabelText('Soạn tin'), { target: { value: 'đang gõ dở' } });
    for (const width of [800, 1300, 380, 600]) {
      act(() => {
        setWidth(width);
        window.dispatchEvent(new Event('resize'));
      });
      rerender(<ChatPanel variant="page" tabs={false} />);
    }
    expect((screen.getByLabelText('Soạn tin') as HTMLTextAreaElement).value).toBe('đang gõ dở');
    expect(screen.getByTestId('thread').dataset['id']).toBe(C1);
    expect(mockThreadMounts).toBe(1);
  });

  it('bố cục co giãn theo bề ngang thật bằng CSS: một cột dưới 560px, 240px tới 720px, 300px từ 721px, không ép cột 880px căn giữa khi phóng to', () => {
    const scss = readFileSync(join(__dirname, 'chat.module.scss'), 'utf8');
    const page = scss.slice(scss.indexOf('Trang chat riêng (/desktop/chat)'));
    expect(page).toMatch(/@media \(min-width: 560px\) and \(max-width: 720px\)[\s\S]*grid-template-columns: 240px/);
    expect(page).toMatch(/@media \(min-width: 721px\)[\s\S]*grid-template-columns: 300px/);
    expect(page).not.toMatch(/calc\(\(100% - 880px\) \/ 2\)/);
  });

  it('chọn một công việc ở tab công việc thì mở luồng của nó', () => {
    mockChat.value = chat({ tab: 'work', activeWorkId: W1, work: { available: true, loaded: true, items: [{ workItemId: W1 }], find: (id: string) => (id === W1 ? { workItemId: W1 } : undefined), remember: () => undefined, unread: { total: 0 } } });
    render(<ChatPanel variant="page" tabs={false} />);
    expect(screen.getByTestId('work-thread').dataset['id']).toBe(W1);
  });

  describe('tab Trợ lý AI', () => {
    afterEach(() => {
      mockAssistantAvailable = false;
    });

    it('tenant không có phân hệ Trợ lý: không có tab', () => {
      mockChat.value = chat();
      render(<ChatPanel variant="page" />);
      expect(screen.queryByRole('tab', { name: /ERP AI/ })).toBeNull();
    });

    it('có phân hệ: tab cạnh Tin nhắn/Công việc, bấm thì chọn tab assistant', () => {
      mockAssistantAvailable = true;
      const setTab = jest.fn();
      mockChat.value = chat({ setTab });
      render(<ChatPanel variant="page" />);
      fireEvent.click(screen.getByRole('tab', { name: /ERP AI/ }));
      expect(setTab).toHaveBeenCalledWith('assistant');
      expect(screen.queryByTestId('assistant-pane')).toBeNull();
    });

    it('đang ở tab Trợ lý: hiện khung Trợ lý thay danh sách; đổi tab chỉ ẩn khung (giữ cuộc trò chuyện)', () => {
      mockAssistantAvailable = true;
      mockChat.value = chat({ tab: 'assistant' });
      const { rerender } = render(<ChatPanel variant="page" />);
      expect(screen.getByTestId('assistant-pane').hidden).toBe(false);
      expect(screen.queryByTestId('conversation-list')).toBeNull();
      expect(screen.getByRole('tab', { name: /ERP AI/ }).getAttribute('aria-selected')).toBe('true');
      mockChat.value = chat({ tab: 'messages' });
      rerender(<ChatPanel variant="page" />);
      expect(screen.getByTestId('assistant-pane').hidden).toBe(true);
      expect(screen.getByTestId('conversation-list')).toBeTruthy();
    });

    it('khung nổi cũng có tab Trợ lý khi tài khoản không có chat công việc', () => {
      mockAssistantAvailable = true;
      mockChat.value = chat({ work: { available: false, loaded: true, items: [], find: () => undefined, remember: () => undefined, unread: { total: 0 } } });
      render(<ChatPanel />);
      expect(screen.getByRole('tab', { name: /ERP AI/ })).toBeTruthy();
    });
  });
});
