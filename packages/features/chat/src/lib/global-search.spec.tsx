/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatConversationView, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { chatApi } from './chat-api';
import { CHAT_SEARCH_LABELS_VI, ChatGlobalSearchResults, ChatMyGroupsDialog, ChatSearchTabs, highlightMatch, isGlobalSearchQuery, type ChatSearchProvider } from './global-search';

jest.mock('./chat-api', () => ({ chatApi: { searchAllMessages: jest.fn(), searchAllFiles: jest.fn(), myGroups: jest.fn() } }));
jest.mock('./conversation-avatar', () => ({ ConversationAvatar: () => <span data-avatar="" /> }));

const api = chatApi as jest.Mocked<typeof chatApi>;
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const nameOf = (id: string) => (id === AN ? 'Nguyễn Văn An' : 'Hồ Thọ');

const message = (over: Partial<ChatMessageView> = {}): ChatMessageView => ({
  id: 'm1',
  conversationId: 'c1',
  senderId: AN,
  kind: 'text',
  body: 'Anh xem THÔNG BÁO nộp thuế nhé',
  mentions: [],
  replyTo: null,
  attachments: [],
  reactions: [],
  systemEvent: null,
  clientId: null,
  isEdited: false,
  isDeleted: false,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...over,
});

const group = (id: string, title: string, memberCount = 3): ChatConversationView =>
  ({ id, kind: 'group', title, peerUserId: null, memberIds: [], memberCount, unreadCount: 0, unreadMentionCount: 0, lastMessage: null }) as unknown as ChatConversationView;

const source = { conversations: [group('c1', 'Phòng Kỹ thuật')], titleOf: (c: ChatConversationView) => c.title ?? '', nameOf, me: ME };

describe('Tìm kiếm như Zalo (ô tìm của danh sách chat)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  it('tô chỗ khớp không phân biệt dấu ("thong bao" tô "THÔNG BÁO"), cắt quanh chỗ khớp', () => {
    const view = render(<p>{highlightMatch('Anh xem THÔNG BÁO nộp thuế nhé', 'thong bao')}</p>);
    expect(view.container.querySelector('mark')?.textContent).toBe('THÔNG BÁO');
    const long = render(<p>{highlightMatch(`${'x'.repeat(100)} đường dây ${'y'.repeat(100)}`, 'duong', 10)}</p>);
    expect(long.container.querySelector('mark')?.textContent).toBe('đường');
    expect(long.container.textContent?.startsWith('…')).toBe(true);
    expect(isGlobalSearchQuery(' t ')).toBe(false);
    expect(isGlobalSearchQuery('tb')).toBe(true);
  });

  it('thanh tab Tất cả · Liên hệ · Tin nhắn · File', () => {
    const onChange = jest.fn();
    render(<ChatSearchTabs value="all" onChange={onChange} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Tất cả', 'Liên hệ', 'Tin nhắn', 'File']);
    fireEvent.click(screen.getByRole('tab', { name: 'File' }));
    expect(onChange).toHaveBeenCalledWith('files');
  });

  it('tab Tất cả: phần Tin nhắn có số "(N+)", tối đa 3 dòng, "Xem tất cả tin nhắn"; bấm dòng mở đúng cuộc và tin', async () => {
    api.searchAllMessages.mockResolvedValue({
      hits: [1, 2, 3, 4].map((n) => ({ conversationId: 'c1', message: message({ id: `m${n}`, body: `Thông báo số ${n}` }) })),
      hasMore: true,
      nextBefore: 'm4',
    });
    const onOpen = jest.fn();
    const onMore = jest.fn();
    render(<ChatGlobalSearchResults kind="messages" query="thong bao" preview onMore={onMore} onOpen={onOpen} source={source} />);
    expect(screen.getByText('Đang tìm…')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(320);
    });
    await waitFor(() => expect(screen.getByText('Tin nhắn (4+)')).toBeTruthy());
    expect(api.searchAllMessages).toHaveBeenCalledWith('thong bao', { before: null, limit: 20 });
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(screen.getAllByRole('listitem')[0]);
    expect(onOpen).toHaveBeenCalledWith('c1', 'm1');
    fireEvent.click(screen.getByRole('button', { name: 'Xem tất cả tin nhắn' }));
    expect(onMore).toHaveBeenCalled();
  });

  it('tab Tin nhắn: "Xem thêm" tải trang sau bằng nextBefore; gõ tiếp thì chỉ dùng kết quả câu mới', async () => {
    api.searchAllMessages
      .mockResolvedValueOnce({ hits: [{ conversationId: 'c1', message: message({ id: 'm1' }) }], hasMore: true, nextBefore: 'm1' })
      .mockResolvedValueOnce({ hits: [{ conversationId: 'c1', message: message({ id: 'm2', body: 'thông báo cũ' }) }], hasMore: false, nextBefore: null });
    render(<ChatGlobalSearchResults kind="messages" query="thong bao" onOpen={jest.fn()} source={source} />);
    await act(async () => {
      jest.advanceTimersByTime(320);
    });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xem thêm' }));
    });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(api.searchAllMessages).toHaveBeenLastCalledWith('thong bao', { before: 'm1', limit: 20 });
    expect(screen.queryByRole('button', { name: 'Xem thêm' })).toBeNull();
  });

  it('phần File: tên tệp tô chỗ khớp, cỡ · người gửi · cuộc; không có kết quả thì báo', async () => {
    api.searchAllFiles.mockResolvedValueOnce({
      hits: [{ conversationId: 'c1', messageId: 'm9', senderId: AN, createdAt: new Date().toISOString(), attachment: { id: 'f1', fileName: 'Thong_Bao_Ford.docx', contentType: 'application/msword', sizeBytes: 32420, isImage: false } }],
      hasMore: false,
    });
    const onOpen = jest.fn();
    const view = render(<ChatGlobalSearchResults kind="files" query="thong bao" onOpen={onOpen} source={source} />);
    await act(async () => {
      jest.advanceTimersByTime(320);
    });
    await waitFor(() => expect(view.container.querySelector('mark')?.textContent).toBe('Thong_Bao'));
    expect(screen.getByText(/Nguyễn Văn An · Phòng Kỹ thuật/)).toBeTruthy();
    fireEvent.click(screen.getByRole('listitem'));
    expect(onOpen).toHaveBeenCalledWith('c1', 'm9');

    api.searchAllFiles.mockResolvedValueOnce({ hits: [], hasMore: false });
    view.rerender(<ChatGlobalSearchResults kind="files" query="khong co" onOpen={onOpen} source={source} />);
    await act(async () => {
      jest.advanceTimersByTime(320);
    });
    await waitFor(() => expect(screen.getByText('Không tìm thấy file phù hợp.')).toBeTruthy());
  });

  it('nguồn ngoài (chat khách): dòng do nguồn dựng, người gửi theo senderName, "Bạn"/"You" khi là mình, chữ theo ngôn ngữ truyền vào', async () => {
    const provider: ChatSearchProvider = {
      messages: jest.fn().mockResolvedValue({
        rows: [
          { key: 'k1', conversationId: 'c9', messageId: 'k1', title: 'Công ty ABC', senderId: 'staff-1', senderName: 'Lan (CSKH)', body: 'Đã gửi thông báo', createdAt: new Date().toISOString() },
          { key: 'k2', conversationId: 'c9', messageId: 'k2', title: 'Công ty ABC', senderId: ME, senderName: 'Tên khác', body: 'thong bao nhan duoc', createdAt: new Date().toISOString() },
        ],
        hasMore: true,
        next: 'k2',
      }),
      files: jest.fn().mockResolvedValue({ rows: [], hasMore: false }),
    };
    const onOpen = jest.fn();
    const en = { ...CHAT_SEARCH_LABELS_VI, you: 'You', more: 'Load more', messages: 'Messages' };
    render(<ChatGlobalSearchResults kind="messages" query="thong bao" onOpen={onOpen} source={{ conversations: [], titleOf: () => '', nameOf: () => '?', me: ME }} provider={provider} labels={en} />);
    await act(async () => {
      jest.advanceTimersByTime(320);
    });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(api.searchAllMessages).not.toHaveBeenCalled();
    expect(provider.messages).toHaveBeenCalledWith('thong bao', null);
    expect(screen.getAllByRole('listitem')[0].textContent).toContain('Lan (CSKH): Đã gửi thông báo');
    expect(screen.getAllByRole('listitem')[1].textContent).toContain('You: thong bao');
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('listitem')[0]);
    expect(onOpen).toHaveBeenCalledWith('c9', 'k1');
  });

  it('Nhóm của tôi: tiêu đề có số nhóm, nhãn "Đã ẩn", tìm không dấu, bấm mở nhóm', async () => {
    jest.useRealTimers();
    api.myGroups.mockResolvedValue({ groups: [group('g1', 'An toàn lao động', 5), group('g2', 'Bảo trì', 2)], hiddenIds: ['g2'] });
    const onOpen = jest.fn();
    render(<ChatMyGroupsDialog onOpen={onOpen} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('Nhóm của tôi (2)')).toBeTruthy());
    expect(screen.getByText('Đã ẩn')).toBeTruthy();
    expect(screen.getByText(/5 thành viên/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm nhóm'), { target: { value: 'bao tri' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('listitem'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'g2' }));
  });
});
