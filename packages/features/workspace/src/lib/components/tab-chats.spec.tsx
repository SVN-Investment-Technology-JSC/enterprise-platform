/** @jest-environment jsdom */
import type { ChatMessage, ProjectMember, WorkItem } from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { invalidateChatFeed, useChatFeedPageQuery, useChatFeedThreadInfiniteQuery } from '../chat-feed-store';
import * as api from '../workspace-api';
import { TabChats } from './tab-chats';

jest.mock('../chat-feed-store', () => ({
  chatFeedStore: { getState: () => ({}), subscribe: () => () => undefined, dispatch: jest.fn() },
  invalidateChatFeed: jest.fn(),
  useChatFeedPageQuery: jest.fn(),
  useChatFeedThreadInfiniteQuery: jest.fn(),
}));
jest.mock('../workspace-api', () => ({
  editChatMessage: jest.fn(),
  deleteChatMessage: jest.fn(),
  replyChatMessage: jest.fn(),
  sendChatMessage: jest.fn(),
}));
jest.mock('./use-directory', () => ({
  useDirectory: () => ({ people: [], orgNodes: [], degraded: false, loaded: true, nameOf: (id?: string) => `Tên ${id}`, find: () => undefined }),
}));
jest.mock('./use-fill-viewport', () => ({ useFillViewportHeight: () => undefined }));
jest.mock('./chat-timeline-filters', () => ({ ChatTimelineFilters: () => null }));
jest.mock('./document-panel', () => ({ UploadDialog: () => null }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const pageQuery = useChatFeedPageQuery as unknown as jest.Mock;
const threadQuery = useChatFeedThreadInfiniteQuery as unknown as jest.Mock;
const editMessage = api.editChatMessage as jest.Mock;
const deleteMessage = api.deleteChatMessage as jest.Mock;
const invalidate = invalidateChatFeed as jest.Mock;

const ME = 'me';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const work = { id: 'w1', code: 'CV-1', title: 'Việc một' } as unknown as WorkItem;
const members = [{ userId: ME, role: 'member' }, { userId: 'other', role: 'member' }, { userId: 'view', role: 'viewer' }] as unknown as ProjectMember[];
const message = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, channelId: 'c1', body: `Nội dung ${id}`, mentions: [], isEdited: false, isDeleted: false, createdBy: ME, createdAt: minutesAgo(1), updatedAt: minutesAgo(1), ...patch }) as ChatMessage;

/** `currentUserId = null` là chưa biết người xem (không truyền xuống). */
function show(messages: readonly ChatMessage[], currentUserId: string | null = ME) {
  pageQuery.mockReturnValue({
    currentData: { items: [{ workItemId: 'w1', messageCount: messages.length, latestAt: minutesAgo(1), latestBy: ME, latestBody: 'xem trước' }], total: 1, page: 1, pageSize: 10 },
    data: undefined,
    error: undefined,
    isFetching: false,
  });
  threadQuery.mockReturnValue({
    data: { pages: [{ messages, hasMore: false }] },
    error: undefined,
    isFetching: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: jest.fn(),
  });
  return render(
    <TabChats projectId="p1" items={[work]} members={members} documents={[]} onOpen={jest.fn()} currentUserId={currentUserId ?? undefined} toolbarSlot={undefined} initialMode="work" />,
  );
}

const thread = () => screen.getByRole('region', { name: 'Trao đổi' });
const messageBlock = (text: string) => within(thread()).getByText(text).closest('div') as HTMLElement;

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('trao đổi theo công việc: sửa và xoá tin của mình', () => {
  it('tin của mình trong 15 phút có Sửa và Xoá; tin người khác không có nút nào', () => {
    show([message('m1'), message('m2', { createdBy: 'other' })]);
    const mine = messageBlock('Nội dung m1');
    expect(within(mine).getByRole('button', { name: 'Sửa' })).toBeTruthy();
    expect(within(mine).getByRole('button', { name: 'Xoá' })).toBeTruthy();
    const theirs = messageBlock('Nội dung m2');
    expect(within(theirs).queryByRole('button', { name: 'Sửa' })).toBeNull();
    expect(within(theirs).queryByRole('button', { name: 'Xoá' })).toBeNull();
    expect(screen.queryByText(/Thu hồi/)).toBeNull();
  });

  it('quá 15 phút chỉ còn Xoá; viewer hoặc chưa biết người xem thì không có nút', () => {
    const { unmount } = show([message('old', { createdAt: minutesAgo(40) })]);
    const old = messageBlock('Nội dung old');
    expect(within(old).queryByRole('button', { name: 'Sửa' })).toBeNull();
    expect(within(old).getByRole('button', { name: 'Xoá' })).toBeTruthy();
    unmount();
    show([message('v1', { createdBy: 'view' })], 'view');
    expect(within(messageBlock('Nội dung v1')).queryByRole('button', { name: 'Xoá' })).toBeNull();
    cleanup();
    show([message('m1')], null);
    expect(within(messageBlock('Nội dung m1')).queryByRole('button', { name: 'Xoá' })).toBeNull();
  });

  it('Sửa tại chỗ gọi editChatMessage rồi báo tải lại trao đổi của công việc', async () => {
    editMessage.mockResolvedValue(message('m1', { body: 'Đã đổi', isEdited: true }));
    show([message('m1')]);
    fireEvent.click(within(messageBlock('Nội dung m1')).getByRole('button', { name: 'Sửa' }));
    const box = screen.getByLabelText('Sửa tin nhắn') as HTMLTextAreaElement;
    expect(box.value).toBe('Nội dung m1');
    fireEvent.change(box, { target: { value: 'Đã đổi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(editMessage).toHaveBeenCalledWith('m1', { body: 'Đã đổi', mentions: [] }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith('p1', ['w1']));
  });

  it('Xoá: hỏi xác nhận, đồng ý thì gọi deleteChatMessage, tin biến mất ngay và không có dòng "đã thu hồi"', async () => {
    deleteMessage.mockResolvedValue(message('m1', { isDeleted: true, body: '' }));
    show([message('m1'), message('m2', { createdBy: 'other' })]);
    fireEvent.click(within(messageBlock('Nội dung m1')).getByRole('button', { name: 'Xoá' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Xoá tin nhắn này?')).toBeTruthy();
    expect(within(dialog).getByText('Tin sẽ biến mất với mọi người.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Không' }));
    expect(deleteMessage).not.toHaveBeenCalled();
    expect(screen.getByText('Nội dung m1')).toBeTruthy();
    fireEvent.click(within(messageBlock('Nội dung m1')).getByRole('button', { name: 'Xoá' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }));
    });
    expect(deleteMessage).toHaveBeenCalledWith('m1');
    expect(invalidate).toHaveBeenCalledWith('p1', ['w1']);
    expect(screen.queryByText('Nội dung m1')).toBeNull();
    expect(screen.getByText('Nội dung m2')).toBeTruthy();
    expect(screen.queryByText(/thu hồi/i)).toBeNull();
  });

  it('xoá lỗi thì giữ hộp xác nhận, báo lỗi và tin vẫn còn', async () => {
    deleteMessage.mockRejectedValue(new Error('Máy chủ từ chối.'));
    show([message('m1')]);
    fireEvent.click(within(messageBlock('Nội dung m1')).getByRole('button', { name: 'Xoá' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }));
    });
    expect(toast.error).toHaveBeenCalledWith('Máy chủ từ chối.');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText('Nội dung m1')).toBeTruthy();
  });

  it('hiện "đã sửa" với tin đã sửa', () => {
    show([message('m1', { isEdited: true })]);
    expect(within(thread()).getByText('đã sửa')).toBeTruthy();
  });
});

describe('trao đổi theo công việc: tin đã xoá không hiện', () => {
  it('bỏ tin đã xoá mà server cũ còn trả về; không có chữ "đã thu hồi"', () => {
    show([message('m1'), message('gone', { isDeleted: true, body: '' })]);
    expect(screen.getByText('Nội dung m1')).toBeTruthy();
    expect(within(thread()).queryByText(/thu hồi/i)).toBeNull();
    expect(within(thread()).getAllByText(/Nội dung|đã xoá/).length).toBe(1);
  });

  it('tin trả lời của tin gốc đã xoá vẫn hiện', () => {
    show([message('root', { isDeleted: true, body: '' }), message('r1', { parentId: 'root', createdBy: 'other', body: 'Trả lời còn lại' })]);
    expect(screen.getByText('Trả lời còn lại')).toBeTruthy();
    expect(within(thread()).queryByText(/thu hồi/i)).toBeNull();
  });
});
