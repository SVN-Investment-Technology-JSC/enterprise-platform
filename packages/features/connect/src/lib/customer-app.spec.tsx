/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CustomerPortalApp, deviceKind, handoffCode, openAppHref, patchConversation, previewText, sortConversations, unreadConversationCount } from './customer-app';
import { forgetPortalThemes } from './customer-theme';

jest.mock('./customer-notify', () => ({ NotifyPrefs: () => null, NotifyPrompt: () => null, refreshBrowserSubscription: () => Promise.resolve(), unsubscribeBrowserNotifications: () => Promise.resolve() }));
jest.mock('./connect-realtime', () => ({ useConnectRealtime: () => undefined }));
// Khung chat có kiểm thử riêng (connect-thread.spec); ở đây chỉ kiểm vỏ cổng khách: danh sách, mở hội thoại, quay lại.
jest.mock('./connect-thread', () => ({
  ConnectThread: (props: { conversation: { id: string }; onBack: () => void }) => (
    <section aria-label="khung-chat">
      <span>Đang mở {props.conversation.id}</span>
      <button type="button" onClick={props.onBack}>Quay lại danh sách</button>
    </section>
  ),
}));
jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
// Khách chỉ có phiên doanh nghiệp (chưa có tài khoản dùng chung): `account/me` trả null. Kiểm thử vỏ có tài khoản ở customer-shell.spec.
jest.mock('./account-settings-api', () => ({
  accountApi: { me: jest.fn(() => Promise.resolve(null)), companyToken: jest.fn(), logout: jest.fn(() => Promise.resolve()), updateProfile: jest.fn(() => Promise.resolve({})), setPassword: jest.fn(() => Promise.resolve()) },
  companySettingsApi: { privacy: jest.fn(() => Promise.reject(new Error('x'))), updateName: jest.fn(), clearAll: jest.fn(), storage: jest.fn(), exportUrl: (id: string) => `/x/${id}.pdf` },
}));
// Phần W0: đăng nhập chung ERP chuyển phiên TÀI KHOẢN bằng `accountAuthApi.handoff` rồi đổi thẻ doanh nghiệp `companyToken`.
// Trang mời (24/12): đã đăng nhập → `link` ngay; chưa → `invitePhone` → `inviteLogin` / `register` / `inviteResetPassword`.
jest.mock('./account-auth-api', () => {
  class ConnectAccountApiError extends Error {
    readonly mockStatus: number;
    readonly code: string | null;
    constructor(message: string, mockStatus: number, mockCode: string | null) {
      super(message);
      this.mockStatus = mockStatus;
      this.code = mockCode;
    }
  }
  return {
    ConnectAccountApiError,
    companyHomePath: (code: string, joined?: string | null) => (joined ? `/${code}?c=${encodeURIComponent(joined)}` : `/${code}`),
    accountAuthApi: {
      handoff: jest.fn(), companyToken: jest.fn(), current: jest.fn(() => Promise.resolve(null)), link: jest.fn(), logout: jest.fn(() => Promise.resolve()),
      invitePhone: jest.fn(), inviteLogin: jest.fn(), inviteResetPassword: jest.fn(), register: jest.fn(), requestOtp: jest.fn(), claim: jest.fn(),
      currentTerms: jest.fn(() => Promise.resolve({ version: '2026-12-23', title: 'Thoả thuận ứng dụng ERP Connect', body: 'Nội dung' })),
    },
  };
});
jest.mock('./connect-api', () => ({
  ConnectApiError: class extends Error {},
  isAccountRequired: (cause: { status?: number; code?: string }) => cause?.status === 403 && cause?.code === 'account_required',
  isPasswordRequired: (cause: { status?: number; code?: string }) => cause?.status === 403 && cause?.code === 'password_required',
  createBackend: jest.fn(),
  createGroupApi: () => ({ avatarUrl: () => Promise.reject(new Error('404')) }),
  customerApi: {
    portal: jest.fn(), me: jest.fn(), logout: jest.fn(() => Promise.resolve()), refresh: jest.fn(), staffAvatar: jest.fn(),
    passwordStatus: jest.fn(() => Promise.resolve({ hasPassword: true, loginPhone: '+84901234567', suggestedPhone: null, canResetWithoutCurrent: false })),
    setPassword: jest.fn(), sessions: jest.fn(() => Promise.resolve([])), notifications: jest.fn(() => Promise.reject(new Error('x'))),
    updateConversation: jest.fn(() => Promise.resolve({})), readAll: jest.fn(() => Promise.resolve({ count: 2 })), deleteConversation: jest.fn(() => Promise.resolve()),
    clearHistory: jest.fn(() => Promise.resolve()), leave: jest.fn(() => Promise.resolve()), dissolve: jest.fn(() => Promise.resolve()), handoff: jest.fn(),
  },
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { customerApi, createBackend } = require('./connect-api') as {
  customerApi: { portal: jest.Mock; me: jest.Mock; passwordStatus: jest.Mock; updateConversation: jest.Mock; readAll: jest.Mock; deleteConversation: jest.Mock; handoff: jest.Mock };
  createBackend: jest.Mock;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { accountAuthApi, ConnectAccountApiError } = require('./account-auth-api') as {
  accountAuthApi: Record<'handoff' | 'companyToken' | 'current' | 'link' | 'logout' | 'invitePhone' | 'inviteLogin' | 'inviteResetPassword' | 'register' | 'requestOtp' | 'claim' | 'currentTerms', jest.Mock>;
  ConnectAccountApiError: new (message: string, status: number, code: string | null) => Error;
};

const info = (over: Record<string, unknown> = {}) => ({
  tenantCode: 'cty-a', tenantName: 'Công ty A', logoUrl: null, channels: { zalo: false }, captchaSiteKey: null,
  invitation: { kind: 'tenant', label: 'Anh Nam', inviteeName: 'Anh Nam', prepared: true, inviterName: 'Hồ Thọ' },
  app: { name: 'SVN ERP', iosUrl: 'https://apps.apple.com/vn/app/svn-erp/id1', androidUrl: 'https://play.google.com/store/apps/details?id=x', androidPackage: 'com.savina.enterprise.platform' },
  ...over,
});

describe('Trang đích của khách (link/QR)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    accountAuthApi.current.mockResolvedValue(null);
    delete (window as unknown as { turnstile?: unknown }).turnstile;
  });

  it('máy tính: QR + "Chat trên trình duyệt" mở bước xác nhận số; số CHƯA có tài khoản → đặt mật khẩu 2 lần + đồng ý thoả thuận → vào chat (không còn "Bắt đầu chat")', async () => {
    customerApi.portal.mockResolvedValue(info());
    accountAuthApi.invitePhone.mockResolvedValue({ phoneMasked: '090•••4567', fixed: false, hasAccount: false, otpRequired: false, canReset: false });
    accountAuthApi.register.mockResolvedValue({ session: { joinedConversationId: 'c9' } });
    const navigate = jest.fn();
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={navigate} />);
    expect(await screen.findByRole('heading', { name: 'Trò chuyện với Hồ Thọ' })).toBeTruthy();
    expect(screen.getByText('App Store')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bắt đầu chat' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat trên trình duyệt' }));
    fireEvent.change(await screen.findByLabelText('Số điện thoại'), { target: { value: '0901234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    await waitFor(() => expect(accountAuthApi.invitePhone).toHaveBeenCalledWith({ tenantCode: 'cty-a', invitationCode: 'code', phone: '0901234567' }));
    const submit = await screen.findByRole('button', { name: 'Tạo tài khoản và vào chat' });
    expect(screen.getByText('Anh Nam')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'matkhau123' } });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), { target: { value: 'matkhau12' } });
    fireEvent.click(submit);
    expect(await screen.findByText('Hai lần nhập mật khẩu chưa khớp.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), { target: { value: 'matkhau123' } });
    fireEvent.click(submit);
    expect(await screen.findByText('Bạn cần đồng ý Thoả thuận ứng dụng.')).toBeTruthy();
    expect(accountAuthApi.register).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(accountAuthApi.currentTerms).toHaveBeenCalled());
    fireEvent.click(submit);
    await waitFor(() => expect(accountAuthApi.register).toHaveBeenCalledWith(expect.objectContaining({ tenantCode: 'cty-a', invitationCode: 'code', phone: '0901234567', password: 'matkhau123', acceptTermsVersion: '2026-12-23', displayName: 'Anh Nam' })));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cty-a?c=c9'));
  });

  it('số ĐÃ có tài khoản: nhập mật khẩu → `invite/login` áp lời mời; lời mời gắn sẵn số thì điền sẵn (che), không gửi số; "Quên mật khẩu" đặt lại khi link cho phép', async () => {
    customerApi.portal.mockResolvedValue(info({ invitation: { ...info().invitation, phoneMasked: '090•••4567' } }));
    accountAuthApi.invitePhone.mockResolvedValue({ phoneMasked: '090•••4567', fixed: true, hasAccount: true, otpRequired: false, canReset: true });
    accountAuthApi.inviteLogin.mockRejectedValueOnce(new ConnectAccountApiError('Số điện thoại hoặc mật khẩu không đúng.', 401, null));
    accountAuthApi.inviteResetPassword.mockResolvedValue({ session: { joinedConversationId: null } });
    const navigate = jest.fn();
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={navigate} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Chat trên trình duyệt' }));
    expect(((await screen.findByLabelText('Số điện thoại')) as HTMLInputElement).readOnly).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Đúng số của tôi, tiếp tục' }));
    await waitFor(() => expect(accountAuthApi.invitePhone).toHaveBeenCalledWith({ tenantCode: 'cty-a', invitationCode: 'code' }));
    fireEvent.change(await screen.findByLabelText('Mật khẩu'), { target: { value: 'sai-mat-khau' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập và vào chat' }));
    expect(await screen.findByText('Số điện thoại hoặc mật khẩu không đúng.')).toBeTruthy();
    expect(accountAuthApi.inviteLogin).toHaveBeenCalledWith(expect.not.objectContaining({ phone: expect.anything() }));
    fireEvent.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }));
    fireEvent.change(await screen.findByLabelText('Mật khẩu'), { target: { value: 'matkhaumoi1' } });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), { target: { value: 'matkhaumoi1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đặt mật khẩu và vào chat' }));
    await waitFor(() => expect(accountAuthApi.inviteResetPassword).toHaveBeenCalledWith({ tenantCode: 'cty-a', invitationCode: 'code', newPassword: 'matkhaumoi1', platform: 'web' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cty-a'));
  });

  it('trình duyệt ĐÃ đăng nhập tài khoản: áp lời mời và vào thẳng chat, không hỏi gì', async () => {
    customerApi.portal.mockResolvedValue(info());
    accountAuthApi.current.mockResolvedValue({ account: { phone: '+84901234567', displayName: 'Anh Nam' }, companies: [] });
    accountAuthApi.link.mockResolvedValue({ companies: [], session: { joinedConversationId: 'g1' } });
    const navigate = jest.fn();
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={navigate} />);
    await waitFor(() => expect(accountAuthApi.link).toHaveBeenCalledWith({ tenantCode: 'cty-a', invitationCode: 'code', via: 'link' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cty-a?c=g1'));
    expect(screen.queryByRole('button', { name: 'Chat trên trình duyệt' })).toBeNull();
  });

  it('điện thoại: nút chính "Tải app" đúng cửa hàng theo máy, "Đã có app? Mở app" mở đúng lời mời (Android intent có gói, iOS link https), chat tạm là đường phụ', () => {
    const app = info().app as never;
    expect(deviceKind('Mozilla/5.0 (Linux; Android 14; SM-S918B)')).toBe('android');
    expect(deviceKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(deviceKind('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
    expect(openAppHref('android', 'https://connect.svndts.com/cty-a/moi/abc', app)).toBe('intent://connect.svndts.com/cty-a/moi/abc#Intent;scheme=https;package=com.savina.enterprise.platform;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dx;end');
    expect(openAppHref('ios', 'https://connect.svndts.com/cty-a/moi/abc', app)).toBe('https://connect.svndts.com/cty-a/moi/abc');
    expect(openAppHref('desktop', 'https://connect.svndts.com/cty-a/moi/abc', app)).toBeNull();
  });

  it('điện thoại Android: hiện Tải app (CH Play), Mở app, Tiếp tục trên trình duyệt (bước xác nhận số)', async () => {
    const ua = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile');
    customerApi.portal.mockResolvedValue(info());
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={jest.fn()} />);
    const download = await screen.findByRole('link', { name: /Tải app SVN ERP/ });
    expect(download.getAttribute('href')).toBe('https://play.google.com/store/apps/details?id=x');
    expect(screen.getByRole('link', { name: /Đã có app\? Mở app/ }).getAttribute('href')).toMatch(/^intent:\/\/.+package=com\.savina\.enterprise\.platform;/);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục trên trình duyệt' }));
    expect(await screen.findByLabelText('Số điện thoại')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bắt đầu chat' })).toBeNull();
    ua.mockRestore();
  });

  it('có khoá Turnstile: nút đăng nhập khoá tới khi có token, rồi gửi token cho máy chủ; token hết hạn thì khoá lại', async () => {
    let callbacks: { callback: (t: string) => void; 'expired-callback': () => void } | undefined;
    (window as unknown as { turnstile: unknown }).turnstile = {
      render: (_el: HTMLElement, options: { callback: (t: string) => void; 'expired-callback': () => void }) => {
        callbacks = options;
        return 'w1';
      },
      remove: jest.fn(),
    };
    customerApi.portal.mockResolvedValue(info({ captchaSiteKey: '0xSITE' }));
    accountAuthApi.invitePhone.mockResolvedValue({ phoneMasked: '090•••4567', fixed: false, hasAccount: true, otpRequired: false, canReset: false });
    accountAuthApi.inviteLogin.mockResolvedValue({ session: null });
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Chat trên trình duyệt' }));
    fireEvent.change(await screen.findByLabelText('Số điện thoại'), { target: { value: '0901234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    const start = (await screen.findByRole('button', { name: 'Đăng nhập và vào chat' })) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'matkhau123' } });
    await waitFor(() => expect(callbacks).toBeDefined());
    expect(start.disabled).toBe(true);
    act(() => callbacks?.callback('tok-123'));
    expect(start.disabled).toBe(false);
    act(() => callbacks?.['expired-callback']());
    expect(start.disabled).toBe(true);
    act(() => callbacks?.callback('tok-456'));
    fireEvent.click(start);
    await waitFor(() => expect(accountAuthApi.inviteLogin).toHaveBeenCalledWith(expect.objectContaining({ captchaToken: 'tok-456', phone: '0901234567', password: 'matkhau123' })));
  });

  it('trang mời theo giao diện của công ty mời (24/12): biến của công ty ở gốc trang, cả bước xác nhận số; công ty mặc định thì vàng ERP', async () => {
    const theme = { vars: { '--ept-accent': '#8eceff', '--ept-primary-contrast': '#18181b', '--ept-bg': '#eef6fb' }, fonts: [], flags: ['accent'] };
    customerApi.portal.mockResolvedValue(info({ theme }));
    const { container, unmount } = render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={jest.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Trò chuyện với Hồ Thọ' })).toBeTruthy();
    const root = container.querySelector('main') as HTMLElement;
    expect(root.style.getPropertyValue('--ept-accent')).toBe('#8eceff');
    expect(root.style.getPropertyValue('--ept-danger-500')).toBe('#dc2626');
    fireEvent.click(screen.getByRole('button', { name: 'Chat trên trình duyệt' }));
    await screen.findByLabelText('Số điện thoại');
    expect((container.querySelector('main') as HTMLElement).style.getPropertyValue('--ept-accent')).toBe('#8eceff');
    unmount();
    customerApi.portal.mockResolvedValue(info({ tenantCode: 'cty-b' }));
    const other = render(<CustomerPortalApp view="invite" tenantCode="cty-b" invitationCode="code" navigate={jest.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Trò chuyện với Hồ Thọ' })).toBeTruthy();
    expect((other.container.querySelector('main') as HTMLElement).style.getPropertyValue('--ept-accent')).toBe('#ffc90a');
    forgetPortalThemes();
  });

  it('link hết hạn: báo ngắn, không có nút bắt đầu', async () => {
    customerApi.portal.mockResolvedValue(info({ invitation: null }));
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="x" navigate={jest.fn()} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Chat trên trình duyệt' })).toBeNull();
  });
});

const conversation = (over: Record<string, unknown>) => ({
  id: 'c1', kind: 'direct', title: null, peerUserId: 's1', memberIds: [], memberCount: 2, myRole: 'member', muted: false, pinnedAt: null, unreadCount: 0, unreadMentionCount: 0, avatarVersion: null,
  lastMessage: null, lastMessageAt: '2026-12-20T09:00:00Z', createdAt: '2026-12-01T00:00:00Z', people: [{ id: 'me', type: 'customer', displayName: 'Anh Nam' }, { id: 's1', type: 'staff', displayName: 'Hồ Thọ' }], ...over,
});
const last = (senderId: string, excerpt: string, extra: Record<string, unknown> = {}) => ({ id: 'x', senderId, kind: 'text', excerpt, attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: '2026-12-20T09:00:00Z', ...extra });

describe('Cổng khách: danh sách hội thoại như chat nội bộ', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('xem trước tin: "Bạn: …" cho tin của mình, "<Tên>: …" cho người khác, ảnh/tệp/thu hồi có chữ rõ', () => {
    expect(previewText(conversation({ lastMessage: last('me', 'Cảm ơn em') }) as never, 'me')).toBe('Bạn: Cảm ơn em');
    expect(previewText(conversation({ lastMessage: last('s1', 'Em gửi báo giá') }) as never, 'me')).toBe('Hồ Thọ: Em gửi báo giá');
    expect(previewText(conversation({ lastMessage: last('s1', '', { hasImage: true, attachmentCount: 1 }) }) as never, 'me')).toBe('Hồ Thọ: [Hình ảnh]');
    expect(previewText(conversation({ lastMessage: last('s1', 'x', { isDeleted: true }) }) as never, 'me')).toBe('Hồ Thọ: Tin nhắn đã được thu hồi');
    expect(previewText(conversation({}) as never, 'me')).toBe('Chưa có tin nhắn');
    expect(previewText(conversation({ lastMessage: last('me', '', { kind: 'system', systemEvent: { type: 'group.dissolved' } }) }) as never, 'me')).toBe('Nhóm đã giải tán');
  });

  it('thứ tự: hội thoại đã ghim lên đầu, rồi theo tin mới nhất', () => {
    const list = [
      conversation({ id: 'old', lastMessageAt: '2026-12-18T09:00:00Z' }),
      conversation({ id: 'new', lastMessageAt: '2026-12-21T09:00:00Z' }),
      conversation({ id: 'pinned', lastMessageAt: '2026-12-10T09:00:00Z', pinnedAt: '2026-12-11T00:00:00Z' }),
    ];
    expect(sortConversations(list as never).map((c) => c.id)).toEqual(['pinned', 'new', 'old']);
  });

  it('vào cổng: danh sách có tên, xem trước, số chưa đọc; tìm theo tên không dấu; bấm để mở khung chat, quay lại về danh sách', async () => {
    customerApi.me.mockResolvedValue({ id: 'me', displayName: 'Anh Nam' });
    customerApi.portal.mockResolvedValue(info({ tenantName: 'Công ty A' }));
    createBackend.mockReturnValue({
      conversations: jest.fn().mockResolvedValue({
        items: [
          conversation({ id: 'c1', lastMessage: last('s1', 'Em gửi báo giá'), unreadCount: 2 }),
          conversation({ id: 'g1', kind: 'group', title: 'Nhóm Phúc Thịnh', memberCount: 4, lastMessage: last('me', 'Đã nhận'), lastMessageAt: '2026-12-19T09:00:00Z', muted: true }),
        ],
        unreadTotal: 2,
      }),
    });
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    expect(await screen.findByText('Hồ Thọ: Em gửi báo giá')).toBeTruthy();
    expect(screen.getByLabelText('2 tin chưa đọc')).toBeTruthy();
    expect(screen.getByLabelText('Đã tắt thông báo')).toBeTruthy();
    expect(await screen.findByText('Chọn một cuộc trò chuyện')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm kiếm hội thoại, đơn hàng' }), { target: { value: 'phuc thinh' } });
    expect(screen.queryByText('Hồ Thọ: Em gửi báo giá')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Nhóm Phúc Thịnh/ }));
    expect(await screen.findByText('Đang mở g1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại danh sách' }));
    await waitFor(() => expect(screen.queryByText('Đang mở g1')).toBeNull());
  });

  it('chỉ có một hội thoại: mở luôn; danh sách lỗi thì báo chữ rõ và có Thử lại', async () => {
    customerApi.me.mockResolvedValue({ id: 'me', displayName: 'Anh Nam' });
    customerApi.portal.mockResolvedValue(info());
    const conversations = jest.fn().mockRejectedValueOnce(new Error('Mất kết nối.')).mockResolvedValue({ items: [conversation({ id: 'only' })], unreadTotal: 0 });
    createBackend.mockReturnValue({ conversations });
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    expect(await screen.findByText(/Mất kết nối\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Đang mở only')).toBeTruthy();
  });
});

/** Máy chủ giả có trạng thái: tuỳ chọn khách đổi được trả lại ở lần tải danh sách sau (như máy chủ thật). */
const enter = (items: unknown[]) => {
  customerApi.me.mockResolvedValue({ id: 'me', displayName: 'Anh Nam' });
  customerApi.portal.mockResolvedValue(info({ tenantName: 'Công ty A' }));
  const server = { items: items as Array<{ id: string }> };
  const markRead = jest.fn(async (id: string) => {
    server.items = server.items.map((c) => (c.id === id ? { ...c, unreadCount: 0, markedUnread: false } : c));
  });
  customerApi.updateConversation.mockImplementation(async (id: string, patch: { hidden?: boolean }) => {
    server.items = server.items.filter((c) => !(c.id === id && patch.hidden)).map((c) => (c.id === id ? patchConversation(c as never, patch) : c));
    return {};
  });
  customerApi.deleteConversation.mockImplementation(async (id: string) => {
    server.items = server.items.filter((c) => c.id !== id);
  });
  createBackend.mockReturnValue({ conversations: jest.fn(async () => ({ items: server.items, unreadTotal: 0 })), markRead });
  return { markRead, server };
};
const twoChats = () => [
  conversation({ id: 'c1', lastMessage: last('s1', 'Em gửi báo giá'), unreadCount: 2 }),
  conversation({ id: 'g1', kind: 'group', title: 'Nhóm Phúc Thịnh', memberCount: 4, myRole: 'owner', lastMessage: last('me', 'Đã nhận'), lastMessageAt: '2026-12-19T09:00:00Z', markedUnread: true }),
];
const menuLabels = () => screen.getAllByRole('menuitem').map((item) => item.textContent?.trim());

describe('Cổng khách: menu của từng cuộc như chat nội bộ', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('nút "…": đúng mục và thứ tự của chat nội bộ (1-1 có tên gợi nhớ; nhóm của trưởng nhóm có Rời nhóm, Giải tán nhóm); Ghim áp ngay', async () => {
    enter(twoChats());
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Công ty A' }));
    expect(menuLabels()).toEqual(['Ghim hội thoại', 'Đánh dấu đã đọc', 'Đổi tên gợi nhớ', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá lịch sử trò chuyện', 'Xoá hội thoại']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    await waitFor(() => expect(customerApi.updateConversation).toHaveBeenCalledWith('c1', { pinned: true }));
    expect(screen.getAllByLabelText('Đã ghim').length).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Nhóm Phúc Thịnh' }));
    expect(menuLabels()).toEqual(['Ghim hội thoại', 'Đánh dấu đã đọc', 'Đổi tên nhóm', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá lịch sử trò chuyện', 'Rời nhóm', 'Giải tán nhóm', 'Xoá hội thoại']);
  });

  it('chuột phải: Tắt thông báo có hạn (menu con 1 giờ / 4 giờ / 8:00 sáng mai / đến khi mở lại)', async () => {
    enter(twoChats());
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    await screen.findByText('Hồ Thọ: Em gửi báo giá');
    fireEvent.contextMenu(screen.getAllByRole('listitem')[0], { clientX: 30, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo' }));
    expect(await screen.findByRole('menuitem', { name: '4 giờ' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '1 giờ' }));
    await waitFor(() => expect(customerApi.updateConversation).toHaveBeenCalledWith('c1', { muted: true, mutedUntil: expect.any(String) }));
    const until = (customerApi.updateConversation.mock.calls[0] as unknown as [string, { mutedUntil: string }])[1].mutedUntil;
    expect(Math.abs(Date.parse(until) - Date.now() - 3_600_000)).toBeLessThan(60_000);
    expect(screen.getAllByLabelText('Đã tắt thông báo').length).toBe(1);
  });

  it('Đổi tên gợi nhớ: hộp của chat nội bộ, tên mới hiện trên dòng; tìm theo tên gợi nhớ', async () => {
    enter(twoChats());
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Công ty A' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên gợi nhớ' }));
    const dialog = await screen.findByRole('dialog', { name: 'Đổi tên gợi nhớ' });
    fireEvent.change(within(dialog).getByLabelText('Tên gợi nhớ'), { target: { value: 'Chị An bán hàng' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(customerApi.updateConversation).toHaveBeenCalledWith('c1', { alias: 'Chị An bán hàng' }));
    expect(await screen.findByRole('button', { name: /^Chị An bán hàng/ })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm kiếm hội thoại, đơn hàng' }), { target: { value: 'chi an ban' } });
    expect(screen.queryByText('Đã nhận')).toBeNull();
    expect(screen.getByRole('button', { name: /^Chị An bán hàng/ })).toBeTruthy();
  });

  it('Ẩn trò chuyện bỏ dòng ngay; Xoá hội thoại hỏi lại rồi xoá', async () => {
    enter(twoChats());
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Nhóm Phúc Thịnh' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn trò chuyện' }));
    await waitFor(() => expect(customerApi.updateConversation).toHaveBeenCalledWith('g1', { hidden: true }));
    expect(screen.queryByRole('button', { name: /^Nhóm Phúc Thịnh/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Công ty A' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá hội thoại' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xoá hội thoại?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá hội thoại' }));
    await waitFor(() => expect(customerApi.deleteConversation).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(screen.queryByText('Hồ Thọ: Em gửi báo giá')).toBeNull());
  });

  it('Đánh dấu chưa đọc / đã đọc; "Đánh dấu đã đọc tất cả" ở Cài đặt › Tin nhắn & quyền riêng tư (mẫu màn 11) hỏi lại khi nhiều cuộc', async () => {
    const { markRead } = enter(twoChats());
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    expect(await screen.findByRole('img', { name: 'Đã đánh dấu chưa đọc' })).toBeTruthy();
    // Hai cuộc chưa đọc (một có tin, một tự đánh dấu): hỏi lại trước khi đánh dấu tất cả.
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: /Cài đặt/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Tin nhắn & quyền riêng tư/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Đánh dấu đã đọc tất cả/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Đánh dấu đã đọc tất cả?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đánh dấu đã đọc' }));
    await waitFor(() => expect(customerApi.readAll).toHaveBeenCalled());
    expect(await screen.findByText(/Đã đánh dấu đã đọc 2 cuộc trò chuyện\./)).toBeTruthy();

    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: /Chat/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Nhóm Phúc Thịnh' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu đã đọc' }));
    await waitFor(() => expect(markRead).toHaveBeenCalledWith('g1'));
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Đã đánh dấu chưa đọc' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn cuộc trò chuyện Nhóm Phúc Thịnh' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đánh dấu chưa đọc' }));
    await waitFor(() => expect(customerApi.updateConversation).toHaveBeenCalledWith('g1', { markedUnread: true }));
    expect(await screen.findByRole('img', { name: 'Đã đánh dấu chưa đọc' })).toBeTruthy();
  });

  it('khách vào nhanh kiểu cũ (phiên chưa gắn tài khoản): KHÔNG tải chat, bắt đặt mật khẩu trước; đặt xong mới vào danh sách', async () => {
    enter(twoChats());
    customerApi.me.mockResolvedValue({ id: 'me', displayName: 'Anh Nam', hasAccount: false });
    accountAuthApi.claim.mockResolvedValue({});
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    expect(await screen.findByText(/Đặt mật khẩu để tiếp tục trò chuyện/)).toBeTruthy();
    expect(createBackend.mock.results.at(-1)?.value.conversations).not.toHaveBeenCalled();
    // Màn đặt mật khẩu đã theo giao diện công ty (đọc portal ngay khi mở, không chờ phiên): công ty mặc định → vàng ERP.
    expect((document.querySelector('main') as HTMLElement).style.getPropertyValue('--ept-accent')).toBe('#ffc90a');
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0901234567' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'matkhau123' } });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), { target: { value: 'matkhau123' } });
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(accountAuthApi.currentTerms).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    await waitFor(() => expect(accountAuthApi.claim).toHaveBeenCalledWith(expect.objectContaining({ phone: '0901234567', password: 'matkhau123', displayName: 'Anh Nam' })));
    await waitFor(() => expect(createBackend.mock.results.at(-1)?.value.conversations).toHaveBeenCalled());
    expect(screen.queryByText(/Đặt mật khẩu để tiếp tục trò chuyện/)).toBeNull();
  });
});

describe('Cổng khách: tài khoản chưa có mật khẩu (OTP cũ)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('máy chủ báo chưa có mật khẩu: KHÔNG tải chat, bắt đặt mật khẩu (PUT account/password, không cần mật khẩu cũ) rồi mới vào danh sách', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { accountApi } = require('./account-settings-api') as { accountApi: { setPassword: jest.Mock } };
    enter(twoChats());
    customerApi.me.mockResolvedValue({ id: 'me', displayName: 'Anh Nam', hasAccount: true, hasPassword: false });
    render(<CustomerPortalApp view="chat" tenantCode="cty-a" navigate={jest.fn()} />);
    expect(await screen.findByText(/Đặt mật khẩu để tiếp tục trò chuyện/)).toBeTruthy();
    expect(createBackend.mock.results.at(-1)?.value.conversations).not.toHaveBeenCalled();
    // Màn đặt mật khẩu đã theo giao diện công ty (đọc portal ngay khi mở, không chờ phiên): công ty mặc định → vàng ERP.
    expect((document.querySelector('main') as HTMLElement).style.getPropertyValue('--ept-accent')).toBe('#ffc90a');
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'matkhau123' } });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), { target: { value: 'matkhau999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đặt mật khẩu và tiếp tục' }));
    expect(await screen.findByText('Hai lần nhập mật khẩu chưa khớp.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), { target: { value: 'matkhau123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đặt mật khẩu và tiếp tục' }));
    await waitFor(() => expect(accountApi.setPassword).toHaveBeenCalledWith({ newPassword: 'matkhau123' }));
    await waitFor(() => expect(createBackend.mock.results.at(-1)?.value.conversations).toHaveBeenCalled());
  });
});

describe('Cổng khách: đăng nhập chung với ERP', () => {
  beforeEach(() => jest.clearAllMocks());

  it('trang chủ có nút "Đăng nhập" dẫn tới trang đăng nhập chung của ERP', () => {
    render(<CustomerPortalApp view="home" navigate={jest.fn()} erpLoginUrl="https://erp.svndts.com/login" />);
    expect(screen.getByRole('link', { name: 'Đăng nhập' }).getAttribute('href')).toBe('https://erp.svndts.com/login');
    render(<CustomerPortalApp view="home" navigate={jest.fn()} />);
    expect(screen.getAllByRole('link', { name: 'Đăng nhập' })).toHaveLength(1);
  });

  it('mã chuyển phiên nằm ở phần # (dạng "#mã" hoặc "#code=mã")', () => {
    expect(handoffCode('#abc123')).toBe('abc123');
    expect(handoffCode('#code=xyz%2B1')).toBe('xyz+1');
    expect(handoffCode('')).toBe('');
    expect(handoffCode('#')).toBe('');
  });

  it('/dang-nhap#<mã>: xoá mã khỏi thanh địa chỉ, đổi lấy phiên rồi vào đúng doanh nghiệp (thay trang, không để lại lịch sử)', async () => {
    window.history.replaceState(null, '', '/dang-nhap#ma-mot-lan');
    accountAuthApi.handoff.mockResolvedValue({ companies: [{ tenantCode: 'cty-a', tenantName: 'Công ty A', status: 'active' }] });
    accountAuthApi.companyToken.mockResolvedValue({ profile: { tenantCode: 'cty-a', tenantName: 'Công ty A' } });
    const replace = jest.fn();
    render(<CustomerPortalApp view="handoff" navigate={jest.fn()} replace={replace} />);
    expect(window.location.hash).toBe('');
    await waitFor(() => expect(accountAuthApi.handoff).toHaveBeenCalledWith('ma-mot-lan'));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/cty-a'));
    expect(accountAuthApi.handoff).toHaveBeenCalledTimes(1);
    expect(accountAuthApi.companyToken).toHaveBeenCalledWith('cty-a');
  });

  it('/dang-nhap mã hết hạn: báo rõ, có nút đăng nhập lại và về trang chủ', async () => {
    window.history.replaceState(null, '', '/dang-nhap#cu');
    const { ConnectApiError } = require('./connect-api') as { ConnectApiError: new (m: string) => Error };
    accountAuthApi.handoff.mockRejectedValue(Object.assign(new ConnectApiError('Mã không hợp lệ.'), { status: 401 }));
    const navigate = jest.fn();
    render(<CustomerPortalApp view="handoff" navigate={navigate} erpLoginUrl="https://erp.svndts.com/login" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Đăng nhập' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Về trang chủ' }));
    expect(navigate).toHaveBeenCalledWith('/');
    window.history.replaceState(null, '', '/dang-nhap');
    render(<CustomerPortalApp view="handoff" navigate={jest.fn()} />);
    expect((await screen.findAllByRole('alert')).some((el) => el.textContent?.includes('không hợp lệ'))).toBe(true);
  });

  it('áp tuỳ chọn tức thì và đếm cuộc chưa đọc', () => {
    const base = conversation({ id: 'c1' }) as never;
    const at = new Date('2026-12-23T08:00:00Z');
    expect(patchConversation(base, { pinned: true }, at).pinnedAt).toBe(at.toISOString());
    expect(patchConversation(base, { muted: true, mutedUntil: '2026-12-23T09:00:00Z' }, at)).toMatchObject({ muted: true, mutedUntil: '2026-12-23T09:00:00Z' });
    expect(patchConversation(base, { alias: '' }, at).alias).toBeNull();
    expect(unreadConversationCount([conversation({ unreadCount: 1 }), conversation({ markedUnread: true }), conversation({})] as never)).toBe(2);
  });
});
