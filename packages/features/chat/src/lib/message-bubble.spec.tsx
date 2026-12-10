/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { CHAT_MENTION_ALL_ID, type ChatMessageView } from '@enterprise-platform/contracts-chat';
import { MessageBubble, bubblePropsEqual, type BubbleProps } from './message-bubble';

jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));
jest.mock('./chat-api', () => ({ chatApi: { people: jest.fn(async () => ({ people: [] })) } }));

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

function message(over: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: 'm1',
    conversationId: 'c1',
    senderId: AN,
    kind: 'text',
    body: 'Chào cả nhà',
    mentions: [],
    replyTo: null,
    attachments: [],
    reactions: [],
    systemEvent: null,
    clientId: null,
    isEdited: false,
    isDeleted: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  };
}

function setup(view: ChatMessageView) {
  const onReact = jest.fn();
  render(
    <MessageBubble
      message={view}
      me={ME}
      mine={view.senderId === ME}
      first
      last
      showSender
      nameOf={(id) => (id === ME ? 'Bạn' : 'Nguyễn Văn An')}
      onReply={jest.fn()}
      onEdit={jest.fn()}
      onRecall={jest.fn()}
      onReact={onReact}
    />,
  );
  return { onReact };
}

describe('thả cảm xúc theo tin nhắn', () => {
  it('nút tim thả nhanh, bấm đúp vào tin cũng thả tim', () => {
    const view = message();
    const { onReact } = setup(view);
    fireEvent.click(screen.getByLabelText('Thả tim'));
    expect(onReact).toHaveBeenLastCalledWith(view, 'love');
    fireEvent.doubleClick(screen.getByText('Chào cả nhà'));
    expect(onReact).toHaveBeenCalledTimes(2);
    expect(onReact).toHaveBeenLastCalledWith(view, 'love');
  });

  it('đã thả tim rồi thì bấm lại là bỏ; chọn cảm xúc khác từ bảng chọn', () => {
    const view = message({ reactions: [{ reaction: 'love', userIds: [ME, AN] }] });
    const { onReact } = setup(view);
    expect(screen.getByTitle('Yêu thích: Bạn, Nguyễn Văn An').textContent).toBe('2');
    fireEvent.click(screen.getByLabelText('Bỏ thả tim'));
    expect(onReact).toHaveBeenLastCalledWith(view, null);
    fireEvent.click(screen.getByLabelText('Thả cảm xúc'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Haha' }));
    expect(onReact).toHaveBeenLastCalledWith(view, 'haha');
  });

  it('tin đã thu hồi không thả được cảm xúc', () => {
    const { onReact } = setup(message({ isDeleted: true, body: '' }));
    expect(screen.queryByLabelText('Thả tim')).toBeNull();
    fireEvent.doubleClick(screen.getByText('Tin nhắn đã được thu hồi'));
    expect(onReact).not.toHaveBeenCalled();
  });
});

describe('nhắn riêng từ avatar và tên người gửi', () => {
  function withDirect(view: ChatMessageView) {
    const onOpenDirect = jest.fn();
    render(
      <MessageBubble message={view} me={ME} mine={view.senderId === ME} first last showSender nameOf={(id) => (id === ME ? 'Bạn' : 'Nguyễn Văn An')}
        onReply={jest.fn()} onEdit={jest.fn()} onRecall={jest.fn()} onReact={jest.fn()} onOpenDirect={onOpenDirect} />,
    );
    return onOpenDirect;
  }
  it('bấm avatar hoặc tên của người khác mở chat 1-1; tin của mình thì không có', () => {
    const open = withDirect(message());
    fireEvent.click(screen.getAllByTitle('Nhắn tin riêng với Nguyễn Văn An')[0]);
    fireEvent.click(screen.getAllByTitle('Nhắn tin riêng với Nguyễn Văn An')[1]);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith(AN);
  });
  it('tin của mình không có nút nhắn riêng; menu chuột phải có đủ thao tác', () => {
    withDirect(message({ senderId: ME }));
    expect(screen.queryByTitle(/Nhắn tin riêng/)).toBeNull();
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    expect(screen.getByRole('menuitem', { name: /Trả lời/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Thả cảm xúc/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Thu hồi/ })).toBeTruthy();
  });
});

describe('bubblePropsEqual (để memo có tác dụng)', () => {
  const nameOf = (id: string) => id;
  const shared = message();
  const base = (over: Partial<BubbleProps> = {}): BubbleProps => ({
    message: shared,
    me: ME,
    mine: false,
    first: true,
    last: true,
    showSender: true,
    nameOf,
    onReply: () => undefined,
    onEdit: () => undefined,
    onRecall: () => undefined,
    onReact: () => undefined,
    ...over,
  });

  it('hàm xử lý mới ở mỗi lần vẽ không làm bong bóng vẽ lại', () => {
    const prev = base();
    const next = base({ onReply: () => undefined, onReact: () => undefined, onJump: undefined });
    expect(bubblePropsEqual(prev, next)).toBe(true);
  });

  it('có/mất hàm xử lý (ví dụ nút "Gửi lại" của tin lỗi) thì vẽ lại', () => {
    expect(bubblePropsEqual(base(), base({ onRetry: () => undefined }))).toBe(false);
    expect(bubblePropsEqual(base({ onRetry: () => undefined }), base())).toBe(false);
  });

  it('tin đổi, trạng thái gửi đổi (so theo nội dung) hoặc nameOf đổi (danh bạ tải xong) thì vẽ lại', () => {
    const view = shared;
    expect(bubblePropsEqual(base(), base())).toBe(true);
    expect(bubblePropsEqual(base({ message: view }), base({ message: { ...view, body: 'Khác' } }))).toBe(false);
    expect(bubblePropsEqual(base({ status: { kind: 'sending' } }), base({ status: { kind: 'sending' } }))).toBe(true);
    expect(bubblePropsEqual(base({ status: { kind: 'sending' } }), base({ status: { kind: 'failed' } }))).toBe(false);
    expect(bubblePropsEqual(base(), base({ nameOf: (id) => id.toUpperCase() }))).toBe(false);
  });
});

describe('thẻ @all', () => {
  it('tô nổi thẻ @all khi tin có id đặc biệt; tin không có id thì @all là chữ thường', () => {
    setup(message({ body: '@all họp lúc 9h', mentions: [CHAT_MENTION_ALL_ID] }));
    const tag = screen.getByText('@all');
    expect(tag.className).toContain('mentionAll');
    expect(tag.getAttribute('title')).toBe('Nhắc tất cả mọi người trong nhóm');
  });

  it('client cũ/tin không mang id đặc biệt: @all hiện như chữ thường', () => {
    setup(message({ id: 'm2', body: '@all họp lúc 9h', mentions: [] }));
    expect(screen.getByText('@all họp lúc 9h').className).not.toContain('mention');
  });
});

describe('tin chia sẻ vị trí', () => {
  const FALLBACK = 'Vị trí: Kho A\nhttps://www.google.com/maps?q=10.000000,20.000000';
  const loc = { lat: 10, lng: 20, accuracy: null, label: 'Kho A', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), liveUntil: null, endedAt: null, live: false, distanceMeters: 0 };

  it('hiện thẻ vị trí (bản đồ, mô tả) thay cho hai dòng chữ dự phòng của bản app cũ', () => {
    setup(message({ body: FALLBACK, location: loc }));
    expect(screen.getByText('Kho A')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Mở bản đồ/ })).toBeTruthy();
    expect(screen.queryByText(/https:\/\/www\.google\.com\/maps/)).toBeNull();
  });

  it('chữ người gửi tự nhập đi kèm vẫn hiện phía trên thẻ', () => {
    setup(message({ body: `Tôi đang ở kho\n${FALLBACK}`, location: loc }));
    expect(screen.getByText('Tôi đang ở kho')).toBeTruthy();
    expect(screen.getByText('Kho A')).toBeTruthy();
  });

  it('tin thường không có thẻ vị trí; tin vị trí đã thu hồi chỉ hiện dòng thu hồi', () => {
    setup(message({ body: 'Chào cả nhà' }));
    expect(screen.queryByRole('link', { name: /Mở bản đồ/ })).toBeNull();
  });
});

describe('tin nhãn dán', () => {
  const sticker = (over: Partial<ChatMessageView> = {}) => message({ body: '[Nhãn dán]', sticker: 'noto-1f602', ...over });

  it('hiện nhãn dán lớn không khung và giờ gửi, không hiện chữ dự phòng của bản app cũ', () => {
    setup(sticker());
    expect(screen.getByRole('img', { name: 'Nhãn dán' })).toBeTruthy();
    expect(screen.queryByText('[Nhãn dán]')).toBeNull();
    expect(document.querySelector('[data-sticker="noto-1f602"]')).not.toBeNull();
    expect(document.querySelector('[class*="stickerBubble"]')).not.toBeNull();
    expect(document.querySelector('[class*="stickerTime"]')).not.toBeNull();
  });

  it('vẫn trả lời, thả cảm xúc, chuyển tiếp và ghim như tin thường; không có Sửa, Sao chép nội dung, Tạo việc', () => {
    const onForward = jest.fn();
    const onPin = jest.fn();
    const onCopy = jest.fn();
    const onCreateTask = jest.fn();
    const view = sticker({ senderId: ME });
    const onReact = jest.fn();
    render(
      <MessageBubble
        message={view}
        me={ME}
        mine
        first
        last
        showSender
        nameOf={() => 'Bạn'}
        onReply={jest.fn()}
        onEdit={jest.fn()}
        onRecall={jest.fn()}
        onReact={onReact}
        onForward={onForward}
        onPin={onPin}
        onCopy={onCopy}
        onCreateTask={onCreateTask}
      />,
    );
    expect(screen.queryByLabelText('Sửa tin')).toBeNull();
    expect(screen.getByLabelText('Trả lời')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Thả tim'));
    expect(onReact).toHaveBeenCalledWith(view, 'love');
    fireEvent.click(screen.getByLabelText('Thêm'));
    expect(screen.getByRole('menuitem', { name: 'Chuyển tiếp' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Ghim tin nhắn' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Sao chép nội dung' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Tạo việc' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Sửa tin' })).toBeNull();
  });

  it('trả lời một tin: vẫn hiện trích dẫn phía trên nhãn dán', () => {
    setup(sticker({ replyTo: { id: 'r1', senderId: ME, excerpt: 'Tin gốc', isDeleted: false, hasAttachments: false } }));
    expect(screen.getByText('Tin gốc', { exact: false })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Nhãn dán' })).toBeTruthy();
  });

  it('đã thu hồi thì chỉ còn dòng thu hồi, không còn nhãn dán', () => {
    setup(sticker({ isDeleted: true, body: '', sticker: undefined }));
    expect(screen.getByText('Tin nhắn đã được thu hồi')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Nhãn dán' })).toBeNull();
  });
});
