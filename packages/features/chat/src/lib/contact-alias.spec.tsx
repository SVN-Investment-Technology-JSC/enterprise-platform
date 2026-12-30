/** @jest-environment jsdom */
import type { ChatConversationView, ChatPerson } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { chatAliasApi } from './chat-alias-api';
import { resetAliasesForTest, saveAlias } from './contact-aliases';
import { ConversationList } from './conversation-list';
import { DirectAliasControls } from './direct-alias-controls';
import { buildGroup as mockBuildGroup } from './work-inbox-groups';
import { WorkInboxList } from './work-inbox-list';
import type { WorkInboxItem } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const BINH = 'aaaaaaaa-0000-4000-8000-000000000003';
const mockSetAlias = jest.fn();
let mockConversations: ChatConversationView[] = [];
let mockWorkItems: WorkInboxItem[] = [];

jest.mock('@enterprise-platform/shared-ui', () => ({ AppIcon: () => null, toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock('./chat-api', () => ({
  chatApi: {
    addMembers: jest.fn(),
    group: jest.fn(),
    searchAllMessages: jest.fn(() => new Promise(() => undefined)),
    searchAllFiles: jest.fn(() => new Promise(() => undefined)),
    myGroups: jest.fn(() => new Promise(() => undefined)),
  },
}));
// Tab "Dự án & Công việc" lấy dòng qua hộp thư phân trang của máy chủ: giả máy chủ có tìm không dấu theo tên gợi nhớ.
jest.mock('./work-chat-api', () => ({
  workChatApi: {
    inboxPage: async (query: { q?: string; limit: number }) => {
      const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
      const needle = fold((query.q ?? '').trim());
      const items = mockWorkItems.filter(
        (item) => !needle || fold(`${item.alias ?? ''} ${item.workItemCode} ${item.workItemTitle} ${item.projectCode} ${item.projectName}`).includes(needle),
      );
      return { items, hasMore: false, nextBefore: null, total: items.length, page: 1, pageCount: 1, pageSize: query.limit };
    },
    inboxGroups: async (query: { q?: string; limit: number }) => {
      const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
      const needle = fold((query.q ?? '').trim());
      const items = mockWorkItems.filter((item) => !needle || fold(`${item.workItemCode} ${item.workItemTitle} ${item.projectCode} ${item.projectName}`).includes(needle));
      const groups = items.map((item) => mockBuildGroup({ projectId: item.projectId, projectCode: item.projectCode, projectName: item.projectName }, [item])).filter((group) => group !== null);
      return { groups, hasMore: false, total: groups.length, channelTotal: items.length, page: 1, pageCount: 1, pageSize: query.limit };
    },
    inboxProjects: async () => [],
  },
}));
jest.mock('./chat-alias-api', () => ({ chatAliasApi: { list: jest.fn(), set: jest.fn() } }));
jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001' },
    conversations: mockConversations,
    activeId: null,
    setActiveId: jest.fn(),
    openDirect: jest.fn(),
    loaded: true,
    error: null,
    upsert: jest.fn(),
    setConversationPrefs: jest.fn(),
    markConversationRead: jest.fn(),
    deleteConversation: jest.fn(),
    work: {
      items: mockWorkItems,
      find: (id: string) => (mockWorkItems as readonly { workItemId: string }[]).find((item) => item.workItemId === id),
      remember: jest.fn(),
      loaded: true,
      refreshTick: 0,
      hasMore: false,
      loadMore: jest.fn(),
      unread: { total: 0, mentions: 0, channels: 0 },
      setPrefs: jest.fn(),
      setAlias: mockSetAlias,
      markAsRead: jest.fn(),
      deleteConversation: jest.fn(),
    },
    activeWorkId: null,
    setActiveWorkId: jest.fn(),
  }),
}));
jest.mock('./people-directory', () => ({
  usePeople: () => ({ people: [], byId: new Map([['aaaaaaaa-0000-4000-8000-000000000002', { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An' }]]) }),
}));
jest.mock('./presence', () => ({
  usePresence: () => ({ online: new Set<string>(), lastSeen: new Map() }),
  lastSeenLabel: () => 'Vừa truy cập',
}));
jest.mock('./user-avatar', () => ({ UserAvatar: () => <span /> }));
jest.mock('./conversation-avatar', () => ({ ConversationAvatar: () => <span /> }));

const person = (id: string, fullName: string): ChatPerson => ({ id, fullName, email: `${fullName}@x.vn`, avatarVersion: null }) as ChatPerson;
const people = [person(ME, 'Tôi'), person(AN, 'Nguyễn An'), person(BINH, 'Trần Bình')];
const nameOf = (id: string) => (id === AN ? 'Nguyễn An' : id === BINH ? 'Trần Bình' : 'Người dùng');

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

const work = (over: Partial<WorkInboxItem>): WorkInboxItem => ({
  channelId: 'c',
  workItemId: 'w1',
  workItemCode: 'CV045',
  workItemTitle: 'Thanh toán vé máy bay',
  projectId: 'p',
  projectCode: 'DA-1',
  projectName: 'Tư vấn PPA',
  lastMessage: null,
  lastMessageAt: new Date().toISOString(),
  unread: 0,
  unreadMentions: 0,
  muted: false,
  mutedUntil: null,
  pinnedAt: null,
  markedUnread: false,
  ...over,
});

const renderList = () => render(<ConversationList people={people} nameOf={nameOf} onCreateGroup={jest.fn()} />);

beforeEach(() => {
  jest.clearAllMocks();
  resetAliasesForTest({});
  (chatAliasApi.list as jest.Mock).mockResolvedValue({ aliases: [] });
  mockConversations = [
    conv({ id: 'direct', kind: 'direct' }),
    conv({ id: 'group', kind: 'group', title: 'Nhóm Kế toán', peerUserId: null, memberIds: [ME, AN], memberCount: 2 }),
  ];
  mockWorkItems = [work({})];
});

describe('Tên gợi nhớ trong chat 1-1', () => {
  it('chat 1-1 hiện tên gợi nhớ thay tên thật, tooltip có cả tên thật; nhóm không đổi', () => {
    resetAliasesForTest({ [AN]: 'An kế toán' });
    renderList();
    const name = screen.getByText('An kế toán');
    expect(name.getAttribute('title')).toBe('An kế toán (Nguyễn An)');
    expect(screen.queryByText('Nguyễn An')).toBeNull();
    expect(screen.getByText('Nhóm Kế toán')).toBeTruthy();
  });

  it('tìm được theo tên gợi nhớ lẫn tên thật', () => {
    resetAliasesForTest({ [AN]: 'An kế toán' });
    renderList();
    const box = screen.getByLabelText('Tìm người hoặc nhóm');
    fireEvent.change(box, { target: { value: 'ke toan' } });
    expect(screen.getByText('An kế toán')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'nguyen an' } });
    expect(screen.getByText('An kế toán')).toBeTruthy();
  });

  it('menu "Đổi tên gợi nhớ" mở hộp thoại, lưu gọi API và cập nhật ngay', async () => {
    (chatAliasApi.set as jest.Mock).mockResolvedValue({ userId: AN, alias: 'An KT' });
    renderList();
    fireEvent.contextMenu(screen.getByText('Nguyễn An').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên gợi nhớ' }));
    const dialog = screen.getByRole('dialog', { name: 'Đổi tên gợi nhớ' });
    expect(dialog.textContent).toContain('Tên thật: Nguyễn An');
    fireEvent.change(screen.getByLabelText('Tên gợi nhớ'), { target: { value: '  An   KT ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(chatAliasApi.set).toHaveBeenCalledWith(AN, 'An KT'));
    await waitFor(() => expect(screen.getByText('An KT')).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('nhóm không có mục Đổi tên gợi nhớ', () => {
    renderList();
    fireEvent.contextMenu(screen.getByText('Nhóm Kế toán').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    expect(screen.queryByRole('menuitem', { name: 'Đổi tên gợi nhớ' })).toBeNull();
  });

  it('máy chủ từ chối: hộp thoại giữ nguyên, hiện lỗi và tên cũ được hoàn lại', async () => {
    (chatAliasApi.set as jest.Mock).mockRejectedValue(new Error('Tính năng này chưa sẵn sàng.'));
    renderList();
    fireEvent.contextMenu(screen.getByText('Nguyễn An').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên gợi nhớ' }));
    fireEvent.change(screen.getByLabelText('Tên gợi nhớ'), { target: { value: 'An KT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect((await screen.findByRole('alert')).textContent).toContain('chưa sẵn sàng');
    expect(screen.getByRole('dialog', { name: 'Đổi tên gợi nhớ' })).toBeTruthy();
    expect(screen.getAllByText('Nguyễn An').length).toBeGreaterThan(0);
  });

  it('người chưa có chat 1-1 (Mọi người) cũng hiện tên gợi nhớ và đổi tên được qua menu', async () => {
    resetAliasesForTest({ [BINH]: 'Bình IT' });
    (chatAliasApi.set as jest.Mock).mockResolvedValue({ userId: BINH, alias: null });
    renderList();
    expect(screen.getByText('Bình IT')).toBeTruthy();
    fireEvent.contextMenu(screen.getByText('Bình IT').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên gợi nhớ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá tên gợi nhớ' }));
    await waitFor(() => expect(chatAliasApi.set).toHaveBeenCalledWith(BINH, null));
    await waitFor(() => expect(screen.getByText('Trần Bình')).toBeTruthy());
  });

  it('saveAlias bỏ khoảng trắng thừa; rỗng là xoá', async () => {
    (chatAliasApi.set as jest.Mock).mockResolvedValue({ userId: AN, alias: null });
    await saveAlias(AN, '   ');
    expect(chatAliasApi.set).toHaveBeenCalledWith(AN, null);
  });
});

describe('Tên gợi nhớ trong thông tin hội thoại 1-1', () => {
  it('có tên gợi nhớ thì hiện dòng tên thật; nút đổi tên mở hộp thoại', () => {
    resetAliasesForTest({ [AN]: 'An KT' });
    render(<DirectAliasControls peerUserId={AN} realName="Nguyễn An" />);
    expect(screen.getByText('Tên thật: Nguyễn An')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Đổi tên gợi nhớ/ }));
    expect((screen.getByLabelText('Tên gợi nhớ') as HTMLInputElement).value).toBe('An KT');
  });

  it('chưa đặt tên: nút "Đặt tên gợi nhớ", không có dòng tên thật', () => {
    render(<DirectAliasControls peerUserId={AN} realName="Nguyễn An" />);
    expect(screen.getByRole('button', { name: /Đặt tên gợi nhớ/ })).toBeTruthy();
    expect(screen.queryByText(/Tên thật:/)).toBeNull();
  });
});

describe('Trao đổi công việc không có tên gợi nhớ', () => {
  it('dù dữ liệu cũ còn alias vẫn hiện tên công việc thật, không hiện alias', async () => {
    mockWorkItems = [work({ alias: 'Vé bay Hà Nội' })];
    render(<WorkInboxList />);
    fireEvent.click((await screen.findByText(/DA-1 ·/)).closest('button') as HTMLElement);
    expect(await screen.findByText('CV045 · Thanh toán vé máy bay')).toBeTruthy();
    expect(screen.queryByText('Vé bay Hà Nội')).toBeNull();
  });

  it('menu không có Đổi tên gợi nhớ', async () => {
    render(<WorkInboxList />);
    fireEvent.click((await screen.findByText(/DA-1 ·/)).closest('button') as HTMLElement);
    fireEvent.contextMenu((await screen.findByText('CV045 · Thanh toán vé máy bay')).closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    expect(screen.queryByRole('menuitem', { name: 'Đổi tên gợi nhớ' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Xem chi tiết công việc' })).toBeTruthy();
    expect(mockSetAlias).not.toHaveBeenCalled();
  });
});
