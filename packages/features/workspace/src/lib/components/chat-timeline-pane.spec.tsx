/** @jest-environment jsdom */
import type { ChatMessage, ProjectChatTimelineItem, ProjectMember, WorkItem } from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { invalidateChatFeed, useChatTimelineInfiniteQuery } from '../chat-feed-store';
import * as api from '../workspace-api';
import { ChatTimelinePane } from './chat-timeline-pane';

jest.mock('../chat-feed-store', () => ({
  useChatTimelineInfiniteQuery: jest.fn(),
  invalidateChatFeed: jest.fn(),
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

const timelineQuery = useChatTimelineInfiniteQuery as unknown as jest.Mock;
const editMessage = api.editChatMessage as jest.Mock;
const deleteMessage = api.deleteChatMessage as jest.Mock;
const invalidate = invalidateChatFeed as jest.Mock;

const ME = 'me';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const work = { id: 'w1', code: 'CV-1', title: 'Việc một', parentId: undefined } as unknown as WorkItem;
const members = [{ userId: ME, role: 'member' }, { userId: 'other', role: 'member' }] as unknown as ProjectMember[];

const message = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, channelId: 'c1', body: `Nội dung ${id}`, mentions: [], isEdited: false, isDeleted: false, createdBy: ME, createdAt: minutesAgo(1), updatedAt: minutesAgo(1), ...patch }) as ChatMessage;
const entry = (id: string, patch: Partial<ChatMessage> = {}, extra: Partial<ProjectChatTimelineItem> = {}): ProjectChatTimelineItem => ({
  message: message(id, patch),
  entityType: 'work_item',
  entityId: 'w1',
  ...extra,
});

function show(entries: readonly ProjectChatTimelineItem[], props: { canReply?: boolean; currentUserId?: string | undefined } = {}) {
  timelineQuery.mockReturnValue({
    data: { pages: [{ items: entries, hasMore: false }] },
    error: undefined,
    isFetching: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: jest.fn(),
  });
  const currentUserId = 'currentUserId' in props ? props.currentUserId : ME;
  return render(
    <ChatTimelinePane
      projectId="p1"
      items={[work]}
      members={members}
      documents={[]}
      canReply={props.canReply ?? true}
      currentUserId={currentUserId}
      onOpen={jest.fn()}
    />,
  );
}

const article = (id: string) => document.querySelector(`[data-message-id="${id}"]`) as HTMLElement;
const openMenu = (id: string) => {
  fireEvent.click(within(article(id)).getByRole('button', { name: 'Tuỳ chọn tin nhắn' }));
  return screen.getByRole('menu');
};
const itemNames = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map((node) => node.textContent);

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('dòng thời gian trao đổi: sửa và xoá tin của mình', () => {
  it('tin của mình trong cửa sổ 15 phút có Trả lời, Sửa, Xoá (không còn chữ Thu hồi)', () => {
    show([entry('m1')]);
    expect(itemNames(openMenu('m1'))).toEqual(['Trả lời', 'Sửa', 'Xoá']);
    expect(screen.queryByText(/Thu hồi/)).toBeNull();
  });

  it('tin của mình đã quá 15 phút chỉ còn Trả lời và Xoá; tin người khác chỉ có Trả lời', () => {
    show([entry('old', { createdAt: minutesAgo(40) }), entry('theirs', { createdBy: 'other' })]);
    expect(itemNames(openMenu('old'))).toEqual(['Trả lời', 'Xoá']);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(itemNames(openMenu('theirs'))).toEqual(['Trả lời']);
  });

  it('viewer (canReply = false) hoặc chưa biết người xem không có Sửa, Xoá', () => {
    const { unmount } = show([entry('m1')], { canReply: false });
    expect(within(article('m1')).queryByRole('button', { name: 'Tuỳ chọn tin nhắn' })).toBeNull();
    unmount();
    show([entry('m1')], { currentUserId: undefined });
    expect(itemNames(openMenu('m1'))).toEqual(['Trả lời']);
  });

  it('Sửa tại chỗ: ô có sẵn nội dung cũ, gửi gọi editChatMessage rồi báo tải lại dòng thời gian', async () => {
    editMessage.mockResolvedValue(message('m1', { body: 'Đã đổi', isEdited: true }));
    show([entry('m1')]);
    fireEvent.click(within(openMenu('m1')).getByRole('menuitem', { name: 'Sửa' }));
    const box = within(article('m1')).getByLabelText('Sửa tin nhắn') as HTMLTextAreaElement;
    expect(box.value).toBe('Nội dung m1');
    fireEvent.change(box, { target: { value: 'Đã đổi' } });
    fireEvent.click(within(article('m1')).getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(editMessage).toHaveBeenCalledWith('m1', { body: 'Đã đổi', mentions: [] }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith('p1', ['w1']));
    // Xong thì ô sửa đóng lại.
    await waitFor(() => expect(within(article('m1')).queryByLabelText('Sửa tin nhắn')).toBeNull());
  });

  it('hiện "đã sửa" cạnh giờ gửi của tin đã sửa', () => {
    show([entry('m1', { isEdited: true })]);
    expect(within(article('m1')).getByText('đã sửa')).toBeTruthy();
  });

  it('Xoá: hỏi xác nhận, chỉ gọi deleteChatMessage khi đồng ý; tin biến mất ngay khỏi danh sách và báo tải lại', async () => {
    deleteMessage.mockResolvedValue(message('m1', { isDeleted: true, body: '' }));
    show([entry('m1'), entry('m2', { createdBy: 'other' })]);
    fireEvent.click(within(openMenu('m1')).getByRole('menuitem', { name: 'Xoá' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Xoá tin nhắn này?')).toBeTruthy();
    expect(within(dialog).getByText('Tin sẽ biến mất với mọi người.')).toBeTruthy();
    // Không đồng ý thì không gọi API, tin còn nguyên.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Không' }));
    expect(deleteMessage).not.toHaveBeenCalled();
    expect(article('m1')).not.toBeNull();
    fireEvent.click(within(openMenu('m1')).getByRole('menuitem', { name: 'Xoá' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }));
    });
    expect(deleteMessage).toHaveBeenCalledWith('m1');
    expect(invalidate).toHaveBeenCalledWith('p1', ['w1']);
    // Biến mất ngay, không có dòng "đã thu hồi"; tin người khác còn.
    expect(article('m1')).toBeNull();
    expect(article('m2')).not.toBeNull();
    expect(screen.queryByText(/thu hồi/i)).toBeNull();
  });

  it('xoá lỗi thì giữ hộp xác nhận, báo lỗi và tin vẫn còn', async () => {
    deleteMessage.mockRejectedValue(new Error('Máy chủ từ chối.'));
    show([entry('m1')]);
    fireEvent.click(within(openMenu('m1')).getByRole('menuitem', { name: 'Xoá' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }));
    });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith('Máy chủ từ chối.');
    expect(article('m1')).not.toBeNull();
  });
});

describe('dòng thời gian trao đổi: tin đã xoá không hiện', () => {
  it('bỏ tin đã xoá mà server cũ còn trả về, không có chữ "đã thu hồi"', () => {
    show([entry('m1'), entry('gone', { isDeleted: true, body: '' })]);
    expect(article('gone')).toBeNull();
    expect(article('m1')).not.toBeNull();
    expect(screen.queryByText(/thu hồi/i)).toBeNull();
  });

  it('câu trả lời của tin gốc đã xoá vẫn hiện nhưng không có dòng trích; gốc còn thì có trích', () => {
    show([
      entry('r1', { createdBy: 'other', body: 'Trả lời một' }, { parent: { id: 'p1', createdBy: ME, body: '', isDeleted: true } }),
      entry('r2', { createdBy: 'other', body: 'Trả lời hai' }, { parent: { id: 'p2', createdBy: ME, body: 'Gốc còn', isDeleted: false } }),
    ]);
    expect(within(article('r1')).getByText('Trả lời một')).toBeTruthy();
    expect(article('r1').querySelector('[data-slot="reply-quote"]')).toBeNull();
    expect(article('r2').querySelector('[data-slot="reply-quote"]')).not.toBeNull();
    expect(screen.queryByText(/Trả lời một tin đã thu hồi/)).toBeNull();
  });
});
