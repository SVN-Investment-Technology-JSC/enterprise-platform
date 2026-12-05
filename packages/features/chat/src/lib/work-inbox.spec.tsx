/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { ChatApiError } from './chat-api';
import { notifyChat, retractChatNotice } from './desktop-notify';
import { toast } from '@enterprise-platform/shared-ui';
import { workChatApi } from './work-chat-api';
import { workChatPrefsApi } from './work-chat-prefs-api';
import { useWorkInbox } from './work-inbox';
import type { WorkInboxItem } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

let realtime: ((event: { data: unknown }) => void) | undefined;
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: Object.assign(jest.fn(), { dismiss: jest.fn(), error: jest.fn() }),
  useRealtimeEvent: (_name: string, handler: (event: { data: unknown }) => void) => {
    realtime = handler;
  },
}));
jest.mock('./desktop-notify', () => ({
  isLookingAtPage: () => true,
  notifyChat: jest.fn(async () => 'desktop'),
  retractChatNotice: jest.fn(),
}));
jest.mock('./work-chat-api', () => ({ workChatApi: { inbox: jest.fn(), unread: jest.fn() } }));
jest.mock('./work-chat-prefs-api', () => ({
  workChatPrefsApi: { update: jest.fn(), markRead: jest.fn(), readAll: jest.fn(), deleteConversation: jest.fn() },
}));
const api = workChatApi as jest.Mocked<typeof workChatApi>;
const prefsApi = workChatPrefsApi as jest.Mocked<typeof workChatPrefsApi>;
const notify = notifyChat as jest.Mock;
const retract = retractChatNotice as jest.Mock;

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
  muted: false,
  mutedUntil: null,
  pinnedAt: null,
  markedUnread: false,
  ...over,
});

const onRemoved = jest.fn();
const setup = (watching = false) =>
  renderHook(() =>
    useWorkInbox({ meId: ME, nameOf: () => 'Nguyễn An', isWatching: () => watching, onOpenWork: jest.fn(), onRemoved }),
  );

beforeEach(() => {
  jest.clearAllMocks();
  realtime = undefined;
  api.inbox.mockResolvedValue({ items: [item()], hasMore: false, nextBefore: null });
  api.unread.mockResolvedValue({ total: 1, mentions: 0, channels: 1 });
  prefsApi.update.mockResolvedValue(item());
  prefsApi.markRead.mockResolvedValue(undefined);
  prefsApi.readAll.mockResolvedValue({ count: 2 });
  prefsApi.deleteConversation.mockResolvedValue(undefined);
});

describe('useWorkInbox', () => {
  it('tải hộp thư và tổng chưa đọc', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.items).toHaveLength(1);
    expect(result.current.unread.total).toBe(1);
    expect(result.current.available).toBe(true);
  });

  it('find tra được cả kênh danh sách đang hiện nhưng chưa nằm trong trang đầu của hộp thư (kênh chung của dự án không bị coi là công việc)', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const general = item({ kind: 'project', workItemId: 'p9', workItemCode: '', workItemTitle: 'Trao đổi chung' });
    expect(result.current.find('p9')).toBeUndefined();
    expect(result.current.find('w1')?.workItemCode).toBe('CV045');
    // Danh sách bên trái (phân trang, lọc riêng) báo cho hộp thư biết kênh đang hiện.
    act(() => result.current.remember([general]));
    expect(result.current.find('p9')?.kind).toBe('project');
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

  it('tin bị xoá: bỏ khỏi hàng chờ báo, đóng thông báo Windows và toast của tin đó (xoá là xoá luôn)', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'created', messageId: 'm9', actorUserId: AN } }));
    act(() => realtime?.({ data: { entityType: 'work_item', entityId: 'w1', change: 'deleted', messageId: 'm9', actorUserId: AN } }));
    expect(retract).toHaveBeenCalledWith('work:m9');
    expect(toast.dismiss).toHaveBeenCalledWith('ep-work-chat:w1');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(notify).not.toHaveBeenCalled();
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

  it('kênh trao đổi chung của dự án cũng báo Windows như kênh công việc; loại lạ thì bỏ qua', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'khac', change: 'created', messageId: 'm9', actorUserId: AN } }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(notify).not.toHaveBeenCalled();
    act(() => realtime?.({ data: { entityType: 'project', change: 'created', messageId: 'm9', actorUserId: AN } }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
  });

  it('tuỳ chọn riêng đổi ở thiết bị khác (tín hiệu prefs): tải lại hộp thư, không báo Windows', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    api.inbox.mockClear();
    api.inbox.mockResolvedValue({ items: [item({ pinnedAt: new Date().toISOString() })], hasMore: false, nextBefore: null });
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'prefs', messageId: '', actorUserId: ME } }));
    await waitFor(() => expect(result.current.items[0]?.pinnedAt).not.toBeNull());
    expect(api.inbox).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('tín hiệu prefs dội lại ngay sau thao tác tự làm ở đây thì bỏ qua (không tải lại thừa)', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.setPrefs('w1', { pinned: true });
    });
    // Đợi lần làm mới do chính thao tác lên lịch xong rồi mới đếm.
    await new Promise((resolve) => setTimeout(resolve, 600));
    api.inbox.mockClear();
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'prefs', messageId: '', actorUserId: ME } }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(api.inbox).not.toHaveBeenCalled();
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

describe('useWorkInbox: tuỳ chọn riêng của từng kênh', () => {
  it('ghim cập nhật ngay trên dòng rồi gọi máy chủ', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.setPrefs('w1', { pinned: true });
    });
    expect(result.current.items[0]!.pinnedAt).toBeTruthy();
    expect(prefsApi.update).toHaveBeenCalledWith('w1', { pinned: true });
  });

  it('tắt thông báo có hạn: ghi hạn lên dòng; bật lại thì xoá hạn', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await act(async () => {
      await result.current.setPrefs('w1', { muted: true, mutedUntil: until });
    });
    expect(result.current.items[0]).toMatchObject({ muted: true, mutedUntil: until });
    await act(async () => {
      await result.current.setPrefs('w1', { muted: false });
    });
    expect(result.current.items[0]).toMatchObject({ muted: false, mutedUntil: null });
  });

  it('ẩn bỏ kênh khỏi danh sách và báo để đóng luồng đang mở', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.setPrefs('w1', { hidden: true });
    });
    expect(result.current.items).toHaveLength(0);
    expect(onRemoved).toHaveBeenCalledWith('w1');
    expect(prefsApi.update).toHaveBeenCalledWith('w1', { hidden: true });
  });

  it('máy chủ lỗi: báo lỗi và tải lại danh sách thật', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    prefsApi.update.mockRejectedValueOnce(new ChatApiError('Không có quyền', 403));
    api.inbox.mockClear();
    await act(async () => {
      await result.current.setPrefs('w1', { pinned: true });
    });
    expect(toast.error).toHaveBeenCalledWith('Không có quyền');
    await waitFor(() => expect(api.inbox).toHaveBeenCalled());
  });

  it('"Đánh dấu đã đọc": số chưa đọc về 0 ngay và máy chủ ghi mốc đọc', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await result.current.markAsRead('w1');
    });
    expect(result.current.items[0]).toMatchObject({ unread: 0, markedUnread: false });
    expect(prefsApi.markRead).toHaveBeenCalledWith('w1');
  });

  it('"Đánh dấu đã đọc tất cả": mọi dòng và tổng về 0 ngay, máy chủ gọi một lần, trả số kênh; lỗi thì báo và tải lại', async () => {
    api.inbox.mockResolvedValue({ items: [item(), item({ channelId: 'c2', workItemId: 'w2', unread: 4, unreadMentions: 2 }), item({ channelId: 'c3', workItemId: 'w3', unread: 0, markedUnread: true })], hasMore: false, nextBefore: null });
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    let count = -1;
    await act(async () => {
      count = await result.current.markAllAsRead();
    });
    expect(count).toBe(2);
    expect(prefsApi.readAll).toHaveBeenCalledTimes(1);
    for (const entry of result.current.items) expect(entry).toMatchObject({ unread: 0, unreadMentions: 0, markedUnread: false });
    expect(result.current.unread).toEqual({ total: 0, mentions: 0, channels: 0 });

    prefsApi.readAll.mockRejectedValueOnce(new Error('Mất kết nối'));
    api.inbox.mockClear();
    await act(async () => {
      count = await result.current.markAllAsRead();
    });
    expect(count).toBe(0);
    expect(toast.error).toHaveBeenCalledWith('Mất kết nối');
    await waitFor(() => expect(api.inbox).toHaveBeenCalled());
  });

  it('xoá hội thoại: gọi máy chủ rồi bỏ khỏi danh sách; lỗi thì ném ra và giữ nguyên', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    prefsApi.deleteConversation.mockRejectedValueOnce(new ChatApiError('Lỗi máy chủ', 500));
    await expect(result.current.deleteConversation('w1')).rejects.toThrow('Lỗi máy chủ');
    expect(result.current.items).toHaveLength(1);
    await act(async () => {
      await result.current.deleteConversation('w1');
    });
    expect(result.current.items).toHaveLength(0);
  });

  it('kênh đang tắt thông báo thì tin mới không báo Windows', async () => {
    api.inbox.mockResolvedValue({ items: [item({ muted: true })], hasMore: false, nextBefore: null });
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => realtime?.({ data: { entityType: 'work_item', change: 'created', messageId: 'm9', actorUserId: AN } }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(notify).not.toHaveBeenCalled();
  });
});

