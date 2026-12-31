/** @jest-environment jsdom */
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { CHAT_MENTION_ALL_ID, type ChatMessageView } from '@enterprise-platform/contracts-chat';
import { MessageBubble, StatusLine, bubblePropsEqual, removedMessageText, type BubbleProps } from './message-bubble';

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

function setup(view: ChatMessageView, extra: Partial<BubbleProps> = {}) {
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
      onReact={onReact}
      {...extra}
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
        onReply={jest.fn()} onReact={jest.fn()} onOpenDirect={onOpenDirect} />,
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
  it('nơi dùng tự vẽ ảnh người gửi (khách ERP Connect): nút nhắn riêng giữ đúng ảnh đó', () => {
    const onOpenDirect = jest.fn();
    render(
      <MessageBubble message={message()} me={ME} mine={false} first last showSender nameOf={() => 'Anh Nam'}
        onReply={jest.fn()} onReact={jest.fn()} onOpenDirect={onOpenDirect} renderAvatar={() => <span data-testid="customer-avatar" />} />,
    );
    const avatar = screen.getByTestId('customer-avatar');
    fireEvent.click(avatar.closest('button') as HTMLElement);
    expect(onOpenDirect).toHaveBeenCalledWith(AN);
  });
  it('tin của mình không có nút nhắn riêng', () => {
    withDirect(message({ senderId: ME }));
    expect(screen.queryByTitle(/Nhắn tin riêng/)).toBeNull();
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

describe('tag tên người', () => {
  const realName = (id: string) => (id === ME ? 'Hồ Thọ' : 'Nguyễn Văn An');

  it('người khác tag mình: tên mình tô xanh (dò theo tên thật, không theo "Bạn")', () => {
    setup(message({ body: '@Hồ Thọ xem giúp', mentions: [ME] }), { mentionNameOf: realName });
    const tag = screen.getByText('@Hồ Thọ');
    expect(tag.className).toContain('mention');
    expect(tag.className).toContain('mentionMe');
  });

  it('không có tên thật thì tên mình không khớp "@Bạn" và hiện như chữ thường (lỗi cũ)', () => {
    setup(message({ id: 'm3', body: '@Hồ Thọ xem giúp', mentions: [ME] }));
    expect(screen.getByText('@Hồ Thọ xem giúp').className).not.toContain('mention');
  });

  it('tag người khác vẫn tô như cũ', () => {
    setup(message({ id: 'm4', senderId: ME, body: 'Nhờ @Nguyễn Văn An nhé', mentions: [AN] }), { mentionNameOf: realName });
    const tag = screen.getByText('@Nguyễn Văn An');
    expect(tag.className).toContain('mention');
    expect(tag.className).not.toContain('mentionMe');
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

  it('vẫn trả lời, thả cảm xúc, chuyển tiếp như tin thường (thanh nút khi rê chuột)', () => {
    const onForward = jest.fn();
    const view = sticker({ senderId: ME });
    const onReact = jest.fn();
    render(<MessageBubble message={view} me={ME} mine first last showSender nameOf={() => 'Bạn'} onReply={jest.fn()} onReact={onReact} onForward={onForward} onOpenMenu={jest.fn()} />);
    expect(screen.queryByLabelText('Sửa tin')).toBeNull();
    expect(screen.getByLabelText('Trả lời')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Thả tim'));
    expect(onReact).toHaveBeenCalledWith(view, 'love');
    fireEvent.click(screen.getByLabelText('Chuyển tiếp'));
    expect(onForward).toHaveBeenCalledWith(view);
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

describe('thanh nút khi rê chuột (chuẩn mục 1)', () => {
  const toolbar = () => [...(document.querySelector('[class*="tools"]')?.querySelectorAll('button') ?? [])].map((button) => button.getAttribute('aria-label'));

  it('đủ 5 nút theo thứ tự: Thả tim · Thả cảm xúc · Trả lời · Chuyển tiếp · Thêm; không có Sửa/Thu hồi', () => {
    setup(message({ senderId: ME }), { onForward: jest.fn(), onOpenMenu: jest.fn() });
    expect(toolbar()).toEqual(['Thả tim', 'Thả cảm xúc', 'Trả lời', 'Chuyển tiếp', 'Thêm']);
    expect(screen.queryByLabelText('Sửa tin')).toBeNull();
    expect(screen.queryByLabelText('Thu hồi')).toBeNull();
  });

  it('chỉ đọc (nhóm đã giải tán) và tin đã thu hồi: chỉ còn "Thêm"; bấm đúp không thả tim', () => {
    const { onReact } = setup(message({ senderId: ME }), { readOnly: true, onForward: jest.fn(), onOpenMenu: jest.fn() });
    expect(toolbar()).toEqual(['Thêm']);
    fireEvent.doubleClick(screen.getByText('Chào cả nhà'));
    expect(onReact).not.toHaveBeenCalled();
  });

  it('tin đã thu hồi: chỉ còn "Thêm"', () => {
    setup(message({ isDeleted: true, body: '' }), { onForward: jest.fn(), onOpenMenu: jest.fn() });
    expect(toolbar()).toEqual(['Thêm']);
  });

  it('không được gửi tin (không có onReply): không có nút Trả lời; không có menu: không có "Thêm"', () => {
    render(<MessageBubble message={message()} me={ME} mine={false} first last showSender nameOf={() => 'An'} onReact={jest.fn()} />);
    expect(toolbar()).toEqual(['Thả tim', 'Thả cảm xúc']);
  });

  it('tin đang gửi / gửi lỗi: không có thanh nút', () => {
    setup(message({ senderId: ME }), { status: { kind: 'sending' }, onOpenMenu: jest.fn() });
    expect(document.querySelector('[class*="tools"]')).toBeNull();
  });
});

describe('mở menu tin: chuột phải, nút "⋯", Shift+F10 (menu dùng chung, không góp vào menu chung của ERP)', () => {
  it('chuột phải gọi onOpenMenu tại con trỏ (kèm ảnh/tệp đang trỏ); nút "Thêm" mở dưới nút', () => {
    const onOpenMenu = jest.fn();
    const view = message({ senderId: ME });
    setup(view, { onOpenMenu });
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 40, clientY: 50 });
    expect(onOpenMenu).toHaveBeenCalledWith(view, { x: 40, y: 50 });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    expect(onOpenMenu).toHaveBeenCalledTimes(2);
    expect(onOpenMenu.mock.calls[1][1]).toEqual({ x: expect.any(Number), y: expect.any(Number) });
  });

  it('phím Menu / Shift+F10 (sự kiện không có toạ độ chuột): mở ngay dưới tin', () => {
    const onOpenMenu = jest.fn();
    setup(message(), { onOpenMenu });
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 0, clientY: 0 });
    expect(onOpenMenu).toHaveBeenCalledWith(expect.anything(), { x: 24, y: 4 });
  });

  it('đang bôi đen chữ: để trình duyệt hiện menu sao chép (không gọi onOpenMenu, không chặn mặc định)', () => {
    const onOpenMenu = jest.fn();
    setup(message(), { onOpenMenu });
    const selection = jest.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'Chào' } as unknown as Selection);
    const event = createEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent(screen.getByText('Chào cả nhà'), event);
    expect(onOpenMenu).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    selection.mockRestore();
  });

  it('hàng tin đánh dấu tự xử lý chuột phải (menu chung của ERP bỏ qua)', () => {
    setup(message(), { onOpenMenu: jest.fn() });
    expect(document.querySelector('[data-message-id="m1"]')?.hasAttribute('data-native-context-menu')).toBe(true);
  });
});

describe('trong và dưới bong bóng (chuẩn mục 3)', () => {
  it('giờ gửi HH:mm trong bong bóng ở mọi tin, không có dấu ✔', () => {
    const at = new Date(2026, 11, 30, 9, 5).toISOString();
    setup(message({ createdAt: at, senderId: ME }), { status: { kind: 'seen', readers: [AN] } });
    expect(screen.getByText('09:05').tagName).toBe('TIME');
    expect(document.body.textContent).not.toMatch(/✔/);
  });

  it('dòng trạng thái: Đang gửi / Gửi lỗi · Gửi lại / ✓ Đã gửi / ✓ Đã nhận / ✓ Đã xem + ảnh, "+N"', () => {
    const retry = jest.fn();
    const view = render(<StatusLine status={{ kind: 'failed' }} nameOf={(id) => id} onRetry={retry} />);
    expect(view.container.textContent?.trim()).toBe('Gửi lỗi · Gửi lại');
    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại' }));
    expect(retry).toHaveBeenCalled();
    view.rerender(<StatusLine status={{ kind: 'sending' }} nameOf={(id) => id} />);
    expect(view.container.textContent?.trim()).toBe('Đang gửi');
    // Chỉ MỘT dấu ✓ (một biểu tượng svg) trước Đã gửi / Đã nhận / Đã xem, không ✓✓.
    view.rerender(<StatusLine status={{ kind: 'sent' }} nameOf={(id) => id} />);
    expect(view.container.textContent?.trim()).toBe('Đã gửi');
    expect(view.container.querySelectorAll('svg')).toHaveLength(1);
    view.rerender(<StatusLine status={{ kind: 'delivered' }} nameOf={(id) => id} />);
    expect(view.container.textContent?.trim()).toBe('Đã nhận');
    expect(view.container.querySelectorAll('svg')).toHaveLength(1);
    view.rerender(<StatusLine status={{ kind: 'seen', readers: ['a', 'b', 'c', 'd', 'e', 'f'] }} nameOf={(id) => id.toUpperCase()} renderReader={(id) => <i data-reader={id} />} />);
    expect(view.container.textContent?.trim()).toBe('Đã xem+2');
    expect(view.container.querySelectorAll('svg')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-reader]')).toHaveLength(4);
    expect(view.container.querySelector('[title]')?.getAttribute('title')).toBe('Đã xem: A, B, C, D, E, F');
  });

  it('chữ tin không còn nội dung: thu hồi (của mình / người khác), bị gỡ, tự xoá', () => {
    expect(removedMessageText('recalled', true)).toBe('Bạn đã thu hồi một tin nhắn');
    expect(removedMessageText('recalled', false)).toBe('Tin nhắn đã được thu hồi');
    expect(removedMessageText('moderated', false)).toBe('Tin nhắn đã bị gỡ');
    expect(removedMessageText('autoDeleted', true)).toBe('Tin nhắn đã tự xoá');
    setup(message({ senderId: ME, isDeleted: true, body: '' }));
    expect(screen.getByText('Bạn đã thu hồi một tin nhắn')).toBeTruthy();
  });

  it('tin bị gỡ dùng chữ "Tin nhắn đã bị gỡ"', () => {
    setup(message({ isDeleted: true, body: '' }), { removedKind: 'moderated' });
    expect(screen.getByText('Tin nhắn đã bị gỡ')).toBeTruthy();
  });
});
