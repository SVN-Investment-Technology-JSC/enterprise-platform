import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ChatPanel } from './call-chat';
import type { CallChatFileState, CallController, CallSnapshot } from './call-controller';

const nameOf = (id: string) => ({ me: 'Tôi', peer: 'Bình' })[id] ?? 'Người dùng';
const fileMessage = (id: string, from: string, name: string, type: string, size = 2048) => ({ id, from, text: '', at: 'now', file: { id, name, size, type } });
const ready: CallChatFileState = { status: 'ready', progress: 1, available: true };

function setup(chat: CallSnapshot['chat'] = [], chatFiles: CallSnapshot['chatFiles'] = {}) {
  const controller = {
    sendChat: jest.fn(),
    sendFiles: jest.fn(),
    fileUrl: jest.fn((id: string) => `blob:test/${id}`),
  } as unknown as CallController & { sendChat: jest.Mock; sendFiles: jest.Mock; fileUrl: jest.Mock };
  const snapshot = { me: 'me', chat, chatFiles, nameOf } as unknown as CallSnapshot;
  const outside = jest.fn();
  const view = render(
    <div onKeyDown={outside}>
      <ChatPanel snapshot={snapshot} controller={controller} />
    </div>,
  );
  return { controller, outside, ...view };
}

const input = () => screen.getByLabelText('Tin nhắn trong cuộc gọi') as HTMLInputElement;
const SMILE = String.fromCodePoint(0x1f600);

beforeEach(() => {
  window.localStorage.clear();
  Element.prototype.scrollIntoView = jest.fn();
});
afterEach(() => cleanup());

describe('chat trong cuộc gọi: biểu tượng cảm xúc', () => {
  it('nút có tooltip; chọn biểu tượng chèn đúng vị trí con trỏ (thay vùng đang chọn), bảng mở nổi trên ô nhập', async () => {
    setup();
    const toggle = screen.getByRole('button', { name: 'Chèn biểu tượng cảm xúc' });
    expect(toggle.getAttribute('title')).toBe('Chèn biểu tượng cảm xúc');
    fireEvent.change(input(), { target: { value: 'abcd' } });
    input().setSelectionRange(1, 3);
    fireEvent.click(toggle);
    const picker = screen.getByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' });
    fireEvent.click(await within(picker).findByText(SMILE));
    expect(input().value).toBe(`a${SMILE}d`);
    await waitFor(() => expect(input().selectionStart).toBe(1 + SMILE.length));
    // Bảng vẫn mở để chọn tiếp: chèn tại con trỏ mới.
    fireEvent.click((await within(screen.getByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' })).findAllByText(SMILE))[0]);
    expect(input().value).toBe(`a${SMILE}${SMILE}d`);
  });

  it('chèn vào đầu và cuối khi con trỏ ở đó', async () => {
    setup();
    fireEvent.change(input(), { target: { value: 'xin' } });
    input().setSelectionRange(0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Chèn biểu tượng cảm xúc' }));
    fireEvent.click(await within(screen.getByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' })).findByText(SMILE));
    expect(input().value).toBe(`${SMILE}xin`);
  });

  it('đóng khi bấm ra ngoài, khi bấm lại nút, và khi nhấn Esc (Esc không lan ra ngoài để khỏi đóng cuộc gọi/cửa sổ)', () => {
    const { outside } = setup();
    const toggle = screen.getByRole('button', { name: 'Chèn biểu tượng cảm xúc' });
    fireEvent.click(toggle);
    expect(screen.queryByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' })).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' })).toBeNull();
    fireEvent.click(toggle);
    fireEvent.pointerDown(toggle);
    fireEvent.click(toggle);
    expect(screen.queryByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' })).toBeNull();
    fireEvent.click(toggle);
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' })).toBeNull();
    expect(outside).not.toHaveBeenCalled();
  });
});

describe('chat trong cuộc gọi: gửi tệp', () => {
  const file = (name: string, type = 'application/pdf') => new File(['x'], name, { type });

  it('nút đính kèm có tooltip, chọn tệp thì gửi qua bộ điều khiển (kể cả nhiều tệp) và cho chọn lại cùng tệp', () => {
    const { controller } = setup();
    expect(screen.getByRole('button', { name: 'Đính kèm tệp' }).getAttribute('title')).toContain('20 MB');
    const picker = screen.getByLabelText('Chọn tệp để gửi') as HTMLInputElement;
    const a = file('a.pdf');
    const b = file('b.png', 'image/png');
    fireEvent.change(picker, { target: { files: [a, b] } });
    expect(controller.sendFiles).toHaveBeenCalledWith([a, b]);
  });

  it('dán tệp (ảnh chụp màn hình) vào ô chat thì gửi tệp, không dán chữ; dán chữ thường thì để yên', () => {
    const { controller } = setup();
    const png = new File(['x'], 'image.png', { type: 'image/png' });
    const pasted = fireEvent.paste(input(), { clipboardData: { files: [png] } });
    expect(pasted).toBe(false);
    expect(controller.sendFiles).toHaveBeenCalledTimes(1);
    const sent = (controller.sendFiles.mock.calls[0]![0] as File[])[0]!;
    expect(sent.name).toMatch(/^anh-dan-\d{8}-\d{6}\.png$/);
    expect(fireEvent.paste(input(), { clipboardData: { files: [] } })).toBe(true);
    expect(controller.sendFiles).toHaveBeenCalledTimes(1);
  });

  it('kéo thả tệp vào khung chat: hiện gợi ý rồi gửi; kéo thứ khác (chữ) thì bỏ qua', () => {
    const { controller } = setup();
    const aside = screen.getByLabelText('Chat trong cuộc gọi');
    const a = file('a.pdf');
    fireEvent.dragEnter(aside, { dataTransfer: { types: ['Files'] } });
    expect(screen.getByText('Thả để gửi tệp')).toBeTruthy();
    fireEvent.drop(aside, { dataTransfer: { types: ['Files'], files: [a] } });
    expect(controller.sendFiles).toHaveBeenCalledWith([a]);
    expect(screen.queryByText('Thả để gửi tệp')).toBeNull();
    fireEvent.drop(aside, { dataTransfer: { types: ['text/plain'], files: [] } });
    expect(controller.sendFiles).toHaveBeenCalledTimes(1);
  });
});

describe('chat trong cuộc gọi: thẻ tệp và xem trước', () => {
  const chat = [
    fileMessage('peer:1', 'peer', 'Hình công trình.png', 'image/png'),
    fileMessage('me:2', 'me', 'Báo giá.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 3 * 1024 * 1024),
    fileMessage('peer:3', 'peer', 'Video.mp4', 'video/mp4', 5 * 1024 * 1024),
    fileMessage('peer:4', 'peer', 'Hỏng.pdf', 'application/pdf'),
    fileMessage('peer:5', 'peer', 'Gói.zip', 'application/zip'),
  ];
  const files = {
    'peer:1': ready,
    'me:2': { status: 'sending', progress: 0.4, available: true },
    'peer:3': { status: 'receiving', progress: 0.25, available: false },
    'peer:4': { status: 'failed', progress: 0.5, available: false },
    'peer:5': ready,
  } as const;

  it('thẻ tệp: tên, dung lượng, trạng thái đang gửi/đang nhận có tiến độ, lỗi; tệp chưa nhận xong thì chưa bấm xem được', () => {
    setup(chat, files);
    const cards = screen.getAllByTestId('call-file');
    expect(cards).toHaveLength(5);
    expect(cards[0]!.textContent).toContain('Hình công trình.png');
    expect(cards[0]!.textContent).toContain('2 KB');
    expect(cards[1]!.textContent).toContain('Đang gửi... 40%');
    expect(cards[2]!.textContent).toContain('Đang nhận... 25%');
    expect(within(cards[2]!).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
    expect(cards[3]!.textContent).toContain('Nhận lỗi');
    expect((screen.getByRole('button', { name: 'Xem trước Video.mp4' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Xem trước Hỏng.pdf' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Tải Video.mp4 về máy' })).toBeNull();
  });

  it('bấm thẻ tệp đã nhận: mở hộp xem trước bằng URL blob của bộ nhớ; nút Tải về lưu blob xuống máy', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, body: null, arrayBuffer: async () => new ArrayBuffer(8) });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:preview'), revokeObjectURL: jest.fn() });
    const anchorClick = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      anchorClick.mock.contexts.push(this);
    });
    const { controller } = setup(chat, files);
    fireEvent.click(screen.getByRole('button', { name: 'Xem trước Hình công trình.png' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Hình công trình.png' });
    expect(controller.fileUrl).toHaveBeenCalledWith('peer:1');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('blob:test/peer:1', expect.anything()));
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Tải về' })[0]!);
    const link = anchorClick.mock.contexts.at(-1) as HTMLAnchorElement;
    expect(link.href).toBe('blob:test/peer:1');
    expect(link.download).toBe('Hình công trình.png');
    anchorClick.mockRestore();
  });

  it('nút tải về trên thẻ lưu thẳng tệp xuống máy; tệp nén bấm vào là tải luôn (không mở xem trước)', () => {
    const anchors: HTMLAnchorElement[] = [];
    const anchorClick = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      anchors.push(this);
    });
    setup(chat, files);
    fireEvent.click(screen.getByRole('button', { name: 'Tải Báo giá.xlsx về máy' }));
    expect(anchors.at(-1)).toMatchObject({ download: 'Báo giá.xlsx' });
    fireEvent.click(screen.getByRole('button', { name: 'Xem trước Gói.zip' }));
    expect(anchors.at(-1)).toMatchObject({ download: 'Gói.zip', href: 'blob:test/peer:5' });
    expect(screen.queryByRole('dialog', { name: /Xem trước/ })).toBeNull();
    anchorClick.mockRestore();
  });
});

describe('chat trong cuộc gọi: tin chữ', () => {
  it('gửi tin bằng Enter vẫn chỉ gửi chữ; nút Gửi bị khoá khi ô trống', () => {
    const { controller } = setup();
    expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input(), { target: { value: 'Chào' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(controller.sendChat).toHaveBeenCalledWith('Chào');
    expect(controller.sendFiles).not.toHaveBeenCalled();
  });
});

describe('chat trong cuộc gọi: tin mới tự cuộn', () => {
  it('tin mới đặt scrollTop của dải tin (không dùng scrollIntoView kéo cả khung cha, vd. cửa sổ chat nhúng của trợ lý)', () => {
    const textMessage = (id: string, text: string) => ({ id, from: 'peer', text, at: 'now' });
    const controller = { sendChat: jest.fn(), sendFiles: jest.fn(), fileUrl: jest.fn() } as unknown as CallController;
    const snap = (chat: CallSnapshot['chat']) => ({ me: 'me', chat, chatFiles: {}, nameOf }) as unknown as CallSnapshot;
    const view = render(<ChatPanel snapshot={snap([textMessage('c1', 'Chào')])} controller={controller} />);
    const list = screen.getByText('Chào').closest('[class*="chatList"]') as HTMLElement;
    let top = 0;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 900 });
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
    view.rerender(<ChatPanel snapshot={snap([textMessage('c1', 'Chào'), textMessage('c2', 'Nghe rõ không?')])} controller={controller} />);
    expect(top).toBe(900);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
});
