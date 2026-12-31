/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { ConnectThread } from './connect-thread';
import { useConnectMessageMenu, type MessageMenuConfig } from './message-menu';
import { MessageBubble } from '@enterprise-platform/feature-chat';

jest.mock('./connect-realtime', () => ({
  CUSTOMER_TYPING_TTL_MS: 5_000,
  useConnectRealtime: () => undefined,
  useCustomerTyping: () => undefined,
  sendCustomerTyping: () => undefined,
}));
jest.mock('./customer-notify', () => ({ closeConversationNotifications: () => Promise.resolve() }));
jest.mock('./connect-api', () => ({
  ...jest.requireActual('./connect-api'),
  customerApi: { viewing: jest.fn(() => Promise.resolve()), staffAvatar: jest.fn(() => Promise.reject(new Error('404'))), forward: jest.fn(() => Promise.resolve({})) },
  createGroupApi: () => ({ avatarUrl: () => Promise.reject(new Error('404')) }),
}));
const mockApi = {
  kind: 'customer',
  settings: jest.fn(() => Promise.resolve({ recallWindowMinutes: 15 })),
  save: jest.fn(() => Promise.resolve({ messageId: 'x', saved: true, savedAt: '' })),
  hide: jest.fn(() => Promise.resolve()),
  markUnread: jest.fn(() => Promise.resolve({ conversationId: 'c1', unreadCount: 2 })),
  saved: jest.fn(),
  search: jest.fn(),
};
jest.mock('./message-actions-api', () => ({ messageActionsApi: () => mockApi, staffMessageApi: {} }));

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe = jest.fn();
    disconnect = jest.fn();
  };
  (globalThis as unknown as { crypto: { randomUUID: () => string } }).crypto.randomUUID ??= () => 'uuid';
});

const recent = () => new Date(Date.now() - 60_000).toISOString();
const msg = (over: Record<string, unknown>) => ({ id: 'm', conversationId: 'c1', senderId: 'staff-1', senderType: 'staff', senderName: 'Nhân viên An', kind: 'text', body: 'x', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: '2026-12-16T09:00:00Z', updatedAt: '', seq: 1, ...over });
const people = [{ id: 'staff-1', type: 'staff', displayName: 'Nhân viên An' }, { id: 'cus-1', type: 'customer', displayName: 'Anh Nam' }];
const conversation = () => ({
  id: 'c1', kind: 'direct', title: null, peerUserId: 'staff-1', memberIds: ['cus-1', 'staff-1'], memberCount: 2, myRole: 'member', muted: false, pinnedAt: null, unreadCount: 0, unreadMentionCount: 0,
  lastMessage: null, lastMessageAt: null, createdAt: '2026-12-16T08:00:00Z', avatarVersion: null, people,
}) as never;

function backend(messages: unknown[]): jest.Mocked<ConnectBackend> {
  const page = { conversation: conversation(), messages, hasMore: false, members: [{ userId: 'staff-1', role: 'member', lastReadAt: '2030-01-01T00:00:00Z', lastDeliveredAt: null }], people, pins: [] };
  return {
    kind: 'customer', conversations: jest.fn(), page: jest.fn().mockResolvedValue(page), send: jest.fn().mockResolvedValue({ message: {} }), edit: jest.fn(), recall: jest.fn().mockResolvedValue(undefined), react: jest.fn().mockResolvedValue({}), pin: jest.fn().mockResolvedValue({ pins: [] }),
    markRead: jest.fn().mockResolvedValue(undefined), search: jest.fn().mockResolvedValue({ messages: [], hasMore: false }), upload: jest.fn(), attachmentUrl: jest.fn().mockResolvedValue({ url: 'https://files.test/a', expiresAt: '' }),
    shared: jest.fn().mockResolvedValue({ items: [], hasMore: false, nextBefore: null }),
  } as unknown as jest.Mocked<ConnectBackend>;
}

/** Nhãn của các mục (bỏ biểu tượng và ghi chú "Quá hạn"). */
const menuLabels = () => within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' })).getAllByRole('menuitem').map((item) => item.children[1]?.textContent ?? '');
const bubbleOf = (text: string) => screen.getByText(text).closest('[data-message-id]') as HTMLElement;

describe('Menu tin ở cổng khách: menu dùng chung của chat (chuẩn thao tác chat, mục 2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('chuột phải vào tin của mình: đúng thứ tự chuẩn, hàng cảm xúc; tin quá 15 phút thì "Thu hồi" mờ kèm "Quá hạn" và dòng ghi hạn', async () => {
    render(<ConnectThread backend={backend([msg({ id: 'm1', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', body: 'Cho mình xin hoá đơn VAT nhé.' })])} conversation={conversation()} meId="cus-1" tenantName="Công ty A" forwardTargets={[conversation(), { ...(conversation() as object), id: 'c2' } as never]} />);
    await screen.findByText('Cho mình xin hoá đơn VAT nhé.');
    fireEvent.contextMenu(bubbleOf('Cho mình xin hoá đơn VAT nhé.'), { clientX: 120, clientY: 200 });
    expect(menuLabels()).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Ghim tin nhắn', 'Lưu tin nhắn', 'Đánh dấu chưa đọc', 'Thu hồi', 'Xoá chỉ ở phía tôi']);
    const menu = screen.getByRole('menu', { name: 'Thao tác với tin nhắn' });
    expect(within(menu).getByRole('group', { name: 'Thả cảm xúc' })).toBeTruthy();
    const recall = within(menu).getByRole('menuitem', { name: /Thu hồi/ }) as HTMLButtonElement;
    expect(recall.disabled).toBe(true);
    expect(recall.textContent).toContain('Quá hạn');
    expect(within(menu).getByText('Thu hồi trong 15 phút sau khi gửi.')).toBeTruthy();
    // Hai mục cuối màu đỏ.
    expect(within(menu).getByRole('menuitem', { name: /Xoá chỉ ở phía tôi/ }).className).toContain('danger');
    // Tin cuối của mình: dòng "Đã xem" dưới bong bóng, không có dấu ✔.
    expect(screen.getByText('Đã xem')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/✔/);
    // Esc đóng menu.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
  });

  it('tin có album: mở menu trên một ảnh thì "Trả lời ảnh này", "Tải xuống" đúng ảnh đó và "Tải xuống tất cả (n tệp)"; tin một tệp chỉ "Tải xuống"', async () => {
    const photo = (id: string) => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
    const b = backend([
      msg({ id: 'm1', body: 'Ảnh công trình', attachments: [photo('a1'), photo('a2')] }),
      msg({ id: 'm2', body: 'Báo giá', attachments: [{ id: 'f1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false }] }),
    ]);
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    try {
      render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" />);
      await screen.findByText('Ảnh công trình');
      const second = bubbleOf('Ảnh công trình').querySelector('[data-attachment-id="a2"]') as HTMLElement;
      fireEvent.contextMenu(second, { clientX: 10, clientY: 10 });
      expect(menuLabels()).toEqual(['Trả lời ảnh này', 'Sao chép', 'Tải xuống', 'Tải xuống tất cả (2 tệp)', 'Ghim tin nhắn', 'Lưu tin nhắn', 'Đánh dấu chưa đọc', 'Xoá chỉ ở phía tôi']);
      fireEvent.click(screen.getByRole('menuitem', { name: /^Tải xuống$/ }));
      await waitFor(() => expect(b.attachmentUrl).toHaveBeenCalledWith('a2'));
      expect(b.attachmentUrl).not.toHaveBeenCalledWith('a1');
      // Mở trên chữ của tin (không trỏ vào ảnh nào): "Trả lời" cả tin, chỉ còn "Tải xuống tất cả".
      fireEvent.contextMenu(screen.getByText('Ảnh công trình'), { clientX: 10, clientY: 10 });
      expect(menuLabels()).toContain('Trả lời');
      expect(menuLabels()).not.toContain('Tải xuống');
      fireEvent.click(screen.getByRole('menuitem', { name: /Tải xuống tất cả/ }));
      await waitFor(() => expect(b.attachmentUrl).toHaveBeenCalledWith('a1'));
      fireEvent.contextMenu(screen.getByText('Báo giá'), { clientX: 10, clientY: 10 });
      expect(menuLabels().filter((label) => label.startsWith('Tải xuống'))).toEqual(['Tải xuống']);
    } finally {
      open.mockRestore();
    }
  });

  it('tin của người khác: không có Thu hồi/Sửa; Lưu tin nhắn gọi API rồi tải lại, tin đã lưu hiện "Bỏ lưu tin nhắn"', async () => {
    const b = backend([msg({ id: 'm1', body: 'Đơn SO-1042 đã xuất kho.' })]);
    render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" />);
    await screen.findByText('Đơn SO-1042 đã xuất kho.');
    fireEvent.contextMenu(bubbleOf('Đơn SO-1042 đã xuất kho.'), { clientX: 10, clientY: 10 });
    expect(menuLabels()).toEqual(['Trả lời', 'Sao chép', 'Ghim tin nhắn', 'Lưu tin nhắn', 'Đánh dấu chưa đọc', 'Xoá chỉ ở phía tôi']);
    const first = await b.page.mock.results[0].value;
    b.page.mockResolvedValue({ ...first, messages: [msg({ id: 'm1', body: 'Đơn SO-1042 đã xuất kho.', saved: true })] });
    const calls = b.page.mock.calls.length;
    fireEvent.click(screen.getByRole('menuitem', { name: /Lưu tin nhắn/ }));
    await waitFor(() => expect(mockApi.save).toHaveBeenCalledWith('m1', true));
    await waitFor(() => expect(b.page.mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => {
      fireEvent.contextMenu(bubbleOf('Đơn SO-1042 đã xuất kho.'), { clientX: 10, clientY: 10 });
      expect(menuLabels()).toContain('Bỏ lưu tin nhắn');
    });
    fireEvent.click(screen.getByRole('menuitem', { name: /Bỏ lưu tin nhắn/ }));
    await waitFor(() => expect(mockApi.save).toHaveBeenCalledWith('m1', false));
  });

  it('thu hồi trong hạn: hỏi lại rồi thu hồi; xoá chỉ ở phía tôi: hỏi lại rồi gọi API; tin thu hồi hiện "Tin nhắn đã được thu hồi" và menu chỉ còn Xoá chỉ ở phía tôi', async () => {
    const b = backend([
      msg({ id: 'm1', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', body: 'Gửi nhầm', createdAt: recent() }),
      msg({ id: 'm2', senderId: 'staff-1', body: '', isDeleted: true }),
    ]);
    const onBack = jest.fn();
    render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" onBack={onBack} />);
    await screen.findByText('Gửi nhầm');
    expect(screen.getByText('Tin nhắn đã được thu hồi')).toBeTruthy();
    await waitFor(() => expect(mockApi.settings).toHaveBeenCalled());
    fireEvent.contextMenu(screen.getByText('Tin nhắn đã được thu hồi'), { clientX: 10, clientY: 10 });
    expect(menuLabels()).toEqual(['Xoá chỉ ở phía tôi']);
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.contextMenu(bubbleOf('Gửi nhầm'), { clientX: 10, clientY: 10 });
    // Tin mới gửi: sửa được và thu hồi được.
    expect(menuLabels()).toContain('Sửa tin');
    fireEvent.click(screen.getByRole('menuitem', { name: /Thu hồi/ }));
    const confirm = screen.getByRole('dialog', { name: 'Thu hồi tin nhắn?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(b.recall).toHaveBeenCalledWith('m1'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.contextMenu(bubbleOf('Gửi nhầm'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Xoá chỉ ở phía tôi/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Xoá tin nhắn ở phía bạn?' })).getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(mockApi.hide).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Đánh dấu chưa đọc từ tin: gọi API, đóng khung chat (như đánh dấu chưa đọc ở danh sách).
    fireEvent.contextMenu(bubbleOf('Gửi nhầm'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Đánh dấu chưa đọc/ }));
    await waitFor(() => expect(mockApi.markUnread).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
  });

  it('nhấn giữ trên điện thoại (~0,45 giây) mở menu tại chỗ ngón tay; vuốt thì không', async () => {
    jest.useFakeTimers();
    try {
      render(<ConnectThread backend={backend([msg({ id: 'm1', body: 'Giữ tôi' })])} conversation={conversation()} meId="cus-1" tenantName="Công ty A" />);
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        jest.advanceTimersByTime(10);
      });
      const bubble = await screen.findByText('Giữ tôi');
      fireEvent.touchStart(bubble, { touches: [{ clientX: 50, clientY: 60 }] });
      fireEvent.touchMove(bubble, { touches: [{ clientX: 90, clientY: 60 }] });
      act(() => {
        jest.advanceTimersByTime(600);
      });
      expect(screen.queryByRole('menu', { name: 'Thao tác với tin nhắn' })).toBeNull();
      fireEvent.touchStart(bubble, { touches: [{ clientX: 50, clientY: 60 }] });
      act(() => {
        jest.advanceTimersByTime(600);
      });
      const menu = screen.getByRole('menu', { name: 'Thao tác với tin nhắn' });
      expect(menu.style.top).toBe('60px');
      expect(bubbleOf('Giữ tôi').getAttribute('data-menu-open')).toBe('true');
    } finally {
      jest.useRealTimers();
    }
  });
});

/** Khung chat thu nhỏ dùng menu của Connect (như khung chat nhân viên / khách). */
function ConnectHarness({ messages, config }: { messages: readonly unknown[]; config: Partial<MessageMenuConfig> }) {
  const menu = useConnectMessageMenu({
    kind: 'staff',
    meId: 'staff-1',
    canPost: true,
    canPin: true,
    canForward: true,
    pinnedIds: new Set(),
    onReply: jest.fn(),
    onEdit: jest.fn(),
    onForward: jest.fn(),
    onPin: jest.fn(),
    onReact: jest.fn(),
    onRecall: jest.fn(async () => undefined),
    onChanged: jest.fn(),
    onError: jest.fn(),
    ...config,
  });
  return (
    <>
      {(messages as Array<Record<string, unknown>>).map((m) => (
        <MessageBubble key={m.id as string} message={m as never} me="staff-1" mine={m.senderId === 'staff-1'} first last showSender nameOf={() => 'An'} onReact={jest.fn()} onOpenMenu={menu.open as never} renderAttachments={(view) => <span>{view.attachments.map((a) => <button key={a.id} type="button" data-attachment-id={a.id}>{a.fileName}</button>)}</span>} />
      ))}
      {menu.element}
    </>
  );
}

describe('Menu tin của Connect = menu của chat nội bộ (cùng khả năng → cùng mục, cùng thứ tự)', () => {
  it('tin chữ của mình, đủ khả năng (trả lời, chuyển tiếp, ghim, nhắc hẹn): đúng chuỗi mục của khung chat nội bộ', async () => {
    render(<ConnectHarness messages={[msg({ id: 'm1', body: 'Báo giá', createdAt: recent() })]} config={{ onRemind: jest.fn() }} />);
    fireEvent.contextMenu(screen.getByText('Báo giá'), { clientX: 10, clientY: 10 });
    // Cùng chuỗi với ThreadView (thread-view.spec.tsx): mục, chữ và thứ tự giống hệt.
    expect(menuLabels()).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Ghim tin nhắn', 'Lưu tin nhắn', 'Nhắc hẹn', 'Đánh dấu chưa đọc', 'Sửa tin', 'Thu hồi', 'Xoá chỉ ở phía tôi']);
  });

  it('mục riêng của chat khách (Biến thành…, Gỡ tin) đứng sau Đặt làm ảnh nhóm, trước vạch đỏ; nhóm đã giải tán: ẩn cảm xúc, Trả lời, Ghim, Nhắc hẹn, Sửa tin, Thu hồi', async () => {
    const photo = { id: 'a1', fileName: 'a1.jpg', contentType: 'image/jpeg', sizeBytes: 10, isImage: true };
    const extraItems = () => [{ id: 'work', label: 'Biến thành…' }, { id: 'moderate', label: 'Gỡ tin', danger: true }];
    const view = render(<ConnectHarness messages={[msg({ id: 'm1', senderId: 'cus-1', body: 'Ảnh lỗi', attachments: [photo] })]} config={{ extraItems, onSetGroupAvatar: jest.fn(), onDownloadAttachment: jest.fn() }} />);
    fireEvent.contextMenu(screen.getByText('Ảnh lỗi'), { clientX: 10, clientY: 10 });
    expect(menuLabels()).toEqual(['Trả lời', 'Chuyển tiếp', 'Sao chép', 'Tải xuống', 'Ghim tin nhắn', 'Lưu tin nhắn', 'Đánh dấu chưa đọc', 'Đặt làm ảnh nhóm', 'Biến thành…', 'Gỡ tin', 'Xoá chỉ ở phía tôi']);
    view.unmount();
    render(<ConnectHarness messages={[msg({ id: 'm2', senderId: 'staff-1', body: 'Chào cả nhóm', createdAt: recent() })]} config={{ readOnly: true, extraItems, onRemind: jest.fn() }} />);
    fireEvent.contextMenu(screen.getByText('Chào cả nhóm'), { clientX: 10, clientY: 10 });
    expect(menuLabels()).toEqual(['Chuyển tiếp', 'Sao chép', 'Lưu tin nhắn', 'Đánh dấu chưa đọc', 'Xoá chỉ ở phía tôi']);
    expect(within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' })).queryByRole('group', { name: 'Thả cảm xúc' })).toBeNull();
  });

  it('Đặt làm ảnh nhóm: mở trên một ảnh của album đặt đúng ảnh đó; tin chữ thì không có', () => {
    const photo = (id: string) => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
    const set = jest.fn();
    render(<ConnectHarness messages={[msg({ id: 'm1', body: '', attachments: [photo('a1'), photo('a2')] }), msg({ id: 'm2', body: 'Chào' })]} config={{ onSetGroupAvatar: set }} />);
    fireEvent.contextMenu(screen.getByText('a2.jpg'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Đặt làm ảnh nhóm/ }));
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), expect.objectContaining({ id: 'a2' }));
    fireEvent.contextMenu(screen.getByText('Chào'), { clientX: 10, clientY: 10 });
    expect(screen.queryByRole('menuitem', { name: /Đặt làm ảnh nhóm/ })).toBeNull();
  });
});
