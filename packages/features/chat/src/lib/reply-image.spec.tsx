/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatAttachmentView, ChatMessageView, ChatReplyAttachment } from '@enterprise-platform/contracts-chat';
import { chatApi } from './chat-api';
import { MessageAttachments } from './attachments';
import { replyPreviewOf, replyQuoteLine } from './chat-model';
import { Composer } from './composer';
import { flashMessage } from './jump-to-message';
import { MessageBubble, type BubbleProps } from './message-bubble';
import { useMessageActionMenu } from './message-action-menu';

jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));
jest.mock('./chat-api', () => ({ chatApi: { people: jest.fn(async () => ({ people: [] })), attachmentUrl: jest.fn(), upload: jest.fn() } }));
jest.mock('./chat.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const urlOf = chatApi.attachmentUrl as jest.Mock;
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const NGOC = 'aaaaaaaa-0000-4000-8000-000000000002';
const nameOf = (id: string) => (id === ME ? 'Bạn' : 'Cao Khánh Ngọc');
const photo = (id: string): ChatAttachmentView => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
const pdf: ChatAttachmentView = { id: 'f1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 10, isImage: false };

function message(over: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: 'm1',
    conversationId: 'c1',
    senderId: NGOC,
    kind: 'text',
    body: '',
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

const album = message({ id: 'm-album', attachments: [photo('a'), photo('b'), photo('c')] });
const thumbUrl = jest.fn(async (attachment: ChatReplyAttachment) => `https://kho.test/thumb/${attachment.id}`);
/** Lưới ảnh tự vẽ (như trao đổi công việc / Connect): ô ảnh mang `data-attachment-id`. */
const grid = (m: ChatMessageView) => (
  <div>
    {m.attachments.map((a) => (
      <button key={a.id} type="button" data-attachment-id={a.id}>
        {a.fileName}
      </button>
    ))}
  </div>
);

/** Bong bóng + menu tin dùng chung (như khung chat thật); `replyPerAttachment`: nơi gửi được trả lời riêng một ảnh/tệp. */
function WithMenu({ view, extra, onReply, onJump, replyPerAttachment }: { view: ChatMessageView; extra: Partial<BubbleProps>; onReply: jest.Mock; onJump: jest.Mock; replyPerAttachment?: boolean }) {
  const menu = useMessageActionMenu({ meId: ME, onReply, ...(replyPerAttachment === false ? { replyPerAttachment: false } : {}) });
  return (
    <>
      <MessageBubble message={view} me={ME} mine={view.senderId === ME} first last showSender nameOf={nameOf} onReply={onReply} onReact={jest.fn()} onJump={onJump} onOpenMenu={menu.open} {...extra} />
      {menu.element}
    </>
  );
}

function bubble(view: ChatMessageView, extra: Partial<BubbleProps> = {}, replyPerAttachment?: boolean) {
  const props = { onReply: jest.fn(), onJump: jest.fn() };
  render(<WithMenu view={view} extra={extra} onReply={props.onReply} onJump={props.onJump} replyPerAttachment={replyPerAttachment} />);
  return props;
}

beforeEach(() => {
  jest.clearAllMocks();
  urlOf.mockImplementation(async (id: string) => ({ url: `https://kho.test/${id}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }));
});

describe('trích dẫn tin trả lời ảnh trong bong bóng', () => {
  it('trả lời ảnh thứ 2 của album: ảnh thu nhỏ đúng ảnh đó, tên người gửi, "Ảnh 2/3"; bấm thì tới tin gốc kèm mã ảnh', async () => {
    const reply = message({ id: 'm-reply', senderId: ME, body: 'cái này', replyTo: replyPreviewOf(album, 'b') });
    const { onJump } = bubble(reply, { replyThumbUrl: thumbUrl });
    const quote = screen.getByRole('button', { name: /Cao Khánh Ngọc/ });
    expect(within(quote).getByText('Ảnh 2/3')).toBeTruthy();
    await waitFor(() => expect(quote.querySelector('img')?.getAttribute('src')).toBe('https://kho.test/thumb/b'));
    expect(thumbUrl).toHaveBeenCalledWith(expect.objectContaining({ id: 'b', isImage: true }));
    fireEvent.click(quote);
    expect(onJump).toHaveBeenCalledWith('m-album', 'b');
  });

  it('lỗi user báo (album 6 ảnh, trả lời cả tin "cái này"): không còn ô trống mà có ảnh đầu + "Ảnh 1/6"; mặc định lấy ảnh qua API tệp chat', async () => {
    const six = message({ id: 'm-six', attachments: ['1', '2', '3', '4', '5', '6'].map(photo) });
    bubble(message({ id: 'm-r', senderId: ME, body: 'cái này', replyTo: replyPreviewOf(six, null) }));
    const quote = screen.getByRole('button', { name: /Cao Khánh Ngọc/ });
    expect(quote.textContent).toContain('Ảnh 1/6');
    await waitFor(() => expect(quote.querySelector('img')?.getAttribute('src')).toBe('https://kho.test/1'));
  });

  it('máy chủ cũ (excerpt rỗng, chỉ có hasAttachments): vẫn có chữ "Tệp đính kèm", không ô trống', () => {
    bubble(message({ id: 'old', body: 'ok', replyTo: { id: 'm-album', senderId: NGOC, excerpt: '', isDeleted: false, hasAttachments: true } }));
    expect(screen.getByText('Tệp đính kèm', { exact: false })).toBeTruthy();
  });

  it('tệp không phải ảnh: biểu tượng + tên tệp, không xin URL ảnh; ảnh kèm chữ: "Ảnh · chữ"', () => {
    const file = message({ id: 'm-file', body: '', attachments: [pdf] });
    bubble(message({ id: 'r1', body: 'nhận', replyTo: replyPreviewOf(file, 'f1') }), { replyThumbUrl: thumbUrl });
    const quote = screen.getByRole('button', { name: /bao-gia\.pdf/ });
    expect(quote.querySelector('img')).toBeNull();
    expect(quote.querySelector('[data-reply-attachment-id="f1"] svg')).not.toBeNull();
    expect(thumbUrl).not.toHaveBeenCalled();
    expect(replyQuoteLine(replyPreviewOf(message({ body: '  Xem   giúp ', attachments: [photo('x')] })))).toBe('Ảnh · Xem giúp');
  });

  it('tin gốc đã thu hồi: dòng thu hồi, không ảnh', () => {
    bubble(message({ id: 'r2', body: 'ừ', replyTo: replyPreviewOf({ ...album, isDeleted: true }, 'b') }), { replyThumbUrl: thumbUrl });
    const quote = screen.getByRole('button', { name: /thu hồi/ });
    expect(quote.querySelector('img')).toBeNull();
    expect(thumbUrl).not.toHaveBeenCalled();
  });
});

describe('trả lời một ảnh cụ thể trong album', () => {
  it('rê chuột lên từng ảnh của album có nút "Trả lời ảnh này", bấm thì trả lời đúng ảnh đó', async () => {
    const { onReply } = bubble(album);
    const buttons = await screen.findAllByRole('button', { name: 'Trả lời ảnh này' });
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[1]);
    expect(onReply).toHaveBeenCalledWith(album, 'b');
  });

  it('ảnh đơn không có nút trả lời riêng (nút "Trả lời" của tin là đủ)', () => {
    bubble(message({ attachments: [photo('x')] }));
    expect(screen.queryByRole('button', { name: 'Trả lời ảnh này' })).toBeNull();
  });

  it('chuột phải ĐÚNG vào một ảnh/tệp của tin nhiều tệp: "Trả lời ảnh này" / "Trả lời tệp này"; chuột phải vào chữ thì chỉ có "Trả lời"', () => {
    const view = message({ body: 'Ảnh công trình', attachments: [photo('a'), photo('b'), pdf] });
    const { onReply } = bubble(view);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Xem ảnh b.jpg' }), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Trả lời ảnh này' }));
    expect(onReply).toHaveBeenCalledWith(view, 'b');
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Mở bao-gia.pdf' }), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Trả lời tệp này' }));
    expect(onReply).toHaveBeenLastCalledWith(view, 'f1');
    fireEvent.contextMenu(screen.getByText('Ảnh công trình'), { clientX: 10, clientY: 10 });
    expect(screen.queryByRole('menuitem', { name: 'Trả lời ảnh này' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Trả lời' })).toBeTruthy();
  });

  it('nơi tự vẽ tệp mà không gửi được ảnh được chọn (trao đổi công việc): không có "Trả lời ảnh này"', () => {
    bubble(album, { renderAttachments: grid }, false);
    fireEvent.contextMenu(screen.getByText('b.jpg'), { clientX: 10, clientY: 10 });
    expect(screen.getByRole('menuitem', { name: 'Trả lời' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Trả lời ảnh này' })).toBeNull();
  });

  it('nơi tự vẽ tệp gửi được ảnh được chọn (Connect): có "Trả lời ảnh này"', () => {
    const { onReply } = bubble(album, { renderAttachments: grid });
    fireEvent.contextMenu(screen.getByText('c.jpg'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Trả lời ảnh này' }));
    expect(onReply).toHaveBeenCalledWith(album, 'c');
  });

  it('màn xem ảnh: "Trả lời" trả lời ĐÚNG ảnh đang xem rồi đóng màn xem', async () => {
    const onReply = jest.fn();
    render(<MessageAttachments attachments={[photo('a'), photo('b')]} onReply={onReply} />);
    const thumb = screen.getByRole('button', { name: 'Xem ảnh b.jpg' });
    await waitFor(() => expect(thumb.querySelector('img')).not.toBeNull());
    fireEvent.click(thumb);
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    fireEvent.click(within(viewer).getByRole('button', { name: /Trả lời/ }));
    expect(onReply).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull();
  });
});

describe('khung "Đang trả lời" trên ô soạn', () => {
  function composer(over: Partial<Parameters<typeof Composer>[0]> = {}) {
    const onSubmit = jest.fn<Promise<undefined>, [unknown]>(async () => undefined);
    render(
      <Composer
        conversationId="c1"
        me={ME}
        people={[]}
        nameOf={nameOf}
        replyTo={album}
        editing={null}
        onCancelContext={jest.fn()}
        onSubmit={onSubmit}
        onSaveEdit={jest.fn()}
        onTyping={jest.fn()}
        replyThumbUrl={thumbUrl}
        {...over}
      />,
    );
    return { onSubmit, input: screen.getByLabelText('Nội dung tin nhắn') as HTMLTextAreaElement };
  }

  it('trả lời ảnh 2: ảnh thu nhỏ đúng ảnh, tên người gửi, "Ảnh 2/3"; gửi kèm mã ảnh', async () => {
    const { onSubmit, input } = composer({ replyAttachmentId: 'b' });
    expect(screen.getByText('Cao Khánh Ngọc')).toBeTruthy();
    expect(screen.getByText('Ảnh 2/3')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-reply-attachment-id="b"] img')?.getAttribute('src')).toBe('https://kho.test/thumb/b'));
    fireEvent.change(input, { target: { value: 'cái này', selectionStart: 7 } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith({ body: 'cái này', mentions: [], attachments: [], replyTo: album, replyAttachmentId: 'b' });
  });

  it('trả lời cả tin nhiều ảnh: ảnh đầu, "Ảnh 1/3"; không gửi mã ảnh', async () => {
    const { onSubmit, input } = composer();
    expect(screen.getByText('Ảnh 1/3')).toBeTruthy();
    expect(document.querySelector('[data-reply-attachment-id="a"]')).not.toBeNull();
    fireEvent.change(input, { target: { value: 'ok', selectionStart: 2 } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('replyAttachmentId');
  });

  it('tệp không phải ảnh: biểu tượng + tên tệp', () => {
    composer({ replyTo: message({ id: 'm-file', attachments: [pdf] }) });
    expect(screen.getByText('bao-gia.pdf')).toBeTruthy();
    expect(document.querySelector('[data-reply-attachment-id="f1"] svg')).not.toBeNull();
  });

  it('nơi không lấy được ảnh thu nhỏ (trao đổi công việc): khung chữ như cũ', () => {
    composer({ replyThumbUrl: undefined, replyAttachmentId: 'b' });
    expect(document.querySelector('[data-reply-attachment-id]')).toBeNull();
    expect(screen.getByText('Tệp đính kèm', { exact: false })).toBeTruthy();
  });

  it('gửi nhãn dán khi đang trả lời một ảnh: kèm mã ảnh', async () => {
    const onSendSticker = jest.fn(async () => undefined);
    composer({ replyAttachmentId: 'c', onSendSticker });
    fireEvent.click(screen.getByLabelText('Emoji và nhãn dán'));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })[0]);
    });
    expect(onSendSticker).toHaveBeenCalledWith(expect.stringMatching(/^noto-/), album, 'c');
  });
});

describe('bấm trích dẫn: nháy đúng ảnh trong album', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('cuộn tới và nháy viền đúng ảnh, nháy nền tin; hết 1,6 giây thì thôi; tin chưa tải thì báo false', () => {
    document.body.innerHTML = '<div id="root"><div data-message-id="m1"><button data-attachment-id="a"></button><button data-attachment-id="b"></button></div></div>';
    const root = document.getElementById('root');
    const scroll = jest.fn();
    Element.prototype.scrollIntoView = scroll;
    expect(flashMessage(root, 'm1', 'b')).toBe(true);
    const row = document.querySelector('[data-message-id="m1"]');
    const target = document.querySelector('[data-attachment-id="b"]');
    expect(row?.classList.contains('rowFlash')).toBe(true);
    expect(target?.classList.contains('attachmentFlash')).toBe(true);
    expect(document.querySelector('[data-attachment-id="a"]')?.classList.contains('attachmentFlash')).toBe(false);
    expect(scroll.mock.contexts[0]).toBe(target);
    act(() => {
      jest.advanceTimersByTime(1700);
    });
    expect(target?.classList.contains('attachmentFlash')).toBe(false);
    expect(flashMessage(root, 'khong-co', 'b')).toBe(false);
  });
});
