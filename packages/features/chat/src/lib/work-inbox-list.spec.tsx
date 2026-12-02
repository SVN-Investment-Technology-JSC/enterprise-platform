/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkInboxList } from './work-inbox-list';
import type { WorkInboxItem } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const mockSetActive = jest.fn();
const mockSetPrefs = jest.fn();
const mockMarkAsRead = jest.fn();
const mockDelete = jest.fn();
let mockItems: WorkInboxItem[] = [];

jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001' },
    work: {
      items: mockItems,
      loaded: true,
      hasMore: false,
      loadMore: jest.fn(),
      unread: { total: 0, mentions: 0, channels: 0 },
      setPrefs: mockSetPrefs,
      markAsRead: mockMarkAsRead,
      deleteConversation: mockDelete,
    },
    activeWorkId: 'w2',
    setActiveWorkId: mockSetActive,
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
  jest.clearAllMocks();
  mockDelete.mockResolvedValue(undefined);
  mockItems = [
    make({ channelId: 'c1', workItemId: 'w1', workItemCode: 'CV045', workItemTitle: 'Thanh toán vé máy bay', projectName: 'Tư vấn PPA', unread: 3, unreadMentions: 1 }),
    make({ channelId: 'c2', workItemId: 'w2', workItemCode: 'CV292', workItemTitle: 'Tạm ứng dầu', projectName: 'Chi phí Tây Nguyên', lastMessage: { id: 'm2', senderId: ME, body: 'Em đã gửi', isDeleted: false, hasAttachment: false, createdAt: new Date().toISOString() } }),
  ];
});

describe('WorkInboxList: trao đổi của các công việc có liên quan', () => {
  it('mỗi dòng ghi đủ công việc, dự án, tin cuối và số chưa đọc', () => {
    render(<WorkInboxList />);
    const first = screen.getByText('CV045 · Thanh toán vé máy bay').closest('button') as HTMLElement;
    expect(within(first).getByText('Tư vấn PPA')).toBeTruthy();
    expect(within(first).getByText('Nguyễn An: Đã xong')).toBeTruthy();
    expect(within(first).getByLabelText('3 tin chưa đọc')).toBeTruthy();
    expect(within(first).getByLabelText('Có người nhắc đến bạn')).toBeTruthy();
    const second = screen.getByText('CV292 · Tạm ứng dầu').closest('button') as HTMLElement;
    expect(within(second).getByText('Bạn: Em đã gửi')).toBeTruthy();
    expect(second.getAttribute('aria-current')).toBe('true');
  });

  it('bấm một dòng mở luồng của công việc đó; tìm theo mã, tên công việc hoặc dự án', () => {
    render(<WorkInboxList />);
    fireEvent.click(screen.getByText('CV045 · Thanh toán vé máy bay'));
    expect(mockSetActive).toHaveBeenCalledWith('w1');
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'tay nguyen' } });
    expect(screen.queryByText('CV045 · Thanh toán vé máy bay')).toBeNull();
    expect(screen.getByText('CV292 · Tạm ứng dầu')).toBeTruthy();
  });

  it('kênh trao đổi CHUNG của dự án: tên "Trao đổi chung · dự án", mở luồng bằng id dự án, tìm được theo tên dự án', () => {
    mockItems = [
      make({ channelId: 'cp', kind: 'project', workItemId: 'p9', workItemCode: '', workItemTitle: 'Trao đổi chung', projectId: 'p9', projectName: 'Tư vấn PPA', unread: 2 }),
    ];
    render(<WorkInboxList />);
    const row = screen.getByText('Trao đổi chung · Tư vấn PPA').closest('button') as HTMLElement;
    expect(within(row).getByLabelText('2 tin chưa đọc')).toBeTruthy();
    fireEvent.click(row);
    expect(mockSetActive).toHaveBeenCalledWith('p9');
    fireEvent.change(screen.getByLabelText('Tìm công việc hoặc dự án'), { target: { value: 'ppa' } });
    expect(screen.getByText('Trao đổi chung · Tư vấn PPA')).toBeTruthy();
  });

  it('chưa có trao đổi nào: nói rõ lý do', () => {
    mockItems = [];
    render(<WorkInboxList />);
    expect(screen.getByText(/Chưa có trao đổi nào/)).toBeTruthy();
  });
});

describe('WorkInboxList: menu tuỳ chọn kiểu Zalo', () => {
  const openMenu = (title: string) => {
    fireEvent.contextMenu(screen.getByText(title).closest('[role="listitem"]') as HTMLElement, { clientX: 120, clientY: 160 });
    return screen.getByRole('menu', { name: /Tuỳ chọn/ });
  };
  const names = () => screen.getAllByRole('menuitem').map((node) => node.textContent);

  it('chuột phải mở menu đủ 6 mục (có Đổi tên gợi nhớ, không có Thêm vào nhóm), Xoá hội thoại nằm cuối', () => {
    render(<WorkInboxList />);
    openMenu('CV292 · Tạm ứng dầu');
    expect(names()).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Đổi tên gợi nhớ', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá hội thoại']);
  });

  it('nút "…" cũng mở menu và không mở luồng', () => {
    render(<WorkInboxList />);
    fireEvent.click(screen.getByLabelText('Tuỳ chọn cuộc trò chuyện CV045 Thanh toán vé máy bay'));
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it('dòng có tin chưa đọc: mục đổi thành "Đánh dấu đã đọc"', () => {
    render(<WorkInboxList />);
    openMenu('CV045 · Thanh toán vé máy bay');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu đã đọc' }));
    expect(mockMarkAsRead).toHaveBeenCalledWith('w1');
  });

  it('ghim, đánh dấu chưa đọc và ẩn gọi đúng thao tác', () => {
    render(<WorkInboxList />);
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

  it('tắt thông báo mở menu con với 4 lựa chọn; "Cho đến khi mở lại" là vô thời hạn', () => {
    render(<WorkInboxList />);
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo' }));
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(
      expect.arrayContaining(['Trong 1 giờ', 'Trong 4 giờ', 'Cho đến 8:00 sáng mai', 'Cho đến khi mở lại']),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi mở lại' }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w2', { muted: true, mutedUntil: null });
  });

  it('kênh đã ghim hiện biểu tượng ghim và mục "Bỏ ghim"; kênh tắt thông báo hiện "Bật thông báo"', () => {
    mockItems = [make({ channelId: 'c3', workItemId: 'w3', workItemCode: 'CV300', workItemTitle: 'Việc ghim', pinnedAt: new Date().toISOString(), muted: true })];
    render(<WorkInboxList />);
    expect(screen.getByLabelText('Đã ghim')).toBeTruthy();
    expect(screen.getByLabelText('Đã tắt thông báo')).toBeTruthy();
    openMenu('CV300 · Việc ghim');
    expect(names()).toEqual(expect.arrayContaining(['Bỏ ghim hội thoại', 'Bật thông báovô thời hạn']));
    fireEvent.click(screen.getByRole('menuitem', { name: /Bật thông báo/ }));
    expect(mockSetPrefs).toHaveBeenCalledWith('w3', { muted: false });
  });

  it('ghim đứng trên cùng dù tin cũ hơn', () => {
    mockItems = [
      make({ channelId: 'a', workItemId: 'wa', workItemCode: 'A1', workItemTitle: 'Mới' }),
      make({ channelId: 'b', workItemId: 'wb', workItemCode: 'B1', workItemTitle: 'Cũ ghim', pinnedAt: new Date().toISOString() }),
    ];
    render(<WorkInboxList />);
    const rows = screen.getAllByRole('listitem').map((node) => node.textContent ?? '');
    expect(rows[0]).toContain('B1');
  });

  it('đã đánh dấu chưa đọc (không có tin mới): hiện chấm xanh', () => {
    mockItems = [make({ markedUnread: true })];
    render(<WorkInboxList />);
    expect(screen.getByLabelText('Đã đánh dấu chưa đọc')).toBeTruthy();
  });

  it('xoá hội thoại cần xác nhận; huỷ thì không xoá, xác nhận thì xoá', async () => {
    render(<WorkInboxList />);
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
    render(<WorkInboxList />);
    openMenu('CV292 · Tạm ứng dầu');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá hội thoại' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá hội thoại' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Không xoá được');
  });

  it('tên công việc và dự án bị cắt có tooltip đầy đủ', () => {
    render(<WorkInboxList />);
    expect(screen.getByText('CV045 · Thanh toán vé máy bay').getAttribute('title')).toBe('CV045 · Thanh toán vé máy bay\nTư vấn PPA');
    expect(screen.getByText('Tư vấn PPA').getAttribute('title')).toBe('Tư vấn PPA');
  });
});
