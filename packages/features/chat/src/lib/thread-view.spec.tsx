/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatConversationView, ChatMessagePage, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { chatApi } from './chat-api';
import { ThreadView } from './thread-view';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

const mockUpsert = jest.fn();
const mockRemove = jest.fn();

jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null },
    open: true,
    upsert: mockUpsert,
    remove: mockRemove,
  }),
}));

jest.mock('./chat-api', () => ({
  chatApi: {
    messages: jest.fn(),
    markRead: jest.fn(),
    shared: jest.fn(async () => ({ items: [], hasMore: false, nextBefore: null })),
    clearHistory: jest.fn(),
    setGroupAvatar: jest.fn(),
    attachmentUrl: jest.fn(),
    people: jest.fn(async () => ({ people: [] })),
    presence: jest.fn(async () => ({ online: [], lastSeen: {} })),
  },
}));

const api = chatApi as jest.Mocked<typeof chatApi>;

function conversation(over: Partial<ChatConversationView> = {}): ChatConversationView {
  return {
    id: 'c1',
    kind: 'group',
    title: 'Phòng Kế toán',
    peerUserId: null,
    memberIds: [ME, AN],
    memberCount: 2,
    myRole: 'member',
    muted: false,
    unreadCount: 0,
    unreadMentionCount: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: new Date().toISOString(),
    avatarVersion: null,
    ...over,
  };
}

const imageMessage: ChatMessageView = {
  id: 'm1',
  conversationId: 'c1',
  senderId: AN,
  kind: 'text',
  body: 'Ảnh hội thảo',
  mentions: [],
  replyTo: null,
  attachments: [{ id: 'img-1', fileName: 'hoi-thao.jpg', contentType: 'image/jpeg', sizeBytes: 2048, isImage: true }],
  reactions: [],
  systemEvent: null,
  clientId: null,
  isEdited: false,
  isDeleted: false,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function messagePage(messages: ChatMessageView[], view = conversation()): ChatMessagePage {
  return { conversation: view, messages, hasMore: false, members: [] };
}

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  api.messages.mockResolvedValue(messagePage([imageMessage]));
  api.markRead.mockImplementation(async () => conversation());
  api.attachmentUrl.mockImplementation(async (id: string) => ({ url: `https://kho.test/${id}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }));
});

describe('ThreadView: panel thông tin hội thoại', () => {
  it('nút trên tiêu đề bật/tắt panel và nhớ trạng thái', async () => {
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    expect(await screen.findByText('Ảnh hội thảo')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Thông tin hội thoại' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('complementary', { name: 'Thông tin hội thoại' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeTruthy();
    expect(window.localStorage.getItem('ep-chat:info-panel')).toBe('1');
    fireEvent.click(toggle);
    expect(screen.queryByRole('complementary', { name: 'Thông tin hội thoại' })).toBeNull();
    expect(window.localStorage.getItem('ep-chat:info-panel')).toBe('0');
  });

  it('xoá lịch sử: dải tin trống, danh sách bên trái mất tin cuối, vẫn ở lại cuộc', async () => {
    window.localStorage.setItem('ep-chat:info-panel', '1');
    const view = conversation({
      lastMessage: { id: 'm1', senderId: AN, kind: 'text', excerpt: 'Ảnh hội thảo', attachmentCount: 1, hasImage: true, isDeleted: false, systemEvent: null, createdAt: imageMessage.createdAt },
      lastMessageAt: imageMessage.createdAt,
      unreadCount: 2,
    });
    render(<ThreadView conversation={view} onBack={jest.fn()} />);
    expect(await screen.findByText('Ảnh hội thảo')).toBeTruthy();
    api.clearHistory.mockResolvedValue(undefined);
    api.messages.mockResolvedValue(messagePage([], conversation()));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử trò chuyện' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử' }));
    });
    expect(api.clearHistory).toHaveBeenCalledWith('c1');
    expect(screen.queryByText('Ảnh hội thảo')).toBeNull();
    expect(await screen.findByText('Chưa có tin nhắn')).toBeTruthy();
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1', lastMessage: null, unreadCount: 0 }));
    expect(mockRemove).not.toHaveBeenCalled();
    expect(screen.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeTruthy();
  });

  it('xem ảnh trong nhóm có "Đặt làm ảnh nhóm", gọi PUT ảnh nhóm rồi cập nhật cuộc', async () => {
    const updated = conversation({ avatarVersion: 4 });
    api.setGroupAvatar.mockResolvedValue(updated);
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    const thumb = await screen.findByRole('button', { name: 'Xem ảnh hoi-thao.jpg' });
    await waitFor(() => expect(thumb.querySelector('img')).toBeTruthy());
    fireEvent.click(thumb);
    const viewer = screen.getByRole('dialog', { name: 'Xem ảnh' });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Đặt làm ảnh nhóm' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Đặt ảnh nhóm' }));
    });
    expect(api.setGroupAvatar).toHaveBeenCalledWith('c1', 'img-1');
    expect(mockUpsert).toHaveBeenCalledWith(updated);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull());
  });

  it('chat 1-1: xem ảnh không có "Đặt làm ảnh nhóm"', async () => {
    const direct = conversation({ kind: 'direct', title: null, peerUserId: AN });
    api.messages.mockResolvedValue(messagePage([imageMessage], direct));
    render(<ThreadView conversation={direct} onBack={jest.fn()} />);
    const thumb = await screen.findByRole('button', { name: 'Xem ảnh hoi-thao.jpg' });
    await waitFor(() => expect(thumb.querySelector('img')).toBeTruthy());
    fireEvent.click(thumb);
    const viewer = screen.getByRole('dialog', { name: 'Xem ảnh' });
    expect(within(viewer).queryByRole('button', { name: 'Đặt làm ảnh nhóm' })).toBeNull();
  });
});

describe('ThreadView: thẻ @all', () => {
  const typeAt = async (view: ChatConversationView) => {
    api.messages.mockResolvedValue(messagePage([imageMessage], view));
    render(<ThreadView conversation={view} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
    return screen.queryAllByRole('option').map((option) => option.textContent ?? '');
  };

  it('nhóm có từ 2 người: gợi ý có @all', async () => {
    expect((await typeAt(conversation())).join('|')).toContain('@all');
  });

  it('cuộc chung toàn công ty: gợi ý có @all', async () => {
    const company = conversation({ kind: 'company', title: 'Tất cả nội bộ', memberIds: [], memberCount: 52 });
    expect((await typeAt(company)).join('|')).toContain('@all');
  });

  it('chat 1-1: không có @all', async () => {
    const direct = conversation({ kind: 'direct', title: null, peerUserId: AN, memberCount: 2 });
    expect((await typeAt(direct)).join('|')).not.toContain('@all');
  });
});

describe('ThreadView: thẻ cuộc gọi', () => {
  it('tin kind "call" hiện thẻ theo góc nhìn người xem, không có nút thu hồi/trả lời; thiếu dữ liệu thì hiện chữ dự phòng', async () => {
    const call = (id: string, body: string, data?: unknown) =>
      ({ ...imageMessage, id, kind: 'call', body, attachments: [], call: data }) as unknown as ChatMessageView;
    api.messages.mockResolvedValue(
      messagePage([
        call('k1', 'Cuộc gọi nhỡ', { callId: 'x', media: 'video', mode: 'pair', initiatorId: AN, endedAt: new Date().toISOString(), endReason: 'timeout', participants: [{ userId: AN, status: 'left' }, { userId: ME, status: 'missed' }] }),
        call('k2', 'Văn bản dự phòng'),
      ]),
    );
    render(<ThreadView conversation={conversation({ kind: 'direct', title: null, peerUserId: AN })} onBack={jest.fn()} />);
    expect(await screen.findByText('Cuộc gọi nhỡ')).toBeTruthy();
    expect(screen.getByText('Cuộc gọi video')).toBeTruthy();
    expect(screen.getByText('Văn bản dự phòng')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thu hồi/ })).toBeNull();
  });
});
