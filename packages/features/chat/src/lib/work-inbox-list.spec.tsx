/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from '@enterprise-platform/shared-ui';
import { chatDraftStoreFor, resetChatDraftStores } from './chat-draft-react';
import { fold } from './chat-model';
import { WorkInboxList } from './work-inbox-list';
import { buildGroup, orderGroups } from './work-inbox-groups';
import type { WorkInboxGroup, WorkInboxGroupPage, WorkInboxItem, WorkInboxPage, WorkInboxPageQuery } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const mockSetActive = jest.fn();
const mockSetPrefs = jest.fn();
const mockMarkAsRead = jest.fn();
const mockDelete = jest.fn();
const mockMarkAllAsRead = jest.fn();
let mockUnread = { total: 0, mentions: 0, channels: 0 };
let mockItems: WorkInboxItem[] = [];
const mockOpenDetail = jest.fn();
let mockWorkDetail: { openIds: ReadonlySet<string>; open: jest.Mock } | undefined;
const mockInboxPage = jest.fn<Promise<WorkInboxPage>, [WorkInboxPageQuery]>();
const mockInboxGroups = jest.fn<Promise<WorkInboxGroupPage>, [WorkInboxPageQuery]>();
const mockInboxProjects = jest.fn();

/** Máy chủ giả: ghim trước, tìm không dấu, lọc Chưa đọc / Có @, cắt trang như `GET chat-inbox?page=`. */
function serve(all: readonly WorkInboxItem[], query: WorkInboxPageQuery): WorkInboxPage {
  const needle = fold((query.q ?? '').trim());
  let list = [...all].sort((a, b) => Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt)));
  if (needle) list = list.filter((item) => fold(`${item.alias ?? ''} ${item.workItemCode} ${item.workItemTitle} ${item.projectCode} ${item.projectName}`).includes(needle));
  if (query.filter === 'unread') list = list.filter((item) => item.unread > 0 || item.markedUnread);
  if (query.filter === 'mentions') list = list.filter((item) => item.unreadMentions > 0);
  if (query.projectId) list = list.filter((item) => item.projectId === query.projectId);
  const pageCount = Math.max(1, Math.ceil(list.length / query.limit));
  const page = Math.min(query.page, pageCount);
  const items = list.slice((page - 1) * query.limit, page * query.limit);
  return { items, hasMore: page < pageCount, nextBefore: null, total: list.length, page, pageCount, pageSize: query.limit };
}

/** Máy chủ giả gom theo dự án (`GET chat-inbox/groups`): lọc như `serve`, gom theo dự án, mỗi trang `limit` DỰ ÁN. */
function serveGroups(all: readonly WorkInboxItem[], query: WorkInboxPageQuery): WorkInboxGroupPage {
  const matched = serve(all, { ...query, page: 1, limit: 100000 }).items;
  const byProject = new Map<string, WorkInboxItem[]>();
  for (const item of matched) byProject.set(item.projectId, [...(byProject.get(item.projectId) ?? []), item]);
  const groups = orderGroups(
    [...byProject.entries()]
      .map(([, channels]) => buildGroup({ projectId: channels[0].projectId, projectCode: channels[0].projectCode, projectName: channels[0].projectName }, channels))
      .filter((group): group is WorkInboxGroup => group !== null),
  );
  const pageCount = Math.max(1, Math.ceil(groups.length / query.limit));
  const page = Math.min(query.page, pageCount);
  return { groups: groups.slice((page - 1) * query.limit, page * query.limit), hasMore: page < pageCount, total: groups.length, channelTotal: matched.length, page, pageCount, pageSize: query.limit };
}

jest.mock('./work-chat-api', () => ({
  workChatApi: {
    inboxPage: (query: WorkInboxPageQuery) => mockInboxPage(query),
    inboxGroups: (query: WorkInboxPageQuery) => mockInboxGroups(query),
    inboxProjects: () => mockInboxProjects(),
  },
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: jest.fn(),
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }),
  SearchableSelect: ({ value, onChange, options, placeholder }: { value?: string; onChange?: (value: string) => void; options: { value: string; label: string }[]; placeholder?: string }) => (
    <select aria-label="Lọc theo dự án" value={value} onChange={(event) => onChange?.(event.target.value)}>
      <option value="">{placeholder}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

/** Vẽ danh sách rồi đợi trang đầu về (hết chữ "Đang tải…"). */
async function mount() {
  const view = render(<WorkInboxList />);
  await waitFor(() => expect(screen.queryByText('Đang tải…')).toBeNull());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0))); // đợi dự án chứa kênh đang mở tự bung
  expandAll();
  return view;
}

/** Bung mọi dự án đang hiện (mặc định thu gọn). */
function expandAll() {
  for (const group of document.querySelectorAll<HTMLElement>('[data-project-id]:not([data-open])')) {
    fireEvent.click(within(group).getByRole('button', { name: 'Bung dự án' }));
  }
}

/** jsdom không có bố cục: đặt kích thước cuộn của khung danh sách rồi bắn sự kiện cuộn (danh sách dùng đường dự phòng khi không có IntersectionObserver). */
function scrollToEnd() {
  const box = screen.getByRole('list');
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 3000 });
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 500 });
  Object.defineProperty(box, 'scrollTop', { configurable: true, value: 2500 });
  fireEvent.scroll(box);
}

jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001' },
    work: {
      items: mockItems,
      find: (id: string) => (mockItems as readonly { workItemId: string }[]).find((item) => item.workItemId === id),
      remember: jest.fn(),
      loaded: true,
      refreshTick: 0,
      hasMore: false,
      loadMore: jest.fn(),
      unread: mockUnread,
      setPrefs: mockSetPrefs,
      markAsRead: mockMarkAsRead,
      markAllAsRead: mockMarkAllAsRead,
      deleteConversation: mockDelete,
    },
    activeWorkId: 'w2',
    setActiveWorkId: mockSetActive,
    workDetail: mockWorkDetail,
  }),
}));
jest.mock('./people-directory', () => ({
  usePeople: () => ({ people: [], byId: new Map([['aaaaaaaa-0000-4000-8000-000000000002', { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An' }]]) }),
}));

const make = (over: Partial<WorkInboxItem>): WorkInboxItem => ({
  channelId: 'c',
  workItemId: 'w',
  workItemCode: 'CV001',
  workItemTitle: 'Việc',
  projectId: 'p',
  projectCode: 'DA-1',
  projectName: 'Dự án A',
  lastMessage: { id: 'm', senderId: AN, body: 'Đã xong', isDeleted: false, hasAttachment: false, createdAt: new Date().toISOString() },
  lastMessageAt: new Date().toISOString(),
  unread: 0,
  unreadMentions: 0,
  muted: false,
  mutedUntil: null,
  pinnedAt: null,
  markedUnread: false,
  ...over,
});

beforeEach(() => {
  window.localStorage.clear();
  resetChatDraftStores();
  jest.clearAllMocks();
  mockWorkDetail = undefined;
  mockUnread = { total: 0, mentions: 0, channels: 0 };
  mockInboxPage.mockImplementation(async (query) => serve(mockItems, query));
  mockInboxGroups.mockImplementation(async (query) => serveGroups(mockItems, query));
  mockInboxProjects.mockResolvedValue([]);
  mockDelete.mockResolvedValue(undefined);
  mockItems = [
    make({ channelId: 'c1', workItemId: 'w1', workItemCode: 'CV045', workItemTitle: 'Thanh toán vé máy bay', projectName: 'Tư vấn PPA', unread: 3, unreadMentions: 1 }),
    make({ channelId: 'c2', workItemId: 'w2', workItemCode: 'CV292', workItemTitle: 'Tạm ứng dầu', projectName: 'Chi phí Tây Nguyên', lastMessage: { id: 'm2', senderId: ME, body: 'Em đã gửi', isDeleted: false, hasAttachment: false, createdAt: new Date().toISOString() } }),
  ];
});

describe('WorkInboxList: trao đổi của các công việc có liên quan', () => {
  it('mỗi dòng ghi đủ công việc, dự án, tin cuối và số chưa đọc', async () => {
    await mount();
    // Dòng dự án: tổng chưa đọc của các công việc con, tin mới nhất kèm mã công việc, và báo có người nhắc.
    const head = screen.getByText('DA-1 · Tư vấn PPA').closest('button') as HTMLElement;
    expect(within(head).getByLabelText('3 tin chưa đọc trong dự án')).toBeTruthy();
    // Dòng dự án KHÔNG có xem trước tin của việc con (chỉ thấy khi bung và nhìn từng việc con).
    expect(within(head).queryByText(/trao đổi ·|Nguyễn An: |Bạn: /)).toBeNull();
    expect(within(head).getByLabelText('Có người nhắc đến bạn')).toBeTruthy();
    expect(head.className).toContain('itemUnread');
    // Công việc con: số chưa đọc riêng như cũ.
    const first = screen.getByText('CV045 · Thanh toán vé máy bay').closest('button') as HTMLElement;
    expect(within(first).getByText('Nguyễn An: Đã xong')).toBeTruthy();
    expect(within(first).getByLabelText('3 tin chưa đọc')).toBeTruthy();
    expect(within(first).getByLabelText('Có người nhắc đến bạn')).toBeTruthy();
    const second = screen.getByText('CV292 · Tạm ứng dầu').closest('button') as HTMLElement;
    expect(within(second).getByText('Bạn: Em đã gửi')).toBeTruthy();
    expect(second.getAttribute('aria-current')).toBe('true');
  });

  it('bấm một dòng mở luồng của công việc đó; tìm theo mã, tên công việc hoặc dự án', async () => {
    await mount();
    fireEvent.click(screen.getByText('CV045 · Thanh toán vé máy bay'));
    expect(mockSetActive).toHaveBeenCalledWith('w1');
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'tay nguyen' } });
    await waitFor(() => expect(screen.queryByText('CV045 · Thanh toán vé máy bay')).toBeNull());
    expect(screen.getByText('CV292 · Tạm ứng dầu')).toBeTruthy();
  });

  it('kênh trao đổi CHUNG của dự án: tên "Trao đổi chung · dự án", mở luồng bằng id dự án, tìm được theo tên dự án', async () => {
    mockItems = [
      make({ channelId: 'cp', kind: 'project', workItemId: 'p9', workItemCode: '', workItemTitle: 'Trao đổi chung', projectId: 'p9', projectName: 'Tư vấn PPA', unread: 2 }),
    ];
    await mount();
    expect(within(screen.getByText('DA-1 · Tư vấn PPA').closest('button') as HTMLElement).getByLabelText('2 tin chưa đọc trong dự án')).toBeTruthy();
    const row = screen.getByText('Trao đổi chung').closest('button') as HTMLElement;
    expect(within(row).getByLabelText('2 tin chưa đọc')).toBeTruthy();
    fireEvent.click(row);
    expect(mockSetActive).toHaveBeenCalledWith('p9');
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'ppa' } });
    await waitFor(() => expect(mockInboxGroups).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'ppa' })));
    expect(await screen.findByText('Trao đổi chung')).toBeTruthy();
  });

  it('dự án thu gọn mặc định: bấm dòng dự án để bung/thu; tin ở công việc con làm đậm dòng dự án; tìm kiếm tự bung', async () => {
    mockItems = [
      make({ channelId: 'c1', workItemId: 'w1', projectId: 'pa', workItemCode: 'CV045', workItemTitle: 'Thanh toán', projectName: 'Tư vấn PPA', unread: 2 }),
      make({ channelId: 'c3', workItemId: 'w3', projectId: 'pb', workItemCode: 'CV300', workItemTitle: 'Kho', projectName: 'Kho vận' }),
    ];
    render(<WorkInboxList />);
    await waitFor(() => expect(screen.queryByText('Đang tải…')).toBeNull());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByText('CV045 · Thanh toán')).toBeNull();
    const head = screen.getByText('DA-1 · Tư vấn PPA').closest('button') as HTMLElement;
    expect(head.className).toContain('itemUnread');
    expect((screen.getByText('DA-1 · Kho vận').closest('button') as HTMLElement).className).not.toContain('itemUnread');
    fireEvent.click(head);
    expect(screen.getByText('CV045 · Thanh toán')).toBeTruthy();
    // Bấm dòng dự án bung luôn; mũi tên bên phải cũng thu lại / bung.
    const group = document.querySelector('[data-project-id="pa"]') as HTMLElement;
    fireEvent.click(within(group).getByRole('button', { name: 'Thu gọn dự án' }));
    expect(screen.queryByText('CV045 · Thanh toán')).toBeNull();
    expect(mockSetActive).not.toHaveBeenCalled();
    fireEvent.click(within(group).getByRole('button', { name: 'Bung dự án' }));
    expect(screen.getByText('CV045 · Thanh toán')).toBeTruthy();
    fireEvent.click(within(group).getByRole('button', { name: 'Thu gọn dự án' }));
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'kho' } });
    expect(await screen.findByText('CV300 · Kho')).toBeTruthy();
  });

  it('bấm dòng dự án bung và mở luôn "Trao đổi chung", bấm nữa thì thu lại', async () => {
    mockItems = [
      make({ channelId: 'cp', kind: 'project', workItemId: 'pa', projectId: 'pa', workItemCode: '', workItemTitle: 'Trao đổi chung', projectName: 'Tư vấn PPA' }),
      make({ channelId: 'c1', workItemId: 'w1', projectId: 'pa', workItemCode: 'CV045', workItemTitle: 'Thanh toán' }),
    ];
    render(<WorkInboxList />);
    await waitFor(() => expect(screen.queryByText('Đang tải…')).toBeNull());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    fireEvent.click(screen.getByText('DA-1 · Tư vấn PPA'));
    expect(mockSetActive).toHaveBeenCalledWith('pa');
    expect(screen.getByText('CV045 · Thanh toán')).toBeTruthy();
    // Bấm lần nữa thì thu lại; bấm tiếp thì bung và mở lại "Trao đổi chung".
    fireEvent.click(screen.getByText('DA-1 · Tư vấn PPA'));
    expect(screen.queryByText('CV045 · Thanh toán')).toBeNull();
    mockSetActive.mockClear();
    fireEvent.click(screen.getByText('DA-1 · Tư vấn PPA'));
    expect(screen.getByText('CV045 · Thanh toán')).toBeTruthy();
    expect(mockSetActive).toHaveBeenCalledWith('pa');
  });

  it('chuột phải TÁCH THEO CẤP: dòng dự án chỉ có menu dự án, dòng công việc chỉ có menu công việc; ↗ cùng cơ chế', async () => {
    mockWorkDetail = { openIds: new Set(), open: mockOpenDetail };
    mockItems = [make({ channelId: 'c1', workItemId: 'w1', projectId: 'pa', workItemCode: 'CV045', workItemTitle: 'Thanh toán', unread: 2 })];
    await mount();
    const menu = () => screen.getAllByRole('menuitem').map((node) => node.textContent);
    fireEvent.contextMenu(screen.getByText('DA-1 · Dự án A').closest('[role="listitem"]') as HTMLElement, { clientX: 1, clientY: 1 });
    expect(menu()).toEqual(['Xem chi tiết dự án', 'Ghim dự án', 'Đánh dấu đã đọc cả dự án', 'Tắt thông báo dự án']);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.contextMenu(screen.getByText('CV045 · Thanh toán').closest('[role="listitem"]') as HTMLElement, { clientX: 1, clientY: 1 });
    expect(menu()).toEqual(['Ghim hội thoại', 'Đánh dấu đã đọc', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xem chi tiết công việc', 'Xoá hội thoại']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xem chi tiết công việc' }));
    expect(mockOpenDetail).toHaveBeenCalledWith('w1');
  });

  it('"Xem chi tiết dự án" ở dòng dự án mở trang DỰ ÁN thật, không phải "Công việc của tôi"', async () => {
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    mockItems = [make({ channelId: 'c1', workItemId: 'w1', projectId: 'pa' })];
    await mount();
    fireEvent.contextMenu(screen.getByText('DA-1 · Dự án A').closest('[role="listitem"]') as HTMLElement, { clientX: 1, clientY: 1 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xem chi tiết dự án' }));
    expect(open).toHaveBeenLastCalledWith('/modules/workspace?project=pa#projects/project/pa', '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });

  it('menu dự án: ghim, tắt thông báo, bật lại áp lên mọi kênh của dự án', async () => {
    mockItems = [
      make({ channelId: 'c1', workItemId: 'w1', projectId: 'pa', workItemCode: 'CV1', workItemTitle: 'A' }),
      make({ channelId: 'c2', workItemId: 'w2', projectId: 'pa', workItemCode: 'CV2', workItemTitle: 'B' }),
    ];
    await mount();
    const head = () => screen.getByText('DA-1 · Dự án A').closest('[role="listitem"]') as HTMLElement;
    fireEvent.contextMenu(head(), { clientX: 1, clientY: 1 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim dự án' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w1', { pinned: true });
    expect(mockSetPrefs).toHaveBeenCalledWith('w2', { pinned: true });
    fireEvent.contextMenu(head(), { clientX: 1, clientY: 1 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo dự án' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi bật lại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w2', { muted: true, mutedUntil: null });
    fireEvent.contextMenu(head(), { clientX: 1, clientY: 1 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bật thông báo dự án' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w1', { muted: false });
  });

  it('đọc một công việc con thì tổng của dự án giảm theo; "Đánh dấu đã đọc cả dự án" đọc hết kênh chưa đọc', async () => {
    mockItems = [
      make({ channelId: 'c1', workItemId: 'w1', projectId: 'pa', workItemCode: 'CV045', workItemTitle: 'A', unread: 2 }),
      make({ channelId: 'c2', workItemId: 'w2', projectId: 'pa', workItemCode: 'CV046', workItemTitle: 'B', unread: 3 }),
    ];
    await mount();
    const head = () => screen.getByText('DA-1 · Dự án A').closest('button') as HTMLElement;
    expect(within(head()).getByLabelText('5 tin chưa đọc trong dự án')).toBeTruthy();
    fireEvent.contextMenu(screen.getByText('CV045 · A').closest('[role="listitem"]') as HTMLElement, { clientX: 1, clientY: 1 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu đã đọc' }));
    expect(mockMarkAsRead).toHaveBeenCalledWith('w1');
    expect(within(head()).getByLabelText('3 tin chưa đọc trong dự án')).toBeTruthy();
    fireEvent.contextMenu(head().closest('[role="listitem"]') as HTMLElement, { clientX: 1, clientY: 1 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu đã đọc cả dự án' }));
    expect(mockMarkAsRead).toHaveBeenCalledWith('w2');
    expect(within(head()).queryByLabelText(/tin chưa đọc trong dự án/)).toBeNull();
  });

  it('chưa có trao đổi nào: nói rõ lý do', async () => {
    mockItems = [];
    await mount();
    expect(screen.getByText(/Chưa có trao đổi nào/)).toBeTruthy();
  });
});

describe('WorkInboxList: menu tuỳ chọn kiểu Zalo', () => {
  const openMenu = (title: string) => {
    fireEvent.contextMenu(screen.getByText(title).closest('[role="listitem"]') as HTMLElement, { clientX: 120, clientY: 160 });
    return screen.getByRole('menu', { name: /Tuỳ chọn/ });
  };
  const names = () => screen.getAllByRole('menuitem').map((node) => node.textContent);

  it('chuột phải mở menu đủ 6 mục (Xem chi tiết là mục riêng sau Ẩn trò chuyện; không có Đổi tên gợi nhớ, không có Thêm vào nhóm), Xoá hội thoại nằm cuối', async () => {
    await mount();
    openMenu('CV292 · Tạm ứng dầu');
    expect(names()).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xem chi tiết công việc', 'Xoá hội thoại']);
  });

  it('nút "…" cũng mở menu và không mở luồng', async () => {
    await mount();
    fireEvent.click(screen.getByLabelText('Tuỳ chọn cuộc trò chuyện CV045 · Thanh toán vé máy bay'));
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it('dòng có tin chưa đọc: mục đổi thành "Đánh dấu đã đọc"', async () => {
    await mount();
    openMenu('CV045 · Thanh toán vé máy bay');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu đã đọc' }));
    expect(mockMarkAsRead).toHaveBeenCalledWith('w1');
  });

  it('ghim, đánh dấu chưa đọc và ẩn gọi đúng thao tác', async () => {
    await mount();
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w2', { pinned: true });
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu chưa đọc' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w2', { markedUnread: true });
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn trò chuyện' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w2', { hidden: true });
  });

  it('tắt thông báo mở menu con với 4 lựa chọn; "Cho đến khi bật lại" là vô thời hạn', async () => {
    await mount();
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo' }));
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(
      expect.arrayContaining(['1 giờ', '4 giờ', 'Đến 8 giờ sáng', 'Cho đến khi bật lại']),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi bật lại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w2', { muted: true, mutedUntil: null });
  });

  it('kênh đã ghim hiện biểu tượng ghim và mục "Bỏ ghim"; kênh tắt thông báo hiện "Bật thông báo"', async () => {
    mockItems = [make({ channelId: 'c3', workItemId: 'w3', workItemCode: 'CV300', workItemTitle: 'Việc ghim', pinnedAt: new Date().toISOString(), muted: true })];
    await mount();
    expect(screen.getAllByLabelText('Đã ghim').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Đã tắt thông báo').length).toBeGreaterThan(0);
    openMenu('CV300 · Việc ghim');
    expect(names()).toEqual(expect.arrayContaining(['Bỏ ghim hội thoại', 'Bật thông báovô thời hạn']));
    fireEvent.click(screen.getByRole('menuitem', { name: /Bật thông báo/ }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w3', { muted: false });
  });

  it('ghim đứng trên cùng dù tin cũ hơn', async () => {
    mockItems = [
      make({ channelId: 'a', workItemId: 'wa', workItemCode: 'A1', workItemTitle: 'Mới' }),
      make({ channelId: 'b', workItemId: 'wb', workItemCode: 'B1', workItemTitle: 'Cũ ghim', pinnedAt: new Date().toISOString() }),
    ];
    await mount();
    const rows = screen.getAllByRole('listitem').map((node) => node.textContent ?? '');
    expect(rows[0]).toContain('DA-1');
    expect(rows[1]).toContain('B1');
  });

  it('đã đánh dấu chưa đọc (không có tin mới): hiện chấm xanh', async () => {
    mockItems = [make({ markedUnread: true })];
    await mount();
    expect(screen.getAllByLabelText('Đã đánh dấu chưa đọc').length).toBe(2);
  });

  it('xoá hội thoại cần xác nhận; huỷ thì không xoá, xác nhận thì xoá', async () => {
    await mount();
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá hội thoại' }));
    expect(screen.getByRole('dialog', { name: 'Xoá hội thoại?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(mockDelete).not.toHaveBeenCalled();
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá hội thoại' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá hội thoại' }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('w2'));
  });

  it('xoá lỗi: hộp xác nhận giữ lại và hiện lỗi', async () => {
    mockDelete.mockRejectedValueOnce(new Error('Không xoá được'));
    await mount();
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá hội thoại' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá hội thoại' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Không xoá được');
  });

  it('tên công việc và dự án bị cắt có tooltip đầy đủ', async () => {
    await mount();
    expect(screen.getByText('CV045 · Thanh toán vé máy bay').getAttribute('title')).toBe('CV045 · Thanh toán vé máy bay\nTư vấn PPA');
    expect(screen.getByText('DA-1 · Tư vấn PPA').getAttribute('title')).toBe('DA-1 · Tư vấn PPA');
  });
});

describe('WorkInboxList: cuộn vô hạn, tìm kiếm và lọc', () => {
  const many = (count: number): WorkInboxItem[] =>
    Array.from({ length: count }, (_, index) =>
      make({
        channelId: `c${index}`,
        workItemId: `w${index}`,
        workItemCode: `CV${String(index).padStart(3, '0')}`,
        workItemTitle: `Việc số ${index}`,
        projectId: index % 2 === 0 ? 'pa' : 'pb',
        projectName: index % 2 === 0 ? 'Tư vấn PPA' : 'Kho vận',
        unread: index === 11 ? 4 : 0,
        unreadMentions: index === 11 ? 1 : 0,
      }),
    );
  const rowCount = () => screen.getAllByRole('listitem').length;

  it('trang đầu tải 20 DỰ ÁN; cuộn tới cuối thì tự tải thêm cho tới hết, không còn nút phân trang', async () => {
    mockItems = Array.from({ length: 45 }, (_, index) =>
      make({ channelId: `c${index}`, workItemId: `w${index}`, projectId: `p${index}`, projectCode: `DA-${index}`, projectName: `Dự án ${index}`, workItemCode: `CV${index}`, workItemTitle: `Việc ${index}` }),
    );
    await mount();
    const heads = () => document.querySelectorAll('[data-project-id]').length;
    expect(mockInboxGroups).toHaveBeenCalledWith(expect.objectContaining({ page: 1, limit: 20 }));
    expect(heads()).toBe(20);
    expect(screen.queryByRole('navigation', { name: 'Phân trang trao đổi' })).toBeNull();
    scrollToEnd();
    await waitFor(() => expect(heads()).toBe(40));
    expect(mockInboxGroups).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    scrollToEnd();
    await waitFor(() => expect(heads()).toBe(45));
    mockInboxGroups.mockClear();
    scrollToEnd();
    expect(mockInboxGroups).not.toHaveBeenCalled();
  });

  it('menu chuột phải có "Xem chi tiết": mở công việc (hoặc dự án với kênh chung) ở tab mới, không mở luồng chat', async () => {
    mockItems = [
      make({ channelId: 'c1', workItemId: 'w1', projectId: 'p1', workItemCode: 'CV045', workItemTitle: 'Thanh toán vé máy bay' }),
      make({ channelId: 'cp', kind: 'project', workItemId: 'p9', projectId: 'p9', workItemCode: '', workItemTitle: 'Trao đổi chung', projectName: 'Tư vấn PPA' }),
    ];
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    await mount();
    expect(screen.queryByRole('link', { name: /Xem chi tiết/ })).toBeNull();
    fireEvent.contextMenu(screen.getByText('CV045 · Thanh toán vé máy bay').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xem chi tiết công việc' }));
    expect(open).toHaveBeenLastCalledWith('/modules/workspace?project=p1#projects/work-item/w1', '_blank', 'noopener,noreferrer');
    fireEvent.contextMenu(screen.getByText('Trao đổi chung').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xem chi tiết dự án' }));
    expect(open).toHaveBeenLastCalledWith('/modules/workspace?project=p9#projects/project/p9', '_blank', 'noopener,noreferrer');
    expect(mockSetActive).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('trao đổi công việc không có tên gợi nhớ: dù dữ liệu cũ còn alias vẫn hiện tên công việc thật', async () => {
    mockItems = [make({ channelId: 'c1', workItemId: 'w1', workItemCode: 'CV045', workItemTitle: 'Thanh toán vé máy bay', alias: 'Việc của tôi' })];
    await mount();
    expect(screen.getByText('CV045 · Thanh toán vé máy bay')).toBeTruthy();
    expect(screen.queryByText('Việc của tôi')).toBeNull();
  });

  it('tìm không dấu hỏi máy chủ (sau một nhịp ngắn) và làm lại từ trang 1', async () => {
    mockItems = many(12);
    await mount();
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'KHO van' } });
    await waitFor(() => expect(mockInboxGroups).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'KHO van', page: 1 })));
    // Đang tìm thì dự án tự bung: 1 dòng dự án + 6 công việc.
    await waitFor(() => expect(rowCount()).toBe(7));
  });

  it('lọc Chưa đọc và Có @ gửi đúng bộ lọc; không có kết quả thì có nút Xoá bộ lọc', async () => {
    mockItems = many(12);
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Chưa đọc' }));
    await waitFor(() => expect(rowCount()).toBe(2));
    expect(mockInboxGroups).toHaveBeenLastCalledWith(expect.objectContaining({ filter: 'unread' }));
    expect(screen.getByRole('button', { name: 'Chưa đọc' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Có @' }));
    await waitFor(() => expect(mockInboxGroups).toHaveBeenLastCalledWith(expect.objectContaining({ filter: 'mentions' })));
    await waitFor(() => expect(rowCount()).toBe(2));
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'không có chữ này' } });
    expect(await screen.findByText(/Không tìm thấy trao đổi phù hợp/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá bộ lọc' }));
    await waitFor(() => expect(rowCount()).toBe(14));
  });

  it('không còn ô lọc "Tất cả dự án": chỉ dùng ô tìm phía trên, gõ tên hoặc mã dự án là lọc', async () => {
    mockItems = many(12);
    mockInboxProjects.mockResolvedValue([
      { id: 'pa', code: 'DA-A', name: 'Tư vấn PPA' },
      { id: 'pb', code: 'DA-B', name: 'Kho vận' },
    ]);
    await mount();
    expect(screen.queryByLabelText('Lọc theo dự án')).toBeNull();
    expect(screen.queryByText('Tất cả dự án')).toBeNull();
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'Kho vận' } });
    await waitFor(() => expect(mockInboxGroups).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'Kho vận' })));
  });

  it('ghim một dòng cập nhật ngay trên danh sách đang xem rồi gọi đổi tuỳ chọn; ẩn thì dòng biến mất', async () => {
    mockItems = many(3);
    await mount();
    fireEvent.contextMenu(screen.getByText('CV001 · Việc số 1').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w1', { pinned: true });
    expect((await screen.findAllByLabelText('Đã ghim')).length).toBeGreaterThan(0);
    fireEvent.contextMenu(screen.getByText('CV002 · Việc số 2').closest('[role="listitem"]') as HTMLElement, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn trò chuyện' }));
    expect(screen.queryByText('CV002 · Việc số 2')).toBeNull();
    expect(rowCount()).toBe(4);
  });
});

describe('WorkInboxList: Đánh dấu đã đọc tất cả', () => {
  const button = () => screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' }) as HTMLButtonElement;

  it('tắt khi không còn gì chưa đọc ở cả trang đang xem lẫn tổng của máy chủ', async () => {
    mockItems = [make({ channelId: 'c1', workItemId: 'w1' })];
    await mount();
    expect(button().disabled).toBe(true);
  });

  it('nhiều kênh chưa đọc (tổng của máy chủ, không chỉ trang đang xem): hỏi xác nhận rồi gọi markAllAsRead và báo số kênh', async () => {
    mockUnread = { total: 40, mentions: 1, channels: 7 };
    mockMarkAllAsRead.mockResolvedValue(7);
    await mount();
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('7 cuộc trò chuyện')).toBeTruthy();
    expect(mockMarkAllAsRead).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đánh dấu đã đọc' }));
    await waitFor(() => expect(mockMarkAllAsRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Đã đánh dấu đã đọc 7 cuộc trò chuyện.'));
    // Danh sách đang xem được đặt về đã đọc ngay (không đợi tải lại).
    await waitFor(() => expect(screen.queryByLabelText('3 tin chưa đọc')).toBeNull());
  });

  it('một kênh chưa đọc: làm luôn, không hỏi lại', async () => {
    mockUnread = { total: 3, mentions: 0, channels: 1 };
    mockMarkAllAsRead.mockResolvedValue(1);
    await mount();
    fireEvent.click(button());
    await waitFor(() => expect(mockMarkAllAsRead).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('nút "Xem chi tiết công việc" (chỉ trong trợ lý)', () => {
    it('chat web thường (không có khung chi tiết): không có nút nào, dòng như cũ', async () => {
      await mount();
      expect(screen.queryByRole('button', { name: 'Xem chi tiết công việc' })).toBeNull();
    });

    it('mỗi dòng cuộc chat công việc có MỘT nút bên phải dòng; bấm chỉ mở cửa sổ chi tiết, không mở cuộc chat', async () => {
      mockWorkDetail = { openIds: new Set(), open: mockOpenDetail };
      await mount();
      const buttons = screen.getAllByRole('button', { name: 'Xem chi tiết công việc' });
      expect(buttons).toHaveLength(2);
      expect(buttons.map((button) => button.getAttribute('data-work-item-id'))).toEqual(['w1', 'w2']);
      expect(buttons[0]?.getAttribute('title')).toBe('Xem chi tiết công việc');
      // Là nút anh em của nút chính, không lồng trong nút mở cuộc chat.
      const row = screen.getByText('CV045 · Thanh toán vé máy bay').closest('[role="listitem"]') as HTMLElement;
      expect(within(row).getAllByRole('button').filter((button) => button !== buttons[0] && button.contains(buttons[0] as HTMLElement))).toHaveLength(0);
      fireEvent.click(buttons[0] as HTMLElement);
      expect(mockOpenDetail).toHaveBeenCalledWith('w1');
      expect(mockSetActive).not.toHaveBeenCalled();
    });

    it('nút của công việc đang có cửa sổ riêng ở trạng thái bật (aria-pressed)', async () => {
      mockWorkDetail = { openIds: new Set(['w2']), open: mockOpenDetail };
      await mount();
      const [first, second] = screen.getAllByRole('button', { name: 'Xem chi tiết công việc' });
      expect(first?.getAttribute('aria-pressed')).toBe('false');
      expect(second?.getAttribute('aria-pressed')).toBe('true');
    });

    it('chat chung của dự án (kênh project) không có nút', async () => {
      mockWorkDetail = { openIds: new Set(), open: mockOpenDetail };
      mockItems = [
        make({ channelId: 'cp', kind: 'project', workItemId: 'p9', workItemCode: '', workItemTitle: 'Trao đổi chung', projectId: 'p9', projectName: 'Tư vấn PPA' }),
        make({ channelId: 'c1', workItemId: 'w1', workItemCode: 'CV045', workItemTitle: 'Thanh toán vé máy bay' }),
      ];
      await mount();
      const buttons = screen.getAllByRole('button', { name: 'Xem chi tiết công việc' });
      expect(buttons).toHaveLength(1);
      expect(buttons[0]?.getAttribute('data-work-item-id')).toBe('w1');
    });
  });
});


describe('WorkInboxList: nháp chưa gửi', () => {
  it('kênh có nháp hiện "Chưa gửi" và nội dung nháp; kênh đang mở (w2) không hiện', async () => {
    const store = chatDraftStoreFor(ME);
    store.write('work', 'w1', { text: 'soạn dở cho việc', mentions: [], message: null });
    store.write('work', 'w2', { text: 'đang mở', mentions: [], message: null });
    await mount();
    const first = screen.getByText('CV045 · Thanh toán vé máy bay').closest('button') as HTMLElement;
    expect(within(first).getByText('Chưa gửi')).toBeTruthy();
    expect(within(first).getByText('soạn dở cho việc')).toBeTruthy();
    const second = screen.getByText('CV292 · Tạm ứng dầu').closest('button') as HTMLElement;
    expect(within(second).queryByText('Chưa gửi')).toBeNull();
    expect(within(second).getByText('Bạn: Em đã gửi')).toBeTruthy();
  });
});
