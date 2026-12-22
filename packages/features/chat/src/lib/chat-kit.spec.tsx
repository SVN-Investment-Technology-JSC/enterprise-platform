/** @jest-environment jsdom */
import type { ChatMessageView } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatConversationItem, ChatFileChips, ChatImageGrid, ChatThreadHeader } from './chat-kit';
import { MessageBubble } from './message-bubble';

jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));
const mockPeople = jest.fn(async () => ({ people: [] }));
jest.mock('./chat-api', () => ({ chatApi: { people: () => mockPeople() } }));

beforeAll(() => {
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = undefined;
});

const image = { id: 'a1', fileName: 'anh.jpg', contentType: 'image/jpeg', sizeBytes: 1000, isImage: true };

describe('Bộ khung chat (chat-kit) cho nơi dùng ngoài chat nội bộ', () => {
  it('dòng hội thoại: tên, giờ, xem trước, số chưa đọc, tắt thông báo; bấm thì mở', () => {
    const onOpen = jest.fn();
    render(<ChatConversationItem avatar={<span />} title="Công ty A" time="09:42" preview="Bạn: Cảm ơn" unread={3} muted onOpen={onOpen} />);
    expect(screen.getByLabelText('3 tin chưa đọc')).toBeTruthy();
    expect(screen.getByLabelText('Đã tắt thông báo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Công ty A/ }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('ảnh trong tin lấy URL từ nơi dùng (không gọi API tệp chat nội bộ); thẻ tệp có tên và dung lượng', async () => {
    const resolveUrl = jest.fn(async () => 'https://files.test/a1');
    const onOpen = jest.fn();
    const onFile = jest.fn();
    render(
      <>
        <ChatImageGrid attachments={[image]} resolveUrl={resolveUrl} onOpen={onOpen} />
        <ChatFileChips attachments={[{ id: 'f1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false }]} onOpen={onFile} />
      </>,
    );
    await waitFor(() => expect(screen.getByRole('img', { name: 'anh.jpg' }).getAttribute('src')).toBe('https://files.test/a1'));
    fireEvent.click(screen.getByRole('button', { name: 'Xem ảnh anh.jpg' }));
    expect(onOpen).toHaveBeenCalledWith(image, 'https://files.test/a1');
    fireEvent.click(screen.getByRole('button', { name: 'Mở bao-gia.pdf' }));
    expect(onFile).toHaveBeenCalled();
    expect(screen.getByText('2 KB')).toBeTruthy();
  });

  it('đầu khung: bấm tên mở thông tin hội thoại, có nút quay lại và nút của nơi dùng', () => {
    const onToggleInfo = jest.fn();
    const onBack = jest.fn();
    render(<ChatThreadHeader avatar={<span />} title="Hồ Thọ" subtitle="Công ty A" onToggleInfo={onToggleInfo} onBack={onBack} actions={<button type="button">Gọi</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Xem thông tin hội thoại Hồ Thọ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại danh sách' }));
    expect(onToggleInfo).toHaveBeenCalled();
    expect(onBack).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Gọi' })).toBeTruthy();
  });

  it('MessageBubble: "Đã xem" dùng ảnh do nơi dùng dựng (renderReaderAvatar), không tải danh bạ nhân viên', () => {
    mockPeople.mockClear();
    const message: ChatMessageView = { id: 'm1', conversationId: 'c1', senderId: 'me', kind: 'text', body: 'Chào', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: new Date().toISOString(), updatedAt: '' };
    render(
      <MessageBubble
        message={message}
        me="me"
        mine
        first
        last
        showSender={false}
        nameOf={(id) => (id === 'me' ? 'Bạn' : 'Hồ Thọ')}
        status={{ kind: 'seen', readers: ['staff-1'] }}
        onReply={jest.fn()}
        onEdit={jest.fn()}
        onRecall={jest.fn()}
        onReact={jest.fn()}
        renderAvatar={() => <span />}
        renderReaderAvatar={(id) => <span data-testid={`reader-${id}`} />}
      />,
    );
    expect(screen.getByText('Đã xem')).toBeTruthy();
    expect(screen.getByTestId('reader-staff-1')).toBeTruthy();
    expect(mockPeople).not.toHaveBeenCalled();
  });
});
