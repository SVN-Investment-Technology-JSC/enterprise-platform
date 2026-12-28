/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { clampOffset, coverScale, avatarFileProblem } from './customer-avatar-crop';
import { readCustomerCallPrefs } from './customer-call-prefs';
import { CustomerSettings, displayPhone, isDeleteConfirmation, type CustomerSettingsProps } from './customer-settings';

// SearchableSelect (shared-ui) không có role combobox/option gốc; thay bằng <select> thật để test lọc theo lựa chọn.
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  SearchableSelect: ({ options, value, disabled, onChange }: { options: { value: string; label: string; disabled?: boolean }[]; value?: string; disabled?: boolean; onChange?: (v: string) => void }) => (
    <select value={value} disabled={disabled} onChange={(e) => onChange?.(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  ),
}));
jest.mock('./customer-notify', () => ({ NotifyPrefs: () => <p>Tuỳ chọn thông báo</p> }));
jest.mock('./connect-api', () => ({ customerApi: { sessions: jest.fn(() => Promise.resolve([{ id: 's1', platform: 'web', userAgent: 'Chrome', lastUsedAt: '2026-12-20T00:00:00Z', current: true }])), revokeSession: jest.fn() } }));
jest.mock('./account-settings-api', () => ({
  accountApi: {
    updateProfile: jest.fn(() => Promise.resolve({})), changePhone: jest.fn(() => Promise.resolve({})), uploadAvatar: jest.fn(), removeAvatar: jest.fn(),
    setPassword: jest.fn(() => Promise.resolve()), privacy: jest.fn(), updatePrivacy: jest.fn(), sessions: jest.fn(() => Promise.resolve([])), revokeSession: jest.fn(),
    terms: jest.fn(), acceptTerms: jest.fn(), loginMethods: jest.fn(), deleteAccount: jest.fn(() => Promise.resolve()),
  },
  companySettingsApi: { privacy: jest.fn(), updatePrivacy: jest.fn(), updateName: jest.fn(), clearAll: jest.fn(() => Promise.resolve({ count: 3 })), storage: jest.fn(), exportUrl: (id: string) => `/api/connect/v1/chat/conversations/${id}/export.pdf` },
}));
const { accountApi, companySettingsApi } = require('./account-settings-api') as Record<'accountApi' | 'companySettingsApi', Record<string, jest.Mock>>;

const DEFAULT_PRIVACY = { readReceipts: true, typingIndicator: true, historyRetention: 'forever', autoDelete: 'off', autoSaveMedia: false, discoverableByPhone: true, friendRequests: 'everyone', diaryDefaultVisibility: 'private', showOnlineStatus: true };
const account = {
  account: { id: 'acc-1', displayName: 'Nguyễn Hùng', avatarUrl: null, jobTitle: 'Giám đốc mua hàng', phone: '+84903123456', phoneVerified: false, language: 'vi', hasPassword: true, createdAt: '2026-12-01T00:00:00Z' },
  companies: [{ tenantCode: 'abc', tenantName: 'ABC Logistics', logoUrl: null, unread: 0, lastMessagePreview: null, lastMessageAt: null, status: 'active', portalPermissions: ['chat'], myCompanyName: 'Cty Minh Phát', inviteTrace: null }],
  privacy: DEFAULT_PRIVACY, terms: { version: '2', title: 'Thoả thuận', body: 'Điều 1', acceptedVersion: '1', acceptedAt: null }, canResetPasswordWithoutCurrent: false, personalEnabled: false,
};

function renderSettings(over: Partial<CustomerSettingsProps> = {}) {
  const props: CustomerSettingsProps = {
    tenantCode: 'abc', tenantName: 'ABC Logistics', me: { id: 'me', displayName: 'Nguyễn Hùng' }, account: account as never,
    conversations: [{ id: 'c1', kind: 'direct', isMainChannel: true, title: 'Chị Lan', unreadCount: 0, people: [] }] as never,
    lang: 'vi', onLang: jest.fn(), onAccountChanged: jest.fn(() => Promise.resolve()), onNameChanged: jest.fn(), onReadAll: jest.fn(() => Promise.resolve(0)), onCleared: jest.fn(), onLogout: jest.fn(() => Promise.resolve()), onDeleted: jest.fn(),
    ...over,
  };
  render(<CustomerSettings {...props} />);
  return props;
}

// SearchableSelect không mang nhãn gốc nữa; tìm ô chọn theo một lựa chọn có trong nó.
const comboWith = (optionText: string): HTMLSelectElement =>
  screen.getAllByRole('combobox').find((c) => within(c).queryByRole('option', { name: optionText })) as HTMLSelectElement;

describe('Cài đặt (mẫu màn 8)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    companySettingsApi.privacy.mockResolvedValue({ privacy: DEFAULT_PRIVACY, autoDeleteAllowed: true, exportAllowed: true, ready: true });
    accountApi.privacy.mockResolvedValue(DEFAULT_PRIVACY);
  });

  it('đầu trang: ảnh, tên, "Cty … · số", "Chỉnh sửa hồ sơ"; đúng các dòng của mẫu + sơ đồ; nút "Đăng xuất" đỏ', async () => {
    const props = renderSettings();
    expect(screen.getByText('Nguyễn Hùng')).toBeTruthy();
    expect(screen.getByText('Cty Minh Phát · 0903 123 456')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chỉnh sửa hồ sơ' })).toBeTruthy();
    const rows = screen.getAllByRole('button').map((b) => b.textContent?.replace('›', '').trim());
    for (const label of ['Hồ sơ cá nhân (ảnh, tên)', 'Bảo mật & mật khẩu', 'Tin nhắn & quyền riêng tư', 'Cuộc gọi & họp online', 'Thông báo', 'Dung lượng & lưu trữ', 'Ngôn ngữ: Tiếng Việt', 'Phương thức đăng nhập', 'Xoá tài khoản', 'Đăng xuất']) {
      expect(rows).toContain(label);
    }
    // Có phiên bản thoả thuận mới chưa đồng ý: dòng có dấu nhắc.
    expect(rows.some((r) => r?.startsWith('Thoả thuận'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    await waitFor(() => expect(props.onLogout).toHaveBeenCalled());
  });

  it('hồ sơ (màn 9): lưu tên + chức danh; đổi số đăng nhập phải nhập mật khẩu; ảnh sai loại / quá 5MB bị chặn trước khi cắt', async () => {
    const props = renderSettings();
    fireEvent.click(screen.getByRole('button', { name: /Hồ sơ cá nhân/ }));
    expect(screen.queryByText(/liên hệ admin/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'Nguyễn Văn Hùng' } });
    fireEvent.change(screen.getByLabelText('Chức danh'), { target: { value: 'Trưởng phòng' } });
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0912 000 111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(accountApi.changePhone).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Mật khẩu (để đổi số đăng nhập)'), { target: { value: 'Matkhau@1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(accountApi.changePhone).toHaveBeenCalledWith({ phone: '0912000111', password: 'Matkhau@1' }));
    expect(accountApi.updateProfile).toHaveBeenCalledWith({ displayName: 'Nguyễn Văn Hùng', jobTitle: 'Trưởng phòng' });
    await waitFor(() => expect(props.onAccountChanged).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /Đổi ảnh đại diện/ }));
    expect(screen.getByRole('button', { name: 'Chụp ảnh' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chọn từ thư viện' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Chọn từ thư viện'), { target: { files: [new File(['x'], 'a.gif', { type: 'image/gif' })] } });
    expect(screen.getByText('Chỉ nhận ảnh JPG hoặc PNG.')).toBeTruthy();
    const big = new File(['x'], 'a.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    fireEvent.change(screen.getByLabelText('Chọn từ thư viện'), { target: { files: [big] } });
    expect(screen.getByText('Ảnh tối đa 5MB.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Cắt ảnh đại diện' })).toBeNull();
  });

  it('hồ sơ của khách chưa có tài khoản: chỉ đổi tên trong doanh nghiệp; ảnh, chức danh, số bị khoá', async () => {
    companySettingsApi.updateName.mockResolvedValue({ displayName: 'Anh Nam' });
    const props = renderSettings({ account: null, me: { id: 'me', displayName: 'Nam' } });
    expect(screen.getByRole('button', { name: /Tạo tài khoản/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Hồ sơ cá nhân/ }));
    expect((screen.getByLabelText('Chức danh') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Đổi ảnh đại diện/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'Anh Nam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(props.onNameChanged).toHaveBeenCalledWith('Anh Nam'));
  });

  it('bảo mật (màn 10): thanh độ mạnh, nhập lại không khớp thì báo, đúng thì gửi mật khẩu cũ + mới; OTP khoá "Chưa hỗ trợ" (không nhắc Zalo); Face ID "trên ứng dụng"', async () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: /Bảo mật & mật khẩu/ }));
    expect(screen.getByText('Chưa hỗ trợ')).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Xác thực 2 lớp (OTP)' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('trên ứng dụng')).toBeTruthy();
    expect(screen.queryByText(/thiết bị khác sẽ bị đăng xuất/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'cu123456' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'Moi@2026x' } });
    expect(screen.getByText('Mạnh · ≥ 8 ký tự, gồm chữ hoa, số, ký tự đặc biệt')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'khac' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    expect(await screen.findByText('Hai mật khẩu mới chưa khớp.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'Moi@2026x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    await waitFor(() => expect(accountApi.setPassword).toHaveBeenCalledWith({ newPassword: 'Moi@2026x', currentPassword: 'cu123456' }));
    expect(await screen.findByText('Đã đổi mật khẩu. Các thiết bị khác đã được đăng xuất.')).toBeTruthy();
  });

  it('tin nhắn & riêng tư (màn 11): bật/tắt lưu ngay ở tài khoản; lưu lịch sử và tự xoá có đủ lựa chọn; xoá toàn bộ hỏi lại; tải PDF', async () => {
    accountApi.updatePrivacy.mockImplementation(async (patch: object) => ({ ...DEFAULT_PRIVACY, ...patch }));
    const props = renderSettings();
    fireEvent.click(screen.getByRole('button', { name: /Tin nhắn & quyền riêng tư/ }));
    fireEvent.click(screen.getByRole('switch', { name: 'Hiện “Đã xem”' }));
    await waitFor(() => expect(accountApi.updatePrivacy).toHaveBeenCalledWith({ readReceipts: false }));
    expect(screen.getByRole('switch', { name: 'Hiện “Đã xem”' }).getAttribute('aria-checked')).toBe('false');
    const history = comboWith('Mãi mãi');
    expect(within(history).getAllByRole('option').map((o) => o.textContent)).toEqual(['Mãi mãi', '1 năm', '6 tháng', '3 tháng', '1 tháng']);
    fireEvent.change(history, { target: { value: '6m' } });
    await waitFor(() => expect(accountApi.updatePrivacy).toHaveBeenCalledWith({ historyRetention: '6m' }));
    expect(within(comboWith('24 giờ')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Không', '24 giờ', '7 ngày', '30 ngày']);
    expect((screen.getByRole('switch', { name: 'Lưu ảnh/file tự động' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/nhật ký kiểm toán/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Xuất cuộc trò chuyện \(PDF\)/ }));
    expect(screen.getByRole('link', { name: /ABC Logistics/ }).getAttribute('href')).toBe('/api/connect/v1/chat/conversations/c1/export.pdf');
    fireEvent.click(screen.getByRole('button', { name: /Xoá toàn bộ cuộc trò chuyện/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Xoá toàn bộ cuộc trò chuyện?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá toàn bộ cuộc trò chuyện' }));
    await waitFor(() => expect(companySettingsApi.clearAll).toHaveBeenCalled());
    await waitFor(() => expect(props.onCleared).toHaveBeenCalled());
    // Riêng tư khác (sơ đồ): tìm bằng số, lời mời kết bạn, nhật ký mặc định, trạng thái online.
    expect(screen.getByRole('switch', { name: 'Cho tìm tôi bằng số điện thoại' })).toBeTruthy();
    expect(comboWith('Mọi người')).toBeTruthy();
    expect(comboWith('Riêng tư')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Hiện trạng thái online' })).toBeTruthy();
  });

  it('khách chưa có tài khoản: quyền riêng tư lưu ở doanh nghiệp (me/privacy); doanh nghiệp tắt tự xoá thì không chọn được', async () => {
    companySettingsApi.privacy.mockResolvedValue({ privacy: { ...DEFAULT_PRIVACY, typingIndicator: false }, autoDeleteAllowed: false, exportAllowed: false, ready: true });
    companySettingsApi.updatePrivacy.mockImplementation(async (patch: object) => ({ privacy: { ...DEFAULT_PRIVACY, typingIndicator: false, ...patch }, autoDeleteAllowed: false, exportAllowed: false, ready: true }));
    renderSettings({ account: null });
    fireEvent.click(screen.getByRole('button', { name: /Tin nhắn & quyền riêng tư/ }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Hiện trạng thái “đang nhập”' }).getAttribute('aria-checked')).toBe('false'));
    expect(screen.getByText('Doanh nghiệp chưa cho phép tự xoá tin nhắn.')).toBeTruthy();
    expect(comboWith('24 giờ').disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Xuất cuộc trò chuyện/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('switch', { name: 'Hiện “Đã xem”' }));
    await waitFor(() => expect(companySettingsApi.updatePrivacy).toHaveBeenCalledWith({ readReceipts: false }));
    expect(accountApi.updatePrivacy).not.toHaveBeenCalled();
  });

  it('cuộc gọi & họp: tuỳ chọn theo máy, lưu trên máy', () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: /Cuộc gọi & họp online/ }));
    fireEvent.click(screen.getByRole('switch', { name: 'Bật camera khi vào cuộc gọi video/họp' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Đổ chuông khi có cuộc gọi đến' }));
    expect(readCustomerCallPrefs()).toEqual({ micOnJoin: true, cameraOnJoin: true, ringtone: false });
  });

  it('xoá tài khoản: chỉ bấm được khi gõ đúng "XOÁ" và có mật khẩu', async () => {
    const props = renderSettings();
    fireEvent.click(screen.getByRole('button', { name: /Xoá tài khoản/ }));
    const button = screen.getByRole('button', { name: 'Xoá tài khoản vĩnh viễn' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Gõ XOÁ để xác nhận'), { target: { value: 'xoa' } });
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'Matkhau@1' } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(accountApi.deleteAccount).toHaveBeenCalledWith({ confirm: 'xoa', password: 'Matkhau@1' }));
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalled());
  });

  it('thiết bị đăng nhập: danh sách phiên của tài khoản và khối duyệt máy mới', async () => {
    accountApi.sessions.mockResolvedValue([{ id: 'a', platform: 'web', deviceLabel: 'Windows · Chrome', userAgent: 'Chrome', createdAt: '', lastUsedAt: '', current: true }, { id: 'b', platform: 'android', deviceLabel: 'Android', userAgent: 'App', createdAt: '', lastUsedAt: '', current: false }]);
    renderSettings({ pairingApproval: <p>Duyệt máy mới</p> });
    fireEvent.click(screen.getByRole('button', { name: /Bảo mật & mật khẩu/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Thiết bị đăng nhập \(2\)/ }));
    expect(await screen.findByText('Windows · Chrome')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất thiết bị này' }));
    await waitFor(() => expect(accountApi.revokeSession).toHaveBeenCalledWith('b'));
    expect(screen.getByText('Duyệt máy mới')).toBeTruthy();
  });
});

describe('Hàm của cài đặt', () => {
  it('số hiển thị, xác nhận xoá, kiểm ảnh, khung cắt luôn phủ vòng tròn', () => {
    expect(displayPhone('+84903123456')).toBe('0903 123 456');
    expect(displayPhone(null)).toBe('');
    expect(['XOÁ', 'xóa', ' XOA '].every(isDeleteConfirmation)).toBe(true);
    expect(isDeleteConfirmation('XO')).toBe(false);
    expect(avatarFileProblem({ type: 'image/webp', size: 10 })).toBe('profile.badType');
    expect(avatarFileProblem({ type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 })).toBe('profile.tooBig');
    expect(avatarFileProblem({ type: 'image/png', size: 1000 })).toBeNull();
    expect(coverScale(520, 1040)).toBe(0.5);
    // Ảnh 260×260 (đúng bằng vòng tròn) không dời ra khỏi vòng được.
    expect(clampOffset({ x: 100, y: -50 }, { width: 260, height: 260 }, 1)).toEqual({ x: 10, y: 10 });
  });
});

describe('Cài đặt › Thoả thuận (Luật BVDLCN 2025)', () => {
  it('đã đồng ý bản hiện hành: hiện nội dung theo khối + "Rút lại đồng ý" mở trang Xoá tài khoản', async () => {
    accountApi.terms.mockResolvedValue({ version: '2', title: 'Thoả thuận sử dụng', body: '1. Phạm vi\nNội dung A\n\n2. Quyền của bạn\n- Được biết\n- Rút lại sự đồng ý', acceptedVersion: '2', acceptedAt: '2026-12-25T00:00:00Z' });
    renderSettings({ initialPage: 'terms' });
    expect(await screen.findByRole('heading', { name: '2. Quyền của bạn' })).toBeTruthy();
    expect(screen.getByText('Rút lại sự đồng ý')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rút lại đồng ý' }));
    expect(await screen.findByRole('button', { name: /Xoá tài khoản/ })).toBeTruthy();
  });

  it('chưa đồng ý bản mới: có nút đồng ý, không có "Rút lại đồng ý"', async () => {
    accountApi.terms.mockResolvedValue({ version: '3', title: 'Thoả thuận', body: 'Điều 1', acceptedVersion: '2', acceptedAt: null });
    renderSettings({ initialPage: 'terms' });
    expect(await screen.findByRole('button', { name: 'Đồng ý phiên bản 3' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rút lại đồng ý' })).toBeNull();
  });
});

