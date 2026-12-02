/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { WorkInboxList } from './work-inbox-list';
import type { WorkInboxItem } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const mockSetActive = jest.fn();
let mockItems: WorkInboxItem[] = [];

jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001' },
    work: { items: mockItems, loaded: true, hasMore: false, loadMore: jest.fn(), unread: { total: 0, mentions: 0, channels: 0 } },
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
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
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

  it('chưa có trao đổi nào: nói rõ lý do', () => {
    mockItems = [];
    render(<WorkInboxList />);
    expect(screen.getByText(/Chưa có trao đổi nào/)).toBeTruthy();
  });
});
