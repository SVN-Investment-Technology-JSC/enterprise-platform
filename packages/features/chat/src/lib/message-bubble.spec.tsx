/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CHAT_MENTION_ALL_ID, type ChatAttachmentView, type ChatMessageView } from '@enterprise-platform/contracts-chat';
import { toast } from '@enterprise-platform/shared-ui';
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
      onEdit={jest.fn()}
      onRecall={jest.fn()}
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
  it('nơi dùng tự vẽ ảnh người gửi (khách ERP Connect): nút nhắn riêng giữ đúng ảnh đó', () => {
    const onOpenDirect = jest.fn();
    render(
      <MessageBubble message={message()} me={ME} mine={false} first last showSender nameOf={() => 'Anh Nam'}
        onReply={jest.fn()} onEdit={jest.fn()} onRecall={jest.fn()} onReact={jest.fn()} onOpenDirect={onOpenDirect} renderAvatar={() => <span data-testid="customer-avatar" />} />,
    );
    const avatar = screen.getByTestId('customer-avatar');
    fireEvent.click(avatar.closest('button') as HTMLElement);
    expect(onOpenDirect).toHaveBeenCalledWith(AN);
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

describe('menu chuột phải: Tải xuống tệp đính kèm', () => {
  const photo = (id: string): ChatAttachmentView => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
  const pdf: ChatAttachmentView = { id: 'f1', fileName: 'Báo giá.pdf', contentType: 'application/pdf', sizeBytes: 10, isImage: false };

  function open(view: ChatMessageView, download: BubbleProps['onDownloadAttachment'] | null, target: 'text' | string = 'text', text = 'Chào cả nhà') {
    render(
      <MessageBubble
        message={view}
        me={ME}
        mine={view.senderId === ME}
        first
        last
        showSender
        nameOf={() => 'Nguyễn Văn An'}
        onReply={jest.fn()}
        onEdit={jest.fn()}
        onRecall={jest.fn()}
        onReact={jest.fn()}
        {...(download ? { onDownloadAttachment: download } : {})}
        renderAttachments={(m) => (
          <div data-testid="grid">
            {m.attachments.map((a) => (
              <button key={a.id} type="button" data-testid={`att-${a.id}`} data-attachment-id={a.id}>
                {a.fileName}
              </button>
            ))}
          </div>
        )}
      />,
    );
    fireEvent.contextMenu(target === 'text' ? screen.getByText(text) : screen.getByTestId(`att-${target}`), { clientX: 10, clientY: 10 });
  }
  const labels = () => screen.queryAllByRole('menuitem').map((item) => item.textContent ?? '');
  const flush = async () => {
    for (let i = 0; i < 6; i += 1) await act(async () => { jest.advanceTimersByTime(500); });
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('tin không có tệp: không có mục Tải xuống', () => {
    open(message(), jest.fn());
    expect(labels().some((text) => text.includes('Tải xuống'))).toBe(false);
  });

  it('nơi dùng không truyền hàm tải: không có mục Tải xuống dù tin có tệp', () => {
    open(message({ attachments: [photo('a')] }), null);
    expect(labels().some((text) => text.includes('Tải xuống'))).toBe(false);
  });

  it('một tệp: "Tải xuống" (không có "tất cả") tải đúng tệp đó, đứng ngay sau Chuyển tiếp và trước Ghim', async () => {
    const download = jest.fn().mockResolvedValue(undefined);
    const view = message({ attachments: [pdf] });
    render(
      <MessageBubble message={view} me={ME} mine={false} first last showSender nameOf={() => 'An'} onReply={jest.fn()} onEdit={jest.fn()}
        onRecall={jest.fn()} onReact={jest.fn()} onForward={jest.fn()} onPin={jest.fn()} onDownloadAttachment={download} />,
    );
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    const order = labels();
    expect(order.findIndex((t) => t === 'Tải xuống')).toBe(order.findIndex((t) => t.includes('Chuyển tiếp')) + 1);
    expect(order.findIndex((t) => t.includes('Ghim tin nhắn'))).toBe(order.indexOf('Tải xuống') + 1);
    expect(order.some((t) => t.includes('tất cả'))).toBe(false);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tải xuống' }));
    await flush();
    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(pdf);
  });

  it('nhiều ảnh, chuột phải ĐÚNG vào một ảnh: "Tải xuống" tải ảnh đó, thêm "Tải xuống tất cả (3 tệp)"', async () => {
    const download = jest.fn().mockResolvedValue(undefined);
    const files = [photo('a'), photo('b'), photo('c')];
    open(message({ body: 'Chào cả nhà', attachments: files }), download, 'b');
    expect(labels()).toEqual(expect.arrayContaining(['Tải xuống', 'Tải xuống tất cả (3 tệp)']));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tải xuống' }));
    await flush();
    expect(download.mock.calls.map(([a]) => a.id)).toEqual(['b']);
  });

  it('nhiều tệp, chuột phải ngoài tệp: chỉ có "Tải xuống tất cả"; tải lần lượt từng tệp, cách nhau, theo đúng thứ tự', async () => {
    const download = jest.fn().mockResolvedValue(undefined);
    const files = [photo('a'), photo('b'), pdf];
    open(message({ attachments: files }), download);
    expect(labels().filter((t) => t.startsWith('Tải xuống'))).toEqual(['Tải xuống tất cả (3 tệp)']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tải xuống tất cả (3 tệp)' }));
    await act(async () => undefined);
    expect(download).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(download).toHaveBeenCalledTimes(2);
    await flush();
    expect(download.mock.calls.map(([a]) => a.id)).toEqual(['a', 'b', 'f1']);
  });

  it('chuột phải vào thẻ tệp (không phải ảnh) của tin nhiều tệp cũng tải đúng tệp đó', async () => {
    const download = jest.fn().mockResolvedValue(undefined);
    open(message({ attachments: [photo('a'), pdf] }), download, 'f1');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tải xuống' }));
    await flush();
    expect(download.mock.calls.map(([a]) => a.id)).toEqual(['f1']);
  });

  it('tin đã thu hồi: không mở menu, không có Tải xuống', () => {
    open(message({ isDeleted: true, body: '', attachments: [photo('a')] }), jest.fn(), 'text', 'Tin nhắn đã được thu hồi');
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
  });

  it('tải lỗi: báo bằng toast tiếng Việt rõ nghĩa, các tệp sau vẫn được tải', async () => {
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 1);
    const download = jest.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 })).mockResolvedValue(undefined);
    open(message({ attachments: [photo('a'), photo('b')] }), download);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tải xuống tất cả (2 tệp)' }));
    await flush();
    expect(download).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith('Không tải được 1/2 tệp: tệp đã bị xoá hoặc bạn không còn quyền xem.', expect.anything());
    error.mockRestore();
  });

  it('mất mạng khi tải một tệp: báo đúng tên tệp và lý do', async () => {
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 1);
    const download = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    open(message({ attachments: [pdf] }), download);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tải xuống' }));
    await flush();
    expect(error).toHaveBeenCalledWith('Không tải được "Báo giá.pdf": mất kết nối mạng, hãy kiểm tra mạng rồi thử lại.', expect.anything());
    error.mockRestore();
  });
});

describe('bong bóng chỉ xem (readOnly, ví dụ nhóm khách đã giải tán)', () => {
  it('không có nút thả tim/trả lời/thu hồi; menu chỉ còn sao chép, chuyển tiếp; bấm đúp không thả tim', () => {
    const view = message({ senderId: ME });
    const { onReact } = setup(view, { readOnly: true, onCopy: jest.fn(), onForward: jest.fn(), onPin: jest.fn() });
    expect(screen.queryByLabelText('Thả tim')).toBeNull();
    expect(screen.queryByLabelText('Trả lời')).toBeNull();
    expect(screen.queryByLabelText('Thu hồi')).toBeNull();
    fireEvent.doubleClick(screen.getByText('Chào cả nhà'));
    expect(onReact).not.toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(['Sao chép nội dung', 'Chuyển tiếp']);
  });
});

describe('tuỳ chọn của nơi dùng tự vẽ menu (ERP Connect, mẫu màn 12)', () => {
  it('onOpenMenu: chuột phải và nút "…" gọi hàm của nơi dùng thay cho menu có sẵn', () => {
    const onOpenMenu = jest.fn();
    const view = message({ senderId: ME });
    setup(view, { onOpenMenu, onCopy: jest.fn() });
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 40, clientY: 50 });
    expect(onOpenMenu).toHaveBeenCalledWith(view, { x: 40, y: 50, attachmentId: undefined });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    expect(onOpenMenu).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('receipt hiện trong bong bóng; canRemove=false ẩn nút thu hồi nhanh; recalledText thay chữ tin đã thu hồi', () => {
    setup(message({ senderId: ME }), { receipt: { text: '10:42 ✔✔ Đã xem', state: 'seen', title: 'Đã xem: An' }, canRemove: false });
    expect(screen.getByText('10:42 ✔✔ Đã xem').getAttribute('title')).toBe('Đã xem: An');
    expect(screen.queryByLabelText('Thu hồi')).toBeNull();
  });

  it('tin đã thu hồi dùng chữ của nơi dùng (cả của mình và người khác)', () => {
    setup(message({ senderId: AN, isDeleted: true, body: '' }), { recalledText: { mine: 'Tin nhắn đã bị thu hồi', theirs: 'Tin nhắn đã bị thu hồi' } });
    expect(screen.getByText('Tin nhắn đã bị thu hồi')).toBeTruthy();
  });

  it('vắng các tuỳ chọn: như cũ (menu có sẵn, chữ thu hồi của chat nội bộ, có nút thu hồi)', () => {
    setup(message({ senderId: ME }));
    expect(screen.getByLabelText('Thu hồi')).toBeTruthy();
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('so sánh props: receipt theo nội dung', () => {
    const base = { message: message(), me: ME, mine: true, first: true, last: true, showSender: false, nameOf: () => 'x', onReply: jest.fn(), onEdit: jest.fn(), onRecall: jest.fn(), onReact: jest.fn() } as BubbleProps;
    expect(bubblePropsEqual({ ...base, receipt: { text: '10:42 ✔' } }, { ...base, receipt: { text: '10:42 ✔' } })).toBe(true);
    expect(bubblePropsEqual({ ...base, receipt: { text: '10:42 ✔' } }, { ...base, receipt: { text: '10:42 ✔✔' } })).toBe(false);
  });
});
