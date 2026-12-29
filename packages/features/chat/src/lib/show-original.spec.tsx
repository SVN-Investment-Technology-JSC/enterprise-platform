/** @jest-environment jsdom */
import type { ChatAttachmentView, ChatConversationView, ChatSharedItem, ChatSharedKind, ChatSharedPage } from '@enterprise-platform/contracts-chat';
import { ContextMenuRoot } from '@enterprise-platform/shared-ui/context-menu';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ImageLightbox, MessageAttachments } from './attachments';
import { chatApi } from './chat-api';
import { ConversationInfoPanel, type ConversationInfoPanelProps } from './conversation-info';
import type { GalleryImage, ImageGallery } from './image-gallery';

jest.mock('./chat-api', () => ({
  chatApi: {
    shared: jest.fn(),
    attachmentUrl: jest.fn(),
    attachmentPreview: jest.fn(),
    people: jest.fn(async () => ({ people: [] })),
    groupInfo: jest.fn(),
    notes: jest.fn(async () => []),
    polls: jest.fn(async () => []),
  },
}));
jest.mock('./avatar-image', () => ({ prepareAvatarImage: jest.fn() }));

const api = chatApi as jest.Mocked<typeof chatApi>;

const M1 = '00000000-0000-4000-8000-000000000001';
const M2 = '00000000-0000-4000-8000-000000000002';
const T1 = '2026-12-15T08:00:00.000Z';
const T2 = '2026-12-15T09:00:00.000Z';
const att = (id: string): ChatAttachmentView => ({ id, fileName: `${id}.png`, contentType: 'image/png', sizeBytes: 10, isImage: true });
const pdf = (id: string): ChatAttachmentView => ({ id, fileName: `${id}.pdf`, contentType: 'application/pdf', sizeBytes: 2048, isImage: false });
const image = (messageId: string, id: string, createdAt: string): GalleryImage => ({ key: `${messageId}:0`, attachment: att(id), messageId, senderId: 'u1', createdAt });

function gallery(items: readonly GalleryImage[]): ImageGallery {
  return {
    items,
    hasOlder: false,
    hasNewer: false,
    loadingOlder: false,
    loadingNewer: false,
    loadOlder: jest.fn(),
    loadNewer: jest.fn(),
    resolveUrl: async (attachment) => `https://kho.test/${attachment.id}`,
  };
}

const viewer = () => screen.getByRole('dialog', { name: 'Xem ảnh' });
const shownImage = () => within(viewer()).getAllByRole('img').find((node) => node.hasAttribute('data-file-name')) as HTMLImageElement;

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  api.attachmentUrl.mockImplementation(async (id: string) => ({ url: `https://kho.test/${id}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }));
  api.shared.mockResolvedValue({ items: [], hasMore: false, nextBefore: null });
});

describe('Màn xem ảnh: "Xem tin nhắn gốc"', () => {
  it('nút trên thanh: đóng màn xem rồi tới đúng tin của ảnh ĐANG xem (kể cả ảnh của tin khác khi duyệt trước/sau)', async () => {
    const onClose = jest.fn();
    const onShowMessage = jest.fn();
    const items = [image(M1, 'a', T1), image(M2, 'b', T2)];
    render(<ImageLightbox url="https://kho.test/b" attachment={items[1].attachment} gallery={gallery(items)} onClose={onClose} onShowMessage={onShowMessage} />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(shownImage().getAttribute('data-file-name')).toBe('a.png'));
    fireEvent.click(within(viewer()).getByRole('button', { name: 'Xem tin nhắn gốc' }));
    expect(onClose).toHaveBeenCalled();
    expect(onShowMessage).toHaveBeenCalledWith(M1, 'a');
  });

  it('chuột phải trên ảnh (không có menu chung, như cổng khách): menu có "Xem tin nhắn gốc"', async () => {
    const onClose = jest.fn();
    const onShowMessage = jest.fn();
    render(<ImageLightbox url="https://kho.test/solo" attachment={att('solo')} messageId={M2} onClose={onClose} onShowMessage={onShowMessage} />);
    fireEvent.contextMenu(shownImage(), { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Xem tin nhắn gốc/ }));
    expect(onShowMessage).toHaveBeenCalledWith(M2, 'solo');
    expect(onClose).toHaveBeenCalled();
  });

  it('có menu chung của ERP: mục được góp vào menu chung (cùng các mục của ảnh)', async () => {
    const onShowMessage = jest.fn();
    render(
      <>
        <ContextMenuRoot />
        <ImageLightbox url="https://kho.test/solo" attachment={att('solo')} messageId={M2} onClose={jest.fn()} onShowMessage={onShowMessage} />
      </>,
    );
    fireEvent.contextMenu(shownImage(), { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /Lưu ảnh/ })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Xem tin nhắn gốc/ }));
    expect(onShowMessage).toHaveBeenCalledWith(M2, 'solo');
  });

  it('không biết tin (tin đã thu hồi/tự xoá rời thư viện) hoặc nơi dùng không cho tới tin: không có mục', () => {
    const view = render(<ImageLightbox url="https://kho.test/x" attachment={att('x')} gallery={gallery([image(M1, 'a', T1)])} onClose={jest.fn()} onShowMessage={jest.fn()} />);
    expect(within(viewer()).queryByRole('button', { name: 'Xem tin nhắn gốc' })).toBeNull();
    view.unmount();
    render(<ImageLightbox url="https://kho.test/solo" attachment={att('solo')} messageId={M2} onClose={jest.fn()} />);
    expect(within(viewer()).queryByRole('button', { name: 'Xem tin nhắn gốc' })).toBeNull();
    fireEvent.contextMenu(shownImage(), { clientX: 40, clientY: 40 });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('Tệp trong tin: khung xem tệp có "Xem tin nhắn gốc"', () => {
  it('nút trên đầu khung và chuột phải: đóng khung rồi tới tin chứa tệp, nháy đúng tệp', async () => {
    const onShowMessage = jest.fn();
    const source = { conversationId: 'c1', messageId: M2, senderId: 'u1', createdAt: T2 };
    render(<MessageAttachments attachments={[pdf('f1')]} source={source} onShowMessage={onShowMessage} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở f1.pdf' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước f1.pdf' });
    fireEvent.contextMenu(within(dialog).getByText('f1.pdf'), { clientX: 20, clientY: 20 });
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Xem tin nhắn gốc/ }));
    expect(onShowMessage).toHaveBeenCalledWith(M2, 'f1');
    expect(screen.queryByRole('dialog', { name: 'Xem trước f1.pdf' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mở f1.pdf' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Xem trước f1.pdf' })).getByRole('button', { name: 'Xem tin nhắn gốc' }));
    expect(onShowMessage).toHaveBeenCalledTimes(2);
  });

  it('tin đang gửi (chưa có mã tin): không có mục', async () => {
    render(<MessageAttachments attachments={[pdf('f1')]} onShowMessage={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở f1.pdf' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước f1.pdf' });
    expect(within(dialog).queryByRole('button', { name: 'Xem tin nhắn gốc' })).toBeNull();
  });
});

/* ------------------------------ Cột thông tin + Kho lưu trữ ------------------------------ */

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

function conversation(): ChatConversationView {
  return {
    id: 'c1',
    kind: 'direct',
    title: null,
    peerUserId: AN,
    memberIds: [ME, AN],
    memberCount: 2,
    myRole: 'member',
    muted: false,
    unreadCount: 0,
    unreadMentionCount: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: T1,
    avatarVersion: null,
  };
}

function shared(kind: ChatSharedKind, index: number): ChatSharedItem {
  return {
    kind,
    key: `m${index}:0`,
    messageId: `m${index}`,
    senderId: AN,
    createdAt: T1,
    attachment: kind === 'link' ? null : kind === 'media' ? att(`img-${index}`) : pdf(`file-${index}`),
    url: kind === 'link' ? `https://www.example.com/trang-${index}` : null,
    isVideo: false,
  };
}

const page = (items: ChatSharedItem[]): ChatSharedPage => ({ items, hasMore: false, nextBefore: null });

function panel(over: Partial<ConversationInfoPanelProps> = {}) {
  api.shared.mockImplementation(async (_id, kind) => page(kind === 'media' ? [shared('media', 1)] : kind === 'file' ? [shared('file', 2)] : [shared('link', 3)]));
  const props: ConversationInfoPanelProps = {
    conversation: conversation(),
    title: 'Nguyễn Văn An',
    nameOf: (id) => (id === ME ? 'Bạn' : 'Nguyễn Văn An'),
    version: 0,
    onClose: jest.fn(),
    onChanged: jest.fn(),
    onCleared: jest.fn(),
    onLeft: jest.fn(),
    ...over,
  };
  render(<ConversationInfoPanel {...props} />);
  return props;
}

async function pickOriginal(target: Element) {
  fireEvent.contextMenu(target, { clientX: 30, clientY: 30 });
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Xem tin nhắn gốc/ }));
}

describe('Ảnh/Video, File, Link đã chia sẻ: "Xem tin nhắn gốc"', () => {
  it('chuột phải trên ảnh, tệp, link ở cột thông tin: tới đúng tin (kèm tệp)', async () => {
    const onJumpToMessage = jest.fn();
    panel({ onJumpToMessage });
    await pickOriginal(await screen.findByRole('button', { name: 'Xem ảnh img-1.png' }));
    expect(onJumpToMessage).toHaveBeenLastCalledWith('m1', 'img-1');
    await pickOriginal(await screen.findByText('file-2.pdf'));
    expect(onJumpToMessage).toHaveBeenLastCalledWith('m2', 'file-2');
    await pickOriginal(await screen.findByText('https://www.example.com/trang-3'));
    expect(onJumpToMessage).toHaveBeenLastCalledWith('m3', undefined);
  });

  it('mở ảnh/tệp từ cột thông tin: màn xem có nút "Xem tin nhắn gốc"', async () => {
    const onJumpToMessage = jest.fn();
    panel({ onJumpToMessage });
    const cell = await screen.findByRole('button', { name: 'Xem ảnh img-1.png' });
    await waitFor(() => expect(cell.querySelector('img')).not.toBeNull());
    fireEvent.click(cell);
    fireEvent.click(within(viewer()).getByRole('button', { name: 'Xem tin nhắn gốc' }));
    expect(onJumpToMessage).toHaveBeenLastCalledWith('m1', 'img-1');
    expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull();
    fireEvent.click(await screen.findByText('file-2.pdf'));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Xem trước file-2.pdf' })).getByRole('button', { name: 'Xem tin nhắn gốc' }));
    expect(onJumpToMessage).toHaveBeenLastCalledWith('m2', 'file-2');
  });

  it('Kho lưu trữ: chọn "Xem tin nhắn gốc" đóng hộp Kho lưu trữ rồi tới tin', async () => {
    const onJumpToMessage = jest.fn();
    panel({ onJumpToMessage });
    await screen.findByText('file-2.pdf');
    fireEvent.click(screen.getAllByRole('button', { name: 'Xem tất cả' })[1]);
    const library = screen.getByRole('dialog', { name: 'Kho lưu trữ' });
    await pickOriginal(await within(library).findByText('file-2.pdf'));
    expect(onJumpToMessage).toHaveBeenCalledWith('m2', 'file-2');
    expect(screen.queryByRole('dialog', { name: 'Kho lưu trữ' })).toBeNull();
  });

  it('nơi dùng không cho tới tin: chuột phải để trình duyệt hiện menu của nó', async () => {
    panel();
    fireEvent.contextMenu(await screen.findByText('file-2.pdf'), { clientX: 30, clientY: 30 });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
