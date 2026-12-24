/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { registerConnectCallHandler } from './call-slot';
import { CustomerInbox } from './staff-inbox';

jest.mock('./connect-realtime', () => ({ useConnectRealtime: () => undefined }));
jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('@enterprise-platform/shared-ui', () => ({ SearchableSelect: () => null, toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('./group-panel', () => ({ GroupPanel: () => null }));
jest.mock('./shared-panel', () => ({ SharedPanel: () => null }));
jest.mock('./shared-sections', () => ({ SharedSections: () => null }));
// Khung chat thật đã có kiểm thử riêng; ở đây chỉ cần đầu khung (header) do màn Khách hàng dựng.
jest.mock('./staff-chat-thread', () => ({
  StaffChatThread: (props: { header?: ReactNode | ((tools: { searching: boolean; toggleSearch: () => void }) => ReactNode); conversationId: string }) => (
    <div data-testid="thread" data-id={props.conversationId}>{typeof props.header === 'function' ? props.header({ searching: false, toggleSearch: () => undefined }) : props.header}</div>
  ),
}));
jest.mock('./connect-api', () => ({
  createBackend: () => ({ kind: 'staff' }),
  staffApi: {
    capabilities: jest.fn(), labels: jest.fn(), inbox: jest.fn(), counts: jest.fn(), conversation: jest.fn(), assign: jest.fn(), setStatus: jest.fn(), notes: jest.fn(), access: jest.fn(),
    createCustomer: jest.fn(), quickInvite: jest.fn(), customers: jest.fn(), settings: jest.fn(), companyLink: jest.fn(),
  },
}));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const ME = 'staff-me';
const caps = (over: Record<string, unknown> = {}) => ({
  enabled: true, canChat: true, canView: true, canManage: false, canInvite: true, canManageGroups: false, canViewAll: false, canMessageAnyCustomer: false, canManageSharedInbox: true, canConfigure: false,
  canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA', ...over,
});
const conv = (id: string, over: Record<string, unknown> = {}) => ({
  id, kind: 'direct', title: `Khách ${id}`, status: 'open', assignedUserId: null, assignedName: null, labels: [], people: [], memberIds: [], memberCount: 2, unreadCount: 0, unreadMentionCount: 0,
  lastMessage: { id: 'm', senderId: 'cus', kind: 'text', excerpt: 'Báo giá giúp anh', attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: new Date().toISOString() },
  lastMessageAt: new Date().toISOString(), createdAt: new Date().toISOString(), muted: false, avatarVersion: null, peerUserId: null, myRole: null,
  customer: { id: `cus-${id}`, displayName: `Khách ${id}`, phone: '+84903123218', status: 'active', phoneVerified: false, verification: 'guest', pending: false, reach: { app: true, browser: false, zalo: false, joined: true, lastSeenAt: null }, shareLevel: 'private', ownerUserId: null, ownerName: null, canShare: false, link: { state: 'none', device: null }, createdAt: '', lastSeenAt: null },
  ...over,
});

describe('Màn Khách hàng của nhân viên (CustomerInbox)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    staffApi.labels.mockResolvedValue([]);
    staffApi.counts.mockResolvedValue({ mine: 1, waiting: 3 });
    staffApi.notes.mockResolvedValue([]);
    staffApi.access.mockResolvedValue({ shareLevel: 'private', ownerUserId: null, ownerName: null, canShare: false, colleagues: [], shares: [], activity: [] });
  });

  it('tab mặc định "Của tôi", "Chờ nhận" có số; đổi tab gọi đúng tab ở API', async () => {
    staffApi.capabilities.mockResolvedValue(caps());
    staffApi.inbox.mockResolvedValue({ items: [conv('a')], unreadTotal: 0 });
    render(<CustomerInbox meId={ME} />);
    await waitFor(() => expect(staffApi.inbox).toHaveBeenCalledWith({ tab: 'mine' }));
    const waitingTab = screen.getByRole('tab', { name: /Chờ nhận/ });
    await waitFor(() => expect(waitingTab.textContent).toContain('3'));
    fireEvent.click(waitingTab);
    await waitFor(() => expect(staffApi.inbox).toHaveBeenLastCalledWith({ tab: 'waiting' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Tất cả' }));
    await waitFor(() => expect(staffApi.inbox).toHaveBeenLastCalledWith({}));
  });

  it('khách chờ nhận: nút "Nhận" giao cho mình; khi đang xử lý thì "Xong"; SĐT che trong cột thông tin', async () => {
    staffApi.capabilities.mockResolvedValue(caps());
    const waiting = conv('a');
    const mine = conv('a', { assignedUserId: ME, assignedName: 'Tôi' });
    staffApi.inbox.mockResolvedValueOnce({ items: [waiting], unreadTotal: 0 }).mockResolvedValue({ items: [mine], unreadTotal: 0 });
    staffApi.assign.mockResolvedValue(mine);
    staffApi.conversation.mockResolvedValue(mine);
    staffApi.setStatus.mockResolvedValue({ ...mine, status: 'resolved' });
    render(<CustomerInbox meId={ME} />);
    fireEvent.click(await screen.findByRole('button', { name: /Khách a/ }));
    const thread = await screen.findByTestId('thread');
    expect(within(thread).getByText('Chờ nhận')).toBeTruthy();
    fireEvent.click(within(thread).getByRole('button', { name: 'Nhận' }));
    await waitFor(() => expect(staffApi.assign).toHaveBeenCalledWith('a', ME));
    const done = await within(await screen.findByTestId('thread')).findByRole('button', { name: /Xong/ });
    fireEvent.click(done);
    await waitFor(() => expect(staffApi.setStatus).toHaveBeenCalledWith('a', 'resolved'));
    expect(screen.getByText('0903 ••• 218')).toBeTruthy();
  });

  it('Mời khách (cùng hộp với khung chat): SĐT → QR, Sao chép link, Tải mã QR (48 giờ); SĐT sai thì khoá nút', async () => {
    staffApi.capabilities.mockResolvedValue(caps());
    staffApi.inbox.mockResolvedValue({ items: [], unreadTotal: 0 });
    staffApi.quickInvite.mockResolvedValue({ outcome: 'created', path: '/savina/moi/abc', conversationId: 'c9', conversation: conv('c9', { title: '0903 123 218' }), zalo: 'off' });
    render(<CustomerInbox meId={ME} meName="Hồ Thọ" />);
    fireEvent.click((await screen.findAllByRole('button', { name: /Mời khách/ }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Mời khách' });
    const create = within(dialog).getByRole('button', { name: 'Mời' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(within(dialog).getByPlaceholderText('0912 345 678'), { target: { value: '12' } });
    expect(create.disabled).toBe(true);
    expect(within(dialog).getByRole('alert').textContent).toBe('Số điện thoại chưa đúng.');
    fireEvent.change(within(dialog).getByPlaceholderText('0912 345 678'), { target: { value: '0903 123 218' } });
    fireEvent.click(create);
    await waitFor(() => expect(staffApi.quickInvite).toHaveBeenCalledWith({ phone: '0903 123 218' }));
    const result = await screen.findByRole('dialog', { name: 'Mời 0903 123 218' });
    expect(within(result).getByText('Hết hạn sau 48 giờ')).toBeTruthy();
    expect(within(result).getByRole('button', { name: /Tải mã QR/ })).toBeTruthy();
    expect(within(result).queryByRole('button', { name: /Zalo/ })).toBeNull();
    expect((within(result).getByLabelText('Link') as HTMLInputElement).value).toBe('connect.svndts.com/savina/moi/abc');
  });

  it('chỉ có quyền mời khách: chế độ thu gọn (không có tab Chờ nhận), vẫn mở được khách của mình', async () => {
    staffApi.capabilities.mockResolvedValue(caps({ canView: false, canManageSharedInbox: false }));
    staffApi.inbox.mockResolvedValue({ items: [conv('a', { assignedUserId: ME, assignedName: 'Tôi' })], unreadTotal: 0 });
    render(<CustomerInbox meId={ME} initialView="waiting" />);
    await waitFor(() => expect(staffApi.inbox).toHaveBeenLastCalledWith({ tab: 'mine' }));
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Của tôi', 'Tất cả', 'Đã xong']);
    fireEvent.click(await screen.findByRole('button', { name: /Khách a/ }));
    expect((await screen.findByTestId('thread')).getAttribute('data-id')).toBe('a');
  });

  it('chỗ cắm nút gọi: có hàm đăng ký thì hiện Gọi thoại / Gọi video và gọi đúng hội thoại', async () => {
    staffApi.capabilities.mockResolvedValue(caps());
    staffApi.inbox.mockResolvedValue({ items: [conv('a', { assignedUserId: ME, assignedName: 'Tôi' })], unreadTotal: 0 });
    const handler = jest.fn();
    const off = registerConnectCallHandler('staff', handler);
    render(<CustomerInbox meId={ME} />);
    fireEvent.click(await screen.findByRole('button', { name: /Khách a/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Gọi video' }));
    expect(handler).toHaveBeenCalledWith({ side: 'staff', conversationId: 'a', mode: 'video', peerName: 'Khách a' });
    act(() => off());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Gọi video' })).toBeNull());
  });
});
