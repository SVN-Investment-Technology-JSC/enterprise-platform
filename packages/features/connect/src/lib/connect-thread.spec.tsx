/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { ConnectThread, currentAgent, dayLabel, mentionablePeople, typingText } from './connect-thread';
import { resetConnectPresenceForTest } from './connect-presence';

/** `typing('cus-2')`: khách cus-2 gõ; `typing({ actorType: 'staff', ... })`: `data` của bao thư `connect.typing` (`ConnectTypingSignal`) như máy chủ gửi. */
const mockRealtime: { signal: () => void; typing: (signal: string | Record<string, unknown>) => void } = { signal: () => undefined, typing: () => undefined };
const mockSendTyping = jest.fn();
jest.mock('./connect-realtime', () => {
  const actual = jest.requireActual('./connect-realtime') as typeof import('./connect-realtime');
  return {
    CUSTOMER_TYPING_TTL_MS: 5_000,
    useConnectRealtime: (_kind: string, onSignal: () => void) => {
      mockRealtime.signal = onSignal;
    },
    // Đi qua bộ đọc thật (`readTypingSignal`) để kiểm đúng dạng máy chủ gửi.
    useCustomerTyping: (_kind: string, id: string, onTyping: (actor: unknown) => void) => {
      mockRealtime.typing = (signal) => {
        const data = typeof signal === 'string' ? { conversationId: id, actorType: 'customer', actorId: signal, customerId: signal, name: '', typing: true } : { conversationId: id, ...signal };
        const actor = actual.readTypingSignal({ data }, id);
        if (actor) onTyping(actor);
      };
    },
    sendCustomerTyping: (id: string) => mockSendTyping(id),
  };
});
jest.mock('./customer-notify', () => ({ closeConversationNotifications: () => Promise.resolve() }));
const mockCustomerApi = {
  viewing: jest.fn(() => Promise.resolve()),
  staffAvatar: jest.fn(() => Promise.reject(new Error('404'))),
  updateConversation: jest.fn(() => Promise.resolve({})),
  clearHistory: jest.fn(() => Promise.resolve()),
  leave: jest.fn(() => Promise.resolve()),
  forward: jest.fn(() => Promise.resolve({})),
  deleteConversation: jest.fn(() => Promise.resolve()),
  dissolve: jest.fn(() => Promise.resolve()),
  editMessage: jest.fn(() => Promise.resolve({})),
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
  beforeEach(() => {
    jest.clearAllMocks();
    // Ô soạn lưu nháp theo cuộc trong localStorage: mỗi ca bắt đầu sạch.
    localStorage.clear();
  });

  it('tin dùng MessageBubble: nhãn dán, thẻ vị trí, ghi âm có trình phát, tệp là thẻ tệp; tin cuối của mình có "Đã xem"', async () => {
    const b = backend();
    view(b);
    expect(await screen.findByRole('img', { name: 'Nhãn dán' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Mở bản đồ/ }).getAttribute('href')).toContain('10.5');
    await waitFor(() => expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://files.test/a1'));
    expect(screen.getByRole('button', { name: 'Mở bao-gia.pdf' })).toBeTruthy();
    // Tin CUỐI của mình: dòng "Đã xem" dưới bong bóng (như chat nội bộ), không có dấu ✔ trong bong bóng; giờ HH:mm trong mọi bong bóng.
    expect(screen.getByText('Đã xem')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/✔/);
    expect(document.querySelectorAll('time').length).toBeGreaterThan(0);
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

  it('đầu khung: nhân viên ĐANG HIỆN trực tuyến thì "Đang trực tuyến · <doanh nghiệp>" + chấm xanh; chỉ nhân viên khác trực tuyến thì không hiện', async () => {
    const original = globalThis.fetch;
    let items: unknown[] = [{ conversationId: 'c1', participantType: 'staff', participantId: 'staff-1', online: true, lastSeenAt: null }];
    const fetchMock = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => ({ items: url.includes('/chat/presence') ? items : [] }) }));
    globalThis.fetch = fetchMock as never;
    try {
      const first = view(backend());
      expect(await screen.findByText('Đang trực tuyến · Công ty A')).toBeTruthy();
      expect(document.querySelector('[data-presence="online"]')).not.toBeNull();
      expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/connect/v1/chat/presence?conversationIds=c1'))).toBe(true);
      first.unmount();
      act(() => resetConnectPresenceForTest());
      items = [{ conversationId: 'c1', participantType: 'staff', participantId: 'staff-9', online: true, lastSeenAt: null }];
      view(backend());
      await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.includes('/chat/presence')).length).toBe(2));
      expect(screen.queryByText(/Đang trực tuyến/)).toBeNull();
      expect(document.querySelector('[data-presence]')).toBeNull();
    } finally {
      globalThis.fetch = original;
      act(() => resetConnectPresenceForTest());
    }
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
    // Tắt thông báo có hạn như chat nội bộ: chọn thời hạn trong menu.
    fireEvent.click(screen.getByRole('button', { name: 'Tắt thông báo' }));
    expect(screen.getByRole('menuitem', { name: '1 giờ' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Đến 8 giờ sáng' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi bật lại' }));
    await waitFor(() => expect(mockCustomerApi.updateConversation).toHaveBeenCalledWith('c1', { muted: true, mutedUntil: null }));
    // 1-1: có "Đổi tên gợi nhớ", "Xoá hội thoại"; không có "Rời nhóm"/"Giải tán nhóm".
    expect(screen.getByRole('button', { name: 'Đổi tên gợi nhớ' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xoá hội thoại' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rời nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Giải tán nhóm' })).toBeNull();
  });

  it('đang tắt thông báo có hạn: nút ở đầu khung ghi hạn, bấm là bật lại', async () => {
    const b = backend();
    const until = new Date(Date.now() + 3_600_000).toISOString();
    render(<ConnectThread backend={b} conversation={conversation({ muted: true, mutedUntil: until })} meId="cus-1" tenantName="Công ty A" />);
    const button = await screen.findByRole('button', { name: 'Bật thông báo cuộc này' });
    expect(button.getAttribute('title')).toMatch(/^Đang tắt thông báo đến (\d{2}\/\d{2} )?\d{2}:\d{2}/);
    fireEvent.click(button);
    await waitFor(() => expect(mockCustomerApi.updateConversation).toHaveBeenCalledWith('c1', { muted: false }));
  });

  it('tên gợi nhớ (1-1) hiện ở đầu khung, dòng phụ nói rõ đang chat với ai; xoá hội thoại hỏi lại rồi gọi API và đóng khung', async () => {
    const b = backend();
    const onLeft = jest.fn();
    render(<ConnectThread backend={b} conversation={conversation({ alias: 'Chị An bán hàng' })} meId="cus-1" tenantName="Công ty A" onLeft={onLeft} />);
    expect(await screen.findByRole('button', { name: 'Xem thông tin hội thoại Chị An bán hàng' })).toBeTruthy();
    expect(screen.getAllByText('Nhân viên An · Công ty A').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin hội thoại' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá hội thoại' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xoá hội thoại?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá hội thoại' }));
    await waitFor(() => expect(mockCustomerApi.deleteConversation).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(onLeft).toHaveBeenCalled());
  });

  it('nhóm đã giải tán: chỉ xem lịch sử, ô soạn thay bằng thông báo, không còn Rời nhóm/Giải tán', async () => {
    const b = backend();
    render(<ConnectThread backend={b} conversation={conversation({ kind: 'group', title: 'Nhóm A', memberCount: 3, myRole: 'owner', dissolvedAt: '2026-12-22T09:00:00Z' })} meId="cus-1" tenantName="Công ty A" />);
    expect(await screen.findByText('Nhóm đã giải tán. Bạn vẫn xem được tin nhắn cũ nhưng không gửi tin được nữa.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Nhập tin nhắn' })).toBeNull();
    expect(screen.getAllByText('Nhóm đã giải tán').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin hội thoại' }));
    await screen.findByRole('complementary', { name: 'Thông tin hội thoại' });
    expect(screen.queryByRole('button', { name: 'Rời nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Giải tán nhóm' })).toBeNull();
  });

  it('trưởng nhóm giải tán nhóm: hỏi lại rồi gọi API giải tán', async () => {
    const b = backend();
    render(<ConnectThread backend={b} conversation={conversation({ kind: 'group', title: 'Nhóm A', memberCount: 3, myRole: 'owner' })} meId="cus-1" tenantName="Công ty A" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Thông tin hội thoại' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Giải tán nhóm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Giải tán nhóm?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Giải tán nhóm' }));
    await waitFor(() => expect(mockCustomerApi.dissolve).toHaveBeenCalledWith('c1'));
  });

  it('nhóm: gõ "@" gợi ý THÀNH VIÊN (không có mình, không có người đã rời), gửi kèm người được nhắc; gõ chữ thì báo "đang nhập"', async () => {
    const groupPeople = [...people, { id: 'cus-2', type: 'customer', displayName: 'Chị Lan' }, { id: 'cus-gone', type: 'customer', displayName: 'Người đã rời' }];
    const b = backend();
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, people: groupPeople, members: [{ userId: 'staff-1', role: 'member', lastReadAt: null, lastDeliveredAt: null }, { userId: 'cus-1', role: 'member', lastReadAt: null, lastDeliveredAt: null }, { userId: 'cus-2', role: 'member', lastReadAt: null, lastDeliveredAt: null }] } as never);
    render(<ConnectThread backend={b} conversation={conversation({ kind: 'group', title: 'Nhóm A', memberCount: 3, people: groupPeople })} meId="cus-1" tenantName="Công ty A" />);
    const input = (await screen.findByRole('textbox', { name: 'Nhập tin nhắn' })) as HTMLTextAreaElement;
    await screen.findByRole('img', { name: 'Nhãn dán' });
    fireEvent.change(input, { target: { value: 'Chào @', selectionStart: 6 } });
    const names = screen.getAllByRole('option').map((option) => option.textContent ?? '');
    expect(names.some((n) => n.includes('Nhân viên An'))).toBe(true);
    expect(names.some((n) => n.includes('Chị Lan'))).toBe(true);
    expect(names.some((n) => n.includes('Anh Nam') || n.includes('Người đã rời'))).toBe(false);
    expect(mockSendTyping).toHaveBeenCalledWith('c1');
    fireEvent.change(input, { target: { value: 'Chào @Lan', selectionStart: 9 } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('Chào @Chị Lan ');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'Chào @Chị Lan', mentions: ['cus-2'] })));
  });

  it('"đang nhập" của khách khác trong nhóm hiện trên ô soạn và tự tắt', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
    try {
      const groupPeople = [...people, { id: 'cus-2', type: 'customer', displayName: 'Chị Lan' }];
      const b = backend();
      render(<ConnectThread backend={b} conversation={conversation({ kind: 'group', title: 'Nhóm A', memberCount: 3, people: groupPeople })} meId="cus-1" tenantName="Công ty A" />);
      await act(async () => {
        await Promise.resolve();
      });
      act(() => mockRealtime.typing('cus-2'));
      expect(screen.getByText('Chị Lan đang nhập…')).toBeTruthy();
      // Tín hiệu của chính mình (máy khác của mình) không hiện.
      act(() => mockRealtime.typing('cus-1'));
      expect(screen.queryByText(/Anh Nam đang nhập/)).toBeNull();
      act(() => jest.advanceTimersByTime(5_100));
      expect(screen.queryByText('Chị Lan đang nhập…')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('"đang nhập" của NHÂN VIÊN: có tên thì "<tên> đang nhập…", khách chưa được biết nhân viên đó (không mã, không tên) thì "Đang soạn tin…"', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
    try {
      render(<ConnectThread backend={backend()} conversation={conversation()} meId="cus-1" tenantName="Công ty A" />);
      await act(async () => {
        await Promise.resolve();
      });
      act(() => mockRealtime.typing({ actorType: 'staff', actorId: null, customerId: null, name: '', typing: true }));
      expect(screen.getByText('Đang soạn tin…')).toBeTruthy();
      act(() => mockRealtime.typing({ actorType: 'staff', actorId: 'S9', customerId: null, name: 'Chị Hoa', typing: true }));
      expect(screen.getByText('Chị Hoa và 1 người khác đang nhập…')).toBeTruthy();
      act(() => jest.advanceTimersByTime(5_100));
      expect(screen.queryByText(/đang nhập|Đang soạn/)).toBeNull();
      // Tín hiệu của hội thoại khác thì bỏ.
      act(() => mockRealtime.typing({ conversationId: 'khac', actorType: 'staff', actorId: 'S9', customerId: null, name: 'Chị Hoa', typing: true }));
      expect(screen.queryByText(/đang nhập/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('tin hệ thống giải tán nhóm (`group.dissolved`) hiện "<tên> đã giải tán nhóm", không phải dòng trống', async () => {
    const b = backend([msg({ id: 'm1', body: 'Xin chào' }), msg({ id: 'm2', kind: 'system', senderName: 'Anh Nam', senderId: 'cus-9', senderType: 'customer', body: 'Anh Nam đã giải tán nhóm', systemEvent: { type: 'group.dissolved' } })]);
    render(<ConnectThread backend={b} conversation={conversation({ kind: 'group', title: 'Nhóm A', memberCount: 3, dissolvedAt: '2026-12-22T00:00:00Z' })} meId="cus-1" tenantName="Công ty A" />);
    expect(await screen.findByText('Anh Nam đã giải tán nhóm')).toBeTruthy();
  });

  it('người nhắc được và chữ "đang nhập" như chat nội bộ', () => {
    const list = mentionablePeople(
      [{ id: 'S1', type: 'staff', displayName: 'An' }, { id: 'me', type: 'customer', displayName: 'Tôi' }, { id: 'c2', type: 'customer', displayName: 'Lan' }, { id: 'c3', type: 'customer', displayName: 'Đã rời' }] as never,
      ['s1', 'me', 'c2'],
      'me',
      'Công ty A',
    );
    expect(list).toEqual([
      { id: 'S1', fullName: 'An', email: 'Công ty A', avatarVersion: null },
      { id: 'c2', fullName: 'Lan', email: 'Khách hàng', avatarVersion: null },
    ]);
    expect(typingText(['Lan'])).toBe('Lan đang nhập…');
    expect(typingText(['Lan', 'An', 'Bình', 'Chi'])).toBe('Lan, An và 2 người khác đang nhập…');
    expect(typingText(['Lan', 'An'])).toBe('Lan, An đang nhập…');
    expect(typingText([], 1)).toBe('Đang soạn tin…');
    expect(typingText([])).toBe('');
  });

  it('nháp theo từng cuộc: gõ dở, đóng khung rồi mở lại thì chữ còn nguyên', async () => {
    const b = backend();
    const first = view(b);
    const box = (await screen.findByRole('textbox', { name: 'Nhập tin nhắn' })) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Em gửi sau nhé' } });
    fireEvent.blur(box);
    first.unmount();
    view(b);
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Nhập tin nhắn' }) as HTMLTextAreaElement).value).toBe('Em gửi sau nhé'));
  });

  it('kéo tệp thả vào bất kỳ đâu trong khung: đưa vào ô soạn (tải lên qua backend khách)', async () => {
    const b = backend();
    view(b);
    await screen.findByRole('img', { name: 'Nhãn dán' });
    const file = new File(['x'], 'bao-gia.pdf', { type: 'application/pdf' });
    const frame = screen.getByRole('region', { name: 'Hội thoại Nhân viên An' });
    fireEvent.dragEnter(frame, { dataTransfer: { types: ['Files'], files: [file], dropEffect: 'none' } });
    expect(screen.getByText('Thả để đính kèm vào tin nhắn')).toBeTruthy();
    fireEvent.drop(frame, { dataTransfer: { types: ['Files'], files: [file], dropEffect: 'none' } });
    await waitFor(() => expect(b.upload).toHaveBeenCalledWith('c1', file));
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

describe('ConnectThread: "Xem tin nhắn gốc" (khung xem tệp, màn xem ảnh, cột thông tin)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('bấm tệp: xem ngay trong trang (không mở tab mới); "Xem tin nhắn gốc" đóng khung và nháy đúng tin', async () => {
    const b = backend();
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    view(b);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở bao-gia.pdf' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước bao-gia.pdf' });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xem tin nhắn gốc' }));
    expect(screen.queryByRole('dialog', { name: 'Xem trước bao-gia.pdf' })).toBeNull();
    const row = document.querySelector('[data-message-id="m4"]') as HTMLElement;
    await waitFor(() => expect(row.className).toMatch(/rowFlash/));
    open.mockRestore();
  });

  it('màn xem ảnh: nút "Xem tin nhắn gốc" tới tin của ảnh; cột thông tin: chuột phải trên ảnh đã chia sẻ', async () => {
    const photo = { id: 'p1', fileName: 'anh.jpg', contentType: 'image/jpeg', sizeBytes: 10, isImage: true };
    const b = backend([msg({ id: 'm1', body: 'Ảnh', attachments: [photo] }), msg({ id: 'm2', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', body: 'Ok' })]);
    b.shared.mockImplementation((async (_id: string, kind: string) => ({
      items: kind === 'media' ? [{ kind: 'media', key: 'm1:0', messageId: 'm1', senderId: 'staff-1', createdAt: '2026-12-16T09:00:00Z', attachment: photo, url: null, isVideo: false }] : [],
      hasMore: false,
      nextBefore: null,
    })) as never);
    // Ảnh trong tin chỉ xin URL khi cuộn tới: ở ca này mọi ô coi như đang hiện.
    const original = (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver;
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe = () => this.callback([{ isIntersecting: true }]);
      disconnect = jest.fn();
    };
    view(b);
    const thumb = (await screen.findAllByRole('button', { name: 'Xem ảnh anh.jpg' }))[0];
    await waitFor(() => expect(thumb.querySelector('img')).not.toBeNull());
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = original;
    fireEvent.click(thumb);
    const lightbox = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    fireEvent.click(within(lightbox).getByRole('button', { name: 'Xem tin nhắn gốc' }));
    expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull();
    const row = document.querySelector('[data-message-id="m1"]') as HTMLElement;
    await waitFor(() => expect(row.className).toMatch(/rowFlash/));
    row.className = row.className.replace(/\S*rowFlash\S*/g, '');
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin hội thoại' }));
    const panel = await screen.findByRole('complementary', { name: 'Thông tin hội thoại' });
    const cell = await within(panel).findByRole('button', { name: 'Xem ảnh anh.jpg' });
    fireEvent.contextMenu(cell, { clientX: 20, clientY: 20 });
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Xem tin nhắn gốc/ }));
    await waitFor(() => expect(row.className).toMatch(/rowFlash/));
  });

  it('Kho lưu trữ: chuột phải trên tệp → "Xem tin nhắn gốc" đóng Kho lưu trữ rồi tới tin', async () => {
    const b = backend();
    const report = { kind: 'file', key: 'm4:0', messageId: 'm4', senderId: 'staff-1', createdAt: '2026-12-16T09:00:00Z', attachment: { id: 'a2', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false }, url: null, isVideo: false };
    b.shared.mockImplementation((async (_id: string, kind: string) => ({ items: kind === 'file' ? [report] : [], hasMore: false, nextBefore: null })) as never);
    view(b);
    fireEvent.click(await screen.findByRole('button', { name: 'Thông tin hội thoại' }));
    const panel = await screen.findByRole('complementary', { name: 'Thông tin hội thoại' });
    await within(panel).findByText('bao-gia.pdf');
    fireEvent.click(within(panel).getByRole('button', { name: 'Xem tất cả' }));
    const library = await screen.findByRole('dialog', { name: 'Kho lưu trữ' });
    fireEvent.contextMenu(await within(library).findByText('bao-gia.pdf'), { clientX: 20, clientY: 20 });
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Xem tin nhắn gốc/ }));
    expect(screen.queryByRole('dialog', { name: 'Kho lưu trữ' })).toBeNull();
    const row = document.querySelector('[data-message-id="m4"]') as HTMLElement;
    await waitFor(() => expect(row.className).toMatch(/rowFlash/));
  });
});

describe('ConnectThread: đầu khung hẹp gom nút phụ vào "⋯" (đo theo bề rộng thanh đầu)', () => {
  let spy: jest.SpyInstance | undefined;
  const frameWidth = (width: number) => {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe = jest.fn();
      disconnect = jest.fn();
    };
    spy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height: 40, top: 0, left: 0, right: width, bottom: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  };
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => {
    spy?.mockRestore();
    delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
  });

  it('360px: tên + Gọi thoại + "⋯"; Gọi video, tìm, tắt thông báo (menu con thời hạn), thông tin nằm trong "⋯"', async () => {
    frameWidth(360);
    const onCall = jest.fn();
    view(backend(), { onCall });
    const more = await screen.findByRole('button', { name: 'Thêm thao tác hội thoại' });
    expect(screen.getByRole('button', { name: 'Gọi thoại' })).toBeTruthy();
    for (const moved of ['Gọi video', 'Tìm tin nhắn', 'Tắt thông báo cuộc này', 'Thông tin hội thoại']) expect(screen.queryByRole('button', { name: moved })).toBeNull();
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Gọi video' }));
    expect(onCall).toHaveBeenCalledWith('video', 'Nhân viên An');
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác hội thoại' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Tắt thông báo cuộc này/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Cho đến khi bật lại' }));
    await waitFor(() => expect(mockCustomerApi.updateConversation).toHaveBeenCalledWith('c1', { muted: true, mutedUntil: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác hội thoại' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Tìm tin nhắn' }));
    expect(await screen.findByRole('search', { name: 'Tìm tin nhắn' })).toBeTruthy();
  });

  it('500px (trợ lý 800px) vẫn gom; 584px trở lên các nút như cũ, không có "⋯"', async () => {
    frameWidth(500);
    const first = view(backend(), { onCall: jest.fn() });
    expect(await screen.findByRole('button', { name: 'Thêm thao tác hội thoại' })).toBeTruthy();
    first.unmount();
    spy?.mockRestore();
    frameWidth(584);
    view(backend(), { onCall: jest.fn() });
    expect(await screen.findByRole('button', { name: 'Gọi video' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thông tin hội thoại' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Thêm thao tác hội thoại' })).toBeNull();
  });
});

describe('ConnectThread: tin mới nhất luôn hiện như chat nội bộ (cổng khách, khung phía khách trong ERP)', () => {
  const sized = (element: HTMLElement, size: { scrollHeight: number; clientHeight: number }) => {
    let top = 0;
    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => size.scrollHeight });
    Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => size.clientHeight });
    Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
    return { top: () => top, scrollTo: (value: number) => { top = value; fireEvent.scroll(element); } };
  };

  it('gửi tin khi đang đọc tin cũ: kéo xuống cuối, báo nơi nhúng (đẩy cuộc lên đầu danh sách) với dòng phụ "Bạn: …"', async () => {
    const b = backend();
    const onSent = jest.fn();
    view(b, { onSent });
    const list = await screen.findByRole('log', { name: 'Tin nhắn' });
    await waitFor(() => expect(b.page).toHaveBeenCalled());
    const size = { scrollHeight: 1000, clientHeight: 400 };
    const box = sized(list, size);
    box.scrollTo(0);
    b.page.mockResolvedValue({ ...(await b.page.mock.results[0].value), messages: [...(await b.page.mock.results[0].value).messages, msg({ id: 'm6', senderId: 'cus-1', senderType: 'customer', body: 'Xin chào', createdAt: '2026-12-16T09:06:00Z' })] } as never);
    size.scrollHeight = 1100;
    const input = screen.getByRole('textbox', { name: 'Nhập tin nhắn' });
    fireEvent.change(input, { target: { value: 'Xin chào' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('Bạn: Xin chào'));
    await waitFor(() => expect(box.top()).toBe(1100));
  });

  it('cuộc đã đủ một trang (30 tin): tin mới đẩy tin cũ nhất ra khỏi trang (số tin không đổi) vẫn kéo xuống cuối; đang đọc tin cũ thì hiện "Tin mới"', async () => {
    // Lỗi trên bản cũ: chỉ cuộn khi SỐ tin đổi; trang tin cố định 30 tin nên cuộc dài có tin mới mà số tin vẫn là 30, khung đứng yên.
    const full = Array.from({ length: 30 }, (_, i) => msg({ id: `t${i + 1}`, body: `Tin ${i + 1}`, createdAt: `2026-12-16T09:${String(i).padStart(2, '0')}:00Z` }));
    const b = backend(full);
    view(b);
    const list = await screen.findByRole('log', { name: 'Tin nhắn' });
    await waitFor(() => expect(b.page).toHaveBeenCalled());
    const size = { scrollHeight: 3000, clientHeight: 400 };
    const box = sized(list, size);
    box.scrollTo(2600);
    const page = await b.page.mock.results[0].value;
    b.page.mockResolvedValue({ ...page, messages: [...full.slice(1), msg({ id: 't31', body: 'Tin mới của nhân viên', createdAt: '2026-12-16T09:40:00Z' })] } as never);
    size.scrollHeight = 3080;
    await act(async () => mockRealtime.signal());
    await waitFor(() => expect(box.top()).toBe(3080));
    expect(screen.queryByRole('button', { name: 'Tin mới' })).toBeNull();
    // Đang cuộn lên đọc tin cũ: tin tiếp theo không kéo xuống, hiện nút "Tin mới"; bấm thì xuống cuối.
    box.scrollTo(500);
    b.page.mockResolvedValue({ ...page, messages: [...full.slice(2), msg({ id: 't31', body: 'Tin mới của nhân viên', createdAt: '2026-12-16T09:40:00Z' }), msg({ id: 't32', body: 'Thêm một tin', createdAt: '2026-12-16T09:41:00Z' })] } as never);
    size.scrollHeight = 3160;
    await act(async () => mockRealtime.signal());
    expect(await screen.findByRole('button', { name: 'Tin mới' })).toBeTruthy();
    expect(box.top()).toBe(500);
    fireEvent.click(screen.getByRole('button', { name: 'Tin mới' }));
    expect(box.top()).toBe(3160);
  });

  it('đang ở cuối: ảnh tải xong làm dải tin cao thêm thì kéo lại xuống cuối; đang đọc tin cũ thì đứng yên', async () => {
    const b = backend();
    view(b);
    const list = await screen.findByRole('log', { name: 'Tin nhắn' });
    await waitFor(() => expect(b.page).toHaveBeenCalled());
    const size = { scrollHeight: 1000, clientHeight: 400 };
    const box = sized(list, size);
    box.scrollTo(600);
    const img = document.createElement('img');
    list.appendChild(img);
    size.scrollHeight = 1300;
    fireEvent.load(img);
    expect(box.top()).toBe(1300);
    box.scrollTo(100);
    size.scrollHeight = 1600;
    fireEvent.load(img);
    expect(box.top()).toBe(100);
  });
});

describe('ConnectThread: chia sẻ vị trí trực tiếp (như chat nội bộ)', () => {
  const geo = {
    getCurrentPosition: jest.fn((ok: (p: { coords: { latitude: number; longitude: number; accuracy: number } }) => void) => ok({ coords: { latitude: 21.03, longitude: 105.85, accuracy: 9 } })),
    watchPosition: jest.fn(() => 3),
    clearWatch: jest.fn(),
  };
  beforeAll(() => Object.defineProperty(window.navigator, 'geolocation', { value: geo, configurable: true }));
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('bấm chia sẻ, chọn trực tiếp 15 phút: gửi kèm liveMinutes qua backend của khung, máy này bắt đầu theo dõi vị trí; thẻ có Dừng chia sẻ', async () => {
    const b = backend([msg({ id: 'm5', senderId: 'cus-1', senderType: 'customer', body: 'Chào' })]);
    const liveUntil = new Date(Date.now() + 15 * 60_000).toISOString();
    b.send.mockResolvedValue({ message: msg({ id: 'm-live', senderId: 'cus-1', senderType: 'customer', body: 'Vị trí trực tiếp', location: { lat: 21.03, lng: 105.85, accuracy: 9, label: null, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), liveUntil, endedAt: null, live: true, distanceMeters: 0 } }) } as never);
    const location = { key: 'test:thread', update: jest.fn().mockResolvedValue({ live: true }), stop: jest.fn().mockResolvedValue({}), trail: jest.fn().mockResolvedValue({ points: [], location: null }) };
    Object.assign(b, { location });
    view(b);
    fireEvent.click(await screen.findByRole('button', { name: 'Chia sẻ vị trí' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chia sẻ vị trí' });
    const live = within(dialog).getByRole('radio', { name: /Chia sẻ trực tiếp/ });
    expect((live as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(live);
    fireEvent.click(within(dialog).getByRole('radio', { name: '15 phút' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bắt đầu chia sẻ' }));
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: '', location: expect.objectContaining({ lat: 21.03, lng: 105.85, liveMinutes: 15 }) })));
    await waitFor(() => expect(geo.watchPosition).toHaveBeenCalled());
    expect(localStorage.getItem('ep-chat-live-locations:test:thread')).toContain('m-live');
  });

  it('backend không có API vị trí: ô "Chia sẻ trực tiếp" bị khoá, chỉ gửi vị trí tĩnh', async () => {
    const b = backend([msg({ id: 'm5', senderId: 'cus-1', senderType: 'customer', body: 'Chào' })]);
    view(b);
    fireEvent.click(await screen.findByRole('button', { name: 'Chia sẻ vị trí' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chia sẻ vị trí' });
    expect((within(dialog).getByRole('radio', { name: /Chia sẻ trực tiếp/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
