/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { customerLinkActions, StaffInfo } from './staff-info';

jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('@enterprise-platform/shared-ui', () => ({ SearchableSelect: () => null, toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('./group-panel', () => ({ GroupPanel: () => null }));
jest.mock('./shared-sections', () => ({ SharedSections: () => null }));
jest.mock('./connect-api', () => ({
  staffApi: {
    access: jest.fn(), notes: jest.fn(), people: jest.fn(), inviteColleagues: jest.fn(), assign: jest.fn(), createGroup: jest.fn(), customers: jest.fn(), resendLink: jest.fn(), reentryLink: jest.fn(),
  },
}));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const ME = 'staff-me';
const caps = (over: Record<string, unknown> = {}) => ({
  enabled: true, canChat: true, canView: true, canManage: false, canInvite: true, canManageGroups: false, canViewAll: false, canMessageAnyCustomer: false, canManageSharedInbox: false, canConfigure: false,
  canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA', ...over,
});
const customer = (over: Record<string, unknown> = {}) => ({
  id: 'cus-1', displayName: 'Chị Mai', phone: '+84903123218', status: 'active', phoneVerified: false, verification: 'guest', pending: false, reach: { app: true, browser: false, zalo: false, joined: true, lastSeenAt: null },
  shareLevel: 'private', ownerUserId: ME, ownerName: 'Tôi', canShare: true, link: { state: 'used', device: null }, createdAt: '', lastSeenAt: null, ...over,
});
const conv = (over: Record<string, unknown> = {}) => ({
  id: 'k1', kind: 'direct', title: 'Chị Mai', status: 'open', assignedUserId: ME, assignedName: 'Tôi', labels: [], people: [], memberIds: [], memberCount: 1, unreadCount: 0, unreadMentionCount: 0,
  lastMessage: null, lastMessageAt: null, createdAt: '', muted: false, pinnedAt: null, avatarVersion: null, peerUserId: 'cus-1', myRole: null, customer: customer(), ...over,
});
const access = (over: Record<string, unknown> = {}) => ({ shareLevel: 'private', ownerUserId: ME, ownerName: 'Tôi', canShare: true, colleagues: [], shares: [], activity: [], ...over });
const PEOPLE = [{ id: 'u-an', fullName: 'Nguyễn An', email: 'an@x.vn' }, { id: 'u-binh', fullName: 'Trần Bình', email: 'binh@x.vn' }, { id: ME, fullName: 'Tôi', email: 'me@x.vn' }];

function show(over: { conversation?: Record<string, unknown>; caps?: Record<string, unknown> } = {}) {
  const onChanged = jest.fn();
  const onOpen = jest.fn();
  render(<StaffInfo conversation={conv(over.conversation) as never} caps={caps(over.caps) as never} meId={ME} labels={[]} backend={{ kind: 'staff' } as never} onChanged={onChanged} onOpen={onOpen} />);
  return { onChanged, onOpen, actions: () => screen.getByRole('group', { name: 'Thao tác với khách' }) };
}

describe('Cột thông tin khách: nút nhanh Giao trao đổi / Chuyển phụ trách / Tạo nhóm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    staffApi.access.mockResolvedValue(access());
    staffApi.notes.mockResolvedValue([]);
    staffApi.people.mockResolvedValue({ people: PEOPLE });
    staffApi.customers.mockResolvedValue([]);
  });

  it('luật nút link dùng chung: Gửi lại link chỉ cho khách chưa mở link; Cấp lại link vào cho khách đã vào; khách bị chặn hay nhóm thì không có', () => {
    expect(customerLinkActions(conv({ customer: customer({ pending: true }) }) as never, { canInvite: true }, true)).toEqual({ resend: true, reentry: false });
    expect(customerLinkActions(conv({ customer: customer({ pending: true }) }) as never, { canInvite: true }, false)).toEqual({ resend: false, reentry: false });
    expect(customerLinkActions(conv() as never, { canInvite: true }, true)).toEqual({ resend: false, reentry: true });
    expect(customerLinkActions(conv({ customer: customer({ status: 'blocked' }) }) as never, { canInvite: true }, true)).toEqual({ resend: false, reentry: false });
    expect(customerLinkActions(conv({ kind: 'group', customer: null }) as never, { canInvite: true }, true)).toEqual({ resend: false, reentry: false });
  });

  it('người phụ trách: hàng nút tròn có Giao trao đổi, Chuyển phụ trách, Cấp lại link vào; Tạo nhóm chỉ khi có quyền quản lý nhóm', async () => {
    show();
    await waitFor(() => expect(staffApi.access).toHaveBeenCalledWith('cus-1'));
    const names = () => within(screen.getByRole('group', { name: 'Thao tác với khách' })).getAllByRole('button').map((b) => b.textContent);
    expect(names()).toEqual(['Giao trao đổi', 'Chuyển phụ trách', 'Cấp lại link vào']);
  });

  it('có quyền quản lý nhóm: thêm nút Tạo nhóm (khác biểu tượng Mời khách)', async () => {
    show({ caps: { canManageGroups: true } });
    expect(await within(screen.getByRole('group', { name: 'Thao tác với khách' })).findByRole('button', { name: 'Tạo nhóm' })).toBeTruthy();
  });

  it('thành viên được mời (không phụ trách): chỉ Giao trao đổi; người không liên quan: không có nút giao/chuyển', async () => {
    staffApi.access.mockResolvedValue(access({ canShare: false, ownerUserId: 'u-boss', colleagues: [{ userId: ME, name: 'Tôi' }] }));
    show({ conversation: { assignedUserId: 'u-boss', assignedName: 'Sếp', customer: customer({ canShare: false }) } });
    const row = await screen.findByRole('group', { name: 'Thao tác với khách' });
    await waitFor(() => expect(within(row).queryByRole('button', { name: 'Giao trao đổi' })).toBeTruthy());
    expect(within(row).queryByRole('button', { name: 'Chuyển phụ trách' })).toBeNull();
  });

  it('khách chưa ai nhận: người giữ Hộp thư chung thấy "Giao phụ trách"', async () => {
    staffApi.access.mockResolvedValue(access({ canShare: false, ownerUserId: null }));
    show({ conversation: { assignedUserId: null, assignedName: null, customer: customer({ canShare: false }) }, caps: { canManageSharedInbox: true } });
    expect(await within(await screen.findByRole('group', { name: 'Thao tác với khách' })).findByRole('button', { name: 'Giao phụ trách' })).toBeTruthy();
  });

  it('Giao trao đổi: chọn nhiều đồng nghiệp + lời nhắn → API mời đồng nghiệp, tải lại cột và danh sách', async () => {
    staffApi.inviteColleagues.mockResolvedValue(conv());
    const { onChanged, actions } = show();
    await waitFor(() => expect(staffApi.access).toHaveBeenCalledTimes(1));
    fireEvent.click(within(actions()).getByRole('button', { name: 'Giao trao đổi' }));
    const dialog = await screen.findByRole('dialog', { name: 'Giao trao đổi' });
    // Không tự giao cho mình, không hiện người phụ trách hiện tại.
    await within(dialog).findByText('Nguyễn An');
    expect(within(dialog).queryByText('Tôi')).toBeNull();
    fireEvent.click(within(dialog).getByText('Nguyễn An'));
    fireEvent.click(within(dialog).getByText('Trần Bình'));
    fireEvent.change(within(dialog).getByLabelText('Lời nhắn cho đồng nghiệp'), { target: { value: 'Em hỗ trợ báo giá giúp anh' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Giao (2)' }));
    await waitFor(() => expect(staffApi.inviteColleagues).toHaveBeenCalledWith('k1', ['u-an', 'u-binh'], 'Em hỗ trợ báo giá giúp anh'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
    expect(staffApi.access).toHaveBeenCalledTimes(2);
  });

  it('Chuyển phụ trách: bấm một người là chuyển; lỗi API hiện tiếng Việt trong hộp và không đóng', async () => {
    staffApi.assign.mockRejectedValueOnce(new Error('Nhân viên được phân công không tồn tại hoặc đã ngừng hoạt động.')).mockResolvedValueOnce(conv({ assignedUserId: 'u-an' }));
    const { onChanged, actions } = show();
    await waitFor(() => expect(staffApi.access).toHaveBeenCalled());
    fireEvent.click(within(actions()).getByRole('button', { name: 'Chuyển phụ trách' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chuyển phụ trách' });
    fireEvent.click(await within(dialog).findByText('Trần Bình'));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/ngừng hoạt động/);
    expect(onChanged).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByText('Nguyễn An'));
    await waitFor(() => expect(staffApi.assign).toHaveBeenLastCalledWith('k1', 'u-an'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
  });

  it('Tạo nhóm: khách này chọn sẵn, tên gợi ý; thêm nhân viên rồi tạo → API tạo nhóm đúng thành viên, mở nhóm mới', async () => {
    staffApi.createGroup.mockResolvedValue({ id: 'g1' });
    const { onChanged, onOpen, actions } = show({ caps: { canManageGroups: true } });
    fireEvent.click(await within(actions()).findByRole('button', { name: 'Tạo nhóm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tạo nhóm khách' });
    expect((within(dialog).getByPlaceholderText('Nhóm Phúc Thịnh Solar') as HTMLInputElement).value).toBe('Nhóm Chị Mai');
    expect(within(within(dialog).getByLabelText('Khách đã chọn')).getByText('Chị Mai')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Nhân viên/ }));
    const staff = await screen.findByRole('dialog', { name: 'Thêm nhân viên' });
    fireEvent.click(await within(staff).findByText('Nguyễn An'));
    fireEvent.click(within(staff).getByRole('button', { name: 'Thêm (1)' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm nhân viên' })).toBeNull());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo nhóm' }));
    await waitFor(() => expect(staffApi.createGroup).toHaveBeenCalledWith({ title: 'Nhóm Chị Mai', customerIds: ['cus-1'], staffUserIds: ['u-an'] }));
    expect(onOpen).toHaveBeenCalledWith('g1');
    expect(onChanged).toHaveBeenCalled();
  });

  it('Esc trong hộp chọn nhân viên chỉ đóng hộp đó, không đóng luôn hộp Tạo nhóm', async () => {
    const { actions } = show({ caps: { canManageGroups: true } });
    fireEvent.click(await within(actions()).findByRole('button', { name: 'Tạo nhóm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tạo nhóm khách' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Nhân viên/ }));
    await screen.findByRole('dialog', { name: 'Thêm nhân viên' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm nhân viên' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Tạo nhóm khách' })).toBeTruthy();
  });
});
