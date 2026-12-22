/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { ConnectThread, currentAgent, dayLabel } from './connect-thread';

const mockRealtime: { signal: () => void } = { signal: () => undefined };
jest.mock('./connect-realtime', () => ({
  useConnectRealtime: (_kind: string, onSignal: () => void) => {
    mockRealtime.signal = onSignal;
  },
}));
jest.mock('./customer-notify', () => ({ closeConversationNotifications: () => Promise.resolve() }));
const mockCustomerApi = {
  viewing: jest.fn(() => Promise.resolve()),
  staffAvatar: jest.fn(() => Promise.reject(new Error('404'))),
  updateConversation: jest.fn(() => Promise.resolve({})),
  clearHistory: jest.fn(() => Promise.resolve()),
  leave: jest.fn(() => Promise.resolve()),
  forward: jest.fn(() => Promise.resolve({})),
};
jest.mock('./connect-api', () => ({
  ...jest.requireActual('./connect-api'),
  get customerApi() {
    return mockCustomerApi;
  },
  createGroupApi: () => ({ avatarUrl: () => Promise.reject(new Error('404')) }),
}));

beforeAll(() => {
  // jsdom không có các API này; khung chat dùng để cuộn/nhảy tới tin và nạp ảnh khi cuộn tới.
  Element.prototype.scrollIntoView = jest.fn();
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe = jest.fn();
    disconnect = jest.fn();
  };
  (globalThis as unknown as { crypto: { randomUUID: () => string } }).crypto.randomUUID ??= () => 'uuid';
});

const msg = (over: Record<string, unknown>) => ({ id: 'm', conversationId: 'c1', senderId: 'staff-1', senderType: 'staff', senderName: 'Nhân viên An', kind: 'text', body: 'x', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: '2026-12-16T09:00:00Z', updatedAt: '', seq: 1, ...over });
const people = [{ id: 'staff-1', type: 'staff', displayName: 'Nhân viên An' }, { id: 'cus-1', type: 'customer', displayName: 'Anh Nam' }];
const conversation = (over: Record<string, unknown> = {}) => ({
  id: 'c1', kind: 'direct', title: null, peerUserId: 'staff-1', memberIds: ['cus-1', 'staff-1'], memberCount: 2, myRole: 'member', muted: false, pinnedAt: null, unreadCount: 0, unreadMentionCount: 0,
  lastMessage: null, lastMessageAt: null, createdAt: '2026-12-16T08:00:00Z', avatarVersion: null, people, ...over,
}) as never;

function backend(messages = [
  msg({ id: 'm1', sticker: 'noto-1f600', body: '[Nhãn dán]' }),
  msg({ id: 'm2', body: '', location: { lat: 10.5, lng: 106.5, accuracy: null, label: 'Kho', live: false, liveUntil: null, updatedAt: '2026-12-16T09:00:00Z', distanceMeters: 0 } }),
  msg({ id: 'm3', body: '', attachments: [{ id: 'a1', fileName: 'ghi-am.webm', contentType: 'audio/webm', sizeBytes: 10, isImage: false }] }),
  msg({ id: 'm4', body: 'Báo giá', attachments: [{ id: 'a2', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false }] }),
  msg({ id: 'm5', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', body: 'Cảm ơn em', createdAt: '2026-12-16T09:05:00Z' }),
]): jest.Mocked<ConnectBackend> {
  const page = { conversation: conversation(), messages, hasMore: false, members: [{ userId: 'staff-1', role: 'member', lastReadAt: '2026-12-16T10:00:00Z', lastDeliveredAt: null }], people, pins: [] };
  return {
    kind: 'customer', conversations: jest.fn(), page: jest.fn().mockResolvedValue(page), send: jest.fn().mockResolvedValue({ message: {} }), edit: jest.fn(), recall: jest.fn(), react: jest.fn().mockResolvedValue({}), pin: jest.fn(),
    markRead: jest.fn().mockResolvedValue(undefined), search: jest.fn().mockResolvedValue({ messages: [], hasMore: false }), upload: jest.fn().mockResolvedValue('up-1'), attachmentUrl: jest.fn().mockResolvedValue({ url: 'https://files.test/a1', expiresAt: '' }),
    shared: jest.fn().mockResolvedValue({ items: [{ kind: 'link', key: 'k', messageId: 'm', senderId: 's', createdAt: '2026-12-16T09:00:00Z', attachment: null, url: 'https://example.com/x', isVideo: false }], hasMore: false, nextBefore: null }),
  } as unknown as jest.Mocked<ConnectBackend>;
}

const view = (b: ConnectBackend, extra: Record<string, unknown> = {}) => render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" {...extra} />);

describe('ConnectThread (cổng khách) dựng bằng bong bóng / ô soạn của chat nội bộ', () => {
  beforeEach(() => jest.clearAllMocks());

  it('tin dùng MessageBubble: nhãn dán, thẻ vị trí, ghi âm có trình phát, tệp là thẻ tệp; tin cuối của mình có "Đã xem"', async () => {
    const b = backend();
    view(b);
    expect(await screen.findByRole('img', { name: 'Nhãn dán' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Mở bản đồ/ }).getAttribute('href')).toContain('10.5');
    await waitFor(() => expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://files.test/a1'));
    expect(screen.getByRole('button', { name: 'Mở bao-gia.pdf' })).toBeTruthy();
    expect(screen.getByText('Đã xem')).toBeTruthy();
    // Ngày phân cách và ô soạn của chat nội bộ (emoji/nhãn dán, đính kèm, ghi âm).
    expect(screen.getAllByText(dayLabel('2026-12-16T09:00:00Z')).length).toBeGreaterThan(0);
    expect(screen.getByRole('textbox', { name: 'Nhập tin nhắn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Emoji và nhãn dán' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ghi âm' })).toBeTruthy();
  });

  it('đầu khung: tên nhân viên đang chat + tên doanh nghiệp; nút gọi chuyển đúng kiểu gọi', async () => {
    const b = backend();
    const onCall = jest.fn();
    view(b, { onCall });
    expect(await screen.findByRole('button', { name: 'Xem thông tin hội thoại Nhân viên An' })).toBeTruthy();
    expect(screen.getAllByText('Công ty A').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Gọi video' }));
    expect(onCall).toHaveBeenCalledWith('video', 'Nhân viên An');
  });

  it('gửi tin từ ô soạn đi đúng backend khách; thả cảm xúc nhanh gọi react', async () => {
    const b = backend();
    view(b);
    const box = await screen.findByRole('textbox', { name: 'Nhập tin nhắn' });
    fireEvent.change(box, { target: { value: 'Xin chào' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'Xin chào', attachmentIds: [], replyToId: null })));
    fireEvent.click(screen.getAllByRole('button', { name: 'Thả tim' })[0]);
    await waitFor(() => expect(b.react).toHaveBeenCalledWith('m1', 'love'));
  });

  it('cột thông tin: Ảnh/Video, Tệp, Liên kết như chat nội bộ, không có mục nội bộ của doanh nghiệp; tắt thông báo qua API khách', async () => {
    const b = backend();
    view(b);
    fireEvent.click(await screen.findByRole('button', { name: 'Thông tin hội thoại' }));
    const panel = await screen.findByRole('complementary', { name: 'Thông tin hội thoại' });
    await waitFor(() => expect(b.shared).toHaveBeenCalledWith('c1', 'link', undefined));
    expect(await screen.findByText('https://example.com/x')).toBeTruthy();
    for (const hidden of [/Phụ trách/, /Ghi chú nội bộ/, /Nhãn/, /Chia sẻ/]) expect(panel.textContent).not.toMatch(hidden);
    fireEvent.click(screen.getByRole('button', { name: 'Tắt thông báo' }));
    await waitFor(() => expect(mockCustomerApi.updateConversation).toHaveBeenCalledWith('c1', { muted: true }));
  });

  it('nhóm chỉ trưởng/phó được gửi: thay ô soạn bằng thông báo khoá', async () => {
    const b = backend();
    render(<ConnectThread backend={b} conversation={conversation({ kind: 'group', title: 'Nhóm A', memberCount: 3, groupSettings: { membersEditInfo: true, membersPin: true, membersPost: false, joinApproval: false } })} meId="cus-1" tenantName="Công ty A" />);
    expect(await screen.findByText('Chỉ trưởng nhóm và phó nhóm được gửi tin.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Nhập tin nhắn' })).toBeNull();
    expect(screen.getByText('3 thành viên')).toBeTruthy();
  });

  it('đánh dấu đã đọc MỘT lần cho tin cuối: tải lại do tín hiệu realtime không gọi lại, chỉ gọi khi có tin mới', async () => {
    const b = backend();
    view(b);
    await screen.findByRole('img', { name: 'Nhãn dán' });
    await waitFor(() => expect(b.markRead).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        mockRealtime.signal();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(b.page.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(b.markRead).toHaveBeenCalledTimes(1);
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [...page.messages, msg({ id: 'm9', body: 'tin mới' })] } as never);
    await act(async () => mockRealtime.signal());
    await waitFor(() => expect(b.markRead).toHaveBeenCalledTimes(2));
  });

  it('trả lời một ảnh trong album: nút "Trả lời ảnh này" trên ảnh 2, khung trả lời "Ảnh 2/3", gửi kèm replyToAttachmentId', async () => {
    const photo = (id: string) => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
    const b = backend([msg({ id: 'm-album', body: '', attachments: [photo('p1'), photo('p2'), photo('p3')] })]);
    view(b);
    const buttons = await screen.findAllByRole('button', { name: 'Trả lời ảnh này' });
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[1]);
    expect(screen.getByText('Ảnh 2/3')).toBeTruthy();
    expect(document.querySelector('[data-reply-attachment-id="p2"]')).not.toBeNull();
    const box = screen.getByRole('textbox', { name: 'Nhập tin nhắn' });
    fireEvent.change(box, { target: { value: 'ảnh này' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'ảnh này', replyToId: 'm-album', replyToAttachmentId: 'p2' })));
  });

  it('trích dẫn tin trả lời ảnh: ghi "Ảnh 3/3", ảnh thu nhỏ lấy qua API tệp của khách; bấm thì nháy đúng ảnh', async () => {
    const photo = (id: string) => ({ id, fileName: `${id}.jpg`, contentType: 'image/jpeg', sizeBytes: 10, isImage: true });
    const album = msg({ id: 'm-album', body: '', attachments: [photo('p1'), photo('p2'), photo('p3')] });
    const reply = msg({
      id: 'm-reply', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', body: 'cái này', createdAt: '2026-12-16T09:06:00Z',
      replyTo: { id: 'm-album', senderId: 'staff-1', excerpt: '[Ảnh 3/3]', text: '', isDeleted: false, hasAttachments: true, attachment: { id: 'p3', isImage: true, fileName: 'p3.jpg', contentType: 'image/jpeg' }, attachmentIndex: 2, attachmentCount: 3 },
    });
    const b = backend([album, reply]);
    const original = (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver;
    // Không có IntersectionObserver: ảnh coi như đã cuộn tới (xin URL ngay).
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = undefined;
    try {
      view(b);
      const quote = await screen.findByRole('button', { name: /Ảnh 3\/3/ });
      await waitFor(() => expect(quote.querySelector('[data-reply-attachment-id="p3"] img')?.getAttribute('src')).toBe('https://files.test/a1'));
      expect(b.attachmentUrl).toHaveBeenCalledWith('p3');
      fireEvent.click(quote);
      expect(document.querySelector('[data-message-id="m-album"] [data-attachment-id="p3"]')?.className).toMatch(/attachmentFlash/);
    } finally {
      (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = original;
    }
  });

  it('nhân viên đang chat là người gửi tin nhân viên gần nhất; chưa có tin thì nhân viên đầu tiên trong hội thoại', () => {
    expect(currentAgent([msg({ senderId: 's1', senderName: 'A' }), msg({ senderId: 'c', senderType: 'customer' }), msg({ senderId: 's2', senderName: 'B' })] as never, [])).toEqual({ id: 's2', name: 'B' });
    expect(currentAgent([], people as never)).toEqual({ id: 'staff-1', name: 'Nhân viên An' });
    expect(dayLabel(new Date().toISOString())).toBe('Hôm nay');
  });
});
