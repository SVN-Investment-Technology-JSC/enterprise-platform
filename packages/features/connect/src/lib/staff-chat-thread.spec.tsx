/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { StaffChatThread } from './staff-chat-thread';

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
jest.mock('./connect-api', () => ({ staffApi: { editMessage: jest.fn(), forward: jest.fn(), chatList: jest.fn() } }));
// Bong bóng và ô soạn thật là của chat nội bộ (đã có kiểm thử riêng); ở đây kiểm BỘ CHUYỂN: dữ liệu Connect đi vào đúng props và thao tác đi ra đúng backend.
jest.mock('@enterprise-platform/feature-chat', () => ({
  ChatSystemLine: (props: { children: unknown }) => <div data-testid="system-line">{props.children as never}</div>,
  deliveryStatus: () => ({ kind: 'sent' }),
  flashMessage: () => true,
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
  MessageBubble: (props: { message: { id: string; body: string; senderName: string }; mine: boolean; showSender: boolean; readOnly?: boolean; onReact: (m: unknown, r: string | null) => void; onRecall: (m: unknown) => void; onPin?: (m: unknown, pin: boolean) => void; onReply: (m: unknown, attachmentId?: string) => void; onEdit: (m: unknown) => void; onForward?: (m: unknown) => void; pinned?: boolean; replyPerAttachment?: boolean; replyThumbUrl?: unknown; mentionNameOf?: (id: string) => string }) => (
    <div data-testid="bubble" data-mine={String(props.mine)} data-show-sender={String(props.showSender)} data-pinned={String(Boolean(props.pinned))} data-read-only={String(Boolean(props.readOnly))} data-reply-per-attachment={String(Boolean(props.replyPerAttachment))} data-reply-thumb={String(typeof props.replyThumbUrl === 'function')} data-mention-name={props.mentionNameOf?.('staff-1') ?? ''}>
      {props.message.senderName}: {props.message.body}
      <button type="button" onClick={() => props.onReact(props.message, 'like')}>react</button>
      <button type="button" onClick={() => props.onRecall(props.message)}>recall</button>
      {props.onPin ? <button type="button" onClick={() => props.onPin?.(props.message, true)}>pin</button> : null}
      <button type="button" onClick={() => props.onReply(props.message, 'att-2')}>reply-image</button>
      <button type="button" onClick={() => props.onEdit(props.message)}>edit</button>
      {props.onForward ? <button type="button" onClick={() => props.onForward?.(props.message)}>forward</button> : null}
    </div>
  ),
  Composer: (props: { onSubmit: (v: { body: string; mentions: string[]; attachments: Array<{ id: string }>; replyTo: unknown; replyAttachmentId?: string | null }) => Promise<void>; onSaveEdit: (m: { id: string }, body: string, mentions: string[]) => Promise<void>; onTyping: (typing: boolean) => void; uploadFile: (f: File) => Promise<{ id: string; fileName: string }>; allowMentionAll: boolean; replyTo: unknown; replyAttachmentId?: string | null; editing: { id: string } | null; draftKind?: string; people: Array<{ id: string }> }) => (
    <div>
      <span data-testid="mention-all">{String(props.allowMentionAll)}</span>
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
    const b = backend();
    render(<StaffChatThread backend={b} conversationId="c1" meId={ME} title="Anh Nam" />);
    await waitFor(() => expect(screen.getAllByTestId('bubble')).toHaveLength(2));
    fireEvent.click(screen.getAllByText('react')[0]);
    await waitFor(() => expect(b.react).toHaveBeenCalledWith('m1', 'like'));
    fireEvent.click(screen.getAllByText('recall')[1]);
    await waitFor(() => expect(b.recall).toHaveBeenCalledWith('m2'));
    fireEvent.click(screen.getAllByText('pin')[0]);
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
    expect(screen.getAllByTestId('bubble')[0].getAttribute('data-reply-per-attachment')).toBe('true');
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
    expect((await screen.findByRole('alert')).textContent).toBe('Không có quyền');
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
    const b = backend();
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
    fireEvent.click(screen.getAllByText('edit')[1]);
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
    expect((await screen.findByRole('alert')).textContent).toBe('Anh Nam không ở trong cuộc trò chuyện nên không được nhắc tên.');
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
