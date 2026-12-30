/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkThreadView } from './work-thread-view';
import { ChatApiError } from './chat-api';
import { workChatApi } from './work-chat-api';
import type { WorkChatMessage, WorkInboxItem } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

const mockMarkRead = jest.fn();
const mockRefresh = jest.fn();

const mockToggleDetail = jest.fn();
let mockWorkDetail: { openId: string | null; toggle: jest.Mock } | undefined;
jest.mock('./chat-context', () => ({
  useChat: () => ({
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null },
    work: { markRead: mockMarkRead, refresh: mockRefresh },
    workDetail: mockWorkDetail,
  }),
}));

jest.mock('./people-directory', () => ({
  ensurePeople: jest.fn(),
  usePerson: () => undefined,
  usePeople: () => ({
    people: [
      { id: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ', email: 'tho@test.local' },
      { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An', email: 'an@test.local' },
    ],
    byId: new Map([
      ['aaaaaaaa-0000-4000-8000-000000000001', { id: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ' }],
      ['aaaaaaaa-0000-4000-8000-000000000002', { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An' }],
    ]),
  }),
}));

jest.mock('./work-chat-api', () => ({
  workChatApi: { thread: jest.fn(), send: jest.fn(), edit: jest.fn(), remove: jest.fn(), inbox: jest.fn(), unread: jest.fn() },
}));
const api = workChatApi as jest.Mocked<typeof workChatApi>;

jest.mock('./nas-link', () => ({
  ...jest.requireActual('./nas-link'),
  previewNasLink: jest.fn(async () => ({ status: 'ok', shareLabel: 'SAVINA', name: 'Báo giá.pdf', isDir: false, folderPath: 'HỢP ĐỒNG' })),
}));

const item: WorkInboxItem = {
  channelId: 'ch1',
  workItemId: 'w1',
  workItemCode: 'CV045',
  workItemTitle: 'Thanh toán vé máy bay',
  projectId: 'p1',
  projectCode: 'DA-IMP-389',
  projectName: 'Tư vấn đàm phán PPA',
  lastMessage: null,
  lastMessageAt: new Date().toISOString(),
  unread: 2,
  unreadMentions: 0,
  muted: false,
  mutedUntil: null,
  pinnedAt: null,
  markedUnread: false,
};

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
function message(over: Partial<WorkChatMessage>): WorkChatMessage {
  return {
    id: 'm1',
    channelId: 'ch1',
    body: 'Đã gửi hồ sơ',
    mentions: [],
    isEdited: false,
    isDeleted: false,
    createdBy: AN,
    createdAt: minutesAgo(1),
    updatedAt: minutesAgo(1),
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWorkDetail = undefined;
  api.thread.mockResolvedValue({ messages: [message({ id: 'a1', body: 'Ai gửi chứng từ chưa?' }), message({ id: 'a2', body: 'Em gửi rồi', createdBy: ME, createdAt: minutesAgo(2) })], hasMore: false });
});

describe('WorkThreadView: trao đổi công việc ngay trong khung chat', () => {
  it('kênh trao đổi CHUNG của dự án: tải luồng và gửi tin với entityType project, lối vào mở dự án', async () => {
    const general = { ...item, kind: 'project' as const, workItemId: 'p1', workItemCode: '', workItemTitle: 'Trao đổi chung' };
    render(<WorkThreadView workItemId="p1" item={general} onBack={jest.fn()} />);
    expect(await screen.findByText('Ai gửi chứng từ chưa?')).toBeTruthy();
    // Tiêu đề lớn chỉ là của cuộc chat ('Trao đổi chung'); tên dự án chỉ ở dòng phụ, không lặp hai lần.
    expect(screen.getByText('Trao đổi chung')).toBeTruthy();
    expect(screen.queryByText(/^Trao đổi chung ·/)).toBeNull();
    expect(screen.getAllByText(/Tư vấn đàm phán PPA/)).toHaveLength(1);
    expect(api.thread).toHaveBeenCalledWith('p1', null, null, 'project');
    expect(screen.getByRole('link', { name: 'Mở dự án' }).getAttribute('href')).toBe('/modules/workspace?project=p1#projects/project/p1');
  });

  it('chưa biết loại kênh (id dự án mở từ đường dẫn): gọi công việc bị 404 thì tự thử lại là dự án, không hiện lỗi', async () => {
    api.thread.mockImplementation(async (_id, _before, _until, entityType) => {
      if (entityType === 'project') return { messages: [message({ id: 'a1', body: 'Báo cáo ngày 04/12' })], hasMore: false };
      throw new ChatApiError('Công việc p1 không tồn tại hoặc đã bị huỷ.', 404);
    });
    render(<WorkThreadView workItemId="p1" item={undefined} onBack={jest.fn()} />);
    expect(await screen.findByText('Báo cáo ngày 04/12')).toBeTruthy();
    expect(api.thread.mock.calls.map((call) => call[3])).toEqual(['work_item', 'project']);
    expect(screen.queryByText(/không tồn tại/)).toBeNull();
  });

  it('công việc thật sự không còn: chỉ thử lại một lần rồi hiện lỗi, không lặp mãi', async () => {
    api.thread.mockRejectedValue(new ChatApiError('Không tìm thấy.', 404));
    render(<WorkThreadView workItemId="x1" item={undefined} onBack={jest.fn()} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(api.thread).toHaveBeenCalledTimes(2);
  });

  it('liên kết Kho NAS trong trao đổi công việc hiện thành thẻ gọn (cùng bộ vẽ tin với chat nội bộ)', async () => {
    const link = `${window.location.origin}/modules/shared/nas?share=SAVINA&path=H%E1%BB%A2P%20%C4%90%E1%BB%92NG/B%C3%A1o%20gi%C3%A1.pdf`;
    api.thread.mockResolvedValue({ messages: [message({ id: 'a1', body: `Anh xem báo giá:\n${link}` })], hasMore: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    const card = await screen.findByRole('link', { name: /Báo giá.pdf/ });
    expect(card.getAttribute('href')).toBe(link);
    expect(card.textContent).toContain('SAVINA › HỢP ĐỒNG');
  });

  it('hiện đủ công việc và dự án, tải luồng, đánh dấu đã đọc và có lối vào trang công việc', async () => {
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    expect(await screen.findByText('Ai gửi chứng từ chưa?')).toBeTruthy();
    expect(screen.getByText('CV045 · Thanh toán vé máy bay')).toBeTruthy();
    expect(screen.getByText('DA-IMP-389 · Tư vấn đàm phán PPA')).toBeTruthy();
    const link = screen.getByRole('link', { name: /Mở công việc trong dự án/ });
    expect(link.getAttribute('href')).toBe('/modules/workspace?project=p1#projects/work-item/w1');
    expect(api.thread).toHaveBeenCalledWith('w1', null, null, 'work_item');
    await waitFor(() => expect(mockMarkRead).toHaveBeenCalledWith('w1'));
  });

  it('không hiển thị tin đã xoá và không có chữ "thu hồi"', async () => {
    api.thread.mockResolvedValue({ messages: [message({ id: 'a1', body: 'Còn' }), message({ id: 'a2', body: 'Đã xoá rồi', isDeleted: true })], hasMore: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    expect(await screen.findByText('Còn')).toBeTruthy();
    expect(screen.queryByText('Đã xoá rồi')).toBeNull();
    expect(document.body.textContent).not.toMatch(/thu hồi/i);
  });

  it('gửi tin: gọi API kèm người được nhắc và hiện tin vừa gửi', async () => {
    const sent = message({ id: 'a3', body: 'Cảm ơn @Nguyễn An', mentions: [AN], createdBy: ME });
    api.send.mockResolvedValue({ message: sent, droppedMentions: [] });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Em gửi rồi');
    const box = screen.getByLabelText('Nhập tin nhắn trao đổi công việc') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '@Ng', selectionStart: 3 } });
    const option = await screen.findByRole('option', { name: /Nguyễn An/ });
    fireEvent.mouseDown(option);
    fireEvent.change(box, { target: { value: `${box.value}Cảm ơn`, selectionStart: box.value.length + 6 } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(api.send.mock.calls[0]![0]).toBe('w1');
    expect(api.send.mock.calls[0]![1]).toContain('@Nguyễn An');
    expect(api.send.mock.calls[0]![2]).toEqual([AN]);
    expect(await screen.findByText(/Cảm ơn/)).toBeTruthy();
  });

  it('menu tin (menu dùng chung): chỉ tin của mình có Thu hồi; Sửa tin chỉ trong 15 phút', async () => {
    api.thread.mockResolvedValue({
      messages: [
        message({ id: 'o1', body: 'Tin của người khác' }),
        message({ id: 'm1', body: 'Tin mới của tôi', createdBy: ME, createdAt: minutesAgo(3) }),
        message({ id: 'm2', body: 'Tin cũ của tôi', createdBy: ME, createdAt: minutesAgo(40) }),
      ],
      hasMore: false,
    });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Tin của người khác');
    const labels = (text: string) => {
      fireEvent.contextMenu(screen.getByText(text), { clientX: 10, clientY: 10 });
      const items = within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' })).getAllByRole('menuitem').map((item) => item.children[1]?.textContent);
      fireEvent.keyDown(window, { key: 'Escape' });
      return items;
    };
    expect(labels('Tin của người khác')).not.toContain('Thu hồi');
    expect(labels('Tin mới của tôi')).toEqual(expect.arrayContaining(['Sửa tin', 'Thu hồi']));
    expect(labels('Tin cũ của tôi')).not.toContain('Sửa tin');
    expect(labels('Tin cũ của tôi')).toContain('Thu hồi');
    // Không có Lưu / Xoá chỉ ở phía tôi / Đánh dấu chưa đọc (trao đổi công việc chưa có các thao tác này).
    expect(labels('Tin của người khác')).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Ghim tin nhắn', 'Nhắc hẹn']);
  });

  it('xoá tin: sau khi xác nhận tin biến mất ngay khỏi khung', async () => {
    api.remove.mockResolvedValue(message({ id: 'a2', isDeleted: true }));
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Em gửi rồi');
    fireEvent.contextMenu(screen.getByText('Em gửi rồi'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Thu hồi/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Thu hồi tin nhắn?' })).getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('a2'));
    await waitFor(() => expect(screen.queryByText('Em gửi rồi')).toBeNull());
    // Xoá là biến mất luôn: không để lại dòng "đã thu hồi".
    expect(document.body.textContent).not.toMatch(/đã được thu hồi|đã thu hồi/i);
  });

  it('sửa tin của mình: nạp nội dung vào ô soạn, lưu gọi API sửa và hiện (đã sửa)', async () => {
    api.edit.mockResolvedValue(message({ id: 'a2', body: 'Em gửi lại rồi', createdBy: ME, createdAt: minutesAgo(2), isEdited: true }));
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Em gửi rồi');
    fireEvent.contextMenu(screen.getByText('Em gửi rồi'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Sửa tin/ }));
    const box = screen.getByLabelText('Nhập tin nhắn trao đổi công việc') as HTMLTextAreaElement;
    expect(box.value).toBe('Em gửi rồi');
    fireEvent.change(box, { target: { value: 'Em gửi lại rồi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu tin đã sửa' }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith('a2', 'Em gửi lại rồi', []));
    expect(await screen.findByText(/đã sửa/)).toBeTruthy();
  });
});

describe('WorkThreadView: không có nút chi tiết trên đầu khung chat', () => {
  // Trợ lý chỉ có MỘT nút xem chi tiết: biểu tượng ở dòng công việc trong danh sách; đóng bằng X của khung chi tiết.
  it.each([
    ['chat web thường', undefined],
    ['trong trợ lý, khung đang ẩn', { openId: null }],
    ['trong trợ lý, đang hiện chi tiết công việc này', { openId: 'w1' }],
  ])('%s', async (_name, detail) => {
    mockWorkDetail = detail ? { ...detail, toggle: mockToggleDetail } : undefined;
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(screen.queryByRole('button', { name: /chi tiết/i })).toBeNull();
  });
});


describe('WorkThreadView: tin mới nhất luôn hiện (bám đáy như chat với khách)', () => {
  const sized = (element: HTMLElement, size: { scrollHeight: number; clientHeight: number }) => {
    let top = 0;
    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => size.scrollHeight });
    Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => size.clientHeight });
    Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
    return { top: () => top, scrollTo: (value: number) => { top = value; fireEvent.scroll(element); } };
  };

  it('đang ở cuối: ảnh tải xong hoặc ô soạn cao lên (khung tin thấp đi) thì kéo lại xuống cuối; đang đọc tin cũ thì đứng yên', async () => {
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    expect(await screen.findByText('Ai gửi chứng từ chưa?')).toBeTruthy();
    const list = screen.getByRole('log', { name: 'Tin nhắn' });
    const size = { scrollHeight: 1000, clientHeight: 400 };
    const box = sized(list, size);
    box.scrollTo(600);
    const img = document.createElement('img');
    list.appendChild(img);
    size.scrollHeight = 1300;
    fireEvent.load(img);
    expect(box.top()).toBe(1300);
    box.scrollTo(900);
    size.clientHeight = 340;
    fireEvent(window, new Event('resize'));
    expect(box.top()).toBe(1300);
    box.scrollTo(100);
    size.scrollHeight = 1600;
    fireEvent.load(img);
    expect(box.top()).toBe(100);
  });
});
