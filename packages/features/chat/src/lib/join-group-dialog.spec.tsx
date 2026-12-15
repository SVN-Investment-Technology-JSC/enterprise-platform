/** @jest-environment jsdom */
import type { ChatConversationView, ChatJoinPreview } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { chatApi } from './chat-api';
import { JoinGroupDialog } from './join-group-dialog';

jest.mock('./chat-api', () => ({ chatApi: { joinPreview: jest.fn(), joinByLink: jest.fn(), conversation: jest.fn() } }));
const api = chatApi as jest.Mocked<typeof chatApi>;
const TOKEN = 'abcdefghijklmnop1234';

const preview = (over: Partial<ChatJoinPreview> = {}): ChatJoinPreview => ({
  conversationId: 'g1',
  title: 'Nhóm dự án',
  memberCount: 12,
  avatarVersion: null,
  joined: false,
  pending: false,
  requiresApproval: false,
  ...over,
});
const group = { id: 'g1', kind: 'group', title: 'Nhóm dự án' } as ChatConversationView;

beforeEach(() => jest.clearAllMocks());

describe('Tham gia nhóm bằng liên kết', () => {
  it('xem trước nhóm rồi tham gia: mở cuộc vừa vào và đóng hộp', async () => {
    api.joinPreview.mockResolvedValue(preview());
    api.joinByLink.mockResolvedValue({ status: 'joined', conversation: group });
    const onJoined = jest.fn();
    const onClose = jest.fn();
    render(<JoinGroupDialog token={TOKEN} onJoined={onJoined} onClose={onClose} />);
    expect(await screen.findByText('Nhóm dự án')).toBeTruthy();
    expect(screen.getByText('12 thành viên')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tham gia nhóm' }));
    });
    expect(api.joinByLink).toHaveBeenCalledWith(TOKEN);
    expect(onJoined).toHaveBeenCalledWith(group);
    expect(onClose).toHaveBeenCalled();
  });

  it('nhóm bật duyệt thành viên mới: nút "Gửi yêu cầu", gửi xong báo chờ duyệt', async () => {
    api.joinPreview.mockResolvedValue(preview({ requiresApproval: true }));
    api.joinByLink.mockResolvedValue({ status: 'pending', conversation: null });
    const onJoined = jest.fn();
    render(<JoinGroupDialog token={TOKEN} onJoined={onJoined} onClose={jest.fn()} />);
    const send = await screen.findByRole('button', { name: 'Gửi yêu cầu' });
    await act(async () => {
      fireEvent.click(send);
    });
    expect(screen.getByText('Đã gửi yêu cầu, chờ trưởng nhóm hoặc phó nhóm duyệt.')).toBeTruthy();
    expect(onJoined).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Gửi yêu cầu' })).toBeNull();
  });

  it('đã là thành viên: nút "Mở nhóm"; liên kết hết hiệu lực: báo lỗi của máy chủ', async () => {
    api.joinPreview.mockResolvedValueOnce(preview({ joined: true }));
    api.conversation.mockResolvedValue(group);
    const onJoined = jest.fn();
    const { unmount } = render(<JoinGroupDialog token={TOKEN} onJoined={onJoined} onClose={jest.fn()} />);
    const open = await screen.findByRole('button', { name: 'Mở nhóm' });
    await act(async () => {
      fireEvent.click(open);
    });
    expect(onJoined).toHaveBeenCalledWith(group);
    unmount();
    api.joinPreview.mockRejectedValueOnce(new Error('Liên kết mời không còn hiệu lực.'));
    render(<JoinGroupDialog token={TOKEN} onJoined={jest.fn()} onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Liên kết mời không còn hiệu lực.');
  });
});
