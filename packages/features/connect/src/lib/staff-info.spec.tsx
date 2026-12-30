/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { customerLinkActions, REENTRY_HINT, SHARE_CHAT_HINT, StaffInfo } from './staff-info';

jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('@enterprise-platform/shared-ui', () => ({ SearchableSelect: () => null, toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('./group-panel', () => ({ GroupPanel: () => null }));
jest.mock('./shared-sections', () => ({ SharedSections: () => null }));
jest.mock('./w3-api', () => {
  const actual = jest.requireActual('./w3-api');
  return { ...actual, staffW3Api: { ...actual.staffW3Api, inviteTrace: jest.fn(() => Promise.resolve({ invitedBy: null, via: null, invitedAt: null, invited: [], pendingRequests: [] })), decideColleague: jest.fn() } };
});
const { staffW3Api } = require('./w3-api') as { staffW3Api: Record<string, jest.Mock> };
jest.mock('./connect-api', () => ({
  staffApi: {
    access: jest.fn(), notes: jest.fn(), people: jest.fn(), inviteColleagues: jest.fn(), assign: jest.fn(), createGroup: jest.fn(), customers: jest.fn(), resendLink: jest.fn(), reentryLink: jest.fn(),
    updateConversation: jest.fn(), clearHistory: jest.fn(), leave: jest.fn(), dissolve: jest.fn(), invitations: jest.fn(), createInvitation: jest.fn(), revokeInvitation: jest.fn(),
    setCustomerStatus: jest.fn(), accessLog: jest.fn(), moderationLog: jest.fn(), updateGroupMembers: jest.fn(),
  },
  createGroupApi: () => ({ avatarUrl: jest.fn(() => Promise.resolve({ url: 'https://files.test/nhom.png', version: 3 })) }),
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
  const onLeft = jest.fn();
  const onCleared = jest.fn();
  render(<StaffInfo conversation={conv(over.conversation) as never} caps={caps(over.caps) as never} meId={ME} labels={[]} backend={{ kind: 'staff' } as never} onChanged={onChanged} onOpen={onOpen} onLeft={onLeft} onCleared={onCleared} />);
  return { onChanged, onOpen, onLeft, onCleared, actions: () => screen.getByRole('group', { name: 'Thao tác với khách' }) };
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

  it('người phụ trách: hàng nút tròn có Giao trao đổi, Chuyển phụ trách, Cấp lại link; Tạo nhóm chỉ khi có quyền quản lý nhóm', async () => {
    show();
    await waitFor(() => expect(staffApi.access).toHaveBeenCalledWith('cus-1'));
    const names = () => within(screen.getByRole('group', { name: 'Thao tác với khách' })).getAllByRole('button').map((b) => b.textContent);
    expect(names()).toEqual(['Giao trao đổi', 'Chuyển phụ trách', 'Cấp lại link']);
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

describe('Cột thông tin khách: ngang bằng chat nội bộ và chữ mới', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    staffApi.access.mockResolvedValue(access());
    staffApi.notes.mockResolvedValue([]);
    staffApi.invitations.mockResolvedValue([]);
  });

  it('chữ gợi ý (rê chuột) ngắn gọn: Giao trao đổi, Cấp lại link (cả khi quên mật khẩu)', async () => {
    const { actions } = show();
    await waitFor(() => expect(staffApi.access).toHaveBeenCalled());
    expect(within(actions()).getByRole('button', { name: 'Giao trao đổi' }).getAttribute('title')).toBe(SHARE_CHAT_HINT);
    expect(within(actions()).getByRole('button', { name: 'Cấp lại link' }).getAttribute('title')).toBe(REENTRY_HINT);
    expect(REENTRY_HINT).toMatch(/quên mật khẩu/);
    expect(SHARE_CHAT_HINT.length).toBeLessThan(48);
    expect(REENTRY_HINT.length).toBeLessThan(48);
  });

  it('không còn mô tả thừa: không icon (?), không câu "chỉ nhân viên thấy"; ghi chú nội bộ chỉ có ô nhập với chữ gợi ý ngắn', async () => {
    staffApi.access.mockResolvedValue(access({ colleagues: [{ userId: 'u-an', name: 'Nguyễn An' }] }));
    show({ caps: { canManage: true } });
    await screen.findByText('Nguyễn An');
    expect(document.querySelectorAll('[role="img"]')).toHaveLength(0);
    expect(screen.queryByText(/khách không bao giờ thấy/)).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Ghi chú nội bộ' }) as HTMLTextAreaElement).placeholder).toBe('Ghi chú nội bộ, khách không thấy');
  });

  it('"Người mời" là một dòng trong mục Thông tin khách (cùng lề với các dòng khác); "Lịch sử gọi" là mục thu gọn riêng', async () => {
    staffW3Api.inviteTrace.mockResolvedValueOnce({ invitedBy: { kind: 'staff', id: ME, name: 'Hồ Thọ' }, via: 'link', invitedAt: '2026-12-24T03:00:00.000Z', invited: [], pendingRequests: [] });
    show();
    const value = await screen.findByText('Hồ Thọ · Qua link · 24/12');
    const fields = value.closest('dl') as HTMLElement;
    expect(within(fields).getByText('Người mời')).toBeTruthy();
    expect(within(fields).getByText('Điện thoại')).toBeTruthy();
    const calls = screen.getByRole('button', { name: 'Lịch sử gọi' });
    expect(calls.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/Lịch sử gọi [▸▾]/)).toBeNull();
  });

  it('dòng "Đăng nhập": hiện khi máy chủ báo khách đã/chưa có tài khoản đăng nhập; không báo thì ẩn', async () => {
    const view = render(<StaffInfo conversation={conv({ customer: customer({ hasPassword: true }) }) as never} caps={caps() as never} meId={ME} labels={[]} backend={{ kind: 'staff' } as never} onChanged={jest.fn()} onOpen={jest.fn()} />);
    expect(await screen.findByText('Có tài khoản')).toBeTruthy();
    view.unmount();
    const again = render(<StaffInfo conversation={conv({ customer: customer({ hasPassword: false }) }) as never} caps={caps() as never} meId={ME} labels={[]} backend={{ kind: 'staff' } as never} onChanged={jest.fn()} onOpen={jest.fn()} />);
    expect(await screen.findByText('Chưa có tài khoản')).toBeTruthy();
    again.unmount();
    show();
    await waitFor(() => expect(staffApi.access).toHaveBeenCalled());
    expect(screen.queryByText(/^(Có|Chưa có) tài khoản$/)).toBeNull();
  });

  it('tên gợi nhớ: tiêu đề là tên gợi nhớ, dòng phụ có tên thật; "Đổi tên gợi nhớ" lưu qua API rồi tải lại', async () => {
    staffApi.updateConversation.mockResolvedValue({});
    const { onChanged } = show({ conversation: { alias: 'Mai kế toán' } });
    expect(screen.getByText('Mai kế toán')).toBeTruthy();
    expect(screen.getByText(/^Chị Mai · Khách hàng/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đổi tên gợi nhớ' }));
    const input = (await screen.findByLabelText('Tên gợi nhớ')) as HTMLInputElement;
    expect(input.value).toBe('Mai kế toán');
    fireEvent.change(input, { target: { value: 'Mai bên Solar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(staffApi.updateConversation).toHaveBeenCalledWith('k1', { alias: 'Mai bên Solar' }));
    expect(onChanged).toHaveBeenCalled();
  });

  it('Xoá lịch sử trò chuyện: hỏi xác nhận rồi gọi API, khung chat tải lại', async () => {
    staffApi.clearHistory.mockResolvedValue(undefined);
    const { onCleared, onChanged } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử trò chuyện' }));
    const dialog = await screen.findByRole('dialog');
    expect(staffApi.clearHistory).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá lịch sử' }));
    await waitFor(() => expect(staffApi.clearHistory).toHaveBeenCalledWith('k1'));
    expect(onCleared).toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it('nhóm: thành viên có Rời nhóm (xong thì đóng hội thoại), trưởng nhóm có thêm Giải tán nhóm và mục Link tham gia nhóm', async () => {
    staffApi.leave.mockResolvedValue(undefined);
    staffApi.dissolve.mockResolvedValue(undefined);
    const groupConv = { kind: 'group', title: 'Nhóm Solar', customer: null, myRole: 'owner', memberCount: 3 };
    const { onLeft, onChanged } = show({ conversation: groupConv });
    expect(screen.getByRole('complementary', { name: 'Thông tin nhóm' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Tạo link tham gia/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Giải tán nhóm' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Giải tán nhóm' }));
    await waitFor(() => expect(staffApi.dissolve).toHaveBeenCalledWith('k1'));
    expect(onChanged).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Rời nhóm' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/nhường quyền trưởng nhóm/i)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rời nhóm' }));
    await waitFor(() => expect(staffApi.leave).toHaveBeenCalledWith('k1'));
    expect(onLeft).toHaveBeenCalled();
  });

  it('nhóm đã giải tán: không Rời/Giải tán, không link tham gia; thành viên thường không có Giải tán', async () => {
    show({ conversation: { kind: 'group', title: 'Nhóm cũ', customer: null, myRole: 'owner', dissolvedAt: '2026-12-22T00:00:00Z' } });
    expect(screen.getByText('Nhóm khách · Đã giải tán')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rời nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Giải tán nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Tạo link tham gia/ })).toBeNull();
  });
});

describe('Cột thông tin khách: kiểm duyệt (khoá / mở khoá có lý do, nhật ký)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    staffApi.access.mockResolvedValue(access());
    staffApi.notes.mockResolvedValue([]);
    staffApi.invitations.mockResolvedValue([]);
    staffApi.setCustomerStatus.mockResolvedValue(undefined);
  });

  it('không có quyền kiểm duyệt: không nút khoá, không dòng Nhật ký; nút "Chặn khách" cũ không còn', async () => {
    show({ caps: { canManage: true } });
    await waitFor(() => expect(staffApi.access).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Khoá tài khoản' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Chặn khách/ })).toBeNull();
    expect(screen.queryByText('Nhật ký')).toBeNull();
  });

  it('khoá: bắt nhập lý do (≥3 ký tự) rồi gửi kèm lý do; đang khoá thì hiện "Đã khoá" và nút Mở khoá', async () => {
    const { onChanged } = show({ caps: { canModerate: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Khoá tài khoản' }));
    const dialog = await screen.findByRole('dialog', { name: 'Khoá tài khoản' });
    const submit = within(dialog).getByRole('button', { name: 'Khoá' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Lý do' }), { target: { value: 'ab' } });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Lý do' }), { target: { value: '  Lừa đảo  ' } });
    fireEvent.click(submit);
    await waitFor(() => expect(staffApi.setCustomerStatus).toHaveBeenCalledWith('cus-1', 'blocked', 'Lừa đảo'));
    expect(onChanged).toHaveBeenCalled();
    cleanupAll();
    show({ caps: { canModerate: true }, conversation: { customer: customer({ status: 'blocked' }) } });
    expect(screen.getByText('Đã khoá')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mở khoá' }));
    const unlock = await screen.findByRole('dialog', { name: 'Mở khoá' });
    fireEvent.change(within(unlock).getByRole('textbox', { name: 'Lý do' }), { target: { value: 'Đã xác minh' } });
    fireEvent.click(within(unlock).getByRole('button', { name: 'Mở khoá' }));
    await waitFor(() => expect(staffApi.setCustomerStatus).toHaveBeenCalledWith('cus-1', 'active', 'Đã xác minh'));
  });
});

function cleanupAll(): void {
  // Gỡ lần dựng trước (testing-library tự dọn sau mỗi test; trong cùng một test thì dọn tay).
  require('@testing-library/react').cleanup();
}


describe('Cột thông tin khách: ngang bằng chat nội bộ (hàng nút nhanh, tin đã ghim, nhóm chung, ẩn trò chuyện, ảnh nhóm)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    staffApi.access.mockResolvedValue(access());
    staffApi.notes.mockResolvedValue([]);
    staffApi.updateConversation.mockResolvedValue({});
  });

  const pin = (id: string, body: string, senderId = 'cus-1') => ({ message: { id, conversationId: 'k1', senderId, kind: 'text', body, mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: '', updatedAt: '' }, pinnedBy: ME, pinnedAt: '' });

  it('hàng nút nhanh: tắt thông báo có hạn (chọn thời hạn), ghim hội thoại, tìm tin nhắn', async () => {
    const onSearch = jest.fn();
    const onChanged = jest.fn();
    render(<StaffInfo conversation={conv() as never} caps={caps() as never} meId={ME} labels={[]} backend={{ kind: 'staff' } as never} onChanged={onChanged} onOpen={jest.fn()} onSearch={onSearch} />);
    const row = screen.getByRole('group', { name: 'Thao tác nhanh' });
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Tắt thông báo', 'Ghim hội thoại', 'Tìm tin nhắn']);
    fireEvent.click(within(row).getByRole('button', { name: 'Tắt thông báo' }));
    const menu = await screen.findByRole('menu', { name: 'Tắt thông báo' });
    fireEvent.click(within(menu).getAllByRole('menuitem')[0]);
    await waitFor(() => expect(staffApi.updateConversation).toHaveBeenCalledWith('k1', expect.objectContaining({ muted: true, mutedUntil: expect.any(String) })));
    fireEvent.click(within(row).getByRole('button', { name: 'Ghim hội thoại' }));
    await waitFor(() => expect(staffApi.updateConversation).toHaveBeenCalledWith('k1', { pinned: true }));
    fireEvent.click(within(row).getByRole('button', { name: 'Tìm tin nhắn' }));
    expect(onSearch).toHaveBeenCalled();
  });

  it('nhóm có quyền quản lý nhóm: "Thêm thành viên" mở menu Thêm khách / Thêm đồng nghiệp', async () => {
    render(<StaffInfo conversation={conv({ kind: 'group', customer: null, title: 'Nhóm Solar', myRole: 'owner', memberCount: 3 }) as never} caps={caps({ canManageGroups: true }) as never} meId={ME} labels={[]} backend={{ kind: 'staff' } as never} onChanged={jest.fn()} onOpen={jest.fn()} />);
    fireEvent.click(within(screen.getByRole('group', { name: 'Thao tác nhanh' })).getByRole('button', { name: 'Thêm thành viên' }));
    const menu = await screen.findByRole('menu', { name: 'Thêm thành viên' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Thêm khách', 'Thêm đồng nghiệp']);
  });

  it('tin đã ghim: bấm để tới tin, nút bỏ ghim; nhóm chung mở được nhóm; ẩn trò chuyện gọi API rồi đóng khung', async () => {
    const onJump = jest.fn();
    const onUnpin = jest.fn();
    const onOpen = jest.fn();
    const onHidden = jest.fn();
    render(
      <StaffInfo
        conversation={conv({ people: [{ id: 'cus-1', type: 'customer', displayName: 'Chị Mai' }] }) as never}
        caps={caps() as never}
        meId={ME}
        labels={[]}
        backend={{ kind: 'staff' } as never}
        onChanged={jest.fn()}
        onOpen={onOpen}
        pins={[pin('m1', 'Giá chốt 12 triệu')] as never}
        onJumpToMessage={onJump}
        onUnpin={onUnpin}
        onHidden={onHidden}
        commonGroups={[{ id: 'g1', title: 'Nhóm Solar', memberCount: 4 }]}
      />,
    );
    expect(screen.getByText('Tin đã ghim (1)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Giá chốt 12 triệu' }));
    expect(onJump).toHaveBeenCalledWith('m1');
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ ghim' }));
    expect(onUnpin).toHaveBeenCalledWith('m1');
    expect(screen.getByText('Nhóm chung (1)')).toBeTruthy();
    fireEvent.click(screen.getByText('Nhóm Solar'));
    expect(onOpen).toHaveBeenCalledWith('g1');
    fireEvent.click(screen.getByText('Ẩn trò chuyện'));
    await waitFor(() => expect(staffApi.updateConversation).toHaveBeenCalledWith('k1', { hidden: true }));
    await waitFor(() => expect(onHidden).toHaveBeenCalled());
  });

  it('nhóm có ảnh: phần đầu cột hiện ảnh nhóm thật', async () => {
    const view = render(<StaffInfo conversation={conv({ kind: 'group', customer: null, title: 'Nhóm Solar', myRole: 'member', avatarVersion: 3 }) as never} caps={caps() as never} meId={ME} labels={[]} backend={{ kind: 'staff' } as never} onChanged={jest.fn()} onOpen={jest.fn()} />);
    await waitFor(() => expect(view.container.querySelector('img[src="https://files.test/nhom.png"]')).not.toBeNull());
  });
});
