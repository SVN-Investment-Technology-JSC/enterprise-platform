/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { StaffChatThread } from './staff-chat-thread';

jest.mock('./connect-realtime', () => ({ useConnectRealtime: () => undefined }));
// Bong bóng và ô soạn thật là của chat nội bộ (đã có kiểm thử riêng); ở đây kiểm BỘ CHUYỂN: dữ liệu Connect đi vào đúng props và thao tác đi ra đúng backend.
jest.mock('@enterprise-platform/feature-chat', () => ({
  deliveryStatus: () => ({ kind: 'sent' }),
  MessageBubble: (props: { message: { id: string; body: string; senderName: string }; mine: boolean; showSender: boolean; onReact: (m: unknown, r: string | null) => void; onRecall: (m: unknown) => void; onPin: (m: unknown, pin: boolean) => void; onReply: (m: unknown, attachmentId?: string) => void; pinned?: boolean; replyPerAttachment?: boolean; replyThumbUrl?: unknown }) => (
    <div data-testid="bubble" data-mine={String(props.mine)} data-show-sender={String(props.showSender)} data-pinned={String(Boolean(props.pinned))} data-reply-per-attachment={String(Boolean(props.replyPerAttachment))} data-reply-thumb={String(typeof props.replyThumbUrl === 'function')}>
      {props.message.senderName}: {props.message.body}
      <button type="button" onClick={() => props.onReact(props.message, 'like')}>react</button>
      <button type="button" onClick={() => props.onRecall(props.message)}>recall</button>
      <button type="button" onClick={() => props.onPin(props.message, true)}>pin</button>
      <button type="button" onClick={() => props.onReply(props.message, 'att-2')}>reply-image</button>
    </div>
  ),
  Composer: (props: { onSubmit: (v: { body: string; mentions: string[]; attachments: Array<{ id: string }>; replyTo: unknown; replyAttachmentId?: string | null }) => Promise<void>; uploadFile: (f: File) => Promise<{ id: string; fileName: string }>; allowMentionAll: boolean; replyTo: unknown; replyAttachmentId?: string | null }) => (
    <div>
      <span data-testid="mention-all">{String(props.allowMentionAll)}</span>
      <span data-testid="reply-attachment">{props.replyAttachmentId ?? ''}</span>
      <button type="button" onClick={() => void props.onSubmit({ body: 'Xin chào', mentions: [], attachments: [{ id: 'att-1' }], replyTo: null })}>submit</button>
      <button type="button" onClick={() => void props.onSubmit({ body: 'Ảnh này', mentions: [], attachments: [], replyTo: props.replyTo, replyAttachmentId: props.replyAttachmentId })}>submit-reply</button>
      <button type="button" onClick={() => void props.uploadFile(new File(['x'], 'a.png', { type: 'image/png' })).then((a) => ((globalThis as unknown as { __up: unknown }).__up = a))}>upload</button>
    </div>
  ),
}));

const ME = 'staff-1';
const msg = (id: string, senderId: string, senderType: 'staff' | 'customer', body: string, seq: number) => ({
  id, conversationId: 'c1', senderId, senderType, senderName: senderType === 'staff' ? 'Nhân viên An' : 'Anh Nam', kind: 'text', body, mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null,
  isEdited: false, isDeleted: false, createdAt: new Date(2026, 11, 16, 9, seq).toISOString(), updatedAt: '', seq,
});

function backend(): jest.Mocked<ConnectBackend> {
  const page = { conversation: { kind: 'direct' }, messages: [msg('m1', 'cus-1', 'customer', 'Báo giá giúp em', 1), msg('m2', ME, 'staff', 'Dạ vâng', 2)], hasMore: false, members: [], people: [{ id: 'cus-1', type: 'customer', displayName: 'Anh Nam' }, { id: ME, type: 'staff', displayName: 'Nhân viên An' }], pins: [] };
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
    search: jest.fn(),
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
