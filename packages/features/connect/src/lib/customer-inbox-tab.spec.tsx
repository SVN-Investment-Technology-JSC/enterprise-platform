/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ConnectChatListLoader, ConnectChatListThread, ConnectCustomerFilterBar, ConnectCustomerMoreButton, resetCapsForTest } from './chat-list';
import { crmBoardHash, customerChatHash, legacyCustomersTarget, parseCrmBoardHash, requestCustomerFocus, takeCustomerFocus } from './customer-chat-link';
import { getCustomerFilter, inboxQuery, resetCustomerFilterForTest, setCustomerFilter, visibleCustomerFilters } from './customer-filter';

jest.mock('@enterprise-platform/shared-ui', () => ({ SearchableSelect: () => null, toast: { success: jest.fn(), error: jest.fn() }, subscribeRealtime: () => () => undefined, subscribeRealtimeStatus: () => () => undefined, getRealtimeStatus: () => undefined }));
jest.mock('@enterprise-platform/feature-chat/connect-call', () => ({ startConnectCall: jest.fn() }));
jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('./staff-chat-thread', () => ({
  StaffChatThread: (props: { header?: (tools: { searching: boolean; toggleSearch: () => void }) => ReactNode; conversationId: string; focusMessageId?: string | null }) => (
    <div data-testid="thread" data-focus={props.focusMessageId ?? ''}>{props.header?.({ searching: false, toggleSearch: () => undefined })}</div>
  ),
}));
jest.mock('./crm-api', () => ({ staffCrmApi: { capabilities: jest.fn(() => Promise.resolve({ crmAvailable: true, canLink: false, canSendPromotions: true, canConfigure: false })) } }));
jest.mock('./work/work-state', () => ({ useWorkCapabilities: () => ({ kinds: [] }), useWorkLinksVersion: () => 0 }));
jest.mock('./connect-api', () => ({
  createBackend: () => ({ kind: 'staff' }),
  createGroupApi: () => ({}),
  staffApi: { capabilities: jest.fn(), chatList: jest.fn(), inbox: jest.fn(), counts: jest.fn(), conversation: jest.fn(), assign: jest.fn(), setStatus: jest.fn(), labels: jest.fn(), updateConversation: jest.fn() },
}));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const ME = 'staff-me';
const UUID = '3f2a9c1e-0000-4000-8000-000000000001';
const ORDER = '3f2a9c1e-0000-4000-8000-000000000002';
const caps = (over: Record<string, unknown> = {}) => ({
  enabled: true, canChat: true, canView: true, canManage: false, canInvite: true, canManageGroups: false, canViewAll: false, canMessageAnyCustomer: false, canManageSharedInbox: false, canConfigure: false,
  canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA', ...over,
});
const conv = (over: Record<string, unknown> = {}) => ({
  id: 'k1', kind: 'direct', title: 'Chị Mai', status: 'open', assignedUserId: ME, assignedName: 'Tôi', labels: [], people: [], memberIds: [], memberCount: 1, unreadCount: 0, unreadMentionCount: 0,
  lastMessage: null, lastMessageAt: null, createdAt: '2026-12-20T01:00:00.000Z', muted: false, pinnedAt: null, avatarVersion: null, peerUserId: 'cus-1', myRole: null,
  customer: { id: 'cus-1', displayName: 'Chị Mai', phone: '+84903123218', status: 'active', verification: 'verified', pending: false, canShare: true, shareLevel: 'private' }, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  resetCapsForTest();
  resetCustomerFilterForTest();
  staffApi.capabilities.mockResolvedValue(caps());
  staffApi.counts.mockResolvedValue({ mine: 1, waiting: 3 });
});

describe('Đường vào thay trang Khách hàng cũ (/customers)', () => {
  it('đường cũ chuyển về khung Tin nhắn › Khách hàng đúng hội thoại; crm= mở bảng điều khiển; desktop=1 về trang chat của trợ lý', () => {
    expect(legacyCustomersTarget({})).toBe('/dashboard#chat/khach');
    expect(legacyCustomersTarget({ view: 'waiting' })).toBe('/dashboard#chat/khach');
    expect(legacyCustomersTarget({ conversation: UUID.toUpperCase(), message: ORDER })).toBe(`/dashboard#chat/khach/${UUID}`);
    expect(legacyCustomersTarget({ conversation: 'x&y' })).toBe('/dashboard#chat/khach');
    expect(legacyCustomersTarget({ crm: UUID, order: ORDER })).toBe(`/dashboard#khach-crm/${UUID}/${ORDER}`);
    expect(legacyCustomersTarget({ crm: 'sai' })).toBe('/dashboard#chat/khach');
    expect(legacyCustomersTarget({ desktop: '1', tabs: '1' })).toBe('/desktop/chat?tab=internal&segment=customers&embed=1&khu=1');
    expect(legacyCustomersTarget({ desktop: '1', conversation: UUID })).toBe(`/desktop/chat?tab=internal&segment=customers&conversation=${UUID}&embed=1&khu=1`);
  });

  it('liên kết #chat/khach và #khach-crm: dựng và đọc đúng, sai dạng thì bỏ', () => {
    expect(customerChatHash()).toBe('#chat/khach');
    expect(customerChatHash(UUID)).toBe(`#chat/khach/${UUID}`);
    expect(crmBoardHash(UUID)).toBe(`#khach-crm/${UUID}`);
    expect(crmBoardHash('x')).toBeNull();
    expect(parseCrmBoardHash(`#khach-crm/${UUID}/${ORDER}`)).toEqual({ customerId: UUID, orderId: ORDER });
    expect(parseCrmBoardHash(`#khach-crm/${UUID}`)).toEqual({ customerId: UUID, orderId: null });
    expect(parseCrmBoardHash('#khach-crm/x')).toBeNull();
  });

  it('tin cần cuộn tới chỉ lấy được một lần, đúng hội thoại', () => {
    requestCustomerFocus('K1', 'm9');
    expect(takeCustomerFocus('k2')).toBeNull();
    expect(takeCustomerFocus('k1')).toBe('m9');
    expect(takeCustomerFocus('k1')).toBeNull();
  });
});

describe('Bộ lọc tab Khách hàng: Của tôi | Chờ nhận | Tất cả | Đã xong', () => {
  it('Chờ nhận và Tất cả chỉ cho người xem được hộp thư khách; truy vấn API đúng tab', () => {
    expect(visibleCustomerFilters(caps({ canView: false })).map((f) => f.label)).toEqual(['Của tôi', 'Đã xong']);
    expect(visibleCustomerFilters(caps()).map((f) => f.label)).toEqual(['Của tôi', 'Chờ nhận', 'Tất cả', 'Đã xong']);
    expect(inboxQuery('all')).toEqual({});
    expect(inboxQuery('waiting')).toEqual({ tab: 'waiting' });
  });

  it('thanh lọc: mặc định Của tôi, số khách chờ nhận trên chip; bấm chip đổi bộ lọc', async () => {
    render(<ConnectCustomerFilterBar />);
    const bar = await screen.findByRole('tablist', { name: 'Lọc khách' });
    await waitFor(() => expect(within(bar).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Của tôi', 'Chờ nhận3', 'Tất cả', 'Đã xong']));
    expect(within(bar).getByRole('tab', { name: 'Của tôi' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(within(bar).getByRole('tab', { name: /Chờ nhận/ }));
    expect(getCustomerFilter()).toBe('waiting');
    expect(within(bar).getByRole('tab', { name: /Chờ nhận/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('không có quyền xem hộp thư: không có Chờ nhận / Tất cả; đang ở bộ lọc không còn thấy thì về Của tôi', async () => {
    staffApi.capabilities.mockResolvedValue(caps({ canView: false }));
    setCustomerFilter('all');
    render(<ConnectCustomerFilterBar />);
    const bar = await screen.findByRole('tablist', { name: 'Lọc khách' });
    expect(within(bar).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Của tôi', 'Đã xong']);
    await waitFor(() => expect(getCustomerFilter()).toBe('mine'));
    expect(staffApi.counts).not.toHaveBeenCalled();
  });

  it('Loader: Của tôi chỉ tải danh sách chat của mình (onView null); bộ lọc khác tải hộp thư theo tab và báo qua onView, chấm đỏ vẫn chỉ tính khách của mình', async () => {
    staffApi.chatList.mockResolvedValue({ items: [conv({ unreadCount: 2 })], unreadTotal: 2 });
    staffApi.inbox.mockResolvedValue({ items: [conv({ id: 'k9', title: 'Anh Nam', assignedUserId: null, assignedName: null, unreadCount: 5 })], unreadTotal: 0 });
    const onItems = jest.fn();
    const onView = jest.fn();
    render(<ConnectChatListLoader onItems={onItems} onView={onView} version={0} meId={ME} />);
    await waitFor(() => expect(onView).toHaveBeenLastCalledWith(null));
    expect(staffApi.inbox).not.toHaveBeenCalled();
    act(() => setCustomerFilter('waiting'));
    await waitFor(() => expect(staffApi.inbox).toHaveBeenCalledWith({ tab: 'waiting' }));
    await waitFor(() => expect(onView).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'k9', title: 'Anh Nam', unreadCount: 5 })]));
    expect(onItems).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'k1', unreadCount: 2 })]);
    act(() => setCustomerFilter('all'));
    await waitFor(() => expect(staffApi.inbox).toHaveBeenLastCalledWith({}));
    act(() => setCustomerFilter('mine'));
    await waitFor(() => expect(onView).toHaveBeenLastCalledWith(null));
  });
});

describe('Khung hội thoại khách: Nhận / Xong / Mở lại như trang cũ', () => {
  it('khách chờ nhận + người giữ hộp thư chung: nút Nhận giao cho mình', async () => {
    staffApi.capabilities.mockResolvedValue(caps({ canManageSharedInbox: true }));
    staffApi.conversation.mockResolvedValue(conv({ assignedUserId: null, assignedName: null }));
    staffApi.assign.mockResolvedValue(conv());
    const onChanged = jest.fn();
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nhận' }));
    await waitFor(() => expect(staffApi.assign).toHaveBeenCalledWith('k1', ME));
    expect(onChanged).toHaveBeenCalled();
  });

  it('người phụ trách: "Xong" đánh dấu xong; đã xong thì "Mở lại"; người không phụ trách không có nút', async () => {
    staffApi.conversation.mockResolvedValueOnce(conv()).mockResolvedValue(conv({ status: 'resolved' }));
    staffApi.setStatus.mockResolvedValue(conv({ status: 'resolved' }));
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Xong/ }));
    await waitFor(() => expect(staffApi.setStatus).toHaveBeenCalledWith('k1', 'resolved'));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở lại' }));
    await waitFor(() => expect(staffApi.setStatus).toHaveBeenLastCalledWith('k1', 'open'));
  });

  it('không phụ trách, không quản lý: không có Nhận / Xong', async () => {
    staffApi.conversation.mockResolvedValue(conv({ assignedUserId: 'u-khac', assignedName: 'Khác' }));
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    await screen.findByText('Chị Mai');
    expect(screen.queryByRole('button', { name: 'Nhận' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Xong/ })).toBeNull();
  });

  it('mở từ "Tin nhắn đã lưu": khung cuộn tới đúng tin đã yêu cầu', async () => {
    staffApi.conversation.mockResolvedValue(conv());
    requestCustomerFocus('k1', 'msg-7');
    render(<ConnectChatListThread id="k1" meId={ME} onBack={jest.fn()} onChanged={jest.fn()} />);
    expect((await screen.findByTestId('thread')).getAttribute('data-focus')).toBe('msg-7');
  });
});

describe('Nút "⋯" của tab Khách hàng: chức năng của trang cũ', () => {
  it('mục theo quyền: Tạo nhóm khách, Tin nhắn đã lưu, Mẫu trả lời nhanh, Liên kết từ chat, Cài đặt, Thông báo khuyến mãi, Nhập link mời (vào doanh nghiệp khác bằng tài khoản ERP), Gộp tài khoản khách', async () => {
    staffApi.capabilities.mockResolvedValue(caps({ canManageGroups: true, canConfigure: true }));
    render(<ConnectCustomerMoreButton meId={ME} onOpen={jest.fn()} onChanged={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm chức năng khách hàng' }));
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Tạo nhóm khách', 'Tin nhắn đã lưu', 'Mẫu trả lời nhanh', 'Liên kết từ chat', 'Cài đặt Khách hàng', 'Thông báo khuyến mãi', 'Nhập link mời', 'Gộp tài khoản khách']));
  });

  it('chỉ có quyền chat: Tin nhắn đã lưu, Mẫu trả lời nhanh, Liên kết từ chat, Nhập link mời, Gộp tài khoản khách (không Cài đặt, không Tạo nhóm)', async () => {
    const { staffCrmApi } = require('./crm-api') as { staffCrmApi: Record<string, jest.Mock> };
    staffCrmApi.capabilities.mockResolvedValueOnce({ crmAvailable: false, canLink: false, canSendPromotions: false, canConfigure: false });
    render(<ConnectCustomerMoreButton meId={ME} onOpen={jest.fn()} onChanged={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm chức năng khách hàng' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Tin nhắn đã lưu', 'Mẫu trả lời nhanh', 'Liên kết từ chat', 'Nhập link mời', 'Gộp tài khoản khách']);
  });
});
