/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { CONNECT_CHAT_LIST_ACTIONS, CONNECT_CHAT_LIST_SOURCE, ConnectChatListLoader, ConnectChatListThread, ConnectInviteButton, customerPreview, resetCapsForTest, toChatListItem } from './chat-list';
import { OPEN_CHAT_EVENT } from '@enterprise-platform/feature-chat';
import { registerConnectCallHandler } from './call-slot';
import { resetViewingForTest, retainViewing } from './viewing';

let mockRealtime: ((event: { event: string }) => void) | undefined;
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: () => null,
  toast: { success: jest.fn(), error: jest.fn() },
  subscribeRealtime: (listener: (event: { event: string }) => void) => {
    mockRealtime = listener;
    return () => {
      mockRealtime = undefined;
    };
  },
  getRealtimeStatus: () => mockRealtimeStatus,
  subscribeRealtimeStatus: () => () => undefined,
}));
let mockRealtimeStatus: boolean | undefined;
jest.mock('@enterprise-platform/feature-chat/connect-call', () => ({ startConnectCall: jest.fn() }));
jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('./staff-chat-thread', () => ({
  StaffChatThread: (props: { header?: ReactNode | ((tools: { searching: boolean; toggleSearch: () => void }) => ReactNode); conversationId: string; onOpenDirect?: (id: string, type: 'customer' | 'staff') => void }) => (
    <div data-testid="thread" data-id={props.conversationId}>
      {typeof props.header === 'function' ? props.header({ searching: false, toggleSearch: () => undefined }) : props.header}
      {props.onOpenDirect ? (
        <>
          <button type="button" onClick={() => props.onOpenDirect?.('cus-9', 'customer')}>direct-customer</button>
          <button type="button" onClick={() => props.onOpenDirect?.('u-hoa', 'staff')}>direct-staff</button>
        </>
      ) : null}
    </div>
  ),
}));
jest.mock('./group-panel', () => ({ GroupPanel: () => null }));
// Trạng thái trực tuyến: giữ hàm thật (chọn người, chữ, chấm), chỉ thay nguồn dữ liệu.
let mockPresence: ReadonlyMap<string, unknown[]> = new Map();
jest.mock('./connect-presence', () => ({ ...jest.requireActual('./connect-presence'), useConnectPresence: () => mockPresence }));
jest.mock('./shared-sections', () => ({ SharedSections: () => null }));
jest.mock('./connect-api', () => ({
  createBackend: () => ({ kind: 'staff' }),
  createGroupApi: () => ({ rename: mockRename }),
  staffApi: {
    capabilities: jest.fn(), chatList: jest.fn(), quickInvite: jest.fn(), conversation: jest.fn(), resendLink: jest.fn(), labels: jest.fn(), access: jest.fn(), notes: jest.fn(), people: jest.fn(), inviteColleagues: jest.fn(), createGroup: jest.fn(), customers: jest.fn(),
    openDirect: jest.fn(), takeAddRequest: jest.fn(), updateConversation: jest.fn(), setStatus: jest.fn(), assign: jest.fn(), markRead: jest.fn(), readAll: jest.fn(), clearHistory: jest.fn(), deleteConversation: jest.fn(), leave: jest.fn(), dissolve: jest.fn(), updateGroupMembers: jest.fn(),
  },
}));
const mockPartnerConversations = jest.fn(async () => ({ items: [] as unknown[], unreadTotal: 0, tenants: [] as unknown[] }));
jest.mock('./partner-api', () => ({
  partnerApi: { conversations: () => mockPartnerConversations(), tenants: async () => ({ tenants: [] }) },
  partnerJson: jest.fn(),
  CHAT_TAB_CACHE_KEY: 'connect.chat-tab.v2',
}));
const mockRename = jest.fn();
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const ME = 'staff-me';
const caps = (over: Record<string, unknown> = {}) => ({
  enabled: true, canChat: true, canView: false, canManage: false, canInvite: true, canManageGroups: false, canViewAll: false, canMessageAnyCustomer: false, canManageSharedInbox: false, canConfigure: false,
  canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA', ...over,
});
const customer = (over: Record<string, unknown> = {}) => ({
  id: 'cus-1', displayName: 'Chị Mai', phone: '+84903123218', status: 'active', phoneVerified: false, verification: 'guest', pending: true, reach: { app: false, browser: false, zalo: false, joined: false, lastSeenAt: null },
  shareLevel: 'private', ownerUserId: ME, ownerName: 'Tôi', canShare: true, link: { state: 'unused', device: null }, createdAt: '', lastSeenAt: null, ...over,
});
const conv = (over: Record<string, unknown> = {}) => ({
  id: 'k1', kind: 'direct', title: 'Chị Mai', status: 'open', assignedUserId: ME, assignedName: 'Tôi', labels: [], people: [], memberIds: [], memberCount: 1, unreadCount: 0, unreadMentionCount: 0,
  lastMessage: null, lastMessageAt: null, createdAt: '2026-12-20T01:00:00.000Z', muted: false, pinnedAt: null, avatarVersion: null, peerUserId: 'cus-1', myRole: null, customer: customer(), ...over,
});

describe('Connect trong danh sách chat nội bộ', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    resetCapsForTest();
    staffApi.capabilities.mockResolvedValue(caps());
  });

  it('dòng khách: nhãn "Khách", dòng phụ là tin cuối ("Bạn: ...") hoặc trạng thái lời mời', () => {
    expect(customerPreview(conv() as never, ME)).toBe('Chưa mở link mời');
    expect(customerPreview(conv({ customer: customer({ pending: false }) }) as never, ME)).toBe('Khách đã vào, nhắn trước nhé');
    const last = { id: 'm', senderId: ME, kind: 'text', excerpt: 'Dạ em gửi báo giá', attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: '' };
    expect(customerPreview(conv({ lastMessage: last }) as never, ME)).toBe('Bạn: Dạ em gửi báo giá');
    expect(customerPreview(conv({ lastMessage: { ...last, senderId: 'cus-1', excerpt: '', attachmentCount: 2 } }) as never, ME)).toBe('Tệp đính kèm');
    // Tin hệ thống giải tán nhóm của chính mình: câu máy chủ viết sẵn, không "Bạn: "; thiếu câu thì câu riêng.
    expect(customerPreview(conv({ lastMessage: { ...last, kind: 'system', excerpt: 'Nhân viên An đã giải tán nhóm', systemEvent: { type: 'group.dissolved' } } }) as never, ME)).toBe('Nhân viên An đã giải tán nhóm');
    expect(customerPreview(conv({ lastMessage: { ...last, kind: 'system', excerpt: '', systemEvent: { type: 'group.dissolved' } } }) as never, ME)).toBe('Nhóm đã giải tán');
    expect(toChatListItem(conv({ unreadCount: 2 }) as never, ME)).toMatchObject({ id: 'k1', title: 'Chị Mai', tag: 'Khách', unreadCount: 2, lastMessageAt: null, createdAt: '2026-12-20T01:00:00.000Z' });
  });

  it('dòng NHÓM khách (luật 23/12): kind "group", vẫn nhãn "Khách", không dùng "tên gợi nhớ"; dòng phụ nhóm chưa có tin để trống, có tin hệ thống thì hiện câu máy chủ', () => {
    const groupConv = conv({ id: 'g1', kind: 'group', title: 'Nhóm dự án POSO', customer: null, peerUserId: null, memberCount: 4, myRole: 'member', alias: 'bỏ qua', unreadCount: 3 });
    expect(toChatListItem(groupConv as never, ME)).toMatchObject({ id: 'g1', title: 'Nhóm dự án POSO', kind: 'group', tag: 'Khách', alias: null, myRole: 'member', unreadCount: 3 });
    // Nhóm chưa có tin → dòng phụ để trống (không dùng câu của hội thoại 1-1).
    expect(customerPreview(groupConv as never, ME)).toBe('');
    // Nhóm có tin cuối hệ thống → câu máy chủ viết sẵn.
    const sys = { id: 'm', senderId: 'x', kind: 'system', excerpt: 'Hồ Thọ đã vào nhóm', attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: { type: 'members.added' }, createdAt: '' };
    expect(customerPreview(conv({ kind: 'group', customer: null, lastMessage: sys }) as never, ME)).toBe('Hồ Thọ đã vào nhóm');
  });

  it('Loader: hội thoại mình là khách ở doanh nghiệp khác (tài khoản ERP) lẫn trong danh sách, chỉ tên; tín hiệu phía khách cũng tải lại; không có quyền Khách hàng thì chỉ có các hội thoại đó', async () => {
    const PARTNER_CONV = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
    staffApi.capabilities.mockResolvedValue(caps());
    staffApi.chatList.mockResolvedValue({ items: [conv()], unreadTotal: 0 });
    mockPartnerConversations.mockResolvedValue({
      items: [{ id: PARTNER_CONV, kind: 'direct', title: null, isMainChannel: true, people: [], lastMessage: null, lastMessageAt: null, createdAt: '2026-12-29T00:00:00.000Z', unreadCount: 3, muted: false, tenantCode: 'cty-b', tenantName: 'Công ty B', customerId: 'k-b' }],
      unreadTotal: 3, tenants: [],
    });
    const onItems = jest.fn();
    render(<ConnectChatListLoader onItems={onItems} version={0} meId={ME} />);
    await waitFor(() => expect(onItems).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'k1' }), expect.objectContaining({ id: `p~cty-b~${PARTNER_CONV}`, title: 'Công ty B', tag: 'Khách', unreadCount: 3 })]));
    const before = mockPartnerConversations.mock.calls.length;
    act(() => mockRealtime?.({ event: 'connect.customer.changed' }));
    await waitFor(() => expect(mockPartnerConversations.mock.calls.length).toBeGreaterThan(before), { timeout: 3_000 });
    resetCapsForTest();
    staffApi.chatList.mockClear();
    staffApi.capabilities.mockResolvedValue(caps({ canChat: false, canInvite: false }));
    const onlyPartner = jest.fn();
    render(<ConnectChatListLoader onItems={onlyPartner} version={0} meId={ME} />);
    await waitFor(() => expect(onlyPartner).toHaveBeenLastCalledWith([expect.objectContaining({ id: `p~cty-b~${PARTNER_CONV}` })]));
    expect(staffApi.chatList).not.toHaveBeenCalled();
    mockPartnerConversations.mockResolvedValue({ items: [], unreadTotal: 0, tenants: [] });
    staffApi.capabilities.mockResolvedValue(caps());
    resetCapsForTest();
  });

  it('thao tác dòng của hội thoại ở doanh nghiệp khác đi cầu nối partner/<mã-dn>, không gọi route nhân viên', async () => {
    const { partnerJson } = require('./partner-api') as { partnerJson: jest.Mock };
    partnerJson.mockResolvedValue(undefined);
    const id = 'p~cty-b~0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
    await CONNECT_CHAT_LIST_ACTIONS.markRead(id);
    await CONNECT_CHAT_LIST_ACTIONS.setPrefs(id, { pinned: true });
    await CONNECT_CHAT_LIST_ACTIONS.leave?.(id);
    expect(partnerJson.mock.calls).toEqual([
      ['cty-b', '/chat/conversations/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a/read', 'POST', undefined],
      ['cty-b', '/chat/conversations/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', 'PATCH', { pinned: true }],
      ['cty-b', '/chat/conversations/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a/leave', 'POST', undefined],
    ]);
    expect(staffApi.markRead).not.toHaveBeenCalledWith(id);
  });

  it('Loader: tải khi dựng và khi `version` đổi; tín hiệu connect.staff.changed thì tải lại (gom nhịp)', async () => {
    jest.useFakeTimers();
    try {
      staffApi.chatList.mockResolvedValue({ items: [conv()], unreadTotal: 0 });
      const onItems = jest.fn();
      const view = render(<ConnectChatListLoader onItems={onItems} version={0} meId={ME} />);
      await act(async () => undefined);
      expect(onItems).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'k1', tag: 'Khách' })]);
      view.rerender(<ConnectChatListLoader onItems={onItems} version={1} meId={ME} />);
      await act(async () => undefined);
      expect(staffApi.chatList).toHaveBeenCalledTimes(2);
      act(() => {
        mockRealtime?.({ event: 'core.chat.changed' });
        mockRealtime?.({ event: 'connect.staff.changed' });
        mockRealtime?.({ event: 'connect.staff.changed' });
      });
      await act(async () => {
        jest.advanceTimersByTime(1_700);
      });
      // Hai tín hiệu trong một nhịp: MỘT lần tải.
      expect(staffApi.chatList).toHaveBeenCalledTimes(3);
      view.unmount();
      expect(mockRealtime).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('Loader: vừa gửi (khung chat báo) hoặc vừa có tin tới (tín hiệu realtime) thì cuộc đó lên đầu ngay, không chờ tải lại; tải lại sau đó lấy lại dữ liệu máy chủ', async () => {
    const { bumpCustomerListItem } = jest.requireActual('./list-bump') as typeof import('./list-bump');
    const at = (items: ReadonlyArray<{ id: string; lastMessageAt: string | null }>, id: string) => Date.parse(items.find((i) => i.id === id)?.lastMessageAt ?? '') || 0;
    const top = (items: ReadonlyArray<{ id: string; lastMessageAt: string | null }>) => [...items].sort((a, b) => (Date.parse(b.lastMessageAt ?? '') || 0) - (Date.parse(a.lastMessageAt ?? '') || 0))[0]?.id;
    staffApi.chatList.mockResolvedValue({ items: [conv({ id: 'k1', lastMessageAt: '2026-12-20T01:00:00.000Z' }), conv({ id: 'k2', lastMessageAt: '2026-12-29T08:00:00.000Z' })], unreadTotal: 0 });
    const onItems = jest.fn();
    render(<ConnectChatListLoader onItems={onItems} version={0} meId={ME} />);
    await waitFor(() => expect(onItems).toHaveBeenCalled());
    await waitFor(() => expect(top(onItems.mock.lastCall?.[0] ?? [])).toBe('k2'));
    const calls = staffApi.chatList.mock.calls.length;
    act(() => bumpCustomerListItem('k1', 'Bạn: Dạ em gửi ạ', '2026-12-20T02:00:00.000Z'));
    const bumped = onItems.mock.lastCall?.[0] as Array<{ id: string; lastMessageAt: string | null; preview: string }>;
    // Đồng hồ máy có thể lệch: dòng vừa gửi vẫn lên trên dòng mới nhất của máy chủ.
    expect(top(bumped)).toBe('k1');
    expect(at(bumped, 'k1')).toBeGreaterThan(at(bumped, 'k2'));
    expect(bumped.find((i) => i.id === 'k1')?.preview).toBe('Bạn: Dạ em gửi ạ');
    expect(staffApi.chatList.mock.calls.length).toBe(calls);
    // Khách nhắn ở cuộc k2 (tín hiệu realtime có mã cuộc): k2 lên đầu ngay, trước cả lần tải lại.
    act(() => mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'k2', messageId: 'm9', change: 'message', actorType: 'customer', actorId: 'cus-1' } } as never));
    expect(top(onItems.mock.lastCall?.[0] ?? [])).toBe('k2');
    // Cuộc không có trong danh sách của mình (tín hiệu tới cả công ty): không thêm dòng nào.
    act(() => mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'khac', messageId: 'm10', change: 'message', actorType: 'customer', actorId: 'x' } } as never));
    expect((onItems.mock.lastCall?.[0] as unknown[]).length).toBe(2);
    // Tải lại xong: dữ liệu máy chủ thay cho lần đẩy.
    staffApi.chatList.mockResolvedValue({ items: [conv({ id: 'k1', lastMessageAt: '2026-12-29T09:00:00.000Z' }), conv({ id: 'k2', lastMessageAt: '2026-12-29T09:01:00.000Z' })], unreadTotal: 0 });
    await waitFor(() => expect(staffApi.chatList.mock.calls.length).toBeGreaterThan(calls), { timeout: 3_000 });
    await waitFor(() => expect(at(onItems.mock.lastCall?.[0] ?? [], 'k2')).toBe(Date.parse('2026-12-29T09:01:00.000Z')));
    expect(at(onItems.mock.lastCall?.[0] ?? [], 'k1')).toBe(Date.parse('2026-12-29T09:00:00.000Z'));
  });

  it('Loader: tín hiệu có dòng xem trước thì sửa dòng tại chỗ (không gọi API); mình đọc ở nơi khác thì về 0; người khác đọc thì thôi; dòng chưa có thì tải lại một lần', async () => {
    jest.useFakeTimers();
    try {
      staffApi.chatList.mockResolvedValue({ items: [conv({ id: 'k1', lastMessageAt: '2026-12-20T01:00:00.000Z' })], unreadTotal: 0 });
      const onItems = jest.fn();
      render(<ConnectChatListLoader onItems={onItems} version={0} meId={ME} />);
      await act(async () => undefined);
      const calls = staffApi.chatList.mock.calls.length;
      const row = () => (onItems.mock.lastCall?.[0] as Array<{ id: string; preview: string; unreadCount: number; lastMessageAt: string | null; mentionCount: number }>).find((i) => i.id === 'k1');
      act(() => mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'k1', messageId: 'm1', change: 'message', actorType: 'customer', actorId: 'cus-1', preview: { excerpt: 'Báo giá giúp em', senderType: 'customer', senderId: 'cus-1', hasAttachments: false, at: '2026-12-29T10:00:00.000Z', mentionsMe: true } } } as never));
      expect(row()).toMatchObject({ preview: 'Báo giá giúp em', unreadCount: 1, mentionCount: 1, lastMessageAt: '2026-12-29T10:00:00.000Z' });
      act(() => mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'k1', messageId: null, change: 'read', actorType: 'staff', actorId: 'dong-nghiep' } } as never));
      expect(row()?.unreadCount).toBe(1);
      act(() => mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'k1', messageId: null, change: 'read', actorType: 'staff', actorId: ME } } as never));
      expect(row()?.unreadCount).toBe(0);
      await act(async () => {
        jest.advanceTimersByTime(3_000);
      });
      expect(staffApi.chatList.mock.calls.length).toBe(calls);
      // Cuộc chưa có trong danh sách (khách mới nhắn): tải lại, các tín hiệu trong nhịp gộp một lần.
      act(() => {
        for (const id of ['moi-1', 'moi-2', 'moi-3']) mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: id, messageId: 'm', change: 'message', actorType: 'customer', actorId: 'x', preview: { excerpt: 'a', senderType: 'customer', senderId: 'x', hasAttachments: false, at: '2026-12-29T10:01:00.000Z', mentionsMe: false } } } as never);
      });
      await act(async () => {
        jest.advanceTimersByTime(1_700);
      });
      expect(staffApi.chatList.mock.calls.length).toBe(calls + 1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('Loader: tín hiệu có `alert` (máy chủ báo mình được báo): hội thoại ngoài "Của tôi" (Chờ nhận) và cuộc gọi nhỡ thì tự báo; dòng "Của tôi" có tin thì để số chưa đọc báo', async () => {
    staffApi.chatList.mockResolvedValue({ items: [conv({ id: 'k1' })], unreadTotal: 0 });
    staffApi.conversation.mockImplementation(async (id: string) => conv({ id, title: id === 'cho-1' ? 'Anh Tuấn' : 'Chị Mai', assignedUserId: null, customer: customer({ displayName: id === 'cho-1' ? 'Anh Tuấn' : 'Chị Mai' }), lastMessage: { id: 'm', senderId: 'cus-2', kind: 'text', excerpt: 'Cho em hỏi giá', attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: '2026-12-29T10:00:00.000Z', mentionsMe: false }, lastMessageAt: '2026-12-29T10:00:00.000Z' }));
    const onNotice = jest.fn();
    render(<ConnectChatListLoader onItems={jest.fn()} onNotice={onNotice} version={0} meId={ME} />);
    await act(async () => undefined);
    const preview = { excerpt: 'Cho em hỏi giá', senderType: 'customer', senderId: 'cus-2', hasAttachments: false, at: '2026-12-29T10:00:00.000Z', mentionsMe: false };
    await act(async () => {
      mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'cho-1', messageId: 'm1', change: 'message', actorType: 'customer', actorId: 'cus-2', preview, alert: 'message' } } as never);
    });
    expect(staffApi.conversation).toHaveBeenCalledWith('cho-1');
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice.mock.calls[0][0]).toMatchObject({ id: 'cho-1:m1', item: { id: 'cho-1', preview: 'Cho em hỏi giá' } });
    // Dòng "Của tôi" có tin: số chưa đọc tăng là đủ (khung chat báo), không báo lần hai.
    await act(async () => {
      mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'k1', messageId: 'm2', change: 'message', actorType: 'customer', actorId: 'cus-1', preview, alert: 'message' } } as never);
    });
    expect(onNotice).toHaveBeenCalledTimes(1);
    // Không có `alert` (mình chỉ thấy nhờ mức chia sẻ, đã tắt thông báo...): không báo.
    await act(async () => {
      mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'cho-2', messageId: 'm3', change: 'message', actorType: 'customer', actorId: 'cus-3', preview } } as never);
    });
    expect(onNotice).toHaveBeenCalledTimes(1);
    // Cuộc gọi nhỡ (thẻ cuộc gọi không tính chưa đọc): báo cả ở dòng "Của tôi".
    await act(async () => {
      mockRealtime?.({ event: 'connect.staff.changed', data: { conversationId: 'k1', messageId: 'c1', change: 'message', actorType: 'customer', actorId: 'cus-1', alert: 'call' } } as never);
    });
    expect(onNotice).toHaveBeenCalledTimes(2);
    expect(onNotice.mock.calls[1][0]).toMatchObject({ id: 'k1:call:c1', title: 'Cuộc gọi nhỡ · Chị Mai', item: { id: 'k1' } });
  });

  it('nguồn nhận mã hội thoại khách (mở từ trợ lý): mở được thì nhận; nhóm đang nhờ "Thêm người" cũng nhận; mã cầu nối / lỗi khác thì không', async () => {
    staffApi.conversation.mockResolvedValueOnce(conv({ id: '11111111-1111-4111-8111-111111111111' }));
    await expect(CONNECT_CHAT_LIST_SOURCE.claims?.('11111111-1111-4111-8111-111111111111')).resolves.toBe(true);
    const { CONNECT_GROUP_ADD_REQUEST_CODE } = jest.requireActual('@enterprise-platform/contracts-connect') as { CONNECT_GROUP_ADD_REQUEST_CODE: string };
    staffApi.conversation.mockRejectedValueOnce(Object.assign(new Error('Khách nhờ thêm người vào nhóm này.'), { code: CONNECT_GROUP_ADD_REQUEST_CODE }));
    await expect(CONNECT_CHAT_LIST_SOURCE.claims?.('22222222-2222-4222-8222-222222222222')).resolves.toBe(true);
    staffApi.conversation.mockRejectedValueOnce(Object.assign(new Error('Không tìm thấy hội thoại.'), { status: 404 }));
    await expect(CONNECT_CHAT_LIST_SOURCE.claims?.('33333333-3333-4333-8333-333333333333')).resolves.toBe(false);
    await expect(CONNECT_CHAT_LIST_SOURCE.claims?.('p~cong-ty-b~44444444-4444-4444-8444-444444444444')).resolves.toBe(false);
  });

  it('Loader: socket đang sống thì không hỏi lại mỗi 60 giây; socket rớt thì vẫn hỏi', async () => {
    jest.useFakeTimers();
    try {
      staffApi.chatList.mockResolvedValue({ items: [], unreadTotal: 0 });
      mockRealtimeStatus = true;
      render(<ConnectChatListLoader onItems={jest.fn()} version={0} meId={ME} />);
      await act(async () => undefined);
      const calls = staffApi.chatList.mock.calls.length;
      await act(async () => {
        jest.advanceTimersByTime(180_000);
      });
      expect(staffApi.chatList.mock.calls.length).toBe(calls);
      mockRealtimeStatus = false;
      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      expect(staffApi.chatList.mock.calls.length).toBe(calls + 1);
    } finally {
      mockRealtimeStatus = undefined;
      jest.useRealTimers();
    }
  });

  it('nhóm khách nhờ "Thêm người" (Hộp thư chung): hiện "Nhận", bấm thì vào nhóm và mở khung chat', async () => {
    staffApi.conversation.mockRejectedValueOnce(Object.assign(new Error('Khách nhờ thêm người vào nhóm này.'), { code: 'group_add_request', status: 403 }));
    staffApi.takeAddRequest.mockResolvedValue(conv({ id: 'g1', kind: 'group', title: 'Báo giá', customer: null }));
    const onChanged = jest.fn();
    render(<ConnectChatListThread id="g1" meId={ME} onBack={jest.fn()} onChanged={onChanged} />);
    expect(await screen.findByText('Khách nhờ thêm người vào nhóm này.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nhận' }));
    await waitFor(() => expect(staffApi.takeAddRequest).toHaveBeenCalledWith('g1'));
    expect(await screen.findByTestId('thread')).toBeTruthy();
    expect(onChanged).toHaveBeenCalled();
  });

  it('nút Mời khách chỉ hiện khi có quyền mời', async () => {
    staffApi.capabilities.mockResolvedValue(caps({ canInvite: false }));
    render(<ConnectInviteButton onOpen={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(staffApi.capabilities).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Mời khách' })).toBeNull();
  });

  it('Mời khách: SĐT → Mời → QR + Sao chép link + Tải mã QR; máy chủ đã tự gửi thì báo ngay (không nhắc Zalo); "Mở trò chuyện" mở đúng hội thoại', async () => {
    staffApi.quickInvite.mockResolvedValue({ outcome: 'created', path: '/savina/moi/abc', conversationId: 'k1', conversation: conv({ title: '0903 123 218' }), zalo: 'sent' });
    const onOpen = jest.fn();
    const onChanged = jest.fn();
    render(<ConnectInviteButton onOpen={onOpen} onChanged={onChanged} meName="Hồ Thọ" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mời khách' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mời khách' });
    fireEvent.change(within(dialog).getByPlaceholderText('0912 345 678'), { target: { value: '0903123218' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mời' }));
    await waitFor(() => expect(staffApi.quickInvite).toHaveBeenCalledWith({ phone: '0903123218' }));
    expect(onChanged).toHaveBeenCalled();
    const result = await screen.findByRole('dialog', { name: 'Mời 0903 123 218' });
    expect(within(result).getByRole('status').textContent).toBe('Đã gửi lời mời tới 0903 123 218');
    expect(within(result).getByRole('button', { name: /Tải mã QR/ })).toBeTruthy();
    expect(within(result).queryByText(/Zalo/)).toBeNull();
    expect((within(result).getByLabelText('Link') as HTMLInputElement).value).toBe('connect.svndts.com/savina/moi/abc');
    fireEvent.click(within(result).getByRole('button', { name: /Mở trò chuyện/ }));
    expect(onOpen).toHaveBeenCalledWith('k1');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('SĐT của khách đã vào: không cần link, mở thẳng trò chuyện; lỗi máy chủ hiện trong hộp; bấm ra ngoài là đóng', async () => {
    staffApi.quickInvite.mockResolvedValueOnce({ outcome: 'existing', path: null, conversationId: 'k7', conversation: conv({ id: 'k7' }), zalo: 'off' });
    const onOpen = jest.fn();
    render(<ConnectInviteButton onOpen={onOpen} onChanged={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mời khách' }));
    let dialog = await screen.findByRole('dialog', { name: 'Mời khách' });
    fireEvent.change(within(dialog).getByPlaceholderText('0912 345 678'), { target: { value: '0903123218' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mời' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('k7'));
    expect(screen.queryByRole('dialog')).toBeNull();

    staffApi.quickInvite.mockRejectedValueOnce(new Error('Số này đã là khách của công ty, do đồng nghiệp khác phụ trách.'));
    fireEvent.click(screen.getByRole('button', { name: 'Mời khách' }));
    dialog = await screen.findByRole('dialog', { name: 'Mời khách' });
    fireEvent.change(within(dialog).getByPlaceholderText('Không bắt buộc'), { target: { value: 'Anh Nam' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mời' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/đồng nghiệp khác phụ trách/);
    fireEvent.mouseDown(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('khung trò chuyện: đầu khung có nhãn Khách, "Chưa mở link mời" và nút gửi lại link cho khách chưa vào; quay lại', async () => {
    staffApi.conversation.mockResolvedValue(conv());
    staffApi.resendLink.mockResolvedValue({ code: 'x', path: '/savina/moi/new' });
    const onBack = jest.fn();
    render(<ConnectChatListThread id="k1" meId={ME} onBack={onBack} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    expect(await within(thread).findByText('Chị Mai')).toBeTruthy();
    expect(within(thread).getByText('Chưa mở link mời')).toBeTruthy();
    expect(within(thread).queryByRole('button', { name: 'Gọi thoại' })).toBeNull();
    fireEvent.click(await within(thread).findByRole('button', { name: 'Link mời' }));
    const dialog = await screen.findByRole('dialog', { name: 'Gửi lại link' });
    await waitFor(() => expect((within(dialog).getByLabelText('Link') as HTMLInputElement).value).toBe('connect.svndts.com/savina/moi/new'));
    fireEvent.click(within(thread).getByRole('button', { name: 'Quay lại danh sách' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('Loader: hội thoại đang mở trước mắt (khung đang hiện) không bật số chưa đọc; đóng khung thì số hiện lại', async () => {
    resetViewingForTest();
    staffApi.chatList.mockResolvedValue({ items: [conv({ unreadCount: 3 }), conv({ id: 'k2', unreadCount: 1 })], unreadTotal: 4 });
    const onItems = jest.fn();
    const release = retainViewing('k1');
    const view = render(<ConnectChatListLoader onItems={onItems} version={0} meId={ME} />);
    await waitFor(() => expect(onItems).toHaveBeenCalled());
    expect(onItems.mock.calls[0][0].map((i: { id: string; unreadCount: number }) => [i.id, i.unreadCount])).toEqual([['k1', 0], ['k2', 1]]);
    release();
    view.rerender(<ConnectChatListLoader onItems={onItems} version={1} meId={ME} />);
    await waitFor(() => expect(onItems).toHaveBeenCalledTimes(2));
    expect(onItems.mock.calls[1][0].map((i: { unreadCount: number }) => i.unreadCount)).toEqual([3, 1]);
  });

  it('bấm ảnh / tên khách ở đầu khung mở "Thông tin khách" như chat nội bộ; bấm lại là đóng', async () => {
    staffApi.capabilities.mockResolvedValue(caps());
    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false }) }));
    staffApi.access.mockResolvedValue({ shareLevel: 'private', ownerUserId: ME, ownerName: 'Tôi', canShare: true, colleagues: [], shares: [], activity: [] });
    staffApi.notes.mockResolvedValue([]);
    staffApi.labels.mockResolvedValue([]);
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    const name = await within(thread).findByRole('button', { name: /^Xem thông tin khách/ });
    fireEvent.click(name);
    await screen.findByRole('complementary', { name: 'Thông tin khách' });
    expect(name.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(name);
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Thông tin khách' })).toBeNull());
  });

  it('nút Thông tin khách mở cột thông tin dạng ngăn trượt ngay trong khung (có Giao trao đổi, Chuyển phụ trách, Tạo nhóm); Esc / bấm ra ngoài là đóng', async () => {
    // Khung hẹp hơn 760px (như chat nội bộ): cột thông tin là ngăn trượt có lớp mờ.
    const spy = frameWidth(700);
    try {
    staffApi.capabilities.mockResolvedValue(caps({ canManageGroups: true }));
    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false }) }));
    staffApi.access.mockResolvedValue({ shareLevel: 'private', ownerUserId: ME, ownerName: 'Tôi', canShare: true, colleagues: [], shares: [], activity: [] });
    staffApi.notes.mockResolvedValue([]);
    staffApi.labels.mockResolvedValue([]);
    staffApi.people.mockResolvedValue({ people: [{ id: 'u-an', fullName: 'Nguyễn An', email: '' }] });
    staffApi.customers.mockResolvedValue([]);
    staffApi.createGroup.mockResolvedValue({ id: 'g1' });
    const onOpen = jest.fn();
    const onChanged = jest.fn();
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={onChanged} onOpen={onOpen} />);
    const thread = await screen.findByTestId('thread');
    const infoButton = await within(thread).findByRole('button', { name: 'Thông tin khách' });
    fireEvent.click(infoButton);
    const panel = await screen.findByRole('complementary', { name: 'Thông tin khách' });
    const row = within(panel).getByRole('group', { name: 'Thao tác với khách' });
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Giao trao đổi', 'Chuyển phụ trách', 'Tạo nhóm', 'Cấp lại link']);
    expect(infoButton.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Thông tin khách' })).toBeNull());

    fireEvent.click(infoButton);
    await screen.findByRole('complementary', { name: 'Thông tin khách' });
    fireEvent.click(screen.getByRole('button', { name: 'Đóng thông tin' }));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Thông tin khách' })).toBeNull());

    // Tạo nhóm từ cột thông tin: nhóm mới mở ngay trong khung chat (onOpen của khung chat nội bộ).
    fireEvent.click(infoButton);
    const again = await screen.findByRole('complementary', { name: 'Thông tin khách' });
    fireEvent.click(within(again).getByRole('button', { name: 'Tạo nhóm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tạo nhóm khách' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo nhóm' }));
    await waitFor(() => expect(staffApi.createGroup).toHaveBeenCalledWith({ title: 'Nhóm Chị Mai', customerIds: ['cus-1'], staffUserIds: [] }));
    expect(onOpen).toHaveBeenCalledWith('g1');
    expect(onChanged).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
    }
  });

  it('nhóm khách: bấm ảnh/tên người gửi — khách mở hội thoại 1-1 với khách (như "Nhắn riêng"), đồng nghiệp mở chat nội bộ 1-1', async () => {
    staffApi.conversation.mockResolvedValue(conv({ id: 'g1', kind: 'group', title: 'Nhóm Solar', customer: null, memberCount: 3 }));
    staffApi.openDirect.mockResolvedValue(conv({ id: 'k9' }));
    const onOpen = jest.fn();
    const onChanged = jest.fn();
    const opened: unknown[] = [];
    const listen = (event: Event) => opened.push((event as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_EVENT, listen);
    try {
      render(<ConnectChatListThread id="g1" meId={ME} onBack={jest.fn()} onChanged={onChanged} onOpen={onOpen} />);
      fireEvent.click(await screen.findByText('direct-customer'));
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith('k9'));
      expect(staffApi.openDirect).toHaveBeenCalledWith('cus-9');
      expect(onChanged).toHaveBeenCalled();
      fireEvent.click(screen.getByText('direct-staff'));
      expect(opened).toEqual([{ userId: 'u-hoa' }]);
    } finally {
      window.removeEventListener(OPEN_CHAT_EVENT, listen);
    }
  });

  it('nút Quay lại mang lớp của chat nội bộ (ẩn khi danh sách và khung chat nằm cạnh nhau)', async () => {
    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false }) }));
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    const back = await within(thread).findByRole('button', { name: 'Quay lại danh sách' });
    expect(back.parentElement?.className).toBe('backButton');
  });

  it('1-1: cột thông tin có "Nhóm chung" (nhóm khách mình và khách cùng ở, lấy từ danh sách hội thoại)', async () => {
    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false }) }));
    staffApi.access.mockResolvedValue({ shareLevel: 'private', ownerUserId: ME, ownerName: 'Tôi', canShare: true, colleagues: [], shares: [], activity: [] });
    staffApi.notes.mockResolvedValue([]);
    staffApi.labels.mockResolvedValue([]);
    staffApi.chatList.mockResolvedValue({
      items: [
        conv({ id: 'g1', kind: 'group', title: 'Nhóm Solar', customer: null, memberCount: 4, people: [{ id: 'cus-1', type: 'customer', displayName: 'Chị Mai' }] }),
        conv({ id: 'g2', kind: 'group', title: 'Nhóm khác', customer: null, people: [] }),
        conv({ id: 'g3', kind: 'group', title: 'Nhóm cũ', customer: null, dissolvedAt: '2026-12-01T00:00:00Z', people: [{ id: 'cus-1', type: 'customer', displayName: 'Chị Mai' }] }),
      ],
      unreadTotal: 0,
    });
    window.localStorage.setItem('ep-connect:info-panel', '1');
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    expect(await screen.findByText('Nhóm chung (1)')).toBeTruthy();
    expect(screen.getByText('Nhóm Solar')).toBeTruthy();
    expect(screen.queryByText('Nhóm cũ')).toBeNull();
  });

  it('dòng danh sách: nhóm có ảnh thì nguồn vẽ ảnh nhóm; không có ảnh thì để ảnh mặc định', () => {
    const render$ = CONNECT_CHAT_LIST_SOURCE.renderAvatar;
    expect(render$?.(toChatListItem(conv({ id: 'g1', kind: 'group', customer: null, avatarVersion: 2 }) as never, ME), 38)).not.toBeNull();
    expect(render$?.(toChatListItem(conv({ id: 'g1', kind: 'group', customer: null, avatarVersion: null }) as never, ME), 38)).toBeNull();
    // 1-1: ảnh người có chấm trực tuyến (khi máy chủ trả trạng thái), như chat nội bộ.
    expect(render$?.(toChatListItem(conv() as never, ME), 38)).not.toBeNull();
  });

  it('đầu khung 1-1: khách cho hiện trạng thái thì "Đang trực tuyến" / "Hoạt động … trước" + chấm ở ảnh; không có trạng thái thì dòng cũ; khách bị khoá vẫn "Đã khoá"', async () => {
    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false, verification: 'verified' }) }));
    mockPresence = new Map([['k1', [{ conversationId: 'k1', participantType: 'customer', participantId: 'cus-1', online: true, lastSeenAt: null }]]]);
    const view = render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    expect(await within(thread).findByText('Đang trực tuyến')).toBeTruthy();
    expect(thread.querySelector('[data-presence="online"]')).not.toBeNull();
    view.unmount();

    mockPresence = new Map();
    const plain = render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread2 = await screen.findByTestId('thread');
    expect(await within(thread2).findByText('Khách hàng')).toBeTruthy();
    expect(thread2.querySelector('[data-presence]')).toBeNull();
    plain.unmount();

    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false, status: 'blocked' }) }));
    mockPresence = new Map([['k1', [{ conversationId: 'k1', participantType: 'customer', participantId: 'cus-1', online: true, lastSeenAt: null }]]]);
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread3 = await screen.findByTestId('thread');
    expect(await within(thread3).findByText('Đã khoá')).toBeTruthy();
    expect(within(thread3).queryByText('Đang trực tuyến')).toBeNull();
    mockPresence = new Map();
  });

  it('khung rộng: cột thông tin nằm CẠNH khung chat (không lớp mờ); nhớ trạng thái mở qua đổi cuộc / tải lại như chat nội bộ', async () => {
    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false }) }));
    staffApi.access.mockResolvedValue({ shareLevel: 'private', ownerUserId: ME, ownerName: 'Tôi', canShare: true, colleagues: [], shares: [], activity: [] });
    staffApi.notes.mockResolvedValue([]);
    staffApi.labels.mockResolvedValue([]);
    const view = render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    fireEvent.click(await within(thread).findByRole('button', { name: 'Thông tin khách' }));
    const panel = await screen.findByRole('complementary', { name: 'Thông tin khách' });
    expect(panel.parentElement?.getAttribute('data-info')).toBe('side');
    expect(screen.queryByRole('button', { name: 'Đóng thông tin' })).toBeNull();
    expect(window.localStorage.getItem('ep-connect:info-panel')).toBe('1');
    // Đổi sang cuộc khác (khung dựng lại theo mã cuộc): cột vẫn mở.
    view.unmount();
    staffApi.conversation.mockResolvedValue(conv({ id: 'k2', customer: customer({ pending: false }) }));
    render(<ConnectChatListThread key="k2" id="k2" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    expect(await screen.findByRole('complementary', { name: 'Thông tin khách' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Thông tin khách' })).toBeNull());
    expect(window.localStorage.getItem('ep-connect:info-panel')).toBe('0');
  });
});

describe('Connect trong danh sách chat: ngang bằng hội thoại nội bộ', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetCapsForTest();
    staffApi.capabilities.mockResolvedValue(caps());
  });

  it('dòng khách mang đủ trường cho menu và dấu như nội bộ: tên gợi nhớ (tên thật để tìm), tắt có hạn, đánh dấu chưa đọc, nhắc tên, thêm vào nhóm', () => {
    expect(
      toChatListItem(conv({ alias: 'Mai kế toán', muted: true, mutedUntil: '2026-12-24T01:00:00.000Z', markedUnread: true, unreadMentionCount: 2, customer: customer({ pending: false }) }) as never, ME, true),
    ).toMatchObject({ title: 'Mai kế toán', alias: 'Mai kế toán', realTitle: 'Chị Mai', kind: 'direct', muted: true, mutedUntil: '2026-12-24T01:00:00.000Z', markedUnread: true, mentionCount: 2, canAddToGroup: true, dissolved: false });
    expect(toChatListItem(conv() as never, ME)).toMatchObject({ title: 'Chị Mai', alias: null, realTitle: null, canAddToGroup: false });
    expect(toChatListItem(conv({ kind: 'group', title: 'Nhóm Solar', alias: 'bỏ qua', myRole: 'owner', dissolvedAt: '2026-12-22T00:00:00Z', customer: null }) as never, ME, true)).toMatchObject({
      title: 'Nhóm Solar', kind: 'group', alias: null, realTitle: null, myRole: 'owner', dissolved: true, canAddToGroup: false,
    });
  });

  it('nguồn có thao tác; mỗi thao tác đi đúng API nhân viên', async () => {
    expect(CONNECT_CHAT_LIST_SOURCE.actions).toBe(CONNECT_CHAT_LIST_ACTIONS);
    staffApi.updateConversation.mockResolvedValue({});
    staffApi.markRead.mockResolvedValue({ lastReadSeq: 3 });
    staffApi.readAll.mockResolvedValue({ count: 4 });
    staffApi.clearHistory.mockResolvedValue(undefined);
    staffApi.deleteConversation.mockResolvedValue(undefined);
    staffApi.leave.mockResolvedValue(undefined);
    staffApi.dissolve.mockResolvedValue(undefined);
    mockRename.mockResolvedValue(undefined);
    const actions = CONNECT_CHAT_LIST_ACTIONS;
    await actions.setPrefs('k1', { muted: true, mutedUntil: '2026-12-24T01:00:00.000Z' });
    expect(staffApi.updateConversation).toHaveBeenCalledWith('k1', { muted: true, mutedUntil: '2026-12-24T01:00:00.000Z' });
    await actions.setPrefs('k1', { alias: 'Mai kế toán' });
    expect(staffApi.updateConversation).toHaveBeenLastCalledWith('k1', { alias: 'Mai kế toán' });
    await actions.markRead('k1');
    expect(staffApi.markRead).toHaveBeenCalledWith('k1');
    expect(await actions.readAll?.()).toBe(4);
    await actions.clearHistory?.('k1');
    expect(staffApi.clearHistory).toHaveBeenCalledWith('k1');
    await actions.remove?.('k1');
    expect(staffApi.deleteConversation).toHaveBeenCalledWith('k1');
    await actions.leave?.('g1');
    expect(staffApi.leave).toHaveBeenCalledWith('g1');
    await actions.dissolve?.('g1');
    expect(staffApi.dissolve).toHaveBeenCalledWith('g1');
    await actions.renameGroup?.('g1', 'Nhóm mới');
    expect(mockRename).toHaveBeenCalledWith('g1', 'Nhóm mới');
  });

  it('Thêm vào nhóm: chỉ nhóm khách mình ở mà chưa có khách này (bỏ nhóm đã giải tán); chọn nhóm thì thêm khách qua API nhóm', async () => {
    const AddToGroup = CONNECT_CHAT_LIST_ACTIONS.AddToGroup as NonNullable<typeof CONNECT_CHAT_LIST_ACTIONS.AddToGroup>;
    staffApi.conversation.mockResolvedValue(conv({ customer: customer({ pending: false }) }));
    staffApi.chatList.mockResolvedValue({
      items: [
        conv(),
        conv({ id: 'g1', kind: 'group', title: 'Nhóm Solar', memberCount: 3, customer: null, people: [] }),
        conv({ id: 'g2', kind: 'group', title: 'Nhóm đã có Mai', customer: null, people: [{ id: 'cus-1', type: 'customer', displayName: 'Chị Mai' }] }),
        conv({ id: 'g3', kind: 'group', title: 'Nhóm cũ', customer: null, people: [], dissolvedAt: '2026-12-01T00:00:00Z' }),
      ],
      unreadTotal: 0,
    });
    staffApi.updateGroupMembers.mockResolvedValue(conv({ id: 'g1', kind: 'group' }));
    const onChanged = jest.fn();
    const onClose = jest.fn();
    render(<AddToGroup item={toChatListItem(conv() as never, ME, true)} me={{ userId: ME, name: 'Tôi' }} onOpen={jest.fn()} onChanged={onChanged} onClose={onClose} />);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm vào nhóm' });
    await within(dialog).findByText('Nhóm Solar');
    expect(within(dialog).queryByText('Nhóm đã có Mai')).toBeNull();
    expect(within(dialog).queryByText('Nhóm cũ')).toBeNull();
    fireEvent.click(within(dialog).getByText('Nhóm Solar'));
    await waitFor(() => expect(staffApi.updateGroupMembers).toHaveBeenCalledWith('g1', { addCustomerIds: ['cus-1'] }));
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('đầu khung: tên gợi nhớ (tooltip kèm tên thật), nút Tìm tin nhắn và nút tắt/bật thông báo', async () => {
    staffApi.conversation.mockResolvedValue(conv({ alias: 'Mai kế toán', customer: customer({ pending: false }) }));
    staffApi.updateConversation.mockResolvedValue({});
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    const name = await within(thread).findByText('Mai kế toán');
    expect(name.getAttribute('title')).toBe('Mai kế toán (Chị Mai)');
    expect(within(thread).getByRole('button', { name: 'Tìm tin nhắn' })).toBeTruthy();
    fireEvent.click(within(thread).getByRole('button', { name: 'Tắt thông báo cuộc này' }));
    await waitFor(() => expect(staffApi.updateConversation).toHaveBeenCalledWith('k1', { muted: true }));
  });
});

/** Giả bề rộng khung (jsdom không có ResizeObserver / bố cục): mọi phần tử đo ra `width`. */
function frameWidth(width: number) {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe = jest.fn();
    disconnect = jest.fn();
  };
  return jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height: 40, top: 0, left: 0, right: width, bottom: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
}

describe('Đầu khung chat khách co theo bề rộng KHUNG', () => {
  let spy: jest.SpyInstance | undefined;
  let unregister: (() => void) | undefined;
  beforeEach(() => {
    jest.clearAllMocks();
    resetCapsForTest();
    staffApi.capabilities.mockResolvedValue(caps({ canManage: true }));
    staffApi.updateConversation.mockResolvedValue({});
    staffApi.setStatus.mockResolvedValue({});
    unregister = registerConnectCallHandler('staff', jest.fn());
  });
  afterEach(() => {
    spy?.mockRestore();
    unregister?.();
    delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
  });

  it('khung hẹp (360px): chỉ tên + Gọi thoại + "⋯"; Xong xuống hàng trạng thái; nút phụ nằm trong "⋯" với cùng nhãn', async () => {
    spy = frameWidth(360);
    staffApi.conversation.mockResolvedValue(conv({ status: 'open', customer: customer({ pending: false }) }));
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    const more = await within(thread).findByRole('button', { name: 'Thêm thao tác hội thoại' });
    expect(within(thread).getByRole('button', { name: 'Gọi thoại' })).toBeTruthy();
    for (const moved of ['Gọi video', 'Tìm tin nhắn', 'Tắt thông báo cuộc này', 'Thông tin khách', 'Họp online']) expect(within(thread).queryByRole('button', { name: moved })).toBeNull();
    const row = thread.querySelector('[data-status-row]') as HTMLElement;
    expect(row.textContent).toMatch(/Đang xử lý/);
    fireEvent.click(within(row).getByRole('button', { name: 'Xong' }));
    await waitFor(() => expect(staffApi.setStatus).toHaveBeenCalledWith('k1', 'resolved'));
    fireEvent.click(more);
    const menu = await screen.findByRole('menu', { name: 'Thêm thao tác hội thoại' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Gọi video', 'Họp online', 'Tìm tin nhắn', 'Tắt thông báo cuộc này', 'Thông tin khách']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Tắt thông báo cuộc này' }));
    await waitFor(() => expect(staffApi.updateConversation).toHaveBeenCalledWith('k1', { muted: true }));
    expect(screen.queryByRole('menu', { name: 'Thêm thao tác hội thoại' })).toBeNull();
  });

  it('khung 500px (trợ lý 800px) cũng gom vào "⋯" để không mất tên', async () => {
    spy = frameWidth(500);
    staffApi.conversation.mockResolvedValue(conv({ status: 'open', customer: customer({ pending: false }) }));
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    expect(await within(thread).findByRole('button', { name: 'Thêm thao tác hội thoại' })).toBeTruthy();
    expect(within(thread).queryByRole('button', { name: 'Gọi video' })).toBeNull();
    expect(thread.querySelector('[data-status-row]')).not.toBeNull();
  });

  it('khung 584px (khung nổi web 1280) trở lên: giữ nguyên các nút như cũ, không có "⋯", Xong nằm trên thanh đầu', async () => {
    spy = frameWidth(584);
    staffApi.conversation.mockResolvedValue(conv({ status: 'open', customer: customer({ pending: false }) }));
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    const thread = await screen.findByTestId('thread');
    expect(await within(thread).findByRole('button', { name: 'Gọi video' })).toBeTruthy();
    for (const kept of ['Gọi thoại', 'Họp online', 'Tìm tin nhắn', 'Tắt thông báo cuộc này', 'Xong']) expect(within(thread).getByRole('button', { name: kept })).toBeTruthy();
    expect(await within(thread).findByRole('button', { name: 'Thông tin khách' })).toBeTruthy();
    expect(within(thread).queryByRole('button', { name: 'Thêm thao tác hội thoại' })).toBeNull();
    expect(thread.querySelector('[data-status-row]')).toBeNull();
  });
});
