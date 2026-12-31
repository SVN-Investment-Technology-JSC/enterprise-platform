/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { chatApi } from './chat-api';
import { invalidateServerSettings, refreshServerSettings, resetServerSettings, setHideReadReceipts } from './chat-server-settings';
import { ChatPanel } from './chat-panel';

const mockChat = { value: {} as Record<string, unknown> };
jest.mock('./chat-context', () => ({ useChat: () => mockChat.value }));
jest.mock('@enterprise-platform/shared-ui', () => ({ AppIcon: () => null, AssistantAvatar: ({ fallback }: { fallback: unknown }) => fallback, useAssistantIdentity: () => ({ name: 'ERP AI', avatarUrl: null }), useBrandSlot: () => ({ hasCustom: false }), useRealtimeStatus: () => true }));
jest.mock('./people-directory', () => ({ usePeople: () => ({ people: [], byId: new Map() }) }));
jest.mock('./desktop-notify', () => ({
  requestDesktopPermission: jest.fn(),
  updateChatSettings: jest.fn(),
  useChatSettings: () => ({ settings: { desktop: false, sound: true }, permission: 'default' }),
}));
jest.mock('./group-dialog', () => ({ CreateGroupDialog: () => null }));
jest.mock('./conversation-list', () => ({
  ConversationList: ({ onOpenSettings }: { onOpenSettings?: () => void }) => (
    <aside data-testid="conversation-list">{onOpenSettings ? <button type="button" aria-label="Cài đặt chat" onClick={onOpenSettings} /> : null}</aside>
  ),
}));
jest.mock('./work-inbox-list', () => ({ WorkInboxList: () => <aside /> }));
jest.mock('./thread-view', () => ({ ThreadView: () => <section /> }));
jest.mock('./assistant-pane', () => ({ useAssistantAvailable: () => false, AssistantPane: () => null }));
jest.mock('./work-thread-view', () => ({ WorkThreadView: () => <section /> }));
jest.mock('./chat-api', () => ({ chatApi: { settings: jest.fn(), updateSettings: jest.fn() } }));
const api = chatApi as jest.Mocked<typeof chatApi>;

const chat = () => ({
  me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001' },
  conversations: [],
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
});

beforeEach(() => {
  resetServerSettings();
  jest.clearAllMocks();
  mockChat.value = chat();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia;
  api.settings.mockResolvedValue({ hideReadReceipts: false, hidePresence: false });
  api.updateSettings.mockImplementation(async (settings) => ({ hideReadReceipts: false, hidePresence: false, ...settings }));
});

describe('kho cài đặt chat theo tài khoản', () => {
  it('tải cài đặt từ máy chủ; thiết bị khác đổi thì tải lại, nhưng chỉ khi đã từng cần', async () => {
    invalidateServerSettings();
    expect(api.settings).not.toHaveBeenCalled();
    await refreshServerSettings();
    expect(api.settings).toHaveBeenCalledTimes(1);
    api.settings.mockResolvedValue({ hideReadReceipts: true, hidePresence: false });
    invalidateServerSettings();
    await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(2));
  });

  it('lưu lỗi thì trả lại giá trị cũ và báo lỗi', async () => {
    api.updateSettings.mockRejectedValueOnce(new Error('Mạng lỗi'));
    await refreshServerSettings();
    await setHideReadReceipts(true);
    expect(api.updateSettings).toHaveBeenCalledWith({ hideReadReceipts: true });
  });
});

describe('hộp Cài đặt chat: Ẩn trạng thái hoạt động', () => {
  it('cùng hộp với "Ẩn trạng thái đã xem"; tích chỉ gửi trường của nó, không đổi ô kia; máy chủ cũ thiếu trường thì coi là tắt', async () => {
    api.settings.mockResolvedValue({ hideReadReceipts: true } as never);
    render(<ChatPanel />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cài đặt chat' }));
    });
    const presence = await waitFor(() => {
      const element = screen.getByRole('switch', { name: 'Ẩn trạng thái hoạt động' });
      expect(element.hasAttribute('disabled')).toBe(false);
      return element;
    });
    expect(presence.getAttribute('aria-checked')).toBe('false');
    api.updateSettings.mockResolvedValueOnce({ hideReadReceipts: true, hidePresence: true });
    await act(async () => {
      fireEvent.click(presence);
    });
    expect(api.updateSettings).toHaveBeenLastCalledWith({ hidePresence: true });
    expect(presence.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Ẩn trạng thái đã xem' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('hộp Cài đặt chat: Ẩn trạng thái đã xem', () => {
  const open = async () => {
    render(<ChatPanel />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cài đặt chat' }));
    });
    return screen.getByRole('dialog', { name: 'Cài đặt chat' });
  };

  it('có ô bật/tắt nhãn ngắn, chưa tải xong thì khoá, tải xong phản ánh giá trị của máy chủ', async () => {
    let finish: (value: { hideReadReceipts: boolean; hidePresence: boolean }) => void = () => undefined;
    api.settings.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await open();
    const toggle = screen.getByRole('switch', { name: 'Ẩn trạng thái đã xem' });
    expect(toggle.hasAttribute('disabled')).toBe(true);
    await act(async () => finish({ hideReadReceipts: true, hidePresence: false }));
    expect(toggle.hasAttribute('disabled')).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    // Không có đoạn mô tả dài: chỉ nhãn ngắn.
    expect(screen.getByRole('dialog', { name: 'Cài đặt chat' }).querySelectorAll('small')).toHaveLength(0);
  });

  it('tích là lưu ngay và hiện ngay kết quả; tích lại để tắt', async () => {
    await open();
    const toggle = await waitFor(() => {
      const element = screen.getByRole('switch', { name: 'Ẩn trạng thái đã xem' });
      expect(element.hasAttribute('disabled')).toBe(false);
      return element;
    });
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(api.updateSettings).toHaveBeenLastCalledWith({ hideReadReceipts: true });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(api.updateSettings).toHaveBeenLastCalledWith({ hideReadReceipts: false });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('lưu lỗi thì trả ô tích về như cũ và báo lỗi', async () => {
    api.updateSettings.mockRejectedValueOnce(new Error('Không lưu được'));
    await open();
    const toggle = await waitFor(() => {
      const element = screen.getByRole('switch', { name: 'Ẩn trạng thái đã xem' });
      expect(element.hasAttribute('disabled')).toBe(false);
      return element;
    });
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Không lưu được');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('trang chat riêng/trợ lý: nút bánh răng ở danh sách mở hộp chỉ có cài đặt theo tài khoản', async () => {
    render(<ChatPanel variant="page" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cài đặt chat' }));
    });
    expect(screen.getByRole('switch', { name: 'Ẩn trạng thái đã xem' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Thông báo Windows' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cài đặt chat' }));
    await waitFor(() => expect(screen.queryByRole('switch', { name: 'Ẩn trạng thái đã xem' })).toBeNull());
  });
});
