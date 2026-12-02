/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { ChatApiError } from './chat-api';
import { notifyChat } from './desktop-notify';
import { workChatApi } from './work-chat-api';
import { useWorkInbox } from './work-inbox';
import type { WorkInboxItem } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

let realtime: ((event: { data: unknown }) => void) | undefined;
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: Object.assign(jest.fn(), { dismiss: jest.fn() }),
  useRealtimeEvent: (_name: string, handler: (event: { data: unknown }) => void) => {
    realtime = handler;
  },
}));
jest.mock('./desktop-notify', () => ({ isLookingAtPage: () => true, notifyChat: jest.fn(async () => 'desktop') }));
jest.mock('./work-chat-api', () => ({ workChatApi: { inbox: jest.fn(), unread: jest.fn() } }));
const api = workChatApi as jest.Mocked<typeof workChatApi>;
const notify = notifyChat as jest.Mock;

const item = (over: Partial<WorkInboxItem> = {}): WorkInboxItem => ({
  channelId: 'c1',
  workItemId: 'w1',
  workItemCode: 'CV045',
  workItemTitle: 'Thanh toán vé máy bay',
  projectId: 'p1',
  projectCode: 'DA-1',
  projectName: 'Tư vấn PPA',
  lastMessage: { id: 'm9', senderId: AN, body: 'Ai gửi chứng từ chưa?', isDeleted: false, hasAttachment: false, createdAt: new Date().toISOString() },
  lastMessageAt: new Date().toISOString(),
  unread: 1,
  unreadMentions: 0,
  ...over,
});

const setup = (watching = false) =>
  renderHook(() =>
    useWorkInbox({ meId: ME, nameOf: () => 'Nguyễn An', isWatching: () => watching, onOpenWork: jest.fn() }),
  );

beforeEach(() => {
  jest.clearAllMocks();
  realtime = undefined;
  api.inbox.mockResolvedValue({ items: [item()], hasMore: false, nextBefore: null });
  api.unread.mockResolvedValue({ total: 1, mentions: 0, channels: 1 });
});

describe('useWorkInbox', () => {
  it('tải hộp thư và tổng chưa đọc', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.items).toHaveLength(1);
    expect(result.current.unread.total).toBe(1);
    expect(result.current.available).toBe(true);
  });

  it('tin mới của người khác ở công việc có liên quan: báo Windows với đủ công việc và dự án', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'created', messageId: 'm9', actorUserId: AN } }));
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const notice = notify.mock.calls[0]![0] as { title: string; body: string };
    expect(notice.title).toBe('CV045 · Thanh toán vé máy bay');
    expect(notice.body).toContain('Tư vấn PPA');
    expect(notice.body).toContain('Nguyễn An: Ai gửi chứng từ chưa?');
  });

  it('không báo tin của chính mình, tin công việc không liên quan, hay luồng đang xem', async () => {
    const own = setup();
    await waitFor(() => expect(own.result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'created', messageId: 'm9', actorUserId: ME } }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(notify).not.toHaveBeenCalled();

    const unrelated = setup();
    await waitFor(() => expect(unrelated.result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'created', messageId: 'khong-co-trong-hop-thu', actorUserId: AN } }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(notify).not.toHaveBeenCalled();

    const watched = setup(true);
    await waitFor(() => expect(watched.result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'created', messageId: 'm9', actorUserId: AN } }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(notify).not.toHaveBeenCalled();
  });

  it('kênh dự án (không phải công việc) không vào hộp thư và không báo', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'project', change: 'created', messageId: 'm9', actorUserId: AN } }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(notify).not.toHaveBeenCalled();
  });

  it('tenant không có Workspace hoặc không có quyền (403/404): ẩn tab và không gọi lại', async () => {
    api.inbox.mockRejectedValue(new ChatApiError('Không có quyền', 403));
    const { result } = setup();
    await waitFor(() => expect(result.current.available).toBe(false));
    const calls = api.inbox.mock.calls.length;
    await act(async () => result.current.refresh());
    expect(api.inbox.mock.calls.length).toBe(calls);
  });

  it('markRead đặt số chưa đọc của dòng về 0 ngay', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.markRead('w1'));
    expect(result.current.items[0]!.unread).toBe(0);
  });
});
