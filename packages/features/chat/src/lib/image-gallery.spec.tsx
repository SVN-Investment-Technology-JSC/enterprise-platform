/** @jest-environment jsdom */
import type { ChatAttachmentView, ChatSharedItem, ChatSharedPage } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { chatApi } from './chat-api';
import { ImageLightbox, MessageAttachments } from './attachments';
import { compareGallery, imagesOf, mergeGallery, pageStep, type GalleryImage, type ImageGallery } from './image-gallery';
import { WorkGalleryContext, WorkMessageAttachments, type WorkGallerySource } from './work-attachments';
import { workAttachmentInfo, workAttachmentUrl } from './work-chat-attachments';

jest.mock('./chat-api', () => ({ chatApi: { attachmentUrl: jest.fn(), attachmentPreview: jest.fn(), shared: jest.fn() } }));
jest.mock('./work-chat-attachments', () => ({
  ...jest.requireActual('./work-chat-attachments'),
  workAttachmentInfo: jest.fn(),
  workAttachmentUrl: jest.fn(),
}));
jest.mock('./chat.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

// jsdom chưa có PointerEvent: dựng bản tối thiểu để thử vuốt (loại con trỏ, toạ độ).
beforeAll(() => {
  if (typeof window.PointerEvent !== 'undefined') return;
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string } = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
});

const sharedOf = chatApi.shared as jest.Mock;
const attachmentUrlOf = chatApi.attachmentUrl as jest.Mock;
const workInfo = workAttachmentInfo as jest.Mock;
const workUrl = workAttachmentUrl as jest.Mock;

const M1 = '00000000-0000-4000-8000-000000000001';
const M2 = '00000000-0000-4000-8000-000000000002';
const M3 = '00000000-0000-4000-8000-000000000003';
const att = (id: string): ChatAttachmentView => ({ id, fileName: `${id}.png`, contentType: 'image/png', sizeBytes: 10, isImage: true });
const image = (messageId: string, at: number, id: string, createdAt: string): GalleryImage => ({
  key: `${messageId}:${at}`,
  attachment: att(id),
  messageId,
  senderId: 'u1',
  createdAt,
});
const item = (messageId: string, at: number, id: string, createdAt: string, isVideo = false): ChatSharedItem => ({
  kind: 'media',
  key: `${messageId}:${at}`,
  messageId,
  senderId: 'u1',
  createdAt,
  attachment: isVideo ? { ...att(id), contentType: 'video/mp4', isImage: false } : att(id),
  url: null,
  isVideo,
});
const page = (items: ChatSharedItem[], hasMore: boolean, key: 'nextBefore' | 'nextAfter' = 'nextBefore'): ChatSharedPage => ({
  items,
  hasMore,
  nextBefore: key === 'nextBefore' && hasMore ? (items[items.length - 1]?.key ?? null) : null,
  nextAfter: key === 'nextAfter' && hasMore ? (items[items.length - 1]?.key ?? null) : null,
});

const T1 = '2026-12-15T08:00:00.000Z';
const T2 = '2026-12-15T09:00:00.000Z';
const T3 = '2026-12-15T10:00:00.000Z';

describe('thư viện ảnh: hàm thuần', () => {
  it('thứ tự thời gian: giờ gửi, mã tin, chỉ số tệp; gộp bỏ trùng', () => {
    const a = image(M2, 1, 'a2', T2);
    const b = image(M2, 0, 'a1', T2);
    const c = image(M1, 0, 'a0', T1);
    expect([a, b, c].sort(compareGallery).map((x) => x.attachment.id)).toEqual(['a0', 'a1', 'a2']);
    expect(mergeGallery([c, b], [b, a]).map((x) => x.attachment.id)).toEqual(['a0', 'a1', 'a2']);
    const same = [c];
    expect(mergeGallery(same, [c])).toBe(same);
  });

  it('chỉ lấy ảnh: bỏ video và mục không có tệp', () => {
    const items = [item(M1, 0, 'i', T1), item(M1, 1, 'v', T1, true)];
    expect(imagesOf(items).map((x) => x.attachment.id)).toEqual(['i']);
  });

  it('trang đầy: bỏ tin cuối (có thể bị cắt giữa chừng), mốc quay về đầu tin đó; hết thì mốc null', () => {
    const items = [item(M3, 0, 'x', T3), item(M2, 0, 'y', T2), item(M2, 1, 'z', T2)];
    const step = pageStep(page(items, true), false);
    expect(step.items.map((x) => x.key)).toEqual([`${M3}:0`]);
    expect(step.cursor).toBe(`${M2}:-1`);
    expect(pageStep(page(items, false), false)).toEqual({ items, cursor: null });
    // Cả trang là một tin: dùng mốc của máy chủ.
    const one = [item(M2, 0, 'y', T2), item(M2, 1, 'z', T2)];
    expect(pageStep(page(one, true, 'nextAfter'), true).cursor).toBe(`${M2}:1`);
  });
});

function makeGallery(partial: Partial<ImageGallery> & { items: readonly GalleryImage[] }): ImageGallery {
  return {
    hasOlder: false,
    hasNewer: false,
    loadingOlder: false,
    loadingNewer: false,
    loadOlder: jest.fn(),
    loadNewer: jest.fn(),
    resolveUrl: async (attachment) => `https://kho.test/${attachment.id}`,
    nameOf: (id) => (id === 'u1' ? 'Lan' : id),
    ...partial,
  };
}

/** Bấm ô ảnh trong tin sau khi URL của nó đã về (bấm sớm thì không mở). */
async function openThumb(name: string) {
  const thumb = await screen.findByRole('button', { name });
  await waitFor(() => expect(thumb.querySelector('img')).not.toBeNull());
  fireEvent.click(thumb);
}

const THREE = [image(M1, 0, 'a', T1), image(M2, 0, 'b', T2), image(M3, 0, 'c', T3)];

function openViewer(gallery: ImageGallery, startAt = 0, extra: Partial<React.ComponentProps<typeof ImageLightbox>> = {}) {
  const onClose = jest.fn();
  const start = gallery.items[startAt].attachment;
  const view = render(<ImageLightbox url={`https://kho.test/${start.id}`} attachment={start} gallery={gallery} onClose={onClose} {...extra} />);
  const viewer = screen.getByRole('dialog', { name: 'Xem ảnh' });
  const shown = () => (within(viewer).getAllByRole('img').find((node) => node.hasAttribute('data-file-name')) as HTMLImageElement).getAttribute('data-file-name');
  return { viewer, onClose, shown, ...view };
}

describe('ImageLightbox có thư viện: điều hướng ảnh trước/sau', () => {
  beforeEach(() => jest.clearAllMocks());

  it('nút Ảnh sau/Ảnh trước chuyển ảnh theo thứ tự thời gian; đầu và cuối không hiện nút', async () => {
    const { viewer, shown } = openViewer(makeGallery({ items: THREE }), 0);
    expect(shown()).toBe('a.png');
    expect(within(viewer).queryByRole('button', { name: 'Ảnh trước' })).toBeNull();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Ảnh sau' }));
    await waitFor(() => expect(shown()).toBe('b.png'));
    expect(within(viewer).getByTestId('gallery-position').textContent).toBe('2 / 3');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Ảnh sau' }));
    await waitFor(() => expect(shown()).toBe('c.png'));
    expect(within(viewer).queryByRole('button', { name: 'Ảnh sau' })).toBeNull();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Ảnh trước' }));
    await waitFor(() => expect(shown()).toBe('b.png'));
  });

  it('phím ←/→ chuyển ảnh, Esc đóng; bấm nút không đóng màn xem', async () => {
    const { viewer, shown, onClose } = openViewer(makeGallery({ items: THREE }), 1);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(shown()).toBe('c.png'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(shown()).toBe('c.png');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(shown()).toBe('a.png'));
    fireEvent.click(within(viewer).getByRole('button', { name: 'Ảnh sau' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('đổi ảnh thì về vừa khung (không giữ phóng to của ảnh trước)', async () => {
    const { viewer, shown } = openViewer(makeGallery({ items: THREE }), 0);
    fireEvent.keyDown(window, { key: '+' });
    const zoomed = within(viewer).getByRole('button', { name: 'Về vừa khung' });
    expect(zoomed.textContent).toBe('125%');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(shown()).toBe('b.png'));
    expect(within(viewer).getByRole('button', { name: 'Về vừa khung' }).textContent).toBe('100%');
  });

  it('hiện người gửi, giờ gửi và vị trí; còn ảnh chưa nạp thì "+" và nút Ảnh trước mờ trong lúc nạp', () => {
    const gallery = makeGallery({ items: THREE, hasOlder: true, loadingOlder: true });
    const { viewer } = openViewer(gallery, 0);
    expect(within(viewer).getByText('Lan')).toBeTruthy();
    expect(within(viewer).getByTestId('gallery-position').textContent).toBe('1 / 3+');
    const previous = within(viewer).getByRole('button', { name: 'Ảnh trước' }) as HTMLButtonElement;
    expect(previous.disabled).toBe(true);
    expect(gallery.loadOlder).toHaveBeenCalledTimes(0);
  });

  it('tới gần đầu danh sách thì nạp thêm ảnh cũ; gần cuối thì nạp ảnh mới', () => {
    const gallery = makeGallery({ items: THREE, hasOlder: true, hasNewer: true });
    openViewer(gallery, 1);
    expect(gallery.loadOlder).toHaveBeenCalled();
    expect(gallery.loadNewer).toHaveBeenCalled();
  });

  it('dải ảnh thu nhỏ: bấm để nhảy tới ảnh', async () => {
    const { viewer, shown } = openViewer(makeGallery({ items: THREE }), 0);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Xem ảnh c.png' }));
    await waitFor(() => expect(shown()).toBe('c.png'));
    expect(within(viewer).getByRole('button', { name: 'Xem ảnh c.png' }).getAttribute('aria-current')).toBe('true');
  });

  it('vuốt ngang trên màn cảm ứng: trái = ảnh sau, phải = ảnh trước; chuột và vuốt dọc không đổi ảnh', async () => {
    const { viewer, shown } = openViewer(makeGallery({ items: THREE }), 1);
    const swipe = (from: [number, number], to: [number, number], pointerType = 'touch') => {
      fireEvent.pointerDown(viewer, { pointerId: 1, pointerType, clientX: from[0], clientY: from[1] });
      fireEvent.pointerUp(viewer, { pointerId: 1, pointerType, clientX: to[0], clientY: to[1] });
    };
    swipe([300, 200], [100, 205], 'mouse');
    swipe([200, 100], [205, 400]);
    expect(shown()).toBe('b.png');
    swipe([300, 200], [100, 205]);
    await waitFor(() => expect(shown()).toBe('c.png'));
    swipe([100, 200], [300, 205]);
    await waitFor(() => expect(shown()).toBe('b.png'));
  });

  it('Trả lời/Chuyển tiếp chỉ hiện với ảnh của tin đã mở màn xem; Tải về tải đúng ảnh đang xem', async () => {
    const download = jest.fn().mockResolvedValue(undefined);
    const gallery = makeGallery({ items: THREE, originMessageId: M2, download });
    const { viewer, shown } = openViewer(gallery, 1, { onReply: jest.fn(), onForward: jest.fn() });
    expect(within(viewer).getByRole('button', { name: /Trả lời/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(shown()).toBe('c.png'));
    expect(within(viewer).queryByRole('button', { name: /Trả lời/ })).toBeNull();
    expect(within(viewer).queryByRole('button', { name: /Chuyển tiếp/ })).toBeNull();
    fireEvent.click(within(viewer).getByRole('button', { name: /Tải về/ }));
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ id: 'c' }));
  });

  it('không có thư viện (một ảnh): không có nút điều hướng, phím mũi tên không làm gì', () => {
    const start = att('solo');
    render(<ImageLightbox url="/solo.png" attachment={start} onClose={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Ảnh sau' })).toBeNull();
    expect(screen.queryByTestId('gallery-position')).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByRole('dialog', { name: 'Xem ảnh' })).toBeTruthy();
  });
});

describe('MessageAttachments: xem ảnh trước/sau trong cả cuộc trò chuyện', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    attachmentUrlOf.mockImplementation(async (id: string) => ({ url: `https://kho.test/${id}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }));
  });
  const source = { conversationId: 'c1', messageId: M2, senderId: 'u1', createdAt: T2, nameOf: (id: string) => (id === 'u1' ? 'Lan' : id) };

  it('nhiều ảnh trong một tin + ảnh cũ/mới từ máy chủ: đúng thứ tự, nạp thêm hai phía, bỏ video', async () => {
    sharedOf.mockImplementation(async (_id: string, _kind: string, options: { before?: string; after?: string }) => {
      // Mới đến cũ như máy chủ trả (cùng tin theo thứ tự gửi); trùng ảnh của chính tin đang mở.
      if (options.before) return page([item(M2, 0, 'm0', T2), item(M1, 0, 'o1', T1), item(M1, 1, 'o2', T1)], false);
      return page([item(M3, 0, 'v', T3, true), item(M3, 1, 'n1', T3)], false, 'nextAfter');
    });
    render(<MessageAttachments attachments={[att('m0'), att('m1'), att('m2')]} source={source} />);
    await openThumb('Xem ảnh m1.png');
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    const shown = () => within(viewer).getAllByRole('img').find((node) => node.hasAttribute('data-file-name'))?.getAttribute('data-file-name');
    // Hai phía nạp từ mốc theo CẢ TIN (-1) và từ ảnh cuối của tin.
    await waitFor(() => expect(sharedOf).toHaveBeenCalledWith('c1', 'media', { before: `${M2}:-1`, limit: 30 }));
    expect(sharedOf).toHaveBeenCalledWith('c1', 'media', { after: `${M2}:2`, limit: 30 });
    await waitFor(() => expect(within(viewer).getByTestId('gallery-position').textContent).toBe('4 / 6'));
    expect(shown()).toBe('m1.png');
    for (const expected of ['m0.png', 'o2.png', 'o1.png']) {
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      await waitFor(() => expect(shown()).toBe(expected));
    }
    expect(within(viewer).queryByRole('button', { name: 'Ảnh trước' })).toBeNull();
    expect(within(viewer).getByTestId('gallery-position').textContent).toBe('1 / 6');
    for (const expected of ['o2.png', 'm0.png', 'm1.png', 'm2.png', 'n1.png']) {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      await waitFor(() => expect(shown()).toBe(expected));
    }
    expect(within(viewer).queryByRole('button', { name: 'Ảnh sau' })).toBeNull();
  });

  it('đi tới đầu danh sách thì nạp trang kế tiếp theo mốc; tin bị cắt giữa trang được nạp lại trọn', async () => {
    const M0 = '00000000-0000-4000-8000-000000000000';
    sharedOf.mockImplementation(async (_id: string, _kind: string, options: { before?: string; after?: string }) => {
      if (options.after) return page([], false, 'nextAfter');
      if (options.before === `${M2}:-1`) return page([item(M1, 0, 'o1', T1), item(M0, 0, 'p1', '2026-12-14T08:00:00.000Z')], true);
      return page([item(M0, 0, 'p1', '2026-12-14T08:00:00.000Z'), item(M0, 1, 'p2', '2026-12-14T08:00:00.000Z')], false);
    });
    render(<MessageAttachments attachments={[att('m0')]} source={source} />);
    await openThumb('Xem ảnh m0.png');
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    const shown = () => within(viewer).getAllByRole('img').find((node) => node.hasAttribute('data-file-name'))?.getAttribute('data-file-name');
    await waitFor(() => expect(sharedOf).toHaveBeenCalledWith('c1', 'media', { before: `${M0}:-1`, limit: 30 }));
    await waitFor(() => expect(within(viewer).getByTestId('gallery-position').textContent).toBe('4 / 4'));
    for (const expected of ['o1.png', 'p2.png', 'p1.png']) {
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      await waitFor(() => expect(shown()).toBe(expected));
    }
  });

  it('máy chủ lỗi khi nạp thêm: dừng ở phần đã có, không gọi lại mãi', async () => {
    sharedOf.mockRejectedValue(new Error('hỏng'));
    render(<MessageAttachments attachments={[att('m0'), att('m1')]} source={source} />);
    await openThumb('Xem ảnh m0.png');
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    await waitFor(() => expect(sharedOf).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(sharedOf).toHaveBeenCalledTimes(2);
    expect(within(viewer).getByTestId('gallery-position').textContent).toBe('1 / 2');
  });

  it('máy chủ trả lặp cùng một trang (mốc không tiến): dừng, không quay vòng mãi', async () => {
    const M0 = '00000000-0000-4000-8000-000000000000';
    sharedOf.mockImplementation(async (_id: string, _kind: string, options: { before?: string; after?: string }) =>
      options.after ? page([], false, 'nextAfter') : page([item(M1, 0, 'r1', T1), item(M0, 0, 'r0', T1)], true),
    );
    render(<MessageAttachments attachments={[att('q0')]} source={source} />);
    await openThumb('Xem ảnh q0.png');
    await screen.findByRole('dialog', { name: 'Xem ảnh' });
    await waitFor(() => expect(sharedOf).toHaveBeenCalledTimes(3));
    await act(async () => undefined);
    expect(sharedOf.mock.calls.filter(([, , options]) => options.before).length).toBe(2);
  });

  it('ảnh hết hạn URL ký (lỗi tải): xin lại đúng một lần', async () => {
    sharedOf.mockResolvedValue(page([], false));
    render(<MessageAttachments attachments={[att('e0'), att('e1')]} source={source} />);
    await openThumb('Xem ảnh e0.png');
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    const big = () => within(viewer).getAllByRole('img').find((node) => node.hasAttribute('data-file-name')) as HTMLImageElement;
    const calls = attachmentUrlOf.mock.calls.length;
    fireEvent.error(big());
    await waitFor(() => expect(attachmentUrlOf.mock.calls.length).toBeGreaterThan(calls));
    const after = attachmentUrlOf.mock.calls.length;
    fireEvent.error(big());
    await act(async () => undefined);
    expect(attachmentUrlOf.mock.calls.length).toBe(after);
  });

  it('tin đang gửi (không có `source`): chỉ xem một ảnh, không gọi máy chủ để nạp ảnh', async () => {
    render(<MessageAttachments attachments={[att('m0'), att('m1')]} />);
    await openThumb('Xem ảnh m0.png');
    await screen.findByRole('dialog', { name: 'Xem ảnh' });
    expect(sharedOf).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Ảnh sau' })).toBeNull();
  });
});

describe('WorkMessageAttachments: xem ảnh trước/sau trong luồng công việc', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    workUrl.mockImplementation(async (id: string) => `https://kho.test/${id}`);
    workInfo.mockImplementation(async (id: string) =>
      id === 'gone'
        ? { id, fileName: 'Tài liệu đính kèm', contentType: '', isImage: false, unavailable: true }
        : id === 'pdf'
          ? { id, fileName: 'bao-gia.pdf', contentType: 'application/pdf', isImage: false, unavailable: false }
          : { id, fileName: `${id}.png`, contentType: 'image/png', sizeBytes: 5, isImage: true, unavailable: false },
    );
  });

  const source = (over: Partial<WorkGallerySource> = {}): WorkGallerySource => ({
    messages: [
      { id: M1, senderId: 'u1', createdAt: T1, documentIds: ['w1', 'gone'] },
      { id: M2, senderId: 'u1', createdAt: T2, documentIds: ['pdf', 'w2', 'w3'] },
    ],
    hasOlder: false,
    loadingOlder: false,
    loadOlder: jest.fn().mockResolvedValue(true),
    nameOf: () => 'Lan',
    ...over,
  });

  it('chỉ các ảnh còn truy cập được; bỏ tài liệu đã xoá và tệp không phải ảnh; đi qua nhiều tin', async () => {
    render(
      <WorkGalleryContext.Provider value={source()}>
        <WorkMessageAttachments documentIds={['pdf', 'w2', 'w3']} />
      </WorkGalleryContext.Provider>,
    );
    await openThumb('Xem ảnh w2.png');
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    const shown = () => within(viewer).getAllByRole('img').find((node) => node.hasAttribute('data-file-name'))?.getAttribute('data-file-name');
    await waitFor(() => expect(within(viewer).getByTestId('gallery-position').textContent).toBe('2 / 3'));
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(shown()).toBe('w1.png'));
    expect(within(viewer).queryByRole('button', { name: 'Ảnh trước' })).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(shown()).toBe('w3.png'));
  });

  it('còn tin cũ hơn: nạp thêm khi tới ảnh đầu; nạp lỗi thì dừng', async () => {
    const loadOlder = jest.fn().mockResolvedValue(false);
    render(
      <WorkGalleryContext.Provider value={source({ hasOlder: true, loadOlder })}>
        <WorkMessageAttachments documentIds={['pdf', 'w2', 'w3']} />
      </WorkGalleryContext.Provider>,
    );
    await openThumb('Xem ảnh w2.png');
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(viewer).getByTestId('gallery-position').textContent).toBe('2 / 3'));
    await act(async () => undefined);
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });
});
