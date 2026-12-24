/** @jest-environment jsdom */
import type { ChatMessageView } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CHAT_ITEM_LONG_PRESS_MS, ChatConversationItem, ChatFileChips, ChatImageGrid, ChatThreadFrame, ChatThreadHeader } from './chat-kit';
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

  it('dòng không có `menu`: như cũ, không có nút "…" và chuột phải để trình duyệt xử lý', () => {
    render(<ChatConversationItem avatar={<span />} title="Công ty A" onOpen={jest.fn()} />);
    expect(screen.queryByRole('button', { name: /Tuỳ chọn cuộc trò chuyện/ })).toBeNull();
    const row = screen.getByRole('listitem');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    row.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('dòng có `menu`: nút "…", chuột phải và nhấn giữ đều mở menu (Esc đóng); nhấn giữ không mở cuộc trò chuyện', () => {
    jest.useFakeTimers();
    try {
      const onOpen = jest.fn();
      const pin = jest.fn();
      const menu = jest.fn(() => [{ id: 'pin', label: 'Ghim hội thoại', onSelect: pin }]);
      render(<ChatConversationItem avatar={<span />} title="Công ty A" onOpen={onOpen} menu={menu} />);
      fireEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Công ty A' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
      expect(pin).toHaveBeenCalled();
      expect(screen.queryByRole('menu')).toBeNull();

      fireEvent.contextMenu(screen.getByRole('listitem'), { clientX: 40, clientY: 50 });
      expect(screen.getByRole('menu', { name: 'Tuỳ chọn Công ty A' })).toBeTruthy();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();

      // Nhấn giữ: menu mở sau ~0,5 giây; cú bấm khi nhấc tay không mở cuộc trò chuyện. Kéo ngón tay (cuộn) thì không mở.
      const row = screen.getByRole('listitem');
      fireEvent.touchStart(row, { touches: [{ clientX: 20, clientY: 20 }] });
      fireEvent.touchMove(row, { touches: [{ clientX: 20, clientY: 60 }] });
      act(() => jest.advanceTimersByTime(CHAT_ITEM_LONG_PRESS_MS + 50));
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.touchStart(row, { touches: [{ clientX: 20, clientY: 20 }] });
      act(() => jest.advanceTimersByTime(CHAT_ITEM_LONG_PRESS_MS + 50));
      expect(screen.getByRole('menu')).toBeTruthy();
      fireEvent.touchEnd(row);
      fireEvent.click(screen.getByRole('button', { name: /^Công ty A/ }));
      expect(onOpen).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /^Công ty A/ }));
      expect(onOpen).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('dòng: chấm "Đã đánh dấu chưa đọc", nháp "Chưa gửi" thay giờ và xem trước, tên gợi nhớ có chú thích tên thật', () => {
    render(<ChatConversationItem avatar={<span />} title="Chị Lan kế toán" titleHint="Chị Lan kế toán (Công ty A)" time="09:42" preview="Bạn: Cảm ơn" markedUnread draft="Em gửi lại sau" onOpen={jest.fn()} />);
    expect(screen.getByRole('img', { name: 'Đã đánh dấu chưa đọc' })).toBeTruthy();
    expect(screen.getByText('Chưa gửi')).toBeTruthy();
    expect(screen.getByText('Em gửi lại sau')).toBeTruthy();
    expect(screen.queryByText('09:42')).toBeNull();
    expect(screen.getByTitle('Chị Lan kế toán (Công ty A)')).toBeTruthy();
  });

  it('khung chat nhận tệp kéo thả ở bất kỳ đâu (onDropFiles), có chỉ báo khi đang kéo; tắt thì không nhận', () => {
    const onDropFiles = jest.fn();
    const file = new File(['x'], 'bao-gia.pdf', { type: 'application/pdf' });
    const transfer = { types: ['Files'], files: [file], dropEffect: 'none' };
    const { rerender } = render(<ChatThreadFrame label="Hội thoại A" onDropFiles={onDropFiles}><p>Tin</p></ChatThreadFrame>);
    const frame = screen.getByRole('region', { name: 'Hội thoại A' });
    fireEvent.dragEnter(frame, { dataTransfer: transfer });
    expect(screen.getByText('Thả để đính kèm vào tin nhắn')).toBeTruthy();
    fireEvent.drop(frame, { dataTransfer: transfer });
    expect(onDropFiles).toHaveBeenCalledWith([file]);
    expect(screen.queryByText('Thả để đính kèm vào tin nhắn')).toBeNull();
    rerender(<ChatThreadFrame label="Hội thoại A" onDropFiles={onDropFiles} dropDisabled><p>Tin</p></ChatThreadFrame>);
    fireEvent.drop(screen.getByRole('region', { name: 'Hội thoại A' }), { dataTransfer: transfer });
    expect(onDropFiles).toHaveBeenCalledTimes(1);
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
