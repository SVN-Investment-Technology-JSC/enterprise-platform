/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatConversationView, ChatMessagePage, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { publishRealtimeEvent } from '@enterprise-platform/shared-ui';
import { useState, type ReactNode } from 'react';
import { chatApi } from './chat-api';
import type { ChatUnreadProps } from './chat-context';
import { ThreadView } from './thread-view';
import { requestMessageJump } from './message-jump';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

const mockUpsert = jest.fn();
const mockRemove = jest.fn();
const mockSetPrefs = jest.fn(async () => undefined);
const mockSetActive = jest.fn();
const mockConversations: ChatConversationView[] = [];
const mockRenderUnread = jest.fn<ReactNode, [ChatUnreadProps]>(() => null);
let mockOpen = true;
let mockUnreadOn = true;

jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null },
    open: mockOpen,
    upsert: mockUpsert,
    remove: mockRemove,
    renderUnread: mockUnreadOn ? mockRenderUnread : undefined,
    setConversationPrefs: mockSetPrefs,
    setActiveId: mockSetActive,
    conversations: mockConversations,
  }),
}));

jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));

jest.mock('./chat-api', () => ({
  chatApi: {
    messages: jest.fn(),
    markRead: jest.fn(),
    shared: jest.fn(async () => ({ items: [], hasMore: false, nextBefore: null })),
    clearHistory: jest.fn(),
    setGroupAvatar: jest.fn(),
    attachmentUrl: jest.fn(),
    upload: jest.fn(),
    send: jest.fn(),
    people: jest.fn(async () => ({ people: [] })),
    presence: jest.fn(async () => ({ online: [], lastSeen: {} })),
    groupInfo: jest.fn(async () => ({ settings: { membersEditInfo: true, membersPin: true, membersPost: true, joinApproval: false }, members: [], inviteToken: null, joinRequests: [] })),
    notes: jest.fn(async () => ({ notes: [] })),
    polls: jest.fn(async () => ({ polls: [] })),
    saveMessage: jest.fn(),
    hideMessage: jest.fn(),
    markUnreadFrom: jest.fn(),
    recall: jest.fn(),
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
  mockOpen = true;
  mockUnreadOn = true;
  mockRenderUnread.mockImplementation(() => null);
  window.localStorage.clear();
  api.messages.mockResolvedValue(messagePage([imageMessage]));
  api.markRead.mockImplementation(async () => conversation());
  api.attachmentUrl.mockImplementation(async (id: string) => ({ url: `https://kho.test/${id}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }));
});

describe('ThreadView: bấm tên hội thoại mở "Thông tin hội thoại"', () => {
  const panel = () => screen.queryByRole('complementary', { name: 'Thông tin hội thoại' });

  it('bấm tên + dòng "N thành viên" mở panel, bấm lại hoặc nút X đóng; nhớ trạng thái như nút ở góc', async () => {
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    const identity = screen.getByRole('button', { name: 'Xem thông tin hội thoại Phòng Kế toán' });
    expect(identity.textContent).toContain('2 thành viên');
    expect(identity.getAttribute('aria-expanded')).toBe('false');
    expect(identity.getAttribute('title')).toBe('Xem thông tin hội thoại');
    expect(panel()).toBeNull();
    fireEvent.click(identity);
    expect(panel()).toBeTruthy();
    expect(identity.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Thông tin hội thoại' }).getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem('ep-chat:info-panel')).toBe('1');
    fireEvent.click(identity);
    expect(panel()).toBeNull();
    fireEvent.click(identity);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng thông tin hội thoại' }));
    expect(panel()).toBeNull();
    expect(identity.getAttribute('aria-expanded')).toBe('false');
  });

  it('truy cập bàn phím: là nút thật nên Enter/Space (click) mở, Tab tới được', async () => {
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    const identity = screen.getByRole('button', { name: /Xem thông tin hội thoại/ });
    expect(identity.tagName).toBe('BUTTON');
    expect(identity.getAttribute('type')).toBe('button');
    identity.focus();
    expect(document.activeElement).toBe(identity);
  });

  it('chat 1-1: bấm tên/trạng thái mở thông tin người đó', async () => {
    api.messages.mockResolvedValue(messagePage([imageMessage], conversation({ kind: 'direct', title: null, peerUserId: AN, memberIds: [ME, AN] })));
    render(<ThreadView conversation={conversation({ kind: 'direct', title: null, peerUserId: AN, memberIds: [ME, AN] })} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    fireEvent.click(screen.getByRole('button', { name: /Xem thông tin hội thoại/ }));
    const aside = panel();
    expect(aside).toBeTruthy();
    expect(within(aside as HTMLElement).getByText('Trò chuyện 1-1')).toBeTruthy();
    expect(within(aside as HTMLElement).getByRole('button', { name: 'Tạo nhóm trò chuyện' })).toBeTruthy();
  });

  it('cửa sổ hẹp (≤ 900px): panel là ngăn kéo có màn mờ, bấm ra ngoài thì đóng', async () => {
    const original = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 600 });
    try {
      const { container } = render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
      await screen.findByText('Ảnh hội thảo');
      fireEvent.click(screen.getByRole('button', { name: /Xem thông tin hội thoại/ }));
      expect(panel()).toBeTruthy();
      const scrim = container.querySelector('[class*="infoScrim"]') as HTMLElement;
      expect(scrim).toBeTruthy();
      fireEvent.click(scrim);
      expect(panel()).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: original });
    }
  });

  it('nút nhanh trong panel gọi tuỳ chọn của khung chat (ghim, ẩn trò chuyện); Tìm tin nhắn mở ô tìm', async () => {
    window.localStorage.setItem('ep-chat:info-panel', '1');
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    fireEvent.click(screen.getByRole('button', { name: 'Ghim hội thoại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('c1', { pinned: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ẩn trò chuyện' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('c1', { hidden: true });
    fireEvent.click(within(panel() as HTMLElement).getByRole('button', { name: 'Tìm tin nhắn' }));
    expect(screen.getByRole('button', { name: 'Tìm tin nhắn', pressed: true })).toBeTruthy();
  });

  it('ô soạn chat nội bộ có nút Ghi âm cạnh nút Gửi, gợi ý "Nhập tin nhắn tới {tên}" (chuẩn chung với chat khách)', async () => {
    api.messages.mockResolvedValue(messagePage([imageMessage], conversation()));
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    expect(screen.getByRole('button', { name: 'Ghi âm' })).toBeTruthy();
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toMatch(/^Nhập tin nhắn tới /);
  });

  it('nhóm khoá gửi tin: thành viên thường thấy thông báo thay ô soạn, trưởng nhóm vẫn soạn được', async () => {
    const locked = { membersEditInfo: true, membersPin: true, membersPost: false, joinApproval: false };
    api.messages.mockResolvedValue(messagePage([imageMessage], conversation({ groupSettings: locked })));
    const { rerender } = render(<ThreadView conversation={conversation({ groupSettings: locked })} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    expect(screen.getByText('Chỉ trưởng nhóm và phó nhóm được gửi tin.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    api.messages.mockResolvedValue(messagePage([imageMessage], conversation({ groupSettings: locked, myRole: 'deputy' })));
    rerender(<ThreadView conversation={conversation({ groupSettings: locked, myRole: 'deputy' })} onBack={jest.fn()} />);
    await waitFor(() => expect(screen.queryByText('Chỉ trưởng nhóm và phó nhóm được gửi tin.')).toBeNull());
  });

  it('ghi chú ghim và bình chọn đang mở hiện thành thanh ở đầu hội thoại', async () => {
    (api.notes as jest.Mock).mockResolvedValue({ notes: [{ id: 'n1', title: 'Lịch họp', body: 'Thứ hai 9h', pinned: true, createdBy: ME, createdAt: new Date().toISOString(), updatedBy: ME, updatedAt: new Date().toISOString() }] });
    (api.polls as jest.Mock).mockResolvedValue({ polls: [{ id: 'p1', question: 'Ăn gì?', multiple: false, allowAddOptions: false, anonymous: false, endsAt: null, closed: false, createdBy: ME, createdAt: new Date().toISOString(), voterCount: 0, options: [] }] });
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    const bar = await screen.findByRole('region', { name: 'Bảng tin nhóm' });
    expect(within(bar).getByText('Lịch họp')).toBeTruthy();
    expect(within(bar).getByText('Ăn gì?')).toBeTruthy();
    (api.notes as jest.Mock).mockResolvedValue({ notes: [] });
    (api.polls as jest.Mock).mockResolvedValue({ polls: [] });
  });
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

describe('ThreadView: kéo thả tệp vào khung cuộc trò chuyện', () => {
  it('thả tệp vào vùng tin nhắn thì đính kèm đúng một lần; thả vào ô soạn cũng chỉ một lần', async () => {
    const view = conversation();
    api.messages.mockResolvedValue(messagePage([imageMessage], view));
    api.upload.mockResolvedValue({ id: 'a1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', isImage: false } as never);
    render(<ThreadView conversation={view} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    const transfer = (name: string) => ({ files: [new File(['x'], name, { type: 'application/pdf' })], types: ['Files'], dropEffect: 'none' });

    const messages = screen.getByRole('log');
    fireEvent.dragEnter(messages, { dataTransfer: transfer('bao-gia.pdf') });
    expect(await screen.findByText('Thả để đính kèm vào tin nhắn')).toBeTruthy();
    fireEvent.drop(messages, { dataTransfer: transfer('bao-gia.pdf') });
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Thả để đính kèm vào tin nhắn')).toBeNull();

    fireEvent.drop(screen.getByRole('textbox'), { dataTransfer: transfer('hop-dong.pdf') });
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.upload).toHaveBeenCalledTimes(2);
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

describe('ThreadView: tóm tắt tin chưa đọc', () => {
  const text = (id: string, n: number, senderId: string, body: string): ChatMessageView => {
    const createdAt = new Date(Date.UTC(2026, 11, 1, 1, 0) + n * 60_000).toISOString();
    return { ...imageMessage, id, conversationId: 'c1', senderId, body, attachments: [], createdAt, updatedAt: createdAt };
  };
  /** 40 tin: 20 tin cuối của người khác là chưa đọc (tin 20 có số tài khoản). */
  const history = Array.from({ length: 40 }, (_, n) =>
    text(`m${n}`, n, n < 20 && n % 2 === 0 ? ME : AN, n === 20 ? 'Chuyển vào STK 0011223344 trước thứ Sáu' : `Tin số ${n}`),
  );
  /** Trang mới nhất chỉ có 10 tin, phần còn lại ở trang trước. */
  const pageOf = (view: ChatConversationView) => async (_id: string, before?: string): Promise<ChatMessagePage> =>
    before ? messagePage(history.slice(0, 30), view) : { ...messagePage(history.slice(30), view), hasMore: true };
  const lastProps = () => mockRenderUnread.mock.calls.at(-1)?.[0];
  const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  /** Như bản tóm tắt thật: giữ điều đã đọc được tới khi bị dựng lại. */
  function Remembered({ notes }: ChatUnreadProps) {
    const [said] = useState(() => notes.map((note) => note.text).join(' / '));
    return <p>{`Tóm tắt: ${said}`}</p>;
  }
  const summaryText = () => screen.queryByText(/^Tóm tắt:/)?.textContent ?? '';

  it('20 tin chưa đọc: đủ 20 tin, số tài khoản đã che, vẫn giữ sau khi đã xem; bấm thì nhảy tới tin', async () => {
    const view = conversation({ unreadCount: 20 });
    api.messages.mockImplementation(pageOf(view));
    const { rerender } = render(<ThreadView conversation={view} onBack={jest.fn()} />);
    await waitFor(() => expect(lastProps()?.notes).toHaveLength(20));
    // Trang trước chỉ để Trợ lý đọc, không lên dải tin.
    expect(api.messages).toHaveBeenCalledWith('c1', 'm30');
    expect(screen.queryByText('Tin số 25')).toBeNull();
    rerender(<ThreadView conversation={conversation({ unreadCount: 0 })} onBack={jest.fn()} />);
    await settle();
    const props = lastProps();
    expect(props?.subject).toBe('Phòng Kế toán');
    expect(props?.notes[0]).toEqual({ at: history[20].createdAt, by: 'Người dùng', text: 'Chuyển vào STK [số] trước thứ Sáu' });
    expect(props?.notes.at(-1)?.text).toBe('Tin số 39');
    await act(async () => {
      props?.onOpenNote(5);
    });
    expect(await screen.findByText('Tin số 25')).toBeTruthy();
  });

  it('5 tin chưa đọc: không tóm tắt, không tải thêm', async () => {
    const view = conversation({ unreadCount: 5 });
    api.messages.mockImplementation(pageOf(view));
    render(<ThreadView conversation={view} onBack={jest.fn()} />);
    expect(await screen.findByText('Tin số 39')).toBeTruthy();
    await settle();
    expect(mockRenderUnread).not.toHaveBeenCalled();
    expect(api.messages).toHaveBeenCalledTimes(1);
  });

  it('chat 1-1: không tóm tắt', async () => {
    const direct = conversation({ kind: 'direct', title: null, peerUserId: AN, unreadCount: 20 });
    api.messages.mockImplementation(pageOf(direct));
    render(<ThreadView conversation={direct} onBack={jest.fn()} />);
    expect(await screen.findByText('Tin số 39')).toBeTruthy();
    await settle();
    expect(mockRenderUnread).not.toHaveBeenCalled();
    expect(api.messages).toHaveBeenCalledTimes(1);
  });

  it('khung chat đang đóng: chưa tải gì; mở lại khung thì tóm tắt', async () => {
    mockOpen = false;
    const view = conversation({ unreadCount: 20 });
    api.messages.mockImplementation(pageOf(view));
    const { rerender } = render(<ThreadView conversation={view} onBack={jest.fn()} />);
    expect(await screen.findByText('Tin số 39')).toBeTruthy();
    await settle();
    expect(mockRenderUnread).not.toHaveBeenCalled();
    expect(api.messages).toHaveBeenCalledTimes(1);
    mockOpen = true;
    rerender(<ThreadView conversation={view} onBack={jest.fn()} />);
    await waitFor(() => expect(lastProps()?.notes).toHaveLength(20));
  });

  it('công ty chưa bật Trợ lý: không tải thêm tin', async () => {
    mockUnreadOn = false;
    const view = conversation({ unreadCount: 20 });
    api.messages.mockImplementation(pageOf(view));
    render(<ThreadView conversation={view} onBack={jest.fn()} />);
    expect(await screen.findByText('Tin số 39')).toBeTruthy();
    await settle();
    expect(api.messages).toHaveBeenCalledTimes(1);
  });

  it('chuyển cuộc khi đang tải: không lẫn tin của cuộc trước', async () => {
    const first = conversation({ unreadCount: 20 });
    const second = conversation({ id: 'c2', title: 'Tổ Vận hành', unreadCount: 16 });
    const secondHistory = Array.from({ length: 16 }, (_, n) => ({ ...text(`n${n}`, n, AN, `Nhóm hai số ${n}`), conversationId: 'c2' }));
    let release: (page: ChatMessagePage) => void = () => undefined;
    let firstCalls = 0;
    api.messages.mockImplementation(async (conversationId: string) => {
      if (conversationId === 'c2') return messagePage(secondHistory, second);
      firstCalls += 1;
      if (firstCalls === 1) return messagePage(history, first);
      return new Promise<ChatMessagePage>((resolve) => {
        release = resolve;
      });
    });
    const { rerender } = render(<ThreadView conversation={first} onBack={jest.fn()} />);
    expect(await screen.findByText('Tin số 39')).toBeTruthy();
    rerender(<ThreadView conversation={second} onBack={jest.fn()} />);
    await waitFor(() => expect(lastProps()?.notes).toHaveLength(16));
    await act(async () => release(messagePage(history, first)));
    await settle();
    expect(mockRenderUnread.mock.calls.every(([props]) => props.notes.every((note) => note.text.startsWith('Nhóm hai')))).toBe(true);
    expect(lastProps()?.subject).toBe('Tổ Vận hành');
  });

  it('mở lại khung chat với đợt tin chưa đọc mới: bỏ ngay bản tóm tắt đợt trước, tóm tắt lại từ đầu', async () => {
    mockRenderUnread.mockImplementation((props) => <Remembered {...props} />);
    const view = conversation({ unreadCount: 20 });
    api.messages.mockImplementation(pageOf(view));
    const { rerender } = render(<ThreadView conversation={view} onBack={jest.fn()} />);
    await waitFor(() => expect(summaryText()).toContain('Chuyển vào STK [số]'));
    // Đóng khung chat (khung chỉ bị ẩn, cuộc vẫn mở); trong lúc đóng có thêm 25 tin.
    mockOpen = false;
    rerender(<ThreadView conversation={conversation({ unreadCount: 0 })} onBack={jest.fn()} />);
    await settle();
    const later = [...history, ...Array.from({ length: 25 }, (_, n) => text(`m${40 + n}`, 40 + n, AN, `Tin mới ${n}`))];
    const reopened = conversation({ unreadCount: 25 });
    let release: () => void = () => undefined;
    const loaded = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.messages.mockImplementation(async () => {
      await loaded;
      return messagePage(later.slice(-30), reopened);
    });
    mockOpen = true;
    rerender(<ThreadView conversation={reopened} onBack={jest.fn()} />);
    await settle();
    expect(summaryText()).toBe('');
    await act(async () => release());
    await waitFor(() => expect(summaryText()).toMatch(/^Tóm tắt: Tin mới 0 \/ /));
    expect(summaryText()).not.toContain('Chuyển vào');
  });

  it('xoá lịch sử khi đang tải phần chưa đọc: không tóm tắt phần đã xoá', async () => {
    window.localStorage.setItem('ep-chat:info-panel', '1');
    const view = conversation({ unreadCount: 20 });
    let cleared = false;
    let release: () => void = () => undefined;
    const older = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.messages.mockImplementation(async (_id: string, before?: string) => {
      if (before) {
        await older;
        return messagePage(history.slice(0, 30), view);
      }
      return cleared ? messagePage([], conversation()) : { ...messagePage(history.slice(30), view), hasMore: true };
    });
    api.clearHistory.mockImplementation(async () => {
      cleared = true;
    });
    render(<ThreadView conversation={view} onBack={jest.fn()} />);
    await waitFor(() => expect(api.messages).toHaveBeenCalledWith('c1', 'm30'));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử trò chuyện' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử' }));
    });
    expect(await screen.findByText('Chưa có tin nhắn')).toBeTruthy();
    await act(async () => release());
    await settle();
    expect(mockRenderUnread).not.toHaveBeenCalled();
  });

  it('tin trong phần chưa đọc bị thu hồi: bỏ khỏi phần chưa đọc, tóm tắt lại phần còn lại', async () => {
    mockRenderUnread.mockImplementation((props) => <Remembered {...props} />);
    const view = conversation({ unreadCount: 20 });
    api.messages.mockImplementation(pageOf(view));
    render(<ThreadView conversation={view} onBack={jest.fn()} />);
    await waitFor(() => expect(summaryText()).toContain('Tin số 25'));
    act(() => {
      publishRealtimeEvent({
        event: 'core.chat.changed',
        data: { conversationId: 'c1', messageId: 'm25', change: 'message.deleted', actorUserId: AN },
      } as never);
    });
    expect(lastProps()?.notes).toHaveLength(19);
    expect(lastProps()?.notes.map((note) => note.text)).not.toContain('Tin số 25');
    expect(summaryText()).not.toContain('Tin số 25');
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

describe('ThreadView: hỏi lại dự phòng khi không có tín hiệu realtime', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('chưa có kết nối realtime: tin mới của cuộc đang mở tự hiện sau tối đa 5 giây, không cần bấm lại', async () => {
    api.messages.mockResolvedValueOnce(messagePage([imageMessage]));
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Ảnh hội thảo')).toBeTruthy();
    api.messages.mockResolvedValue(
      messagePage([imageMessage, { ...imageMessage, id: 'm2', body: 'Tin mới đến lúc đang mở cuộc', attachments: [] }]),
    );
    await act(async () => {
      jest.advanceTimersByTime(5_100);
      await Promise.resolve();
    });
    expect(await screen.findByText('Tin mới đến lúc đang mở cuộc')).toBeTruthy();
  });

  it('khung chat đang đóng: không hỏi lại', async () => {
    mockOpen = false;
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    const before = api.messages.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(api.messages.mock.calls.length).toBe(before);
  });
});

describe('ThreadView: gửi nhãn dán', () => {
  const sticker = (over: Partial<ChatMessageView> = {}): ChatMessageView => ({ ...imageMessage, id: 'm-stk', body: '[Nhãn dán]', sticker: 'noto-1f44d', attachments: [], senderId: ME, ...over });

  it('bấm nhãn dán trong bảng gửi sticker (không gửi chữ) và tin hiện ngay dạng nhãn dán', async () => {
    api.send.mockResolvedValue({ message: sticker(), droppedMentions: [] });
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    expect(await screen.findByText('Ảnh hội thảo')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Emoji và nhãn dán'));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })[0]);
    });
    expect(api.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: '', sticker: expect.stringMatching(/^noto-/), mentions: [], attachmentIds: [] }));
    await waitFor(() => expect(document.querySelector('[data-sticker]')).not.toBeNull());
  });

  it('gửi lỗi: báo lỗi và cho gửi lại', async () => {
    api.send.mockRejectedValueOnce(new Error('Mạng lỗi'));
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    expect(await screen.findByText('Ảnh hội thảo')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Emoji và nhãn dán'));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })[0]);
    });
    expect(await screen.findByText('Mạng lỗi')).toBeTruthy();
    api.send.mockResolvedValue({ message: sticker(), droppedMentions: [] });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Gửi lại' }));
    });
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(api.send.mock.calls[1][1]).toMatchObject({ body: '', sticker: expect.stringMatching(/^noto-/) });
  });
});

describe('ThreadView: trả lời một ảnh trong album (như Zalo)', () => {
  const photo = (id: string) => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
  const album: ChatMessageView = { ...imageMessage, id: 'm-album', body: '', attachments: [photo('img-a'), photo('img-b'), photo('img-c')] };

  beforeEach(() => {
    Element.prototype.scrollIntoView = jest.fn();
  });

  it('nút "Trả lời ảnh này" trên ảnh 2: khung trả lời hiện "Ảnh 2/3", gửi kèm replyToAttachmentId; tin đang gửi đã trích đúng ảnh', async () => {
    api.messages.mockResolvedValue(messagePage([album]));
    let finish: (value: Awaited<ReturnType<typeof chatApi.send>>) => void = () => undefined;
    api.send.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    const buttons = await screen.findAllByRole('button', { name: 'Trả lời ảnh này' });
    fireEvent.click(buttons[1]);
    expect(screen.getByText('Ảnh 2/3')).toBeTruthy();
    const input = screen.getByLabelText('Nội dung tin nhắn');
    fireEvent.change(input, { target: { value: 'cái này', selectionStart: 7 } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(api.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'cái này', replyToId: 'm-album', replyToAttachmentId: 'img-b' }));
    // Tin "đang gửi" hiện ngay với trích dẫn đúng ảnh; khung trả lời đã đóng.
    const pendingQuote = screen.getByRole('button', { name: /Ảnh 2\/3/ });
    expect(pendingQuote.querySelector('[data-reply-attachment-id="img-b"]')).not.toBeNull();
    await act(async () => {
      finish({ message: { ...imageMessage, id: 'm-reply', senderId: ME, body: 'cái này', attachments: [], replyTo: pendingQuoteView(album) }, droppedMentions: [] });
    });
  });

  it('trả lời cả tin (nút Trả lời của tin): ảnh đầu "Ảnh 1/3", không gửi replyToAttachmentId', async () => {
    api.messages.mockResolvedValue(messagePage([album]));
    api.send.mockResolvedValue({ message: { ...imageMessage, id: 'm-reply2', senderId: ME, body: 'ok', attachments: [] }, droppedMentions: [] });
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findAllByRole('button', { name: 'Trả lời ảnh này' });
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời' }));
    expect(screen.getByText('Ảnh 1/3')).toBeTruthy();
    const input = screen.getByLabelText('Nội dung tin nhắn');
    fireEvent.change(input, { target: { value: 'ok', selectionStart: 2 } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(api.send.mock.calls[0][1]).toMatchObject({ replyToId: 'm-album' });
    expect(api.send.mock.calls[0][1]).not.toHaveProperty('replyToAttachmentId');
  });

  it('bấm trích dẫn của tin trả lời ảnh 3: cuộn tới tin gốc, nháy đúng ảnh 3', async () => {
    const reply: ChatMessageView = {
      ...imageMessage,
      id: 'm-reply3',
      senderId: ME,
      body: 'ảnh này',
      attachments: [],
      createdAt: new Date(Date.now() + 1000).toISOString(),
      replyTo: { id: 'm-album', senderId: AN, excerpt: '[Ảnh 3/3]', text: '', isDeleted: false, hasAttachments: true, attachment: { id: 'img-c', isImage: true, fileName: 'img-c.jpg', contentType: 'image/jpeg' }, attachmentIndex: 2, attachmentCount: 3 },
    };
    api.messages.mockResolvedValue(messagePage([album, reply]));
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    const quote = await screen.findByRole('button', { name: /Ảnh 3\/3/ });
    fireEvent.click(quote);
    const target = document.querySelector('[data-message-id="m-album"] [data-attachment-id="img-c"]');
    expect(target?.className).toMatch(/attachmentFlash/);
  });
});

/** Trích dẫn máy chủ trả cho tin trả lời ảnh 2 của album (để tin đã gửi thay tin "đang gửi" như thật). */
function pendingQuoteView(album: ChatMessageView): ChatMessageView['replyTo'] {
  return { id: album.id, senderId: album.senderId, excerpt: '[Ảnh 2/3]', text: '', isDeleted: false, hasAttachments: true, attachment: { id: 'img-b', isImage: true, fileName: 'img-b.jpg', contentType: 'image/jpeg' }, attachmentIndex: 1, attachmentCount: 3 };
}

describe('ThreadView: tin mới nhất luôn hiện (bám đáy như chat với khách)', () => {
  const sized = (element: HTMLElement, size: { scrollHeight: number; clientHeight: number }) => {
    let top = 0;
    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => size.scrollHeight });
    Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => size.clientHeight });
    Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
    return { top: () => top, scrollTo: (value: number) => { top = value; fireEvent.scroll(element); } };
  };

  it('đang ở cuối: ảnh tải xong làm dải tin cao thêm thì kéo lại xuống cuối (không bị ô soạn che); đang đọc tin cũ thì đứng yên', async () => {
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    const list = screen.getByRole('log', { name: 'Tin nhắn' });
    const size = { scrollHeight: 1000, clientHeight: 400 };
    const box = sized(list, size);
    box.scrollTo(600);
    const img = document.createElement('img');
    list.appendChild(img);
    size.scrollHeight = 1300;
    fireEvent.load(img);
    expect(box.top()).toBe(1300);
    // Đã cuộn lên đọc tin cũ: ảnh tải xong không kéo giật xuống.
    box.scrollTo(100);
    size.scrollHeight = 1600;
    fireEvent.load(img);
    expect(box.top()).toBe(100);
  });

  it('đang ở cuối: khung tin thấp đi (thanh "Trả lời", ô soạn nhiều dòng) thì vẫn kéo lại xuống cuối khi cửa sổ đổi cỡ', async () => {
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    const list = screen.getByRole('log', { name: 'Tin nhắn' });
    const size = { scrollHeight: 1000, clientHeight: 400 };
    const box = sized(list, size);
    box.scrollTo(600);
    // Ô soạn cao lên: khung tin còn 340px, tin cuối khuất 60px nếu không kéo lại.
    size.clientHeight = 340;
    fireEvent(window, new Event('resize'));
    expect(box.top()).toBe(1000);
  });
});

describe('ThreadView: menu tin dùng chung (chuẩn thao tác chat)', () => {
  const mine = (over: Partial<ChatMessageView> = {}): ChatMessageView => ({ ...imageMessage, id: 'm2', senderId: ME, body: 'Tin của tôi', attachments: [], ...over });
  const menuLabels = () =>
    within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' }))
      .getAllByRole('menuitem')
      .map((item) => item.children[1]?.textContent);

  it('tin chữ của mình: cùng mục, cùng thứ tự với chat khách (thêm Nhắc hẹn của chat nội bộ)', async () => {
    api.messages.mockResolvedValue(messagePage([mine()]));
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    fireEvent.contextMenu(await screen.findByText('Tin của tôi'), { clientX: 10, clientY: 10 });
    expect(menuLabels()).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Ghim tin nhắn', 'Lưu tin nhắn', 'Nhắc hẹn', 'Đánh dấu chưa đọc', 'Sửa tin', 'Thu hồi', 'Xoá chỉ ở phía tôi']);
  });

  it('Lưu tin nhắn đổi dấu ngay ("Bỏ lưu tin nhắn"); Xoá chỉ ở phía tôi bỏ tin khỏi dải tin', async () => {
    api.messages.mockResolvedValue(messagePage([mine()]));
    api.saveMessage.mockResolvedValue({ messageId: 'm2', saved: true, savedAt: new Date().toISOString() });
    api.hideMessage.mockResolvedValue(undefined);
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    fireEvent.contextMenu(await screen.findByText('Tin của tôi'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Lưu tin nhắn/ }));
    await waitFor(() => expect(api.saveMessage).toHaveBeenCalledWith('m2', true));
    await waitFor(() => {
      fireEvent.contextMenu(screen.getByText('Tin của tôi'), { clientX: 10, clientY: 10 });
      expect(menuLabels()).toContain('Bỏ lưu tin nhắn');
    });
    api.messages.mockResolvedValue(messagePage([]));
    fireEvent.click(screen.getByRole('menuitem', { name: /Xoá chỉ ở phía tôi/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Xoá tin nhắn ở phía bạn?' })).getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(api.hideMessage).toHaveBeenCalledWith('m2'));
    await waitFor(() => expect(screen.queryByText('Tin của tôi')).toBeNull());
  });

  it('Đánh dấu chưa đọc: gọi API, danh sách có dấu chưa đọc, đóng khung để dấu còn đó', async () => {
    api.messages.mockResolvedValue(messagePage([imageMessage]));
    api.markUnreadFrom.mockResolvedValue({ conversationId: 'c1', unreadCount: 1 });
    const onBack = jest.fn();
    render(<ThreadView conversation={conversation()} onBack={onBack} />);
    fireEvent.contextMenu(await screen.findByText('Ảnh hội thảo'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Đánh dấu chưa đọc/ }));
    await waitFor(() => expect(api.markUnreadFrom).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1', markedUnread: true, unreadCount: 1 }));
  });

  it('Thu hồi qua hộp xác nhận chung; tin hiện "Bạn đã thu hồi một tin nhắn"', async () => {
    api.messages.mockResolvedValue(messagePage([mine()]));
    api.recall.mockResolvedValue(mine({ isDeleted: true, body: '' }));
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    fireEvent.contextMenu(await screen.findByText('Tin của tôi'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Thu hồi/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Thu hồi tin nhắn?' })).getByRole('button', { name: 'Thu hồi' }));
    expect(await screen.findByText('Bạn đã thu hồi một tin nhắn')).toBeTruthy();
  });

  it('dòng trạng thái chỉ dưới tin CUỐI của mình; không có dấu ✔ trong bong bóng', async () => {
    const earlier = new Date(Date.now() - 120_000).toISOString();
    api.messages.mockResolvedValue({
      ...messagePage([mine({ id: 'a', body: 'Tin một', createdAt: earlier }), mine({ id: 'b', body: 'Tin hai' })]),
      members: [{ userId: AN, role: 'member', lastReadAt: earlier, lastDeliveredAt: new Date().toISOString() } as never],
    });
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Tin hai');
    expect(screen.getAllByText('Đã nhận')).toHaveLength(1);
    expect(screen.getByText('Tin hai').closest('[data-message-id]')?.textContent).toContain('Đã nhận');
    expect(screen.queryByText(/Đã xem/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/✔/);
  });

  it('ô soạn: "Nhập tin nhắn tới {tên hội thoại}"', async () => {
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    expect(screen.getByLabelText('Nội dung tin nhắn').getAttribute('placeholder')).toBe('Nhập tin nhắn tới Phòng Kế toán');
  });

  it('mở từ "Tin nhắn đã lưu": tải xong thì cuộn tới đúng tin', async () => {
    const scroll = jest.fn();
    Element.prototype.scrollIntoView = scroll;
    requestMessageJump('c1', 'm1');
    render(<ThreadView conversation={conversation()} onBack={jest.fn()} />);
    await screen.findByText('Ảnh hội thảo');
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  });
});
