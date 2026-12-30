/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkThreadPane, type WorkThreadPaneProps } from './work-thread-view';
import { chatApi } from './chat-api';
import { workChatApi } from './work-chat-api';
import type { WorkChatMessage } from './work-chat-types';

/**
 * Luồng trao đổi dùng KHÔNG cần ChatProvider: khung trao đổi của phân hệ Dự án & Công việc (ngăn kéo, tab Trao đổi của chi tiết
 * công việc) dựng bằng đúng thành phần này, nên menu tin, thanh rê chuột, trạng thái, ô soạn là một kiểu với tab "Công việc".
 */
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const BINH = 'aaaaaaaa-0000-4000-8000-000000000003';

jest.mock('./chat-context', () => ({
  useChat: () => {
    throw new Error('Không được cần ChatProvider');
  },
}));

jest.mock('./people-directory', () => ({
  ensurePeople: jest.fn(),
  usePerson: () => undefined,
  usePeople: () => ({
    people: [
      { id: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ', email: 'tho@test.local' },
      { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An', email: 'an@test.local' },
      { id: 'aaaaaaaa-0000-4000-8000-000000000003', fullName: 'Nguyễn Bình', email: 'binh@test.local' },
    ],
    byId: new Map([
      ['aaaaaaaa-0000-4000-8000-000000000001', { id: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ' }],
      ['aaaaaaaa-0000-4000-8000-000000000002', { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An' }],
      ['aaaaaaaa-0000-4000-8000-000000000003', { id: 'aaaaaaaa-0000-4000-8000-000000000003', fullName: 'Nguyễn Bình' }],
    ]),
  }),
}));

jest.mock('./work-chat-api', () => ({
  workChatApi: { thread: jest.fn(), send: jest.fn(), edit: jest.fn(), remove: jest.fn(), react: jest.fn(), pin: jest.fn(), unpin: jest.fn(), search: jest.fn() },
}));
const api = workChatApi as jest.Mocked<typeof workChatApi>;

jest.mock('./chat-api', () => ({
  ...jest.requireActual('./chat-api'),
  chatApi: { conversations: jest.fn(), direct: jest.fn() },
}));
const coreApi = chatApi as jest.Mocked<typeof chatApi>;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
function message(over: Partial<WorkChatMessage>): WorkChatMessage {
  return { id: 'm1', channelId: 'ch1', body: 'Đã gửi hồ sơ', mentions: [], isEdited: false, isDeleted: false, createdBy: AN, createdAt: minutesAgo(5), updatedAt: minutesAgo(5), ...over };
}

function pane(over: Partial<WorkThreadPaneProps> = {}) {
  return render(
    <WorkThreadPane workItemId="w1" entityType="work_item" projectId="p1" title="CV-1 · Khảo sát" me={{ userId: ME, fullName: 'Hồ Thọ' }} open standalone {...over} />,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  api.thread.mockResolvedValue({
    messages: [message({ id: 'a1', body: 'Ai gửi chứng từ chưa?' }), message({ id: 'a2', body: 'Em gửi rồi', createdBy: ME, createdAt: minutesAgo(2) })],
    hasMore: false,
    readers: [{ userId: AN, messageId: 'a2' }],
  });
});

describe('WorkThreadPane: khung trao đổi của phân hệ Dự án & Công việc dùng luồng chung', () => {
  it('không cần ChatProvider: tải đúng kênh, gợi ý ô nhập theo tên kênh, trạng thái "Đã xem" dưới tin cuối của mình, báo nơi nhúng một lần', async () => {
    const onActivity = jest.fn();
    pane({ onActivity });
    expect(await screen.findByText('Ai gửi chứng từ chưa?')).toBeTruthy();
    expect(api.thread).toHaveBeenCalledWith('w1', null, null, 'work_item');
    expect(screen.getByPlaceholderText('Nhập tin nhắn tới CV-1 · Khảo sát')).toBeTruthy();
    expect(screen.getByText(/Đã xem/)).toBeTruthy();
    await waitFor(() => expect(onActivity).toHaveBeenCalledTimes(1));
  });

  it('thanh nút khi rê chuột và menu tin là bộ chung: ❤ · ☺ · Trả lời · Chuyển tiếp · ⋯; chuyển tiếp tự tải danh sách cuộc trò chuyện', async () => {
    coreApi.conversations.mockResolvedValue({ items: [], unreadTotal: 0 } as never);
    pane();
    const bubble = (await screen.findByText('Ai gửi chứng từ chưa?')).closest('[data-message-id]') as HTMLElement;
    expect(within(bubble).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining(['Thả tim', 'Thả cảm xúc', 'Trả lời', 'Chuyển tiếp', 'Thêm']),
    );
    fireEvent.contextMenu(screen.getByText('Ai gửi chứng từ chưa?'), { clientX: 10, clientY: 10 });
    const labels = within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' }))
      .getAllByRole('menuitem')
      .map((item) => item.children[1]?.textContent);
    expect(labels).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Ghim tin nhắn', 'Nhắc hẹn']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Chuyển tiếp/ }));
    await waitFor(() => expect(coreApi.conversations).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('dialog', { name: 'Chuyển tiếp tin nhắn' })).toBeTruthy();
  });

  it('chỉ xem: không có ô soạn (hiện câu của nơi nhúng), thanh rê chuột chỉ còn ⋯, menu không có mục ghi', async () => {
    pane({ readOnlyNote: 'Bạn chỉ có quyền xem.' });
    const bubble = (await screen.findByText('Ai gửi chứng từ chưa?')).closest('[data-message-id]') as HTMLElement;
    expect(screen.getByText('Bạn chỉ có quyền xem.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(within(bubble).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Thêm']);
    fireEvent.contextMenu(screen.getByText('Em gửi rồi'), { clientX: 10, clientY: 10 });
    const labels = within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' }))
      .getAllByRole('menuitem')
      .map((item) => item.children[1]?.textContent);
    expect(labels).not.toEqual(expect.arrayContaining(['Trả lời']));
    expect(labels).not.toContain('Sửa tin');
    expect(labels).not.toContain('Thu hồi');
  });

  it('@ chỉ gợi ý thành viên dự án; gửi xong báo nơi nhúng (chấm đỏ) và gọi API với đúng kênh', async () => {
    const onActivity = jest.fn();
    api.send.mockResolvedValue({ message: message({ id: 'a3', body: 'Chào', createdBy: ME, createdAt: minutesAgo(0) }), droppedMentions: [] });
    pane({ mentionUserIds: [ME, AN], onActivity });
    await screen.findByText('Em gửi rồi');
    const box = screen.getByPlaceholderText('Nhập tin nhắn tới CV-1 · Khảo sát') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '@Ng', selectionStart: 3 } });
    expect(await screen.findByRole('option', { name: /Nguyễn An/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Nguyễn Bình/ })).toBeNull();
    fireEvent.change(box, { target: { value: 'Chào', selectionStart: 4 } });
    onActivity.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('w1', 'Chào', [], undefined, null, 'work_item'));
    await waitFor(() => expect(onActivity).toHaveBeenCalled());
    void BINH;
  });

  it('đi từ thông báo nhắc tên: tin chưa có trong trang mới nhất thì tải "từ tin đó" rồi cuộn tới; không có thì báo ngắn', async () => {
    api.thread.mockImplementation(async (_id, _before, until) =>
      until === 'old1'
        ? { messages: [message({ id: 'old1', body: 'Tin được nhắc', createdAt: minutesAgo(600) }), message({ id: 'a1', body: 'Ai gửi chứng từ chưa?' })], hasMore: true, focusFound: true }
        : { messages: [message({ id: 'a1', body: 'Ai gửi chứng từ chưa?' })], hasMore: true },
    );
    pane({ focusMessageId: 'old1' });
    expect(await screen.findByText('Tin được nhắc')).toBeTruthy();
    expect(api.thread).toHaveBeenCalledWith('w1', null, 'old1', 'work_item');

    api.thread.mockImplementation(async (_id, _before, until) =>
      until ? { messages: [], hasMore: false, focusFound: false } : { messages: [message({ id: 'a1', body: 'Ai gửi chứng từ chưa?' })], hasMore: false },
    );
    pane({ workItemId: 'w2', focusMessageId: 'gone' });
    expect(await screen.findByText(/Không mở được đúng tin được nhắc/)).toBeTruthy();
  });

  it('đầu khung do nơi nhúng vẽ: nhận các nút chuẩn (nhắc hẹn, tìm tin), tin đã tải và lối tải thêm tin cũ cho Trợ lý', async () => {
    api.thread.mockImplementation(async (_id, before) =>
      before ? { messages: [message({ id: 'a0', body: 'Tin cũ', createdAt: minutesAgo(90) })], hasMore: false } : { messages: [message({ id: 'a1', body: 'Ai gửi chứng từ chưa?' })], hasMore: true },
    );
    let context: Parameters<NonNullable<WorkThreadPaneProps['renderHeader']>>[0] | undefined;
    pane({
      renderHeader: (value) => {
        context = value;
        return <header>{value.tools}</header>;
      },
    });
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(screen.getByRole('button', { name: 'Tìm tin nhắn' })).toBeTruthy();
    expect(context?.messages.map((entry) => entry.id)).toEqual(['a1']);
    expect(context?.hasMore).toBe(true);
    let all: readonly WorkChatMessage[] = [];
    await act(async () => {
      all = (await context?.loadOlderUntil(10, true)) ?? [];
    });
    expect(all.map((entry) => entry.id)).toEqual(['a0', 'a1']);
    expect(await screen.findByText('Tin cũ')).toBeTruthy();
  });

  it('nút riêng của nơi nhúng nằm trong thanh công cụ ô soạn; không tải tệp mới được thì nút ảnh / tệp tắt kèm lý do', async () => {
    pane({
      uploadDisabledReason: 'Không tải tệp mới lên được ở dự án này.',
      renderComposerTools: (attach) => (
        <button type="button" onClick={() => attach({ projectId: 'p1', documentId: 'd1', name: 'Hợp đồng.pdf' })}>
          Tài liệu dự án
        </button>
      ),
    });
    await screen.findByText('Em gửi rồi');
    expect((screen.getByRole('button', { name: 'Đính kèm tệp' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Đính kèm tệp' }).getAttribute('title')).toBe('Không tải tệp mới lên được ở dự án này.');
    expect(screen.getByRole('button', { name: 'Tài liệu dự án' })).toBeTruthy();
  });
});
