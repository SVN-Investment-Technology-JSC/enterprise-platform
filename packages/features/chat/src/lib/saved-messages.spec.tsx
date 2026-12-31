/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatMessageView, ChatSavedMessagePage } from '@enterprise-platform/contracts-chat';
import { chatApi } from './chat-api';
import { ChatSavedMessagesDialog, chatSavedRow } from './saved-messages';

jest.mock('./chat-api', () => ({ chatApi: { savedMessages: jest.fn(), saveMessage: jest.fn() } }));

const api = chatApi as jest.Mocked<typeof chatApi>;
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const nameOf = (id: string) => (id === AN ? 'Nguyễn Văn An' : 'Hồ Thọ');

const message = (over: Partial<ChatMessageView> = {}): ChatMessageView => ({
  id: 'm1',
  conversationId: 'c1',
  senderId: AN,
  kind: 'text',
  body: 'Hợp đồng gửi anh',
  mentions: [],
  replyTo: null,
  attachments: [],
  reactions: [],
  systemEvent: null,
  clientId: null,
  isEdited: false,
  isDeleted: false,
  saved: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...over,
});

function page(items: ChatSavedMessagePage['items'], hasMore = false): ChatSavedMessagePage {
  return { items, hasMore, nextBefore: hasMore ? 'next-1' : null };
}

describe('Tin nhắn đã lưu của chat nội bộ (chuẩn mục 6)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('dòng: 1-1 lấy tên người kia, nhóm lấy tên nhóm; tin của mình ghi "Bạn"; tin chỉ có tệp ghi tên tệp', () => {
    const direct = chatSavedRow({ message: message(), conversationId: 'c1', conversationKind: 'direct', conversationTitle: null, peerUserId: AN, savedAt: '' }, ME, nameOf);
    expect(direct).toMatchObject({ conversationTitle: 'Nguyễn Văn An', senderName: 'Nguyễn Văn An', excerpt: 'Hợp đồng gửi anh' });
    const group = chatSavedRow(
      { message: message({ senderId: ME, body: '', attachments: [{ id: 'f', fileName: 'HD.pdf', contentType: 'application/pdf', sizeBytes: 1, isImage: false }] }), conversationId: 'g1', conversationKind: 'group', conversationTitle: 'Phòng Kế toán', peerUserId: null, savedAt: '' },
      ME,
      nameOf,
    );
    expect(group).toMatchObject({ conversationTitle: 'Phòng Kế toán', senderName: 'Bạn', excerpt: 'HD.pdf' });
  });

  it('bấm "Xem trong cuộc trò chuyện" mở đúng hội thoại và tin rồi đóng hộp; "Bỏ lưu" gỡ khỏi danh sách; có trang sau', async () => {
    api.savedMessages
      .mockResolvedValueOnce(page([{ message: message(), conversationId: 'c1', conversationKind: 'direct', conversationTitle: null, peerUserId: AN, savedAt: '' }], true))
      .mockResolvedValueOnce(page([{ message: message({ id: 'm2', body: 'Lịch họp thứ hai' }), conversationId: 'g1', conversationKind: 'group', conversationTitle: 'Phòng Kế toán', peerUserId: null, savedAt: '' }]));
    api.saveMessage.mockResolvedValue({ messageId: 'm1', saved: false, savedAt: null });
    const onOpen = jest.fn();
    const onClose = jest.fn();
    render(<ChatSavedMessagesDialog me={ME} nameOf={nameOf} onOpen={onOpen} onClose={onClose} />);
    expect(await screen.findByRole('dialog', { name: 'Tin nhắn đã lưu' })).toBeTruthy();
    expect(await screen.findByText('Hợp đồng gửi anh')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem thêm' }));
    expect(await screen.findByText('Lịch họp thứ hai')).toBeTruthy();
    expect(api.savedMessages).toHaveBeenLastCalledWith({ before: 'next-1' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ lưu' })[0]);
    await waitFor(() => expect(api.saveMessage).toHaveBeenCalledWith('m1', false));
    await waitFor(() => expect(screen.queryByText('Hợp đồng gửi anh')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Xem trong cuộc trò chuyện' }));
    expect(onClose).toHaveBeenCalled();
    expect(onOpen).toHaveBeenCalledWith('g1', 'm2');
  });

  it('chưa có tin nào: "Chưa có tin nhắn đã lưu."; lỗi tải: báo lỗi', async () => {
    api.savedMessages.mockResolvedValueOnce(page([]));
    const view = render(<ChatSavedMessagesDialog me={ME} nameOf={nameOf} onOpen={jest.fn()} onClose={jest.fn()} />);
    expect(await screen.findByText('Chưa có tin nhắn đã lưu.')).toBeTruthy();
    view.unmount();
    api.savedMessages.mockRejectedValueOnce(new Error('Máy chủ đang bận.'));
    render(<ChatSavedMessagesDialog me={ME} nameOf={nameOf} onOpen={jest.fn()} onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Máy chủ đang bận.');
  });
});
