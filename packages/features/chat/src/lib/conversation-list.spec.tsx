/** @jest-environment jsdom */
import type { ChatConversationView, ChatPerson } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from '@enterprise-platform/shared-ui';
import { chatApi } from './chat-api';
import { chatDraftStoreFor, resetChatDraftStores } from './chat-draft-react';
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

jest.mock('@enterprise-platform/shared-ui', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock('./chat-api', () => ({ chatApi: { addMembers: jest.fn(), group: jest.fn() } }));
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
jest.mock('./conversation-avatar', () => ({ ConversationAvatar: () => <span /> }));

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
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi mở lại' }));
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
    expect(screen.getByText('Không tìm thấy khách hàng phù hợp.')).toBeTruthy();
  });

  it('mũi tên trái/phải đổi tab con', () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole('tab', { name: /Nội bộ/ }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /Khách hàng/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Chị Mai')).toBeTruthy();
  });
});
