import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ChatConversationView, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { parseCallCard, type CallCard } from '../call-card';
import { CallCardView } from './call-card';

const mockStart = jest.fn();
let mockStarter: { busy: boolean; start: jest.Mock } | null = null;
jest.mock('./call-button', () => ({ useCallStarter: () => mockStarter }));

const ME = 'user-me';
const PEER = 'user-peer';
const conversation = (over: Partial<ChatConversationView> = {}) => ({ id: 'conv-1', kind: 'direct', ...over }) as ChatConversationView;
const message = (senderId = PEER) => ({ id: 'k', senderId, createdAt: '2026-12-05T03:05:00.000Z' }) as ChatMessageView;
const card = (over: Record<string, unknown> = {}): CallCard =>
  parseCallCard({
    media: 'video',
    initiatorId: PEER,
    answeredAt: null,
    endedAt: '2026-12-05T03:01:00.000Z',
    endReason: 'timeout',
    participants: [{ userId: PEER, status: 'left' }, { userId: ME, status: 'missed' }],
    ...over,
  }) as CallCard;

beforeEach(() => {
  mockStart.mockReset();
  mockStarter = { busy: false, start: mockStart };
});
afterEach(() => cleanup());

describe('CallCardView', () => {
  it('cuộc gọi nhỡ của người nhận: tiêu đề, dòng phụ, nút GỌI LẠI bắt đầu cuộc gọi cùng loại tới hội thoại', () => {
    render(<CallCardView message={message()} card={card()} me={ME} conversation={conversation()} title="Bình" />);
    expect(screen.getByText('Cuộc gọi nhỡ')).toBeTruthy();
    expect(screen.getByText('Cuộc gọi video')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gọi lại, cuộc gọi video' }));
    expect(mockStart).toHaveBeenCalledWith('conv-1', 'video', 'Bình');
  });

  it('gọi thoại: Gọi lại là gọi thoại; cuộc đã nhận hiện thời lượng', () => {
    render(
      <CallCardView
        message={message(ME)}
        card={card({ media: 'audio', initiatorId: ME, answeredAt: '2026-12-05T03:00:00.000Z', durationSeconds: 125, participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'left' }] })}
        me={ME}
        conversation={conversation()}
        title="Bình"
      />,
    );
    expect(screen.getByText('Cuộc gọi thoại đi')).toBeTruthy();
    expect(screen.getByText('2 phút 5 giây')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gọi lại, cuộc gọi thoại' }));
    expect(mockStart).toHaveBeenCalledWith('conv-1', 'audio', 'Bình');
  });

  it('nhóm: thêm chữ "nhóm"', () => {
    render(<CallCardView message={message()} card={card()} me={ME} conversation={conversation({ kind: 'group' })} title="Kho" />);
    expect(screen.getByText('Cuộc gọi video nhóm')).toBeTruthy();
  });

  it('đang bận: khoá nút Gọi lại, bấm không làm gì', () => {
    mockStarter = { busy: true, start: mockStart };
    render(<CallCardView message={message()} card={card()} me={ME} conversation={conversation()} title="Bình" />);
    const button = screen.getByRole('button', { name: /Gọi lại/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('trang không có cuộc gọi hoặc cuộc chung toàn công ty: vẫn hiện thẻ nhưng không có nút Gọi lại', () => {
    mockStarter = null;
    const view = render(<CallCardView message={message()} card={card()} me={ME} conversation={conversation()} title="Bình" />);
    expect(screen.getByText('Cuộc gọi nhỡ')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    view.unmount();
    mockStarter = { busy: false, start: mockStart };
    render(<CallCardView message={message()} card={card()} me={ME} conversation={conversation({ kind: 'company' })} title="Cả công ty" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('thẻ không có menu sửa/thu hồi/trả lời/chuyển tiếp (chỉ một nút duy nhất)', () => {
    render(<CallCardView message={message()} card={card()} me={ME} conversation={conversation()} title="Bình" />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
