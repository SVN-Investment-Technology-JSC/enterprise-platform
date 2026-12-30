/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { ConnectThread } from './connect-thread';
import { ConnectMessageMenu } from './message-menu';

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

describe('Menu nhấn giữ tin nhắn (mẫu màn 12) ở cổng khách', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('chuột phải vào tin của mình: đúng thứ tự mục như mẫu (+ sao chép), hàng cảm xúc; tin quá 15 phút thì "Thu hồi với mọi người" tắt kèm ghi chú', async () => {
    render(<ConnectThread backend={backend([msg({ id: 'm1', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', body: 'Cho mình xin hoá đơn VAT nhé.' })])} conversation={conversation()} meId="cus-1" tenantName="Công ty A" forwardTargets={[conversation(), { ...(conversation() as object), id: 'c2' } as never]} />);
    await screen.findByText('Cho mình xin hoá đơn VAT nhé.');
    fireEvent.contextMenu(bubbleOf('Cho mình xin hoá đơn VAT nhé.'), { clientX: 120, clientY: 200 });
    expect(menuLabels()).toEqual(['Trả lời', 'Lưu tin nhắn', 'Ghim', 'Chuyển tiếp', 'Đánh dấu chưa đọc', 'Sao chép', 'Xoá với tôi', 'Thu hồi với mọi người']);
    const menu = screen.getByRole('menu', { name: 'Thao tác với tin nhắn' });
    expect(within(menu).getByRole('group', { name: 'Thả cảm xúc' })).toBeTruthy();
    const recall = within(menu).getByRole('menuitem', { name: /Thu hồi với mọi người/ }) as HTMLButtonElement;
    expect(recall.disabled).toBe(true);
    expect(within(menu).getByText('Thu hồi trong 15 phút sau khi gửi.')).toBeTruthy();
    // Hai mục xoá màu đỏ.
    expect(within(menu).getByRole('menuitem', { name: /Xoá với tôi/ }).className).toContain('danger');
    // Tin cũ của mình vẫn có "giờ ✔✔ Đã xem" trong bong bóng.
    expect(screen.getByText(/^\d{2}:\d{2} ✔✔ Đã xem$/)).toBeTruthy();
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
      expect(menuLabels()).toEqual(['Trả lời ảnh này', 'Lưu tin nhắn', 'Ghim', 'Đánh dấu chưa đọc', 'Sao chép', 'Tải xuống', 'Tải xuống tất cả (2 tệp)', 'Xoá với tôi']);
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

  it('tin của người khác: không có Thu hồi/Sửa; ⭐ Lưu tin nhắn gọi API rồi tải lại, tin đã lưu hiện "Bỏ lưu tin nhắn"', async () => {
    const b = backend([msg({ id: 'm1', body: 'Đơn SO-1042 đã xuất kho.' })]);
    render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" />);
    await screen.findByText('Đơn SO-1042 đã xuất kho.');
    fireEvent.contextMenu(bubbleOf('Đơn SO-1042 đã xuất kho.'), { clientX: 10, clientY: 10 });
    expect(menuLabels()).toEqual(['Trả lời', 'Lưu tin nhắn', 'Ghim', 'Đánh dấu chưa đọc', 'Sao chép', 'Xoá với tôi']);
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

  it('thu hồi trong hạn: hỏi lại rồi thu hồi; xoá với tôi: hỏi lại rồi gọi API; tin thu hồi hiện "Tin nhắn đã bị thu hồi"', async () => {
    const b = backend([
      msg({ id: 'm1', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', body: 'Gửi nhầm', createdAt: recent() }),
      msg({ id: 'm2', senderId: 'staff-1', body: '', isDeleted: true }),
    ]);
    const onBack = jest.fn();
    render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" onBack={onBack} />);
    await screen.findByText('Gửi nhầm');
    expect(screen.getByText('Tin nhắn đã bị thu hồi')).toBeTruthy();
    await waitFor(() => expect(mockApi.settings).toHaveBeenCalled());

    fireEvent.contextMenu(bubbleOf('Gửi nhầm'), { clientX: 10, clientY: 10 });
    // Tin mới gửi: sửa được và thu hồi được.
    expect(menuLabels()).toContain('Sửa tin');
    fireEvent.click(screen.getByRole('menuitem', { name: /Thu hồi với mọi người/ }));
    const confirm = screen.getByRole('dialog', { name: 'Thu hồi với mọi người?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(b.recall).toHaveBeenCalledWith('m1'));

    fireEvent.contextMenu(bubbleOf('Gửi nhầm'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Xoá với tôi/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Xoá với tôi?' })).getByRole('button', { name: 'Xoá với tôi' }));
    await waitFor(() => expect(mockApi.hide).toHaveBeenCalledWith('m1'));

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

describe('Menu tin: Đặt làm ảnh nhóm', () => {
  const photo = (id: string) => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
  const base = (message: unknown, extra: Record<string, unknown> = {}) => ({
    message: message as never, mine: false, pinned: false, myReaction: null, canReact: true, canReply: true, canPin: true, canForward: false, editable: false, recallable: false, recallWindowMinutes: 15, ...extra,
  });
  const handlers = (onSetGroupAvatar = jest.fn()) => ({
    onReact: jest.fn(), onReply: jest.fn(), onSave: jest.fn(), onPin: jest.fn(), onForward: jest.fn(), onMarkUnread: jest.fn(), onCopy: jest.fn(), onEdit: jest.fn(), onHide: jest.fn(), onRecall: jest.fn(), onClose: jest.fn(), onSetGroupAvatar,
  });

  it('mở trên một ảnh của album (hoặc tin một ảnh): có mục, bấm đặt đúng ảnh đó; tin chữ hoặc không được phép thì không có', () => {
    const set = jest.fn();
    const album = msg({ id: 'm1', body: '', attachments: [photo('a1'), photo('a2')] });
    const view = render(<ConnectMessageMenu anchor={{ x: 10, y: 10, attachmentId: 'a2' }} items={base(album, { canSetGroupAvatar: true })} handlers={handlers(set)} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Đặt làm ảnh nhóm/ }));
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ id: 'a2' }));
    view.unmount();
    const textOnly = render(<ConnectMessageMenu anchor={{ x: 10, y: 10 }} items={base(msg({ id: 'm2', body: 'Chào' }), { canSetGroupAvatar: true })} handlers={handlers()} />);
    expect(screen.queryByRole('menuitem', { name: /Đặt làm ảnh nhóm/ })).toBeNull();
    textOnly.unmount();
    render(<ConnectMessageMenu anchor={{ x: 10, y: 10 }} items={base(msg({ id: 'm3', body: '', attachments: [photo('a3')] }))} handlers={handlers()} />);
    expect(screen.queryByRole('menuitem', { name: /Đặt làm ảnh nhóm/ })).toBeNull();
  });
});
