/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkThreadView } from './work-thread-view';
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
    expect(screen.getByText('Trao đổi chung · Tư vấn đàm phán PPA')).toBeTruthy();
    expect(api.thread).toHaveBeenCalledWith('p1', null, null, 'project');
    expect(screen.getByRole('link', { name: /Mở công việc trong dự án/ }).getAttribute('href')).toBe('/modules/workspace?project=p1');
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

  it('chỉ tin của mình có nút Xoá; Sửa chỉ trong 15 phút', async () => {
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
    const row = (text: string) => screen.getByText(text).closest('[data-message-id]') as HTMLElement;
    expect(within(row('Tin của người khác')).queryByRole('button', { name: 'Xoá tin' })).toBeNull();
    expect(within(row('Tin mới của tôi')).getByRole('button', { name: 'Sửa tin' })).toBeTruthy();
    expect(within(row('Tin mới của tôi')).getByRole('button', { name: 'Xoá tin' })).toBeTruthy();
    expect(within(row('Tin cũ của tôi')).queryByRole('button', { name: 'Sửa tin' })).toBeNull();
    expect(within(row('Tin cũ của tôi')).getByRole('button', { name: 'Xoá tin' })).toBeTruthy();
  });

  it('xoá tin: sau khi xác nhận tin biến mất ngay khỏi khung', async () => {
    api.remove.mockResolvedValue(message({ id: 'a2', isDeleted: true }));
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Em gửi rồi');
    fireEvent.click(screen.getByRole('button', { name: 'Xoá tin' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('a2'));
    await waitFor(() => expect(screen.queryByText('Em gửi rồi')).toBeNull());
    expect(document.body.textContent).not.toMatch(/thu hồi/i);
  });

  it('sửa tin của mình: nạp nội dung vào ô soạn, lưu gọi API sửa và hiện (đã sửa)', async () => {
    api.edit.mockResolvedValue(message({ id: 'a2', body: 'Em gửi lại rồi', createdBy: ME, createdAt: minutesAgo(2), isEdited: true }));
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Em gửi rồi');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa tin' }));
    const box = screen.getByLabelText('Nhập tin nhắn trao đổi công việc') as HTMLTextAreaElement;
    expect(box.value).toBe('Em gửi rồi');
    fireEvent.change(box, { target: { value: 'Em gửi lại rồi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu tin đã sửa' }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith('a2', 'Em gửi lại rồi', []));
    expect(await screen.findByText(/đã sửa/)).toBeTruthy();
  });
});

describe('WorkThreadView: nút bật/tắt chi tiết công việc (chỉ trong trợ lý)', () => {
  it('chat web thường: không có nút', async () => {
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(screen.queryByRole('button', { name: /Chi tiết|Ẩn chi tiết/ })).toBeNull();
  });

  it('khung chi tiết đang ẩn: nút "Chi tiết"; bấm gọi toggle với công việc này', async () => {
    mockWorkDetail = { openId: null, toggle: mockToggleDetail };
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    const button = screen.getByRole('button', { name: 'Chi tiết' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(mockToggleDetail).toHaveBeenCalledWith('w1');
  });

  it('đang hiện chi tiết của chính công việc này: nút "Ẩn chi tiết"; hiện chi tiết việc khác thì vẫn là "Chi tiết"', async () => {
    mockWorkDetail = { openId: 'w1', toggle: mockToggleDetail };
    const first = render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(screen.getByRole('button', { name: 'Ẩn chi tiết' }).getAttribute('aria-pressed')).toBe('true');
    first.unmount();
    mockWorkDetail = { openId: 'w9', toggle: mockToggleDetail };
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(screen.getByRole('button', { name: 'Chi tiết' })).toBeTruthy();
  });

  it('chat chung của dự án (kênh project) không có công việc: không có nút', async () => {
    mockWorkDetail = { openId: null, toggle: mockToggleDetail };
    render(<WorkThreadView workItemId="p1" item={{ ...item, kind: 'project', workItemId: 'p1' }} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(screen.queryByRole('button', { name: /Chi tiết|Ẩn chi tiết/ })).toBeNull();
  });
});

