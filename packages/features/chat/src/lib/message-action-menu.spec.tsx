/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatAttachmentView, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { toast } from '@enterprise-platform/shared-ui';
import { ContextMenuRoot } from '@enterprise-platform/shared-ui/context-menu';
import { MessageBubble } from './message-bubble';
import { MessagePressZone, messageMenuModel, useMessageActionMenu, type MessageMenuOptions } from './message-action-menu';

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

const photo = (id: string): ChatAttachmentView => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
const pdf: ChatAttachmentView = { id: 'f1', fileName: 'Báo giá.pdf', contentType: 'application/pdf', sizeBytes: 10, isImage: false };

/** Đủ mọi khả năng (như chat nội bộ có quyền ghim, đổi ảnh nhóm, tạo việc). */
function allHandlers(): MessageMenuOptions {
  return {
    meId: ME,
    onReact: jest.fn(),
    onReply: jest.fn(),
    onForward: jest.fn(),
    onCopy: jest.fn(),
    onDownloadAttachment: jest.fn().mockResolvedValue(undefined),
    onPin: jest.fn(),
    onSave: jest.fn().mockResolvedValue(undefined),
    onRemind: jest.fn(),
    onMarkUnread: jest.fn().mockResolvedValue(undefined),
    onEdit: jest.fn(),
    onSetGroupAvatar: jest.fn(),
    extraItems: () => [{ id: 'task', label: 'Tạo việc', onSelect: jest.fn() }],
    onRecall: jest.fn().mockResolvedValue(undefined),
    onHide: jest.fn().mockResolvedValue(undefined),
    onError: jest.fn(),
    onNotice: jest.fn(),
  };
}

const labelsOf = (options: MessageMenuOptions, view: ChatMessageView, attachmentId?: string) => messageMenuModel(view, attachmentId, options, jest.fn()).items.map((item) => item.label);

/** Một khung chat thu nhỏ: bong bóng + menu dùng chung + vùng nhấn giữ, như mọi khung chat thật. */
function Harness({ messages, options }: { messages: readonly ChatMessageView[]; options: MessageMenuOptions }) {
  const menu = useMessageActionMenu(options);
  return (
    <>
      <MessagePressZone
        onLongPress={(id, point) => {
          const target = messages.find((item) => item.id === id);
          if (target) menu.open(target, point);
        }}
      >
        {messages.map((view) => (
          <MessageBubble
            key={view.id}
            message={view}
            me={ME}
            mine={view.senderId === ME}
            first
            last
            showSender
            nameOf={(id) => (id === ME ? 'Bạn' : 'Nguyễn Văn An')}
            onReact={jest.fn()}
            onOpenMenu={menu.open}
            renderAttachments={(m) => (
              <div>
                {m.attachments.map((a) => (
                  <button key={a.id} type="button" data-testid={`att-${a.id}`} data-attachment-id={a.id}>
                    {a.fileName}
                  </button>
                ))}
              </div>
            )}
          />
        ))}
      </MessagePressZone>
      {menu.element}
    </>
  );
}

const menuBox = () => screen.getByRole('menu', { name: 'Thao tác với tin nhắn' });
const menuLabels = () => within(menuBox()).getAllByRole('menuitem').map((item) => item.children[1]?.textContent ?? '');

describe('menu tin dùng chung: thứ tự và chữ (chuẩn thao tác chat, mục 2)', () => {
  it('tin chữ của mình, đủ khả năng: đúng thứ tự, hàng 6 cảm xúc ở đầu, vạch ngăn trước hai mục đỏ', () => {
    const options = allHandlers();
    const view = message({ senderId: ME });
    expect(labelsOf(options, view)).toEqual([
      'Trả lời',
      'Chuyển tiếp',
      'Sao chép',
      'Ghim tin nhắn',
      'Lưu tin nhắn',
      'Nhắc hẹn',
      'Đánh dấu chưa đọc',
      'Sửa tin',
      'Tạo việc',
      'Thu hồi',
      'Xoá chỉ ở phía tôi',
    ]);
    const model = messageMenuModel(view, undefined, options, jest.fn());
    expect(model.reactions).not.toBeNull();
    expect(model.items.find((item) => item.id === 'recall')).toMatchObject({ danger: true, separatorBefore: true });
    expect(model.items.find((item) => item.id === 'hide')).toMatchObject({ danger: true });
    expect(model.items.filter((item) => item.separatorBefore)).toHaveLength(1);
  });

  it('tin của người khác: không có Sửa tin, Thu hồi', () => {
    expect(labelsOf(allHandlers(), message())).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Ghim tin nhắn', 'Lưu tin nhắn', 'Nhắc hẹn', 'Đánh dấu chưa đọc', 'Tạo việc', 'Xoá chỉ ở phía tôi']);
  });

  it('nơi không có tính năng: ẩn mục đó, không đổi thứ tự hay chữ các mục còn lại', () => {
    const rest: MessageMenuOptions = { ...allHandlers(), onPin: undefined, onRemind: undefined, extraItems: undefined };
    expect(labelsOf(rest, message({ senderId: ME }))).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Lưu tin nhắn', 'Đánh dấu chưa đọc', 'Sửa tin', 'Thu hồi', 'Xoá chỉ ở phía tôi']);
    // Không được gửi tin: không có Trả lời.
    expect(labelsOf({ ...allHandlers(), canPost: false }, message())[0]).toBe('Chuyển tiếp');
  });

  it('tin đã lưu / đã ghim: "Bỏ lưu tin nhắn", "Bỏ ghim tin nhắn"', () => {
    const labels = labelsOf({ ...allHandlers(), isPinned: () => true }, message({ saved: true }));
    expect(labels).toContain('Bỏ lưu tin nhắn');
    expect(labels).toContain('Bỏ ghim tin nhắn');
  });

  it('tin nhãn dán: không có Sao chép, Sửa tin', () => {
    const labels = labelsOf(allHandlers(), message({ senderId: ME, body: '[Nhãn dán]', sticker: 'noto-1f602' }));
    expect(labels).not.toContain('Sao chép');
    expect(labels).not.toContain('Sửa tin');
    expect(labels).toContain('Chuyển tiếp');
  });

  it('tin một tệp: "Tải xuống" ngay sau Sao chép, trước Ghim; không có "tất cả"; ảnh duy nhất có "Đặt làm ảnh nhóm"', () => {
    const labels = labelsOf(allHandlers(), message({ attachments: [photo('a')] }));
    expect(labels.slice(0, 5)).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Tải xuống', 'Ghim tin nhắn']);
    expect(labels.some((label) => label.includes('tất cả'))).toBe(false);
    expect(labels.indexOf('Đặt làm ảnh nhóm')).toBe(labels.indexOf('Đánh dấu chưa đọc') + 1);
    expect(labelsOf(allHandlers(), message({ attachments: [pdf] }))).not.toContain('Đặt làm ảnh nhóm');
  });

  it('album, trỏ đúng một ảnh/tệp: "Trả lời ảnh này" / "Trả lời tệp này", "Tải xuống" tệp đó + "Tải xuống tất cả (n tệp)"; trỏ vào chữ: "Trả lời", chỉ "Tải xuống tất cả"', () => {
    const view = message({ attachments: [photo('a'), photo('b'), pdf] });
    const pointedImage = labelsOf(allHandlers(), view, 'b');
    expect(pointedImage[0]).toBe('Trả lời ảnh này');
    expect(pointedImage).toEqual(expect.arrayContaining(['Tải xuống', 'Tải xuống tất cả (3 tệp)', 'Đặt làm ảnh nhóm']));
    expect(labelsOf(allHandlers(), view, 'f1')[0]).toBe('Trả lời tệp này');
    const onText = labelsOf(allHandlers(), view);
    expect(onText[0]).toBe('Trả lời');
    expect(onText.filter((label) => label.startsWith('Tải xuống'))).toEqual(['Tải xuống tất cả (3 tệp)']);
    expect(onText).not.toContain('Đặt làm ảnh nhóm');
    // Nơi không trả lời riêng từng tệp (trao đổi công việc): luôn "Trả lời".
    expect(labelsOf({ ...allHandlers(), replyPerAttachment: false }, view, 'b')[0]).toBe('Trả lời');
  });

  it('tin đã thu hồi: chỉ còn Xoá chỉ ở phía tôi, không có hàng cảm xúc', () => {
    const model = messageMenuModel(message({ senderId: ME, isDeleted: true, body: '', attachments: [photo('a')] }), undefined, allHandlers(), jest.fn());
    expect(model.items.map((item) => item.label)).toEqual(['Xoá chỉ ở phía tôi']);
    expect(model.items[0]?.separatorBefore).toBeUndefined();
    expect(model.reactions).toBeNull();
  });

  it('chỉ đọc (nhóm đã giải tán): Chuyển tiếp, Sao chép, Lưu, Đánh dấu chưa đọc, Xoá chỉ ở phía tôi; không có cảm xúc', () => {
    const model = messageMenuModel(message({ senderId: ME }), undefined, { ...allHandlers(), readOnly: true }, jest.fn());
    expect(model.items.map((item) => item.label)).toEqual(['Chuyển tiếp', 'Sao chép', 'Lưu tin nhắn', 'Đánh dấu chưa đọc', 'Xoá chỉ ở phía tôi']);
    expect(model.reactions).toBeNull();
  });

  it('quá hạn thu hồi: "Thu hồi" mờ kèm "Quá hạn" và dòng ghi hạn; có quyền thu hồi quá hạn thì bấm được', () => {
    const old = message({ senderId: ME, createdAt: new Date(Date.now() - 60 * 60_000).toISOString() });
    const late = messageMenuModel(old, undefined, { ...allHandlers(), recallWindowMinutes: 15, recallNote: 'Thu hồi trong 15 phút sau khi gửi' }, jest.fn());
    expect(late.items.find((item) => item.id === 'recall')).toMatchObject({ disabled: true, note: 'Quá hạn' });
    expect(late.footnote).toBe('Thu hồi trong 15 phút sau khi gửi');
    // Sửa tin cũng hết hạn (15 phút).
    expect(late.items.map((item) => item.label)).not.toContain('Sửa tin');
    const allowed = messageMenuModel(old, undefined, { ...allHandlers(), recallWindowMinutes: 15, canRecallLate: true }, jest.fn());
    expect(allowed.items.find((item) => item.id === 'recall')?.disabled).toBeUndefined();
    expect(allowed.footnote).toBeUndefined();
  });
});

describe('menu tin dùng chung: mở, bàn phím, nhấn giữ, hộp xác nhận', () => {
  it('chuột phải mở menu tại con trỏ, tin có viền vàng (data-menu-open), không mở menu chuột phải chung của ERP', () => {
    render(
      <>
        <ContextMenuRoot />
        <Harness messages={[message({ senderId: ME })]} options={allHandlers()} />
      </>,
    );
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { button: 2, clientX: 120, clientY: 200 });
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(menuBox().style.left).toBe('120px');
    expect(within(menuBox()).getByRole('group', { name: 'Thả cảm xúc' })).toBeTruthy();
    expect(document.querySelector('[data-message-id="m1"]')?.getAttribute('data-menu-open')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
    expect(document.querySelector('[data-message-id="m1"]')?.hasAttribute('data-menu-open')).toBe(false);
  });

  it('Shift+F10: mở dưới tin, con trỏ ở mục đầu; ↓/↑ đi giữa các mục (vòng), End/Home; Esc đóng', () => {
    render(<Harness messages={[message()]} options={allHandlers()} />);
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 0, clientY: 0 });
    const items = within(menuBox()).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menuBox(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(menuBox(), { key: 'ArrowUp' });
    fireEvent.keyDown(menuBox(), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(menuBox(), { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menuBox(), { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
  });

  it('nút "Thêm" mở menu; bấm ra ngoài, lăn chuột hay vuốt thì đóng; dải tin tự cuộn thì KHÔNG đóng', () => {
    render(<Harness messages={[message()]} options={allHandlers()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    expect(menuBox()).toBeTruthy();
    fireEvent.mouseDown(document.querySelector('[class*="scrim"]') as Element);
    expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    // Dải tin tự bám cuối (viền tin đang mở menu, ảnh tải xong) sinh `scroll`: menu vẫn mở.
    fireEvent.scroll(window);
    expect(menuBox()).toBeTruthy();
    fireEvent.wheel(document.body);
    expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    fireEvent.touchMove(document.body);
    expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
  });

  it('menu vẽ ra thẳng <body> (không bị hộp có transform cắt)', () => {
    render(<Harness messages={[message()]} options={allHandlers()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    expect(menuBox().parentElement).toBe(document.body);
  });

  it('menu nằm gọn trong khung nhìn ở màn hẹp (320px)', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    const rect = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 236, height: 300, top: 0, left: 0, right: 236, bottom: 300, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    try {
      render(<Harness messages={[message()]} options={allHandlers()} />);
      fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 300, clientY: 20 });
      expect(menuBox().style.left).toBe(`${320 - 236 - 8}px`);
    } finally {
      rect.mockRestore();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    }
  });

  it('nhấn giữ ~0,45 giây mở menu tại chỗ ngón tay; chạm nhanh hoặc vuốt thì không', () => {
    jest.useFakeTimers();
    try {
      render(<Harness messages={[message()]} options={allHandlers()} />);
      const bubble = screen.getByText('Chào cả nhà');
      fireEvent.touchStart(bubble, { touches: [{ clientX: 50, clientY: 60 }] });
      act(() => {
        jest.advanceTimersByTime(200);
      });
      fireEvent.touchEnd(bubble);
      act(() => {
        jest.advanceTimersByTime(600);
      });
      expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
      fireEvent.touchStart(bubble, { touches: [{ clientX: 50, clientY: 60 }] });
      fireEvent.touchMove(bubble, { touches: [{ clientX: 90, clientY: 60 }] });
      act(() => {
        jest.advanceTimersByTime(600);
      });
      expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
      fireEvent.touchStart(bubble, { touches: [{ clientX: 50, clientY: 60 }] });
      act(() => {
        jest.advanceTimersByTime(450);
      });
      expect(menuBox().style.top).toBe('60px');
    } finally {
      jest.useRealTimers();
    }
  });

  it('nhấn giữ trên một ảnh của album: "Trả lời ảnh này"', () => {
    jest.useFakeTimers();
    try {
      render(<Harness messages={[message({ attachments: [photo('a'), photo('b')] })]} options={allHandlers()} />);
      fireEvent.touchStart(screen.getByTestId('att-b'), { touches: [{ clientX: 10, clientY: 10 }] });
      act(() => {
        jest.advanceTimersByTime(500);
      });
      expect(menuLabels()[0]).toBe('Trả lời ảnh này');
    } finally {
      jest.useRealTimers();
    }
  });

  it('Thu hồi: hỏi lại bằng hộp chung rồi gọi onRecall; Xoá chỉ ở phía tôi: hộp riêng rồi gọi onHide', async () => {
    const options = allHandlers();
    render(<Harness messages={[message({ senderId: ME })]} options={options} />);
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Thu hồi/ }));
    const recall = screen.getByRole('dialog', { name: 'Thu hồi tin nhắn?' });
    expect(within(recall).getByText('Mọi người trong cuộc trò chuyện sẽ không còn thấy nội dung và tệp của tin này.')).toBeTruthy();
    fireEvent.click(within(recall).getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(options.onRecall).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' })));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Xoá chỉ ở phía tôi/ }));
    const hide = screen.getByRole('dialog', { name: 'Xoá tin nhắn ở phía bạn?' });
    expect(within(hide).getByText('Tin chỉ mất ở phía bạn, người khác vẫn thấy.')).toBeTruthy();
    fireEvent.click(within(hide).getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(options.onHide).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' })));
  });

  it('thu hồi lỗi: hộp giữ nguyên và báo lỗi trong hộp', async () => {
    const options = { ...allHandlers(), onRecall: jest.fn().mockRejectedValue(new Error('Đã quá thời hạn thu hồi.')) };
    render(<Harness messages={[message({ senderId: ME })]} options={options} />);
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Thu hồi/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Thu hồi tin nhắn?' })).getByRole('button', { name: 'Thu hồi' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Đã quá thời hạn thu hồi.');
  });

  it('Lưu tin nhắn: gọi onSave rồi báo; lỗi thì báo qua onError; Đánh dấu chưa đọc gọi onMarkUnread; cảm xúc ở hàng đầu', async () => {
    const options = allHandlers();
    render(<Harness messages={[message()]} options={options} />);
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Lưu tin nhắn/ }));
    await waitFor(() => expect(options.onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), true));
    await waitFor(() => expect(options.onNotice).toHaveBeenCalledWith('Đã lưu tin nhắn.'));
    (options.onSave as jest.Mock).mockRejectedValueOnce(new Error('Đã lưu tối đa 1000 tin.'));
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Lưu tin nhắn/ }));
    await waitFor(() => expect(options.onError).toHaveBeenCalledWith('Đã lưu tối đa 1000 tin.'));
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Đánh dấu chưa đọc/ }));
    await waitFor(() => expect(options.onMarkUnread).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' })));
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    fireEvent.click(within(menuBox()).getByRole('button', { name: 'Haha' }));
    expect(options.onReact).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), 'haha');
  });

  it('tin đã thu hồi vẫn mở menu (chuột phải, nút "Thêm"): chỉ có Xoá chỉ ở phía tôi', () => {
    render(<Harness messages={[message({ isDeleted: true, body: '' })]} options={allHandlers()} />);
    fireEvent.contextMenu(screen.getByText('Tin nhắn đã được thu hồi'), { clientX: 10, clientY: 10 });
    expect(menuLabels()).toEqual(['Xoá chỉ ở phía tôi']);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    expect(menuLabels()).toEqual(['Xoá chỉ ở phía tôi']);
  });

  it('tin đang gửi: không mở menu', () => {
    render(<Harness messages={[message({ id: 'pending:x', senderId: ME })]} options={allHandlers()} />);
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { clientX: 10, clientY: 10 });
    expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
  });
});

describe('menu tin dùng chung: Tải xuống tệp đính kèm', () => {
  const flush = async () => {
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        jest.advanceTimersByTime(500);
      });
    }
  };
  function open(view: ChatMessageView, download: jest.Mock | null, target: 'text' | string = 'text') {
    render(<Harness messages={[view]} options={{ ...allHandlers(), onDownloadAttachment: download ?? undefined }} />);
    fireEvent.contextMenu(target === 'text' ? screen.getByText(view.body) : screen.getByTestId(`att-${target}`), { clientX: 10, clientY: 10 });
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('nơi dùng không truyền hàm tải: không có mục Tải xuống dù tin có tệp', () => {
    open(message({ attachments: [photo('a')] }), null);
    expect(menuLabels().some((label) => label.includes('Tải xuống'))).toBe(false);
  });

  it('nhiều ảnh, chuột phải ĐÚNG vào một ảnh: "Tải xuống" tải ảnh đó', async () => {
    const download = jest.fn().mockResolvedValue(undefined);
    open(message({ attachments: [photo('a'), photo('b'), photo('c')] }), download, 'b');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Tải xuống$/ }));
    await flush();
    expect(download.mock.calls.map(([a]) => a.id)).toEqual(['b']);
  });

  it('nhiều tệp, chuột phải ngoài tệp: "Tải xuống tất cả" tải lần lượt từng tệp, cách nhau, theo đúng thứ tự', async () => {
    const download = jest.fn().mockResolvedValue(undefined);
    open(message({ attachments: [photo('a'), photo('b'), pdf] }), download);
    fireEvent.click(screen.getByRole('menuitem', { name: /Tải xuống tất cả \(3 tệp\)/ }));
    await act(async () => undefined);
    expect(download).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(500);
    });
    expect(download).toHaveBeenCalledTimes(2);
    await flush();
    expect(download.mock.calls.map(([a]) => a.id)).toEqual(['a', 'b', 'f1']);
  });

  it('tải lỗi: báo bằng toast tiếng Việt rõ nghĩa, các tệp sau vẫn được tải', async () => {
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 1);
    const download = jest.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 })).mockResolvedValue(undefined);
    open(message({ attachments: [photo('a'), photo('b')] }), download);
    fireEvent.click(screen.getByRole('menuitem', { name: /Tải xuống tất cả \(2 tệp\)/ }));
    await flush();
    expect(download).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith('Không tải được 1/2 tệp: tệp đã bị xoá hoặc bạn không còn quyền xem.', expect.anything());
    error.mockRestore();
  });
});
