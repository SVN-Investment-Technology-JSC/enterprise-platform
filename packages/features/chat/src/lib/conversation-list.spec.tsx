/** @jest-environment jsdom */
import type { ChatConversationView, ChatPerson } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from '@enterprise-platform/shared-ui';
import { chatApi } from './chat-api';
import { chatDraftStoreFor, resetChatDraftStores } from './chat-draft-react';
import type { ChatListActions, ChatListItem } from './chat-list-source';
import { ConversationList } from './conversation-list';
import { useState } from 'react';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const mockSetActive = jest.fn();
const mockSetPrefs = jest.fn();
const mockMarkRead = jest.fn();
const mockDelete = jest.fn();
const mockMarkAll = jest.fn();
const mockUpsert = jest.fn();
let mockConversations: ChatConversationView[] = [];

jest.mock('@enterprise-platform/shared-ui', () => ({ AppIcon: () => null, toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
// Ô tìm như Zalo gọi tìm tin / tệp trên máy chủ (để treo, các test ở đây chỉ xem phần Liên hệ); "Nhóm của tôi" tải số nhóm khi mở menu ⋯.
jest.mock('./chat-api', () => ({
  chatApi: {
    addMembers: jest.fn(),
    group: jest.fn(),
    searchAllMessages: jest.fn(() => new Promise(() => undefined)),
    searchAllFiles: jest.fn(() => new Promise(() => undefined)),
    myGroups: jest.fn(() => new Promise(() => undefined)),
  },
}));
jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001' },
    conversations: mockConversations,
    activeId: null,
    setActiveId: mockSetActive,
    openDirect: jest.fn(),
    loaded: true,
    error: null,
    upsert: mockUpsert,
    setConversationPrefs: mockSetPrefs,
    markConversationRead: mockMarkRead,
    markAllRead: mockMarkAll,
    deleteConversation: mockDelete,
  }),
}));
jest.mock('./presence', () => ({
  usePresence: () => ({ online: new Set<string>(), lastSeen: new Map() }),
  lastSeenLabel: () => 'Vừa truy cập',
}));
jest.mock('./user-avatar', () => ({ UserAvatar: () => <span /> }));
jest.mock('./conversation-avatar', () => ({ ConversationAvatar: ({ conversation }: { conversation?: { kind?: string } }) => <span data-testid="conv-avatar" data-kind={conversation?.kind} /> }));

const person = (id: string, fullName: string): ChatPerson => ({ id, fullName, email: `${fullName}@x.vn`, avatarVersion: null }) as ChatPerson;
const people = [person(ME, 'Tôi'), person(AN, 'Nguyễn An')];
const nameOf = (id: string) => (id === AN ? 'Nguyễn An' : 'Người dùng');

const conv = (over: Partial<ChatConversationView>): ChatConversationView =>
  ({
    id: 'c1',
    kind: 'direct',
    title: null,
    peerUserId: AN,
    memberIds: [ME, AN],
    memberCount: 2,
    myRole: 'member',
    muted: false,
    mutedUntil: null,
    pinnedAt: null,
    markedUnread: false,
    unreadCount: 0,
    unreadMentionCount: 0,
    lastMessage: null,
    lastMessageAt: '2026-12-02T01:00:00Z',
    createdAt: '2026-12-01T01:00:00Z',
    avatarVersion: null,
    ...over,
  }) as ChatConversationView;

const renderList = () => render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} />);
const openMenu = (name: string) => {
  fireEvent.contextMenu(screen.getByText(name).closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
};
const labels = () => screen.getAllByRole('menuitem').map((node) => node.textContent);

beforeEach(() => {
  window.localStorage.clear();
  resetChatDraftStores();
  jest.clearAllMocks();
  mockDelete.mockResolvedValue(undefined);
  mockConversations = [
    conv({ id: 'company', kind: 'company', title: 'Toàn công ty', peerUserId: null, memberIds: [], memberCount: 50 }),
    conv({ id: 'direct', kind: 'direct' }),
    conv({ id: 'group', kind: 'group', title: 'Nhóm Kế toán', peerUserId: null, memberIds: [ME], memberCount: 5 }),
  ];
});

describe('ConversationList: menu tuỳ chọn kiểu Zalo', () => {
  it('chat 1-1 có đủ 7 mục, gồm Đổi tên gợi nhớ và Thêm vào nhóm', () => {
    renderList();
    openMenu('Nguyễn An');
    expect(labels()).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Đổi tên gợi nhớ', 'Thêm vào nhóm', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá hội thoại']);
  });

  it('nhóm: không có Thêm vào nhóm; cuộc chung toàn công ty: không ghim, không xoá', () => {
    renderList();
    openMenu('Nhóm Kế toán');
    expect(labels()).not.toContain('Thêm vào nhóm');
    expect(labels()).toContain('Xoá hội thoại');
    fireEvent.mouseDown(document.body);
    openMenu('Toàn công ty');
    expect(labels()).toEqual(['Đánh dấu chưa đọc', 'Tắt thông báo', 'Ẩn trò chuyện']);
  });

  it('ghim, tắt thông báo có hạn, ẩn gọi đúng thao tác với id cuộc', () => {
    renderList();
    openMenu('Nguyễn An');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('direct', { pinned: true });
    openMenu('Nguyễn An');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi bật lại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('direct', { muted: true, mutedUntil: null });
    openMenu('Nguyễn An');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn trò chuyện' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('direct', { hidden: true });
  });

  it('có tin chưa đọc: "Đánh dấu đã đọc" ghi mốc đọc; không có: "Đánh dấu chưa đọc" đặt cờ', () => {
    mockConversations = [conv({ id: 'direct', unreadCount: 4 })];
    renderList();
    openMenu('Nguyễn An');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu đã đọc' }));
    expect(mockMarkRead).toHaveBeenCalledWith('direct');
  });

  it('chấm xanh khi đã đánh dấu chưa đọc; biểu tượng ghim; chuông gạch khi đang tắt thông báo', () => {
    mockConversations = [conv({ id: 'direct', markedUnread: true, pinnedAt: '2026-12-02T01:00:00Z', muted: true })];
    renderList();
    expect(screen.getByLabelText('Đã đánh dấu chưa đọc')).toBeTruthy();
    expect(screen.getByLabelText('Đã ghim')).toBeTruthy();
    expect(screen.getByLabelText('Đã tắt thông báo')).toBeTruthy();
  });

  it('tắt thông báo đã hết hạn thì không còn hiện chuông gạch', () => {
    mockConversations = [conv({ id: 'direct', muted: true, mutedUntil: new Date(Date.now() - 60_000).toISOString() })];
    renderList();
    expect(screen.queryByLabelText('Đã tắt thông báo')).toBeNull();
  });

  it('xoá hội thoại cần xác nhận rồi mới gọi', async () => {
    renderList();
    openMenu('Nhóm Kế toán');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá hội thoại' }));
    expect(mockDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá hội thoại' }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('group'));
  });

  it('thêm vào nhóm: chỉ liệt kê nhóm chưa có người này; chọn nhóm gọi addMembers', async () => {
    (chatApi.addMembers as jest.Mock).mockResolvedValue(conv({ id: 'group', kind: 'group', title: 'Nhóm Kế toán' }));
    renderList();
    openMenu('Nguyễn An');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Thêm vào nhóm' }));
    const dialog = screen.getByRole('dialog', { name: 'Thêm vào nhóm' });
    fireEvent.click(within(dialog).getByText('Nhóm Kế toán'));
    await waitFor(() => expect(chatApi.addMembers).toHaveBeenCalledWith('group', [AN]));
    expect(mockUpsert).toHaveBeenCalled();
  });

  it('thêm vào nhóm: nhóm đã có người này bị loại khỏi danh sách', () => {
    mockConversations = [conv({ id: 'direct' }), conv({ id: 'group', kind: 'group', title: 'Nhóm đủ', peerUserId: null, memberIds: [ME, AN], memberCount: 2 })];
    renderList();
    openMenu('Nguyễn An');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Thêm vào nhóm' }));
    const dialog = screen.getByRole('dialog', { name: 'Thêm vào nhóm' });
    expect(within(dialog).queryByText('Nhóm đủ')).toBeNull();
    expect(within(dialog).getByText(/Không có nhóm nào để thêm/)).toBeTruthy();
  });

  it('tên hội thoại bị cắt có tooltip tên đầy đủ', () => {
    mockConversations = [conv({ id: 'group', kind: 'group', title: 'Nhóm Kế toán tổng hợp và báo cáo thuế quý', peerUserId: null })];
    renderList();
    expect(screen.getByText('Nhóm Kế toán tổng hợp và báo cáo thuế quý').getAttribute('title')).toBe('Nhóm Kế toán tổng hợp và báo cáo thuế quý');
  });
});

describe('ConversationList: Đánh dấu đã đọc tất cả', () => {
  const button = () => screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' });

  it('tắt khi không còn gì chưa đọc', () => {
    renderList();
    expect((button() as HTMLButtonElement).disabled).toBe(true);
  });

  it('một cuộc chưa đọc: bấm là làm luôn, không hỏi lại, rồi báo số cuộc', async () => {
    mockMarkAll.mockResolvedValue(1);
    mockConversations = [conv({ id: 'direct', kind: 'direct', unreadCount: 2 })];
    renderList();
    expect((button() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button());
    await waitFor(() => expect(mockMarkAll).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Đã đánh dấu đã đọc 1 cuộc trò chuyện.'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('nhiều cuộc (kể cả cuộc tắt thông báo và cuộc tự đánh dấu chưa đọc): hỏi xác nhận, đồng ý mới gọi', async () => {
    mockMarkAll.mockResolvedValue(3);
    mockConversations = [
      conv({ id: 'direct', kind: 'direct', unreadCount: 2 }),
      conv({ id: 'group', kind: 'group', title: 'Nhóm Kế toán', peerUserId: null, memberIds: [ME], memberCount: 5, muted: true, unreadCount: 4 }),
      conv({ id: 'g2', kind: 'group', title: 'Nhóm Kho', peerUserId: null, memberIds: [ME], memberCount: 5, markedUnread: true }),
    ];
    renderList();
    fireEvent.click(button());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('3 cuộc trò chuyện')).toBeTruthy();
    expect(mockMarkAll).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đánh dấu đã đọc' }));
    await waitFor(() => expect(mockMarkAll).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Đã đánh dấu đã đọc 3 cuộc trò chuyện.'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('huỷ ở hộp xác nhận thì không đánh dấu gì', async () => {
    mockConversations = [conv({ id: 'direct', kind: 'direct', unreadCount: 1 }), conv({ id: 'g2', kind: 'group', title: 'Nhóm Kho', peerUserId: null, memberIds: [ME], memberCount: 5, unreadCount: 1 })];
    renderList();
    fireEvent.click(button());
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Huỷ' }));
    expect(mockMarkAll).not.toHaveBeenCalled();
  });

  it('bấm lặp (máy chủ trả 0) không hiện thông báo "Đã đánh dấu 0 cuộc"', async () => {
    mockMarkAll.mockResolvedValue(0);
    mockConversations = [conv({ id: 'direct', kind: 'direct', unreadCount: 1 })];
    renderList();
    fireEvent.click(button());
    await waitFor(() => expect(mockMarkAll).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('ConversationList: nháp chưa gửi', () => {
  it('hội thoại có nháp hiện nhãn đỏ "Chưa gửi" thay giờ và nội dung nháp ở dòng xem trước (không có tiền tố); mất khi xoá nháp', async () => {
    mockConversations = [
      conv({ id: 'direct', kind: 'direct', lastMessage: { id: 'm', senderId: AN, kind: 'text', excerpt: 'Tin cuối', attachmentCount: 0, hasImage: false, isDeleted: false, createdAt: '2026-12-02T01:00:00Z' } as ChatConversationView['lastMessage'] }),
    ];
    const store = chatDraftStoreFor(ME);
    store.write('chat', 'direct', { text: 'áđá\ndòng hai', mentions: [], message: null });
    renderList();
    const row = screen.getByText('Nguyễn An').closest('button') as HTMLElement;
    expect(within(row).getByText('Chưa gửi')).toBeTruthy();
    expect(within(row).getByText('áđá dòng hai')).toBeTruthy();
    expect(within(row).queryByText(/Tin cuối/)).toBeNull();
    expect(within(row).queryByText(/Nháp/)).toBeNull();
    act(() => store.remove('chat', 'direct'));
    await waitFor(() => expect(within(row).queryByText('Chưa gửi')).toBeNull());
    expect(within(row).getByText(/Tin cuối/)).toBeTruthy();
  });

  it('nháp của người dùng khác trên cùng trình duyệt không hiện', () => {
    chatDraftStoreFor(AN).write('chat', 'direct', { text: 'của người khác', mentions: [], message: null });
    renderList();
    expect(screen.queryByText('Chưa gửi')).toBeNull();
  });
});

describe('ConversationList: hội thoại khách (nguồn ngoài) chen vào danh sách', () => {
  const external = (onOpen: (id: string) => void = jest.fn()) => ({
    items: [
      { id: 'k1', title: 'Chị Mai', preview: 'Chào em', lastMessageAt: '2026-12-05T01:00:00Z', createdAt: '2026-12-01T01:00:00Z', unreadCount: 2, tag: 'Khách', tagTitle: 'Khách hàng ngoài công ty' },
      { id: 'k2', title: 'Anh Tuấn', preview: 'Chưa mở link', lastMessageAt: null, createdAt: '2026-12-01T01:00:00Z', unreadCount: 0, tag: 'Khách' },
    ],
    activeId: null,
    onOpen,
    toolbar: <button type="button" aria-label="Mời khách" />,
  });

  it('xếp theo thời gian cùng hội thoại nội bộ, có nhãn "Khách" và số chưa đọc; bấm thì mở qua nguồn; nút của nguồn nằm trên thanh công cụ', () => {
    const onOpen = jest.fn();
    render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} external={external(onOpen)} />);
    const names = screen.getAllByRole('listitem').map((row) => row.querySelector('button')?.textContent ?? '');
    expect(names.slice(0, 4).map((text) => text.replace(/\d{2}\/\d{2}|\d{2}:\d{2}|T\d|Hôm qua/g, ''))).toEqual([
      expect.stringContaining('Toàn công ty'),
      expect.stringContaining('Chị MaiKhách'),
      expect.stringContaining('Nguyễn An'),
      expect.stringContaining('Nhóm Kế toán'),
    ]);
    expect(screen.getByLabelText('2 tin chưa đọc')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mời khách' })).toBeTruthy();
    fireEvent.click(screen.getByText('Chị Mai'));
    expect(onOpen).toHaveBeenCalledWith('k1');
  });

  it('ô tìm lọc cả hội thoại khách theo tên (không dấu)', () => {
    render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} external={external()} />);
    fireEvent.change(screen.getByLabelText('Tìm người hoặc nhóm'), { target: { value: 'tuan' } });
    expect(screen.getByText('Anh Tuấn')).toBeTruthy();
    expect(screen.queryByText('Chị Mai')).toBeNull();
  });

  it('NHÓM khách (nguồn ngoài): dòng có dấu "Nhóm" + biểu tượng nhóm, số chưa đọc, bấm mở qua nguồn (như nhóm từ màn Khách hàng)', () => {
    const onOpen = jest.fn();
    const withGroup = {
      items: [
        { id: 'g1', title: 'Nhóm dự án POSO', preview: 'Hồ Thọ đã vào nhóm', lastMessageAt: '2026-12-06T01:00:00Z', createdAt: '2026-12-01T01:00:00Z', unreadCount: 5, tag: 'Khách', tagTitle: 'Khách hàng ngoài công ty', kind: 'group' as const },
      ],
      activeId: null,
      onOpen,
      toolbar: <button type="button" aria-label="Mời khách" />,
    };
    render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} external={withGroup} />);
    const row = screen.getByText('Nhóm dự án POSO').closest('[role="listitem"]') as HTMLElement;
    // Dấu "Nhóm" (phân biệt với 1-1) và nhãn "Khách" cùng xuất hiện.
    expect(within(row).getByText('Nhóm')).toBeTruthy();
    expect(within(row).getByText('Khách')).toBeTruthy();
    // Dùng ảnh hội thoại NHÓM (biểu tượng nhóm) chứ không phải ảnh người.
    expect(within(row).getByTestId('conv-avatar').getAttribute('data-kind')).toBe('group');
    expect(within(row).getByLabelText('5 tin chưa đọc')).toBeTruthy();
    fireEvent.click(screen.getByText('Nhóm dự án POSO'));
    expect(onOpen).toHaveBeenCalledWith('g1');
  });
});

describe('ConversationList: tab con "Nội bộ | Khách hàng" (có nguồn khách)', () => {
  const external = (onOpen: (id: string) => void = jest.fn()) => ({
    items: [
      { id: 'k1', title: 'Chị Mai', preview: 'Chào em', lastMessageAt: '2026-12-05T01:00:00Z', createdAt: '2026-12-01T01:00:00Z', unreadCount: 2, tag: 'Khách' },
      { id: 'k2', title: 'Anh Tuấn', preview: 'Chưa mở link', lastMessageAt: null, createdAt: '2026-12-01T01:00:00Z', unreadCount: 0, tag: 'Khách' },
    ],
    activeId: null,
    onOpen,
    toolbar: <button type="button" aria-label="Mời khách" />,
  });

  function Harness({ initial = 'internal', onOpen = jest.fn() }: { initial?: 'internal' | 'customers'; onOpen?: (id: string) => void }) {
    const [active, setActive] = useState<'internal' | 'customers'>(initial);
    return (
      <ConversationList
        people={people}
        nameOf={nameOf}
        onCreateGroup={jest.fn()}
        external={external(onOpen)}
        segments={{ active, onChange: setActive, unread: { internal: 3, customers: 2 } }}
      />
    );
  }

  it('tab Khách hàng: ô tìm y như tab Nội bộ (Tất cả · Liên hệ · Tin nhắn · File); tin/tệp từ nguồn khách, tên theo dòng; bấm thì xin cuộn tới tin rồi mở cuộc', async () => {
    const search = {
      messages: jest.fn().mockResolvedValue({
        rows: [{ key: 'm1', conversationId: 'k1', messageId: 'm1', title: 'Mai (tên máy chủ)', senderId: 'cus-1', senderName: 'Chị Mai', body: 'Gửi em THÔNG BÁO giá', createdAt: '2026-12-05T01:00:00Z' }],
        hasMore: false,
        next: null,
      }),
      files: jest.fn().mockResolvedValue({
        rows: [{ key: 'f1', conversationId: 'k2', messageId: 'm2', title: 'Tuấn', senderId: ME, fileName: 'Thong_Bao_Gia.pdf', sizeBytes: 2048, createdAt: '2026-12-05T01:00:00Z' }],
        hasMore: false,
      }),
      focus: jest.fn(),
    };
    const onOpen = jest.fn();
    render(
      <ConversationList
        people={people}
        nameOf={nameOf}
        onCreateGroup={jest.fn()}
        external={{ ...external(onOpen), search }}
        segments={{ active: 'customers', onChange: jest.fn(), unread: { internal: 0, customers: 0 } }}
      />,
    );
    fireEvent.change(screen.getByLabelText('Tìm khách hàng'), { target: { value: 'thong bao' } });
    const tabs = within(screen.getByRole('tablist', { name: 'Kết quả tìm kiếm' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Tất cả', 'Liên hệ', 'Tin nhắn', 'File']);
    await waitFor(() => expect(search.messages).toHaveBeenCalledWith('thong bao', null));
    expect(chatApi.searchAllMessages).not.toHaveBeenCalled();
    const mark = await screen.findByText('THÔNG BÁO');
    expect(mark.closest('button')?.textContent).toContain('Chị Mai: Gửi em');
    // Tên hội thoại theo dòng của danh sách (tên gợi nhớ), không theo tên máy chủ trả.
    expect(mark.closest('button')?.textContent).not.toContain('tên máy chủ');
    await waitFor(() => expect(screen.getByText(/2 KB · Bạn · Anh Tuấn/)).toBeTruthy());
    fireEvent.click(mark.closest('button') as HTMLElement);
    expect(search.focus).toHaveBeenCalledWith('k1', 'm1');
    expect(onOpen).toHaveBeenCalledWith('k1');
  });

  it('tab Khách hàng không có nguồn tìm: chỉ lọc theo tên như cũ', () => {
    render(<Harness initial="customers" />);
    fireEvent.change(screen.getByLabelText('Tìm khách hàng'), { target: { value: 'mai' } });
    expect(screen.queryByRole('tablist', { name: 'Kết quả tìm kiếm' })).toBeNull();
    expect(screen.getByText('Chị Mai')).toBeTruthy();
  });

  it('không có nguồn khách thì không có thanh tab con', () => {
    renderList();
    expect(screen.queryByRole('tablist', { name: 'Nhóm hội thoại' })).toBeNull();
  });

  it('tab Nội bộ: chỉ hội thoại nội bộ + Mọi người, không trộn khách, không nút Mời khách; huy hiệu số chưa đọc riêng từng tab', () => {
    render(<Harness />);
    const tabs = within(screen.getByRole('tablist', { name: 'Nhóm hội thoại' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Nội bộ3', 'Khách hàng2']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Toàn công ty')).toBeTruthy();
    expect(screen.queryByText('Chị Mai')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mời khách' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Tạo nhóm chat' })).toBeTruthy();
    expect(screen.getByPlaceholderText('Tìm người hoặc nhóm...')).toBeTruthy();
  });

  it('tab Khách hàng: chỉ khách (không nhãn "Khách", không Mọi người), nút Mời khách, ô tìm "Tìm khách hàng..."; bấm khách thì mở qua nguồn', () => {
    const onOpen = jest.fn();
    render(<Harness initial="customers" onOpen={onOpen} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Chị Mai')).toBeTruthy();
    expect(screen.getByText('Anh Tuấn')).toBeTruthy();
    expect(screen.queryByText('Toàn công ty')).toBeNull();
    expect(screen.queryByText('Mọi người')).toBeNull();
    expect(screen.queryByText('Khách')).toBeNull();
    expect(screen.getByRole('button', { name: 'Mời khách' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tạo nhóm chat' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đánh dấu đã đọc tất cả' })).toBeNull();
    expect(screen.getByPlaceholderText('Tìm khách hàng...')).toBeTruthy();
    fireEvent.click(screen.getByText('Chị Mai'));
    expect(onOpen).toHaveBeenCalledWith('k1');
  });

  it('ô tìm DÙNG CHUNG: đổi tab giữ nguyên chữ đang gõ và chỉ lọc tab đang chọn', () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Tìm người hoặc nhóm'), { target: { value: 'an' } });
    // Nội bộ: "Nguyễn An" khớp, khách "Anh Tuấn" không được trộn vào.
    expect(screen.getByText('Nguyễn An')).toBeTruthy();
    expect(screen.queryByText('Anh Tuấn')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Khách hàng/ }));
    const box = screen.getByLabelText('Tìm khách hàng') as HTMLInputElement;
    expect(box.value).toBe('an');
    expect(screen.getByText('Anh Tuấn')).toBeTruthy();
    expect(screen.queryByText('Chị Mai')).toBeNull();
    expect(screen.queryByText('Nguyễn An')).toBeNull();
    fireEvent.change(box, { target: { value: 'không ai' } });
    expect(screen.getByText('Không tìm thấy')).toBeTruthy();
  });

  it('mũi tên trái/phải đổi tab con', () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole('tab', { name: /Nội bộ/ }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /Khách hàng/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Chị Mai')).toBeTruthy();
  });
});

describe('ConversationList: hội thoại khách có thao tác của nguồn (menu như hội thoại nội bộ)', () => {
  const customer = (over: Partial<ChatListItem> = {}): ChatListItem => ({
    id: 'k1',
    title: 'Chị Mai',
    preview: 'Chào em',
    lastMessageAt: '2026-12-05T01:00:00Z',
    createdAt: '2026-12-01T01:00:00Z',
    unreadCount: 0,
    tag: 'Khách',
    kind: 'direct',
    ...over,
  });
  const groupItem = (over: Partial<ChatListItem> = {}): ChatListItem =>
    customer({ id: 'g1', title: 'Nhóm Solar', kind: 'group', myRole: 'owner', lastMessageAt: '2026-12-04T01:00:00Z', ...over });
  const makeActions = (): jest.Mocked<Required<Omit<ChatListActions, 'AddToGroup' | 'menuExtras'>>> & Pick<ChatListActions, 'AddToGroup' | 'menuExtras'> => ({
    setPrefs: jest.fn().mockResolvedValue(undefined),
    markRead: jest.fn().mockResolvedValue(undefined),
    readAll: jest.fn().mockResolvedValue(2),
    clearHistory: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
    renameGroup: jest.fn().mockResolvedValue(undefined),
    leave: jest.fn().mockResolvedValue(undefined),
    dissolve: jest.fn().mockResolvedValue(undefined),
    AddToGroup: ({ item, onClose }) => (
      <div role="dialog" aria-label="Thêm vào nhóm (nguồn)">
        {item.title}
        <button type="button" onClick={onClose}>Đóng hộp</button>
      </div>
    ),
  });

  function Harness({ items, actions, update = jest.fn(), onChanged = jest.fn() }: { items: ChatListItem[]; actions?: ChatListActions; update?: jest.Mock; onChanged?: jest.Mock }) {
    const [active, setActive] = useState<'internal' | 'customers'>('customers');
    return (
      <ConversationList
        people={people}
        nameOf={nameOf}
        onCreateGroup={jest.fn()}
        external={{ items, activeId: null, onOpen: jest.fn(), actions, update, onChanged, viewer: { userId: ME, name: 'Tôi' } }}
        segments={{ active, onChange: setActive, unread: { internal: 0, customers: 0 } }}
      />
    );
  }

  it('không có thao tác: menu chỉ "Mở trò chuyện" như cũ', () => {
    render(<Harness items={[customer()]} />);
    openMenu('Chị Mai');
    expect(labels()).toEqual(['Mở trò chuyện']);
  });

  it('khách 1-1: đủ mục như chat 1-1 nội bộ, cùng thứ tự, thêm "Xoá lịch sử trò chuyện"; nhóm (trưởng nhóm): Đổi tên nhóm, Rời nhóm, Giải tán nhóm', () => {
    render(<Harness items={[customer({ canAddToGroup: true }), groupItem()]} actions={makeActions()} />);
    openMenu('Chị Mai');
    expect(labels()).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Đổi tên gợi nhớ', 'Thêm vào nhóm', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá lịch sử trò chuyện', 'Xoá hội thoại']);
    fireEvent.mouseDown(document.body);
    openMenu('Nhóm Solar');
    expect(labels()).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Đổi tên nhóm', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá lịch sử trò chuyện', 'Rời nhóm', 'Giải tán nhóm', 'Xoá hội thoại']);
  });

  it('mục riêng của nguồn (nhân viên với khách: chuyển phụ trách…) đứng sau "Ẩn trò chuyện", trước nhóm mục đỏ', () => {
    const actions = { ...makeActions(), menuExtras: () => [{ id: 'assign', label: 'Chuyển phụ trách' }] };
    render(<Harness items={[customer()]} actions={actions} />);
    openMenu('Chị Mai');
    expect(labels()).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Đổi tên gợi nhớ', 'Tắt thông báo', 'Ẩn trò chuyện', 'Chuyển phụ trách', 'Xoá lịch sử trò chuyện', 'Xoá hội thoại']);
  });

  it('nhóm: thành viên thường không có Giải tán; nhóm đã giải tán không đổi tên/rời/giải tán', () => {
    render(<Harness items={[groupItem({ myRole: 'member' }), groupItem({ id: 'g2', title: 'Nhóm cũ', dissolved: true })]} actions={makeActions()} />);
    openMenu('Nhóm Solar');
    expect(labels()).toContain('Rời nhóm');
    expect(labels()).not.toContain('Giải tán nhóm');
    fireEvent.mouseDown(document.body);
    openMenu('Nhóm cũ');
    expect(labels()).not.toContain('Đổi tên nhóm');
    expect(labels()).not.toContain('Rời nhóm');
    expect(labels()).not.toContain('Giải tán nhóm');
  });

  it('ghim, tắt thông báo có hạn, bật lại, đánh dấu chưa đọc/đã đọc, ẩn: đổi tại chỗ ngay rồi gọi nguồn và xin tải lại', async () => {
    const actions = makeActions();
    const update = jest.fn();
    const onChanged = jest.fn();
    const { rerender } = render(<Harness items={[customer()]} actions={actions} update={update} onChanged={onChanged} />);
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    expect(update).toHaveBeenCalledWith('k1', { pinnedAt: expect.any(String) });
    expect(actions.setPrefs).toHaveBeenCalledWith('k1', { pinned: true });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '1 giờ' }));
    expect(actions.setPrefs).toHaveBeenCalledWith('k1', { muted: true, mutedUntil: expect.any(String) });
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu chưa đọc' }));
    expect(actions.setPrefs).toHaveBeenCalledWith('k1', { markedUnread: true });
    rerender(<Harness items={[customer({ unreadCount: 3, muted: true, mutedUntil: null })]} actions={actions} update={update} onChanged={onChanged} />);
    openMenu('Chị Mai');
    expect(screen.getByRole('menuitem', { name: /Bật thông báo/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu đã đọc' }));
    expect(actions.markRead).toHaveBeenCalledWith('k1');
    expect(update).toHaveBeenCalledWith('k1', { markedUnread: false, unreadCount: 0, mentionCount: 0 });
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: /Bật thông báo/ }));
    expect(actions.setPrefs).toHaveBeenCalledWith('k1', { muted: false });
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn trò chuyện' }));
    expect(update).toHaveBeenCalledWith('k1', null);
    expect(actions.setPrefs).toHaveBeenCalledWith('k1', { hidden: true });
  });

  it('lỗi của nguồn: báo lỗi tiếng Việt và vẫn tải lại', async () => {
    const actions = makeActions();
    actions.setPrefs.mockRejectedValueOnce(new Error('Không có quyền'));
    const onChanged = jest.fn();
    render(<Harness items={[customer()]} actions={actions} onChanged={onChanged} />);
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Không có quyền'));
    expect(onChanged).toHaveBeenCalled();
  });

  it('Đổi tên gợi nhớ (≤ 60 ký tự): lưu qua nguồn, tên hiện đổi ngay, tên thật vẫn còn để tìm', async () => {
    const actions = makeActions();
    const update = jest.fn();
    render(<Harness items={[customer()]} actions={actions} update={update} />);
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên gợi nhớ' }));
    const input = screen.getByLabelText('Tên gợi nhớ') as HTMLInputElement;
    expect(input.maxLength).toBe(60);
    fireEvent.change(input, { target: { value: 'Mai kế toán' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    });
    expect(actions.setPrefs).toHaveBeenCalledWith('k1', { alias: 'Mai kế toán' });
    expect(update).toHaveBeenCalledWith('k1', { title: 'Mai kế toán', alias: 'Mai kế toán', realTitle: 'Chị Mai' });
  });

  it('tên gợi nhớ: dòng hiện tên gợi nhớ, tooltip kèm tên thật; ô tìm khớp cả tên thật', () => {
    render(<Harness items={[customer({ title: 'Mai kế toán', alias: 'Mai kế toán', realTitle: 'Chị Mai' }), customer({ id: 'k2', title: 'Anh Tuấn' })]} actions={makeActions()} />);
    expect(screen.getByText('Mai kế toán').getAttribute('title')).toBe('Mai kế toán (Chị Mai)');
    fireEvent.change(screen.getByLabelText('Tìm khách hàng'), { target: { value: 'chi mai' } });
    expect(screen.getByText('Mai kế toán')).toBeTruthy();
    expect(screen.queryByText('Anh Tuấn')).toBeNull();
  });

  it('Rời nhóm và Xoá hội thoại cần xác nhận; xong thì bỏ khỏi danh sách', async () => {
    const actions = makeActions();
    const update = jest.fn();
    render(<Harness items={[customer(), groupItem({ myRole: 'member' })]} actions={actions} update={update} />);
    openMenu('Nhóm Solar');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rời nhóm' }));
    expect(actions.leave).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rời nhóm' }));
    });
    expect(actions.leave).toHaveBeenCalledWith('g1');
    expect(update).toHaveBeenCalledWith('g1', null);
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá hội thoại' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xoá hội thoại' }));
    });
    expect(actions.remove).toHaveBeenCalledWith('k1');
    expect(update).toHaveBeenCalledWith('k1', null);
  });

  it('Rời nhóm bị máy chủ từ chối (trưởng nhóm chưa nhường quyền): lỗi hiện trong hộp, hộp không đóng', async () => {
    const actions = makeActions();
    actions.leave.mockRejectedValueOnce(new Error('Trưởng nhóm cần nhường quyền trưởng nhóm trước khi rời.'));
    render(<Harness items={[groupItem()]} actions={actions} />);
    openMenu('Nhóm Solar');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rời nhóm' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/nhường quyền trưởng nhóm/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Rời nhóm' }));
    });
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toMatch(/nhường quyền/);
  });

  it('Xoá lịch sử và Giải tán nhóm qua hộp xác nhận', async () => {
    const actions = makeActions();
    const update = jest.fn();
    render(<Harness items={[groupItem()]} actions={actions} update={update} />);
    openMenu('Nhóm Solar');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá lịch sử trò chuyện' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xoá lịch sử' }));
    });
    expect(actions.clearHistory).toHaveBeenCalledWith('g1');
    openMenu('Nhóm Solar');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Giải tán nhóm' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Giải tán nhóm' }));
    });
    expect(actions.dissolve).toHaveBeenCalledWith('g1');
    expect(update).toHaveBeenCalledWith('g1', { dissolved: true });
  });

  it('Thêm vào nhóm mở hộp của nguồn', () => {
    render(<Harness items={[customer({ canAddToGroup: true })]} actions={makeActions()} />);
    openMenu('Chị Mai');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Thêm vào nhóm' }));
    expect(screen.getByRole('dialog', { name: 'Thêm vào nhóm (nguồn)' })).toBeTruthy();
    fireEvent.click(screen.getByText('Đóng hộp'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('dấu trên dòng như nội bộ: chấm "đánh dấu chưa đọc", @ nhắc tên, chuông gạch chỉ khi còn hạn tắt', () => {
    render(
      <Harness
        items={[
          customer({ markedUnread: true, muted: true, mutedUntil: '2000-01-01T00:00:00Z' }),
          customer({ id: 'k2', title: 'Anh Tuấn', unreadCount: 1, mentionCount: 1, muted: true, mutedUntil: '2999-01-01T00:00:00Z' }),
        ]}
        actions={makeActions()}
      />,
    );
    const mai = screen.getByText('Chị Mai').closest('button') as HTMLElement;
    expect(within(mai).getByLabelText('Đã đánh dấu chưa đọc')).toBeTruthy();
    expect(within(mai).queryByLabelText('Đã tắt thông báo')).toBeNull();
    const tuan = screen.getByText('Anh Tuấn').closest('button') as HTMLElement;
    expect(within(tuan).getByLabelText('Có người nhắc đến bạn')).toBeTruthy();
    expect(within(tuan).getByLabelText('Đã tắt thông báo')).toBeTruthy();
  });

  it('nháp chưa gửi của hội thoại khách (loại "connect") hiện "Chưa gửi" như nội bộ', () => {
    chatDraftStoreFor(ME).write('connect', 'k1', { text: 'Dạ em gửi', mentions: [], message: null });
    render(<Harness items={[customer()]} actions={makeActions()} />);
    const row = screen.getByText('Chị Mai').closest('button') as HTMLElement;
    expect(within(row).getByText('Chưa gửi')).toBeTruthy();
    expect(within(row).getByText('Dạ em gửi')).toBeTruthy();
  });

  it('tab Khách hàng có "Đánh dấu đã đọc tất cả": một cuộc thì làm luôn, nhiều cuộc thì hỏi lại', async () => {
    const actions = makeActions();
    actions.readAll.mockResolvedValue(1);
    const { unmount } = render(<Harness items={[customer({ unreadCount: 2 }), customer({ id: 'k2', title: 'Anh Tuấn' })]} actions={actions} />);
    const button = screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(actions.readAll).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Đã đánh dấu đã đọc 1 cuộc trò chuyện.');
    unmount();
    actions.readAll.mockResolvedValue(2);
    render(<Harness items={[customer({ unreadCount: 2 }), customer({ id: 'k2', title: 'Anh Tuấn', markedUnread: true })]} actions={actions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' }));
    expect(actions.readAll).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Đánh dấu đã đọc' }));
    });
    expect(actions.readAll).toHaveBeenCalledTimes(2);
  });

  it('không còn gì chưa đọc thì nút tắt', () => {
    render(<Harness items={[customer()]} actions={makeActions()} />);
    expect((screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ConversationList: hàng công cụ co giãn theo bề rộng CỘT', () => {
  const segments = (active: 'internal' | 'customers') => ({ active, onChange: jest.fn(), unread: { internal: 0, customers: 0 } });
  const item = { id: 'k1', title: 'Chị Mai', preview: 'Chào em', lastMessageAt: '2026-12-05T01:00:00Z', createdAt: '2026-12-01T01:00:00Z', unreadCount: 2, tag: 'Khách' };
  let width = 400;
  let observed: (() => void) | undefined;
  beforeEach(() => {
    width = 400;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      constructor(private readonly cb: (entries: { contentRect: { width: number } }[]) => void) {}
      observe() {
        observed = () => this.cb([{ contentRect: { width } }]);
        observed();
      }
      disconnect() {
        observed = undefined;
      }
    };
  });
  afterEach(() => {
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  });

  it('trang chat: "Cài đặt chat" vào menu ⋯ (không còn nút bánh răng riêng); cột rộng thì "Đánh dấu đã đọc tất cả" là nút riêng', () => {
    const onOpenSettings = jest.fn();
    render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} onOpenSettings={onOpenSettings} />);
    expect(screen.queryByRole('button', { name: 'Cài đặt chat' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác' }));
    expect(labels()).toEqual(['Tin nhắn đã lưu', 'Nhóm của tôi', 'Cài đặt chat']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cài đặt chat' }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  it('cột hẹp (mở hội thoại): "Đánh dấu đã đọc tất cả" vào menu ⋯, ô tìm còn chỗ; rộng lại thì nút hiện lại', () => {
    width = 280;
    const view = render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Đánh dấu đã đọc tất cả' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác' }));
    expect(labels()).toEqual(['Tin nhắn đã lưu', 'Nhóm của tôi', 'Đánh dấu đã đọc tất cả']);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    width = 420;
    act(() => observed?.());
    view.rerender(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' })).toBeTruthy();
    // Menu ⋯ chỉ còn "Tin nhắn đã lưu" và "Nhóm của tôi".
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác' }));
    expect(labels()).toEqual(['Tin nhắn đã lưu', 'Nhóm của tôi']);
  });

  it('nguồn ngoài tự vẽ ảnh dòng (ảnh nhóm khách thật); trả null thì dùng ảnh mặc định', () => {
    const renderAvatar = jest.fn((row: { id: string }) => (row.id === item.id ? <span data-testid="source-avatar" /> : null));
    render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} external={{ items: [item], activeId: null, onOpen: jest.fn(), renderAvatar }} segments={segments('customers')} />);
    expect(screen.getByTestId('source-avatar')).toBeTruthy();
    expect(renderAvatar).toHaveBeenCalledWith(expect.objectContaining({ id: item.id }), 38);
  });

  it('tab Khách hàng: mục chung (đã đọc tất cả khi hẹp, Cài đặt chat) gộp vào ⋯ của NGUỒN, không có nút ⋯ thứ hai', () => {
    width = 280;
    const renderToolbar = jest.fn((items: readonly { label: string }[]) => <span data-testid="source-tools">{items.map((i) => i.label).join('|')}</span>);
    const actions = { setPrefs: jest.fn(), markRead: jest.fn(), readAll: jest.fn(async () => 1) };
    render(
      <ConversationList
        people={people}
        nameOf={nameOf}
        onCreateGroup={jest.fn()}
        onOpenSettings={jest.fn()}
        external={{ items: [item], activeId: null, onOpen: jest.fn(), renderToolbar, actions }}
        segments={segments('customers')}
      />,
    );
    expect(screen.getByTestId('source-tools').textContent).toBe('Đánh dấu đã đọc tất cả|Cài đặt chat');
    expect(screen.queryByRole('button', { name: 'Thêm thao tác' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tạo nhóm chat' })).toBeNull();
  });
});

describe('ConversationList: ô tìm như Zalo (Tất cả · Liên hệ · Tin nhắn · File) và "Nhóm của tôi"', () => {
  const api = chatApi as jest.Mocked<typeof chatApi>;
  beforeEach(() => jest.clearAllMocks());

  it('gõ từ 2 ký tự: hiện 4 tab; tab Tin nhắn ẩn phần Liên hệ và gọi tìm tin trên máy chủ (không dấu); xoá chữ thì về như cũ', async () => {
    api.searchAllMessages.mockResolvedValue({ hits: [], hasMore: false, nextBefore: null });
    api.searchAllFiles.mockResolvedValue({ hits: [], hasMore: false });
    render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} />);
    const box = screen.getByLabelText('Tìm người hoặc nhóm');
    fireEvent.change(box, { target: { value: 'a' } });
    expect(screen.queryByRole('tablist', { name: 'Kết quả tìm kiếm' })).toBeNull();
    fireEvent.change(box, { target: { value: 'thong bao' } });
    expect(within(screen.getByRole('tablist', { name: 'Kết quả tìm kiếm' })).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Tất cả', 'Liên hệ', 'Tin nhắn', 'File']);
    await waitFor(() => expect(api.searchAllMessages).toHaveBeenCalledWith('thong bao', { before: null, limit: 20 }));
    await waitFor(() => expect(api.searchAllFiles).toHaveBeenCalledWith('thong bao', { limit: 30 }));
    fireEvent.click(screen.getByRole('tab', { name: 'Tin nhắn' }));
    await waitFor(() => expect(screen.getByText('Không tìm thấy tin nhắn phù hợp.')).toBeTruthy());
    expect(screen.queryByText('Không tìm thấy người hoặc nhóm phù hợp.')).toBeNull();
    fireEvent.change(box, { target: { value: '' } });
    expect(screen.queryByRole('tablist', { name: 'Kết quả tìm kiếm' })).toBeNull();
  });

  it('menu ⋯ "Nhóm của tôi (N)": số nhóm tải khi mở menu; bấm mở hộp danh sách nhóm', async () => {
    api.myGroups.mockResolvedValue({ groups: [{ ...mockConversations.find((c) => c.kind === 'group'), title: 'Phòng Kỹ thuật' } as ChatConversationView], hiddenIds: [] });
    render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác' }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: /Nhóm của tôi \(1\)/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('menuitem', { name: /Nhóm của tôi/ }));
    await waitFor(() => expect(screen.getByText('Nhóm của tôi (1)')).toBeTruthy());
    expect(screen.getByText('Phòng Kỹ thuật')).toBeTruthy();
  });
});
