/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { createRef } from 'react';
import { StaffChatThread, type StaffThreadControl } from './staff-chat-thread';

jest.mock('./connect-realtime', () => ({ readTypingSignal: (jest.requireActual('./connect-realtime') as typeof import('./connect-realtime')).readTypingSignal, useConnectRealtime: () => undefined }));
let mockRealtime: ((event: { event: string; userId?: string; data: unknown }) => void) | undefined;
const mockSendRealtime = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
  sendRealtime: (...args: unknown[]) => mockSendRealtime(...args),
  subscribeRealtime: (listener: (event: { event: string; userId?: string; data: unknown }) => void) => {
    mockRealtime = listener;
    return () => {
      mockRealtime = undefined;
    };
  },
}));
const mockGroupApi = {
  notes: jest.fn(() => Promise.resolve([] as unknown[])),
  polls: jest.fn(() => Promise.resolve([] as unknown[])),
  setAvatar: jest.fn(() => Promise.resolve({ avatarVersion: 2 })),
  createNote: jest.fn(), updateNote: jest.fn(), deleteNote: jest.fn(), createPoll: jest.fn(), vote: jest.fn(), addOption: jest.fn(), closePoll: jest.fn(),
};
jest.mock('./connect-api', () => ({ staffApi: { editMessage: jest.fn(), forward: jest.fn(), chatList: jest.fn() }, createGroupApi: () => mockGroupApi }));
// Bong bóng và ô soạn thật là của chat nội bộ (đã có kiểm thử riêng); ở đây kiểm BỘ CHUYỂN: dữ liệu Connect đi vào đúng props và thao tác đi ra đúng backend.
const mockPreview = {
  open: jest.fn(),
  source: undefined as undefined | { resolveUrl: (f: { id: string }) => Promise<string>; download: (f: { id: string; fileName: string }) => Promise<void> },
  actions: undefined as undefined | ReadonlyArray<{ key: string; onSelect: (file: { id: string; messageId?: string }) => void }>,
};
const mockFlash = jest.fn<boolean, [unknown, string, (string | null)?]>(() => true);
jest.mock('@enterprise-platform/feature-chat', () => ({
  // Ghi âm dùng chung thật (nút + dòng trạng thái).
  ...(jest.requireActual('../../../chat/src/lib/voice-record') as Record<string, unknown>),
  // Kênh vị trí trực tiếp: dùng bản thật (không có giao diện riêng).
  ...(() => {
    const actual = jest.requireActual('../../../chat/src/lib/location/location-backend') as Record<string, unknown>;
    return { LocationBackendProvider: actual.LocationBackendProvider, useChannelLocationBackend: actual.useChannelLocationBackend, locationRequest: actual.locationRequest, startLiveIfNeeded: actual.startLiveIfNeeded };
  })(),
  // Tóm tắt tin chưa đọc của Trợ lý: ngoài ChatProvider thì không có (kiểm riêng ở unread-summary.spec.tsx).
  // Menu tin dùng chung thật (mục, thứ tự, hộp xác nhận như mọi khung chat).
  ...(() => {
    const actual = jest.requireActual('../../../chat/src/lib/message-action-menu') as Record<string, unknown>;
    return { useMessageActionMenu: actual.useMessageActionMenu, MessagePressZone: actual.MessagePressZone };
  })(),
  useChatUnreadRenderer: () => undefined,
  maskLongNumbers: (text: string) => text,
  reminderTitleFromMessage: (text: string) => text,
  ChatSystemLine: (props: { children: unknown }) => <div data-testid="system-line">{props.children as never}</div>,
  chatDayLabel: (iso: string) => `ngày ${iso.slice(0, 10)}`,
  replyPreviewOf: (m: { id: string; senderId: string; body: string }, attachmentId?: string | null) => ({ id: m.id, senderId: m.senderId, excerpt: m.body, isDeleted: false, ...(attachmentId ? { attachmentId } : {}) }),
  BoardBar: (props: { notes: Array<{ id: string; title: string; pinned: boolean }>; polls: Array<{ id: string; question: string; closed: boolean }>; onOpenNotes: () => void; onOpenPolls: () => void }) => (
    <div data-testid="board-bar">
      {props.notes.filter((n) => n.pinned).map((n) => <button key={n.id} type="button" onClick={props.onOpenNotes}>ghi chú {n.title}</button>)}
      {props.polls.filter((p) => !p.closed).map((p) => <button key={p.id} type="button" onClick={props.onOpenPolls}>bình chọn {p.question}</button>)}
    </div>
  ),
  NotesDialog: (props: { canWrite: boolean; isAdmin: boolean; api: { createNote: unknown } }) => <div role="dialog" aria-label="Ghi chú nhóm" data-can-write={String(props.canWrite)} data-admin={String(props.isAdmin)} data-api={String(typeof props.api.createNote === 'function')} />,
  PollsDialog: (props: { canCreate: boolean; api: { votePoll: (id: string, poll: string, options: readonly string[]) => unknown } }) => (
    <div role="dialog" aria-label="Bình chọn nhóm" data-can-create={String(props.canCreate)}>
      <button type="button" onClick={() => void props.api.votePoll('c1', 'p1', ['o1'])}>vote</button>
    </div>
  ),
  ChatDateDivider: (props: { children: unknown }) => <div data-testid="date-divider">{props.children as never}</div>,
  ChatThreadNotice: (props: { children: unknown }) => <div>{props.children as never}</div>,
  ChatJumpLatest: (props: { onClick: () => void }) => <button type="button" onClick={props.onClick}>Tin mới</button>,
  ChatTypingDots: () => <span data-testid="typing-dots" />,
  ChatThreadStatus: (props: { error?: string | null; onDismiss?: () => void; children?: unknown }) => (
    <div data-testid="thread-status">
      {props.error ? (
        <span role="alert">
          {props.error}
          <button type="button" onClick={props.onDismiss}>Đóng</button>
        </span>
      ) : (props.children as never)}
    </div>
  ),
  ChatImageGrid: (props: { attachments: Array<{ id: string; fileName: string }>; onOpen: (a: unknown, url: string) => void; onReplyImage?: (a: unknown) => void }) => (
    <span>
      {props.attachments.map((a) => (
        <button key={a.id} type="button" data-attachment-id={a.id} onClick={() => props.onOpen(a, `url:${a.id}`)}>ảnh {a.fileName}</button>
      ))}
    </span>
  ),
  ChatFileChips: (props: { attachments: Array<{ id: string; fileName: string }>; onOpen: (a: unknown) => void }) => (
    <span>
      {props.attachments.map((a) => (
        <button key={a.id} type="button" data-attachment-id={a.id} onClick={() => props.onOpen(a)}>tệp {a.fileName}</button>
      ))}
    </span>
  ),
  ImageLightbox: (props: { attachment: { id: string }; gallery?: { items: Array<{ attachment: { id: string }; messageId?: string }>; hasOlder: boolean }; onReply?: (a: unknown) => void; onForward?: () => void; onSetGroupAvatar?: (a: unknown) => Promise<void>; onShowMessage?: (messageId: string, attachmentId?: string) => void; onClose: () => void }) => (
    <div role="dialog" aria-label="Xem ảnh" data-gallery={props.gallery?.items.map((i) => i.attachment.id).join(',')} data-has-older={String(props.gallery?.hasOlder)}>
      {props.onShowMessage ? (
        <button
          type="button"
          onClick={() => {
            // Như màn xem ảnh thật: tin của ảnh ĐANG xem (lấy từ thư viện), đóng màn xem rồi tới tin.
            const entry = props.gallery?.items.find((i) => i.attachment.id === props.attachment.id);
            props.onClose();
            if (entry?.messageId) props.onShowMessage?.(entry.messageId, props.attachment.id);
          }}
        >
          lightbox-original
        </button>
      ) : null}
      {props.onReply ? <button type="button" onClick={() => props.onReply?.(props.attachment)}>lightbox-reply</button> : null}
      {props.onForward ? <button type="button" onClick={props.onForward}>lightbox-forward</button> : null}
      {props.onSetGroupAvatar ? <button type="button" onClick={() => void props.onSetGroupAvatar?.(props.attachment).catch(() => undefined)}>lightbox-avatar</button> : null}
      <button type="button" onClick={props.onClose}>lightbox-close</button>
    </div>
  ),
  showOriginalPreviewAction: (onShow: (messageId: string, attachmentId?: string) => void) => ({ key: 'show-original', onSelect: (file: { id: string; messageId?: string }) => onShow(file.messageId as string, file.id) }),
  useChatFilePreview: (actions: typeof mockPreview.actions, source: typeof mockPreview.source) => {
    mockPreview.actions = actions;
    mockPreview.source = source;
    return { preview: null, open: mockPreview.open };
  },
  deliveryStatus: () => ({ kind: 'sent' }),
  flashMessage: (root: unknown, messageId: string, attachmentId?: string | null) => mockFlash(root, messageId, attachmentId),
  useThreadDrop: () => ({ over: false, handlers: {} }),
  PinnedBar: (props: { pins: Array<{ id: string; body: string }>; onUnpin?: (id: string) => void }) => (
    <div data-testid="pinned-bar">
      {props.pins.map((pin) => (
        <span key={pin.id}>
          ghim: {pin.body}
          {props.onUnpin ? <button type="button" onClick={() => props.onUnpin?.(pin.id)}>unpin</button> : null}
        </span>
      ))}
    </div>
  ),
  ThreadSearch: (props: { search: (q: string, before: string | null) => Promise<{ hits: Array<{ id: string }> }>; onClose: () => void }) => (
    <div data-testid="thread-search">
      <button type="button" onClick={() => void props.search('báo giá', null).then((page) => ((globalThis as unknown as { __hits: unknown }).__hits = page.hits))}>run-search</button>
    </div>
  ),
  MessageBubble: (props: { message: { id: string; body: string; senderName: string; senderId: string }; status?: { kind: string }; onRetry?: () => void; first: boolean; last: boolean; onOpenDirect?: (id: string) => void; renderAttachments?: (m: unknown, pending: boolean) => unknown; mine: boolean; showSender: boolean; readOnly?: boolean; onReact: (m: unknown, r: string | null) => void; onReply?: (m: unknown, attachmentId?: string) => void; onForward?: (m: unknown) => void; onOpenMenu?: (m: unknown, anchor: { x: number; y: number }) => void; pinned?: boolean; replyThumbUrl?: unknown; mentionNameOf?: (id: string) => string; removedKind?: string }) => (
    <div data-testid="bubble" data-message-id={props.message.id} data-status={props.status?.kind ?? ''} data-first={String(props.first)} data-last={String(props.last)} data-mine={String(props.mine)} data-show-sender={String(props.showSender)} data-pinned={String(Boolean(props.pinned))} data-read-only={String(Boolean(props.readOnly))} data-can-reply={String(Boolean(props.onReply))} data-reply-thumb={String(typeof props.replyThumbUrl === 'function')} data-mention-name={props.mentionNameOf?.('staff-1') ?? ''} data-removed={props.removedKind ?? ''}>
      {props.onOpenDirect ? <button type="button" onClick={() => props.onOpenDirect?.(props.message.senderId)}>avatar {props.message.senderName}</button> : null}
      {props.message.senderName}: {props.message.body}
      {props.renderAttachments?.(props.message, false) as never}
      {props.onRetry ? <button type="button" onClick={props.onRetry}>Gửi lại</button> : null}
      <button type="button" onClick={() => props.onReact(props.message, 'like')}>react</button>
      {props.onOpenMenu ? <button type="button" onClick={() => props.onOpenMenu?.(props.message, { x: 10, y: 10 })}>menu</button> : null}
      {props.onReply ? <button type="button" onClick={() => props.onReply?.(props.message, 'att-2')}>reply-image</button> : null}
      {props.onForward ? <button type="button" onClick={() => props.onForward?.(props.message)}>forward</button> : null}
    </div>
  ),
  Composer: (props: { onSubmit: (v: { body: string; mentions: string[]; attachments: Array<{ id: string }>; replyTo: unknown; replyAttachmentId?: string | null }) => Promise<void>; onSaveEdit: (m: { id: string }, body: string, mentions: string[]) => Promise<void>; onTyping: (typing: boolean) => void; uploadFile: (f: File) => Promise<{ id: string; fileName: string }>; allowMentionAll: boolean; replyTo: unknown; replyAttachmentId?: string | null; editing: { id: string } | null; draftKind?: string; people: Array<{ id: string }>; allowLiveLocation?: boolean; onSendLocation?: (l: { lat: number; lng: number; liveMinutes?: number }) => Promise<void> }) => (
    <div>
      <span data-testid="mention-all">{String(props.allowMentionAll)}</span>
      <span data-testid="allow-live">{String(props.allowLiveLocation)}</span>
      <button type="button" onClick={() => void props.onSendLocation?.({ lat: 10.77, lng: 106.7, liveMinutes: 60 })}>send-live</button>
      <span data-testid="draft-kind">{props.draftKind ?? ''}</span>
      <span data-testid="mention-people">{props.people.map((p) => p.id).join(',')}</span>
      <span data-testid="reply-attachment">{props.replyAttachmentId ?? ''}</span>
      <button type="button" onClick={() => void props.onSubmit({ body: 'Xin chào', mentions: [], attachments: [{ id: 'att-1' }], replyTo: null })}>submit</button>
      <button type="button" onClick={() => void props.onSubmit({ body: 'Chào @Anh Nam', mentions: ['cus-1'], attachments: [], replyTo: null })}>submit-mention</button>
      <button type="button" onClick={() => void props.onSubmit({ body: 'Ảnh này', mentions: [], attachments: [], replyTo: props.replyTo, replyAttachmentId: props.replyAttachmentId })}>submit-reply</button>
      <button type="button" onClick={() => props.editing && void props.onSaveEdit(props.editing, 'Đã sửa @Anh Nam', ['cus-1'])}>save-edit</button>
      <button type="button" onClick={() => props.onTyping(true)}>type</button>
      <button type="button" onClick={() => void props.uploadFile(new File(['x'], 'a.png', { type: 'image/png' })).then((a) => ((globalThis as unknown as { __up: unknown }).__up = a))}>upload</button>
    </div>
  ),
}));

const ME = 'staff-1';
const msg = (id: string, senderId: string, senderType: 'staff' | 'customer', body: string, seq: number) => ({
  id, conversationId: 'c1', senderId, senderType, senderName: senderType === 'staff' ? 'Nhân viên An' : 'Anh Nam', kind: 'text', body, mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null,
  isEdited: false, isDeleted: false, createdAt: new Date(2026, 11, 16, 9, seq).toISOString(), updatedAt: '', seq,
});

const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

function backend(conversation: Record<string, unknown> = { kind: 'direct' }, extra: Record<string, unknown> = {}): jest.Mocked<ConnectBackend> {
  const page = { conversation, messages: [msg('m1', 'cus-1', 'customer', 'Báo giá giúp em', 1), msg('m2', ME, 'staff', 'Dạ vâng', 2)], hasMore: false, members: [], people: [{ id: 'cus-1', type: 'customer', displayName: 'Anh Nam' }, { id: ME, type: 'staff', displayName: 'Nhân viên An' }], pins: [], ...extra };
  return {
    kind: 'staff',
    conversations: jest.fn(),
    page: jest.fn().mockResolvedValue(page),
    send: jest.fn().mockResolvedValue({ message: {} }),
    edit: jest.fn(),
    recall: jest.fn().mockResolvedValue(undefined),
    react: jest.fn().mockResolvedValue({}),
    pin: jest.fn().mockResolvedValue({}),
    markRead: jest.fn().mockResolvedValue(undefined),
    search: jest.fn().mockResolvedValue({ messages: [msg('m1', 'cus-1', 'customer', 'Báo giá giúp em', 1)], hasMore: false }),
    upload: jest.fn().mockResolvedValue('att-9'),
    attachmentUrl: jest.fn(),
  } as unknown as jest.Mocked<ConnectBackend>;
}

describe('StaffChatThread (bộ chuyển ConnectBackend → bong bóng/ô soạn của chat nội bộ)', () => {
  it('dựng tin của khách và của mình bằng MessageBubble, đánh dấu đã đọc, không cho @tất cả', async () => {
    const b = backend();
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    const bubbles = screen.getAllByTestId('bubble');
    expect(bubbles[0].textContent).toContain('Anh Nam: Báo giá giúp em');
    expect(bubbles[0].getAttribute('data-mine')).toBe('false');
    expect(bubbles[0].getAttribute('data-show-sender')).toBe('true');
    expect(bubbles[1].getAttribute('data-mine')).toBe('true');
    expect(b.markRead).toHaveBeenCalledWith('c1');
    expect(screen.getByTestId('mention-all').textContent).toBe('false');
  });

  it('thao tác trên bong bóng đi đúng backend: cảm xúc, thu hồi, ghim; gửi tin kèm mã tệp; tải tệp lên trả đúng đính kèm', async () => {
    // Tin của mình vừa gửi (còn trong hạn thu hồi 15 phút).
    const b = backend({ kind: 'direct' }, { messages: [msg('m1', 'cus-1', 'customer', 'Báo giá giúp em', 1), { ...msg('m2', ME, 'staff', 'Dạ vâng', 2), createdAt: new Date().toISOString() }] });
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    fireEvent.click(screen.getAllByText('react')[0]);
    await waitFor(() => expect(b.react).toHaveBeenCalledWith('m1', 'like'));
    // Thu hồi, ghim: qua menu tin dùng chung (thu hồi hỏi lại bằng hộp chung).
    fireEvent.click(screen.getAllByText('menu')[1]);
    fireEvent.click(screen.getByRole('menuitem', { name: /Thu hồi/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Thu hồi tin nhắn?' })).getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(b.recall).toHaveBeenCalledWith('m2'));
    fireEvent.click(screen.getAllByText('menu')[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: /Ghim tin nhắn/ }));
    await waitFor(() => expect(b.pin).toHaveBeenCalledWith('m1', true));
    await act(async () => {
      fireEvent.click(screen.getByText('submit'));
    });
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'Xin chào', attachmentIds: ['att-1'], replyToId: null })));
    await act(async () => {
      fireEvent.click(screen.getByText('upload'));
    });
    await waitFor(() => expect(b.upload).toHaveBeenCalled());
    expect((globalThis as unknown as { __up: { id: string; isImage: boolean } }).__up).toMatchObject({ id: 'att-9', isImage: true });
  });

  it('khung bị ẩn (khung chat nổi đã đóng, tab nền) thì KHÔNG đánh dấu đã đọc; hiện ra mới đánh dấu', async () => {
    const observers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    const original = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        observers.push(callback);
      }
      observe(): void {
        /* bỏ qua */
      }
      disconnect(): void {
        /* bỏ qua */
      }
    };
    try {
      const b = backend();
      render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
      await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
      act(() => observers.forEach((cb) => cb([{ isIntersecting: false }])));
      expect(b.markRead).not.toHaveBeenCalled();
      act(() => observers.forEach((cb) => cb([{ isIntersecting: true }])));
      await waitFor(() => expect(b.markRead).toHaveBeenCalledTimes(1));
      // Cửa sổ ẩn rồi hiện lại: tin đã đọc thì không gọi lại.
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(b.markRead).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = original;
    }
  });

  it('trả lời một ảnh của tin: bong bóng bật trả lời từng ảnh + ảnh thu nhỏ; ô soạn nhận mã ảnh; gửi kèm replyToAttachmentId', async () => {
    const b = backend();
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    expect(screen.getAllByTestId('bubble')[0].getAttribute('data-can-reply')).toBe('true');
    expect(screen.getAllByTestId('bubble')[0].getAttribute('data-reply-thumb')).toBe('true');
    fireEvent.click(screen.getAllByText('reply-image')[0]);
    expect(screen.getByTestId('reply-attachment').textContent).toBe('att-2');
    await act(async () => {
      fireEvent.click(screen.getByText('submit-reply'));
    });
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'Ảnh này', replyToId: 'm1', replyToAttachmentId: 'att-2' })));
    expect(screen.getByTestId('reply-attachment').textContent).toBe('');
  });

  it('lỗi từ máy chủ hiện thông báo, không văng', async () => {
    const b = backend();
    b.react.mockRejectedValueOnce(new Error('Không có quyền'));
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    fireEvent.click(screen.getAllByText('react')[0]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Không có quyền');
    // Dòng lỗi đóng được như chat nội bộ.
    fireEvent.click(within(alert).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('StaffChatThread: ngang bằng chat nội bộ (tìm tin, ghim, chuyển tiếp, nhắc tên, đang nhập, nháp, nhóm đã giải tán)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('nút Tìm tin nhắn ở đầu khung do nơi dùng dựng (hàm `header`) mở ô tìm; tìm đi đúng backend', async () => {
    const b = backend();
    render(
      <StaffChatThread
        backend={b}
        conversationId="c1"
        meId={ME}
        title="Anh Nam"
        header={(tools) => <button type="button" aria-pressed={tools.searching} onClick={tools.toggleSearch}>Tìm tin nhắn</button>}
      />,
    );
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    expect(screen.queryByTestId('thread-search')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tìm tin nhắn' }));
    expect(screen.getByRole('button', { name: 'Tìm tin nhắn' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByText('run-search'));
    });
    expect(b.search).toHaveBeenCalledWith('c1', 'báo giá', undefined);
    expect((globalThis as unknown as { __hits: Array<{ id: string }> }).__hits.map((h) => h.id)).toEqual(['m1']);
  });

  it('thanh tin ghim có tin đã ghim; bỏ ghim đi đúng backend', async () => {
    const b = backend({ kind: 'direct' }, { pins: [{ message: msg('m1', 'cus-1', 'customer', 'Báo giá giúp em', 1), pinnedBy: ME, pinnedAt: '' }] });
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    expect(await screen.findByText(/ghim: Báo giá giúp em/)).toBeTruthy();
    expect(screen.getAllByTestId('bubble')[0].getAttribute('data-pinned')).toBe('true');
    fireEvent.click(screen.getByText('unpin'));
    await waitFor(() => expect(b.pin).toHaveBeenCalledWith('m1', false));
  });

  it('gửi và sửa tin kèm người được nhắc tên; ô soạn có nháp riêng loại "connect" và danh sách người nhắc được', async () => {
    const b = backend({ kind: 'direct' }, { messages: [msg('m1', 'cus-1', 'customer', 'Báo giá giúp em', 1), { ...msg('m2', ME, 'staff', 'Dạ vâng', 2), createdAt: new Date().toISOString() }] });
    staffApi.editMessage.mockResolvedValue({});
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    expect(screen.getByTestId('draft-kind').textContent).toBe('connect');
    expect(screen.getByTestId('mention-people').textContent).toBe('cus-1,staff-1');
    expect(screen.getAllByTestId('bubble')[0].getAttribute('data-mention-name')).toBe('Nhân viên An');
    await act(async () => {
      fireEvent.click(screen.getByText('submit-mention'));
    });
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'Chào @Anh Nam', mentions: ['cus-1'] })));
    fireEvent.click(screen.getAllByText('menu')[1]);
    fireEvent.click(screen.getByRole('menuitem', { name: /Sửa tin/ }));
    await act(async () => {
      fireEvent.click(screen.getByText('save-edit'));
    });
    await waitFor(() => expect(staffApi.editMessage).toHaveBeenCalledWith('m2', 'Đã sửa @Anh Nam', ['cus-1']));
  });

  it('người được nhắc không ở trong hội thoại: báo như chat nội bộ', async () => {
    const b = backend();
    b.send.mockResolvedValueOnce({ message: {}, droppedMentions: ['cus-1'] } as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    await act(async () => {
      fireEvent.click(screen.getByText('submit-mention'));
    });
    expect((await screen.findByRole('alert')).textContent).toContain('Anh Nam không ở trong cuộc trò chuyện nên không được nhắc tên.');
  });

  it('nhóm có từ 2 người: cho @tất cả', async () => {
    render(<StaffChatThread backend={backend({ kind: 'group', memberCount: 3, myRole: 'member' })} conversationId="c1" meId={ME} title="Nhóm" />);
    await waitFor(() => expect(screen.getByTestId('mention-all').textContent).toBe('true'));
  });

  it('chuyển tiếp: chỉ liệt kê hội thoại khách KHÁC (bỏ hội thoại đang mở và nhóm đã giải tán), gửi đúng API chuyển tiếp của Connect', async () => {
    const b = backend();
    staffApi.chatList.mockResolvedValue({
      items: [
        { id: 'c1', kind: 'direct', title: 'Anh Nam', people: [], memberCount: 2, customer: null },
        { id: 'c2', kind: 'direct', title: 'Chị Mai', alias: 'Mai kế toán', people: [], memberCount: 2, customer: null },
        { id: 'g1', kind: 'group', title: 'Nhóm Solar', people: [], memberCount: 4, customer: null },
        { id: 'g2', kind: 'group', title: 'Nhóm cũ', people: [], memberCount: 4, customer: null, dissolvedAt: '2026-12-20T00:00:00Z' },
      ],
      unreadTotal: 0,
    });
    staffApi.forward.mockResolvedValue({ messages: [] });
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    fireEvent.click(screen.getAllByText('forward')[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Chuyển tiếp tin nhắn' });
    await within(dialog).findByText('Mai kế toán');
    expect(within(dialog).queryByText('Anh Nam')).toBeNull();
    expect(within(dialog).queryByText('Nhóm cũ')).toBeNull();
    fireEvent.click(within(dialog).getByText('Mai kế toán'));
    fireEvent.click(within(dialog).getByText('Nhóm Solar'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Chuyển tiếp (2)' }));
    await waitFor(() => expect(staffApi.forward).toHaveBeenCalledWith('m1', ['c2', 'g1']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('đang nhập: gõ thì gửi nhịp connect.typing (gom nhịp); khách đang nhập thì hiện dòng "… đang nhập…"', async () => {
    const b = backend();
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    fireEvent.click(screen.getByText('type'));
    fireEvent.click(screen.getByText('type'));
    expect(mockSendRealtime).toHaveBeenCalledTimes(1);
    expect(mockSendRealtime).toHaveBeenCalledWith('connect.typing', { conversationId: 'c1' });
    act(() => mockRealtime?.({ event: 'connect.typing', userId: 'cus-1', data: { conversationId: 'other', actorType: 'customer', actorId: 'cus-1', customerId: 'cus-1', name: '', typing: true } }));
    expect(screen.queryByText(/đang nhập/)).toBeNull();
    // `ConnectTypingSignal` của khách: tên rỗng, tra theo (loại, mã) trong hội thoại.
    act(() => mockRealtime?.({ event: 'connect.typing', userId: 'cus-1', data: { conversationId: 'c1', actorType: 'customer', actorId: 'cus-1', customerId: 'cus-1', name: '', typing: true } }));
    expect(screen.getByText('Anh Nam đang nhập…')).toBeTruthy();
    // Ba chấm động như chat nội bộ.
    expect(within(screen.getByTestId('thread-status')).getByTestId('typing-dots')).toBeTruthy();
  });

  it('đang nhập của ĐỒNG NGHIỆP: đọc actorType/actorId (customerId null), hiện tên máy chủ gửi; tín hiệu của chính mình thì bỏ', async () => {
    render(<StaffChatThread backend={backend()} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    act(() => mockRealtime?.({ event: 'connect.typing', userId: ME, data: { conversationId: 'c1', actorType: 'staff', actorId: ME, customerId: null, name: 'Nhân viên An', typing: true } }));
    expect(screen.queryByText(/đang nhập/)).toBeNull();
    act(() => mockRealtime?.({ event: 'connect.typing', userId: 'staff-2', data: { conversationId: 'c1', actorType: 'staff', actorId: 'staff-2', customerId: null, name: 'Chị Hoa', typing: true } }));
    expect(screen.getByText('Chị Hoa đang nhập…')).toBeTruthy();
  });

  it('tin hệ thống giải tán nhóm (`group.dissolved`) hiện thành dòng giữa khung, không phải dòng trống', async () => {
    const dissolvedLine = { ...msg('m3', ME, 'staff', 'Nhân viên An đã giải tán nhóm', 3), kind: 'system', systemEvent: { type: 'group.dissolved' } };
    const b = backend({ kind: 'group', memberCount: 3, myRole: 'owner', dissolvedAt: '2026-12-22T00:00:00Z' });
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [...page.messages, dissolvedLine] } as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Nhóm" />);
    expect((await screen.findByTestId('system-line')).textContent).toBe('Nhân viên An đã giải tán nhóm');
  });

  it('nhóm đã giải tán: không có ô soạn (báo rõ), bong bóng chỉ xem, không ghim', async () => {
    render(<StaffChatThread backend={backend({ kind: 'group', memberCount: 3, myRole: 'owner', dissolvedAt: '2026-12-22T00:00:00Z' })} conversationId="c1" meId={ME} title="Nhóm" />);
    expect((await screen.findByRole('status')).textContent).toMatch(/Nhóm đã giải tán/);
    expect(screen.queryByText('submit')).toBeNull();
    expect(screen.getAllByTestId('bubble')[0].getAttribute('data-read-only')).toBe('true');
    expect(screen.queryByText('pin')).toBeNull();
  });

  it('nhóm chỉ trưởng/phó được gửi tin: thành viên thường thấy thông báo khoá', async () => {
    render(<StaffChatThread backend={backend({ kind: 'group', memberCount: 3, myRole: 'member', groupSettings: { membersPost: false, membersPin: true, membersEditInfo: true, joinApproval: true } })} conversationId="c1" meId={ME} title="Nhóm" />);
    expect((await screen.findByRole('status')).textContent).toMatch(/Chỉ trưởng nhóm và phó nhóm được gửi tin/);
  });
});

/** Giả kích thước dải tin (jsdom không dàn trang): `scrollTop` ghi được, cao nội dung / khung cố định. */
function sizeScroller(element: HTMLElement, size: { scrollHeight: number | (() => number); clientHeight: number; scrollTop: number }) {
  let top = size.scrollTop;
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => (typeof size.scrollHeight === 'function' ? size.scrollHeight() : size.scrollHeight) });
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => size.clientHeight });
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
  return { setHeight: (height: number) => { size.scrollHeight = height; }, top: () => top, scrollTo: (value: number) => { top = value; fireEvent.scroll(element); } };
}

const image = (id: string, name = `${id}.jpg`) => ({ id, fileName: name, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
const file = (id: string, name: string, type = 'application/pdf') => ({ id, fileName: name, contentType: type, sizeBytes: 2048, isImage: false });

describe('StaffChatThread: dải tin như chat nội bộ (vạch ngày, cuộn, tin mới, đã đọc, xem ảnh, xem tệp, nhắn riêng)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPreview.source = undefined;
  });

  it('vạch ngày giữa các tin khác ngày; tin liền nhau cùng người (dưới 5 phút) gộp chuỗi', async () => {
    const b = backend();
    const day1a = { ...msg('m1', 'cus-1', 'customer', 'Chào', 1), createdAt: '2026-12-15T09:00:00' };
    const day1b = { ...msg('m2', 'cus-1', 'customer', 'Cho hỏi', 2), createdAt: '2026-12-15T09:02:00' };
    const day2 = { ...msg('m3', 'cus-1', 'customer', 'Báo giá?', 3), createdAt: '2026-12-16T08:00:00' };
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [day1a, day1b, day2] } as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(3));
    expect(screen.getAllByTestId('date-divider').map((d) => d.textContent)).toEqual(['ngày 2026-12-15', 'ngày 2026-12-16']);
    const bubbles = screen.getAllByTestId('bubble');
    expect(bubbles.map((el) => [el.getAttribute('data-first'), el.getAttribute('data-last')])).toEqual([['true', 'false'], ['false', 'true'], ['true', 'true']]);
    expect(screen.queryByText('Tải tin cũ hơn')).toBeNull();
  });

  it('đang đọc tin cũ: tin mới không kéo xuống, hiện nút "Tin mới", chưa đánh dấu đã đọc; cuộn tới cuối mới đánh dấu', async () => {
    const b = backend();
    const view = render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    await waitFor(() => expect(b.markRead).toHaveBeenCalledTimes(1));
    const list = screen.getByRole('log', { name: 'Tin nhắn' });
    const box = sizeScroller(list, { scrollHeight: 2000, clientHeight: 400, scrollTop: 1600 });
    box.scrollTo(300);
    // Khách nhắn thêm trong lúc mình đang cuộn lên.
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [...page.messages, msg('m3', 'cus-1', 'customer', 'Có ai không?', 3)] } as never);
    box.setHeight(2100);
    view.rerender(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    // Tải lại (tín hiệu realtime) qua thao tác bất kỳ: cảm xúc tải lại trang tin.
    fireEvent.click(screen.getAllByText('react')[0]);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(3));
    expect(box.top()).toBe(300);
    expect(screen.getByRole('button', { name: 'Tin mới' })).toBeTruthy();
    expect(b.markRead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Tin mới' }));
    expect(box.top()).toBe(2100);
    expect(screen.queryByRole('button', { name: 'Tin mới' })).toBeNull();
    await waitFor(() => expect(b.markRead).toHaveBeenCalledTimes(2));
  });

  it('cuộc đã đủ một trang (30 tin): tin mới đẩy tin cũ nhất ra khỏi trang (số tin không đổi) vẫn kéo xuống cuối', async () => {
    // Lỗi trên bản cũ: chỉ cuộn khi SỐ tin đổi; trang tin cố định 30 tin nên cuộc dài có tin mới mà số tin vẫn là 30, khung đứng yên, phải tự lăn chuột.
    const full = Array.from({ length: 30 }, (_, i) => msg(`m${i + 1}`, i % 2 ? ME : 'cus-1', i % 2 ? 'staff' : 'customer', `Tin ${i + 1}`, i + 1));
    const b = backend({ kind: 'direct' }, { messages: full, hasMore: true });
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(30));
    const list = screen.getByRole('log', { name: 'Tin nhắn' });
    const box = sizeScroller(list, { scrollHeight: 3000, clientHeight: 400, scrollTop: 2600 });
    box.scrollTo(2600);
    // Khách nhắn: máy chủ trả 30 tin cuối (m2..m31), tin chữ và nội dung cao thêm.
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [...full.slice(1), msg('m31', 'cus-1', 'customer', 'Tin mới của khách', 31)] } as never);
    box.setHeight(3080);
    // Tải lại như khi có tín hiệu realtime: thao tác bất kỳ tải lại trang tin.
    fireEvent.click(screen.getAllByText('react')[0]);
    await waitFor(() => expect(screen.getAllByTestId('bubble').at(-1)?.textContent).toContain('Tin mới của khách'));
    expect(screen.getAllByTestId('bubble')).toHaveLength(30);
    expect(box.top()).toBe(3080);
    expect(screen.queryByRole('button', { name: 'Tin mới' })).toBeNull();
  });

  it('cuộn lên gần đỉnh: tự tải tin cũ hơn và giữ nguyên chỗ đang đọc', async () => {
    const b = backend({ kind: 'direct' }, { hasMore: true });
    const olderPage = { conversation: { kind: 'direct' }, messages: [msg('m0', 'cus-1', 'customer', 'Tin cũ', 0)], hasMore: false, members: [], people: [], pins: [] };
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    const list = screen.getByRole('log', { name: 'Tin nhắn' });
    // Mỗi tin cao 300px trong khung 400px (hai tin đầu: 600px, cuộn được).
    const box = sizeScroller(list, { scrollHeight: () => list.querySelectorAll('[data-testid="bubble"]').length * 300, clientHeight: 400, scrollTop: 200 });
    b.page.mockResolvedValueOnce(olderPage as never);
    box.scrollTo(20);
    await waitFor(() => expect(b.page).toHaveBeenCalledWith('c1', 'm1'));
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(3));
    // 900 - 600 + 20: tin cũ chèn lên trên, chỗ đang đọc đứng yên.
    expect(box.top()).toBe(320);
  });

  it('xem ảnh: cả cuộc (mọi ảnh đã tải, có nạp lùi), trả lời đúng ảnh, chuyển tiếp tin chứa ảnh', async () => {
    const b = backend({ kind: 'direct' }, { hasMore: true });
    const page = await b.page('c1');
    b.page.mockResolvedValue({
      ...page,
      messages: [{ ...msg('m1', 'cus-1', 'customer', '', 1), attachments: [image('a1'), image('a2')] }, { ...msg('m2', ME, 'staff', '', 2), attachments: [image('a3')] }],
    } as never);
    staffApi.chatList.mockResolvedValue({ items: [], unreadTotal: 0 });
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    fireEvent.click(await screen.findByText('ảnh a2.jpg'));
    const viewer = screen.getByRole('dialog', { name: 'Xem ảnh' });
    expect(viewer.getAttribute('data-gallery')).toBe('a1,a2,a3');
    expect(viewer.getAttribute('data-has-older')).toBe('true');
    fireEvent.click(within(viewer).getByText('lightbox-reply'));
    expect(screen.getByTestId('reply-attachment').textContent).toBe('a2');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Xem ảnh' })).getByText('lightbox-forward'));
    expect(await screen.findByRole('dialog', { name: 'Chuyển tiếp tin nhắn' })).toBeTruthy();
  });

  it('bấm tệp: mở khung xem trước trong trang (các tệp cùng tin), URL lấy tươi qua đường tệp của Connect', async () => {
    const b = backend();
    b.attachmentUrl.mockResolvedValue({ url: 'https://files.test/bao-gia.pdf', expiresAt: '' } as never);
    const page = await b.page('c1');
    const pdf = file('f1', 'bao-gia.pdf');
    const sheet = file('f2', 'bang-gia.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    b.page.mockResolvedValue({ ...page, messages: [{ ...msg('m1', 'cus-1', 'customer', '', 1), attachments: [pdf, sheet] }] } as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    fireEvent.click(await screen.findByText('tệp bao-gia.pdf'));
    expect(mockPreview.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'f1' }), [expect.objectContaining({ id: 'f1' }), expect.objectContaining({ id: 'f2' })], expect.any(Function));
    await expect(mockPreview.source?.resolveUrl({ id: 'f1' })).resolves.toBe('https://files.test/bao-gia.pdf');
    expect(b.attachmentUrl).toHaveBeenCalledWith('f1');
    // Tin chứa tệp đi theo khung xem: "Xem tin nhắn gốc" tới đúng tin và nháy đúng tệp.
    const messageOf = mockPreview.open.mock.calls[0][2] as (id: string) => string | undefined;
    expect(messageOf('f2')).toBe('m1');
    const original = mockPreview.actions?.find((action) => action.key === 'show-original');
    expect(original).toBeTruthy();
    mockFlash.mockClear();
    act(() => original?.onSelect({ id: 'f2', messageId: 'm1' }));
    await waitFor(() => expect(mockFlash).toHaveBeenCalledWith(expect.anything(), 'm1', 'f2'));
  });

  it('xem ảnh: "Xem tin nhắn gốc" đóng màn xem rồi tới đúng tin của ảnh đang xem; tin chưa tải thì nạp lùi', async () => {
    const b = backend({ kind: 'direct' }, { hasMore: true });
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [{ ...msg('m2', 'cus-1', 'customer', '', 2), attachments: [image('a2')] }] } as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    fireEvent.click(await screen.findByText('ảnh a2.jpg'));
    mockFlash.mockClear();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Xem ảnh' })).getByText('lightbox-original'));
    expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull();
    expect(mockFlash).toHaveBeenCalledWith(expect.anything(), 'm2', 'a2');
    // Tin không có trên màn hình: tải lùi từng trang rồi thử lại; không tới được thì báo lỗi.
    mockFlash.mockReturnValue(false);
    b.page.mockResolvedValueOnce({ ...page, messages: [msg('m0', 'cus-1', 'customer', 'Tin cũ', 0)], hasMore: false } as never).mockResolvedValue({ ...page, messages: [], hasMore: false } as never);
    fireEvent.click(await screen.findByText('ảnh a2.jpg'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Xem ảnh' })).getByText('lightbox-original'));
    await waitFor(() => expect(b.page).toHaveBeenCalledWith('c1', 'm2'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    mockFlash.mockReturnValue(true);
  });

  it('nhóm: bấm ảnh/tên người gửi gọi nhắn riêng đúng loại người (khách / đồng nghiệp); 1-1 thì không', async () => {
    const onOpenDirect = jest.fn();
    const group = backend({ kind: 'group', memberCount: 3, myRole: 'member' });
    const page = await group.page('c1');
    group.page.mockResolvedValue({
      ...page,
      messages: [...page.messages, { ...msg('m3', 'staff-2', 'staff', 'Em xem rồi', 3), senderName: 'Chị Hoa' }],
      people: [...page.people, { id: 'staff-2', type: 'staff', displayName: 'Chị Hoa' }],
    } as never);
    const view = render(<StaffChatThread backend={group} conversationId="c1" meId={ME} title="Nhóm" onOpenDirect={onOpenDirect} />);
    fireEvent.click(await screen.findByText('avatar Anh Nam'));
    expect(onOpenDirect).toHaveBeenCalledWith('cus-1', 'customer');
    fireEvent.click(screen.getByText('avatar Chị Hoa'));
    expect(onOpenDirect).toHaveBeenCalledWith('staff-2', 'staff');
    expect(screen.queryByText('avatar Nhân viên An')).toBeNull();
    view.unmount();
    render(<StaffChatThread backend={backend()} conversationId="c1" meId={ME} title="Anh Nam" onOpenDirect={onOpenDirect} />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    expect(screen.queryByText(/^avatar /)).toBeNull();
  });
});

describe('StaffChatThread: đợt 2 (tin đang gửi, bảng tin nhóm, ảnh nhóm, điều khiển từ cột thông tin)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGroupApi.notes.mockResolvedValue([]);
    mockGroupApi.polls.mockResolvedValue([]);
  });

  it('gửi tin: hiện ngay "Đang gửi"; lỗi thì "Gửi lỗi" + Gửi lại cùng clientId, gửi lại được thì bỏ bản chờ', async () => {
    const b = backend();
    let fail: (cause: Error) => void = () => undefined;
    b.send.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }) as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" meName="Nhân viên An" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    act(() => {
      fireEvent.click(screen.getByText('submit'));
    });
    const bubbles = screen.getAllByTestId('bubble');
    expect(bubbles).toHaveLength(3);
    expect(bubbles[2].getAttribute('data-status')).toBe('sending');
    expect(bubbles[2].textContent).toContain('Xin chào');
    await act(async () => {
      fail(new Error('Mất mạng'));
    });
    expect(screen.getAllByTestId('bubble')[2].getAttribute('data-status')).toBe('failed');
    expect(screen.getByRole('alert').textContent).toContain('Mất mạng');
    const clientId = (b.send.mock.calls[0][1] as { clientId: string }).clientId;
    // Gửi lại: máy chủ nhận đúng clientId cũ; trang tin mới có tin đó nên bản chờ biến mất.
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [...page.messages, { ...msg('m3', ME, 'staff', 'Xin chào', 3), clientId }] } as never);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Gửi lại' }));
    });
    expect((b.send.mock.calls[1][1] as { clientId: string }).clientId).toBe(clientId);
    // Bản chờ biến mất; dòng trạng thái chỉ còn dưới tin CUỐI của mình (như chat nội bộ).
    await waitFor(() => expect(screen.getAllByTestId('bubble').map((el) => el.getAttribute('data-status'))).toEqual(['', '', 'sent']));
  });

  it('nhóm: thanh bảng tin (ghi chú đã ghim, bình chọn đang mở) mở hộp ghi chú/bình chọn đi qua API nhóm của Connect', async () => {
    mockGroupApi.notes.mockResolvedValue([{ id: 'n1', title: 'Lịch giao hàng', body: 'Thứ 2', pinned: true }] as never);
    mockGroupApi.polls.mockResolvedValue([{ id: 'p1', question: 'Chọn ngày họp', closed: false, options: [] }] as never);
    render(<StaffChatThread backend={backend({ kind: 'group', memberCount: 3, myRole: 'owner' })} conversationId="c1" meId={ME} title="Nhóm" />);
    fireEvent.click(await screen.findByText('ghi chú Lịch giao hàng'));
    const notes = screen.getByRole('dialog', { name: 'Ghi chú nhóm' });
    expect([notes.getAttribute('data-can-write'), notes.getAttribute('data-admin'), notes.getAttribute('data-api')]).toEqual(['true', 'true', 'true']);
    fireEvent.click(screen.getByText('bình chọn Chọn ngày họp'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Bình chọn nhóm' })).getByText('vote'));
    expect(mockGroupApi.vote).toHaveBeenCalledWith('c1', 'p1', ['o1']);
  });

  it('1-1: không có bảng tin nhóm và không gọi API nhóm', async () => {
    render(<StaffChatThread backend={backend()} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    expect(screen.queryByTestId('board-bar')).toBeNull();
    expect(mockGroupApi.notes).not.toHaveBeenCalled();
  });

  it('đặt ảnh làm ảnh nhóm từ màn xem ảnh: ảnh của mình đặt thẳng; ảnh người khác tải về rồi tải lên lại; thành viên thường khi nhóm khoá đổi ảnh thì không có nút', async () => {
    const onChanged = jest.fn();
    const b = backend({ kind: 'group', memberCount: 3, myRole: 'member', groupSettings: { membersEditInfo: true, membersPin: true, membersPost: true, joinApproval: false } });
    b.attachmentUrl.mockResolvedValue({ url: 'https://files.test/a.jpg', expiresAt: '' } as never);
    const page = await b.page('c1');
    b.page.mockResolvedValue({
      ...page,
      messages: [{ ...msg('m1', 'cus-1', 'customer', '', 1), attachments: [image('a1')] }, { ...msg('m2', ME, 'staff', '', 2), attachments: [image('a2')] }],
    } as never);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(() => Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/jpeg' })) })) as never;
    try {
      render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Nhóm" onChanged={onChanged} />);
      fireEvent.click(await screen.findByText('ảnh a2.jpg'));
      await act(async () => {
        fireEvent.click(screen.getByText('lightbox-avatar'));
      });
      expect(mockGroupApi.setAvatar).toHaveBeenCalledWith('c1', 'a2');
      expect(b.upload).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('lightbox-close'));
      fireEvent.click(screen.getByText('ảnh a1.jpg'));
      await act(async () => {
        fireEvent.click(screen.getByText('lightbox-avatar'));
      });
      expect(b.upload).toHaveBeenCalledWith('c1', expect.objectContaining({ name: 'a1.jpg' }));
      expect(mockGroupApi.setAvatar).toHaveBeenLastCalledWith('c1', 'att-9');
      expect(onChanged).toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('thành viên thường khi nhóm tắt đổi ảnh: màn xem ảnh không có "Đặt làm ảnh nhóm"', async () => {
    const b = backend({ kind: 'group', memberCount: 3, myRole: 'member', groupSettings: { membersEditInfo: false, membersPin: true, membersPost: true, joinApproval: false } });
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [{ ...msg('m1', 'cus-1', 'customer', '', 1), attachments: [image('a1')] }] } as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Nhóm" />);
    fireEvent.click(await screen.findByText('ảnh a1.jpg'));
    expect(screen.queryByText('lightbox-avatar')).toBeNull();
  });

  it('cột thông tin: nhận tin đang ghim, mở ô tìm và bỏ ghim qua controlRef', async () => {
    const onPinsChange = jest.fn();
    const control = createRef<StaffThreadControl>();
    const b = backend({ kind: 'direct' }, { pins: [{ message: msg('m1', 'cus-1', 'customer', 'Báo giá giúp em', 1), pinnedBy: ME, pinnedAt: '' }] });
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" onPinsChange={onPinsChange} controlRef={control} />);
    await waitFor(() => expect(onPinsChange).toHaveBeenCalledWith([expect.objectContaining({ message: expect.objectContaining({ id: 'm1' }) })]));
    act(() => control.current?.openSearch());
    expect(screen.getByTestId('thread-search')).toBeTruthy();
    act(() => control.current?.unpin('m1'));
    await waitFor(() => expect(b.pin).toHaveBeenCalledWith('m1', false));
  });
});

describe('StaffChatThread: tin mới nhất luôn hiện như chat nội bộ (khung nhúng của trợ lý, khung hẹp)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('gửi tin khi đang đọc tin cũ: kéo xuống cuối ngay (bong bóng "đang gửi") và đẩy cuộc lên đầu danh sách Khách hàng', async () => {
    const { onCustomerListBump } = jest.requireActual('./list-bump') as typeof import('./list-bump');
    const bumps: Array<{ id: string; preview?: string }> = [];
    const off = onCustomerListBump((bump) => bumps.push(bump));
    try {
      const b = backend();
      let resolveSend: (value: unknown) => void = () => undefined;
      b.send.mockImplementation(() => new Promise((resolve) => { resolveSend = resolve as (value: unknown) => void; }));
      const changed = jest.fn();
      render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" onChanged={changed} />);
      await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
      const list = screen.getByRole('log', { name: 'Tin nhắn' });
      const box = sizeScroller(list, { scrollHeight: () => list.querySelectorAll('[data-testid="bubble"]').length * 300, clientHeight: 400, scrollTop: 200 });
      box.scrollTo(0);
      await act(async () => {
        fireEvent.click(screen.getByText('submit'));
      });
      // Bong bóng đang gửi đã hiện và dải tin đã xuống cuối (3 tin × 300px), chưa chờ máy chủ.
      expect(screen.getAllByTestId('bubble')).toHaveLength(3);
      expect(box.top()).toBe(900);
      expect(bumps).toEqual([{ id: 'c1', at: expect.any(String), preview: 'Bạn: Xin chào' }]);
      await act(async () => resolveSend({ message: {} }));
      await waitFor(() => expect(changed).toHaveBeenCalled());
      expect(bumps.length).toBe(2);
    } finally {
      off();
    }
  });

  it('đang ở cuối: ảnh tải xong làm dải tin cao thêm thì kéo lại xuống cuối; đang đọc tin cũ thì đứng yên', async () => {
    const b = backend();
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [...page.messages, { ...msg('m3', 'cus-1', 'customer', '', 3), attachments: [image('a1')] }] } as never);
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(3));
    const list = screen.getByRole('log', { name: 'Tin nhắn' });
    const box = sizeScroller(list, { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 });
    box.scrollTo(600);
    // Ảnh tải xong: cao thêm 300px. Ảnh là <img> trong dải tin (sự kiện `load` không nổi bọt: bắt ở pha capture).
    const img = document.createElement('img');
    list.appendChild(img);
    box.setHeight(1300);
    fireEvent.load(img);
    expect(box.top()).toBe(1300);
    // Cuộn lên đọc tin cũ: ảnh khác tải xong không kéo xuống.
    box.scrollTo(100);
    box.setHeight(1600);
    fireEvent.load(img);
    expect(box.top()).toBe(100);
  });

  it('khung tin thấp đi (khung soạn cao lên khi trả lời, dòng "đang nhập", khung nhúng đổi cỡ): đang ở cuối thì vẫn thấy tin cuối', async () => {
    const callbacks: Array<() => void> = [];
    const original = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe(): void {
        /* bỏ qua */
      }
      disconnect(): void {
        /* bỏ qua */
      }
    };
    try {
      const b = backend();
      render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
      await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
      const list = screen.getByRole('log', { name: 'Tin nhắn' });
      const size = { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 };
      const box = sizeScroller(list, size);
      box.scrollTo(600);
      size.clientHeight = 300;
      act(() => callbacks.forEach((cb) => cb()));
      expect(box.top()).toBe(1000);
    } finally {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = original;
    }
  });
});

describe('StaffChatThread: chia sẻ vị trí trực tiếp với khách', () => {
  const geo = { watchPosition: jest.fn(() => 5), clearWatch: jest.fn() };
  beforeAll(() => Object.defineProperty(window.navigator, 'geolocation', { value: geo, configurable: true }));
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('ô soạn cho chia sẻ trực tiếp; gửi kèm liveMinutes qua backend nhân viên, máy này theo dõi vị trí theo kênh nhân viên', async () => {
    const b = backend();
    const liveUntil = new Date(Date.now() + 60 * 60_000).toISOString();
    b.send.mockResolvedValue({ message: { ...msg('m-live', ME, 'staff', 'Vị trí trực tiếp', 3), location: { lat: 10.77, lng: 106.7, accuracy: 15, label: null, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), liveUntil, endedAt: null, live: true, distanceMeters: 0 } } } as never);
    Object.assign(b, { location: { key: 'test:staff', update: jest.fn().mockResolvedValue({ live: true }), stop: jest.fn().mockResolvedValue({}), trail: jest.fn() } });
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getByTestId('allow-live').textContent).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'send-live' }));
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: '', location: expect.objectContaining({ lat: 10.77, liveMinutes: 60 }) })));
    await waitFor(() => expect(localStorage.getItem('ep-chat-live-locations:test:staff')).toContain('m-live'));
    expect(geo.watchPosition).toHaveBeenCalled();
  });

  it('backend không có API vị trí: không cho chia sẻ trực tiếp', async () => {
    render(<StaffChatThread backend={backend()} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getByTestId('allow-live').textContent).toBe('false'));
  });
});
