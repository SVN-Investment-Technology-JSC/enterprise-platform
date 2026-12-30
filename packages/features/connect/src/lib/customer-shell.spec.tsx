/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CustomerPortalApp, channelName, channelTag } from './customer-app';
import { knownStaff } from './customer-contacts';
import { cxT } from './customer-i18n';
import { useCustomerPortal } from './customer-portal-context';
import { forgetPortalThemes } from './customer-theme';

jest.mock('./customer-notify', () => ({ NotifyPrefs: () => null, NotifyPrompt: () => null, refreshBrowserSubscription: () => Promise.resolve(), unsubscribeBrowserNotifications: () => Promise.resolve() }));
jest.mock('./connect-realtime', () => ({ useConnectRealtime: () => undefined }));
jest.mock('./connect-thread', () => ({
  ConnectThread: (props: { conversation: { id: string }; onBack: () => void }) => (
    <section aria-label="khung-chat">
      <span>Đang mở {props.conversation.id}</span>
      <button type="button" onClick={props.onBack}>Quay lại danh sách</button>
    </section>
  ),
}));
jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('./connect-api', () => ({
  ConnectApiError: class extends Error {},
  createBackend: jest.fn(),
  createGroupApi: () => ({ avatarUrl: () => Promise.reject(new Error('404')) }),
  customerApi: {
    portal: jest.fn(), me: jest.fn(), refresh: jest.fn(() => Promise.reject(new Error('x'))), staffAvatar: jest.fn(), logout: jest.fn(() => Promise.resolve()),
    passwordStatus: jest.fn(() => Promise.resolve({ hasPassword: true, loginPhone: null, suggestedPhone: null, canResetWithoutCurrent: false })),
    sessions: jest.fn(() => Promise.resolve([])), readAll: jest.fn(() => Promise.resolve({ count: 0 })),
  },
}));
jest.mock('./account-settings-api', () => ({
  accountApi: { me: jest.fn(), companyToken: jest.fn(() => Promise.resolve({})), logout: jest.fn(() => Promise.resolve()), updateProfile: jest.fn(() => Promise.resolve({})), sessions: jest.fn(() => Promise.resolve([])), privacy: jest.fn(() => Promise.reject(new Error('x'))) },
  companySettingsApi: { privacy: jest.fn(() => Promise.reject(new Error('x'))), updateName: jest.fn(), clearAll: jest.fn(), storage: jest.fn(), exportUrl: (id: string) => `/x/${id}.pdf` },
}));
// Tìm tin / tệp trên mọi hội thoại (API phía khách); các thao tác tin khác không dùng ở vỏ cổng thì treo.
const mockSearch = jest.fn();
const mockSearchFiles = jest.fn();
jest.mock('./message-actions-api', () => ({
  messageActionsApi: () => new Proxy({ search: (...args: unknown[]) => mockSearch(...args), searchFiles: (...args: unknown[]) => mockSearchFiles(...args) } as Record<string, unknown>, {
    get: (target, key) => (key in target ? target[key as string] : () => new Promise(() => undefined)),
  }),
}));
const { customerApi, createBackend } = require('./connect-api') as { customerApi: { portal: jest.Mock; me: jest.Mock }; createBackend: jest.Mock };
const { accountApi } = require('./account-settings-api') as { accountApi: { me: jest.Mock; companyToken: jest.Mock; updateProfile: jest.Mock } };

const company = (code: string, name: string, over: Record<string, unknown> = {}) => ({
  tenantCode: code, tenantName: name, logoUrl: null, unread: 1, lastMessagePreview: null, lastMessageAt: null, status: 'active', portalPermissions: ['chat'], myCompanyName: 'Cty Minh Phát', inviteTrace: null, ...over,
});
const account = (companies: unknown[], over: Record<string, unknown> = {}) => ({
  account: { id: 'acc-1', displayName: 'Nguyễn Hùng', avatarUrl: null, jobTitle: 'Giám đốc mua hàng', phone: '+84903123456', phoneVerified: false, language: 'vi', hasPassword: true, createdAt: '2026-12-01T00:00:00Z' },
  companies, privacy: {}, terms: { version: '1', title: 'Thoả thuận', body: 'Nội dung', acceptedVersion: '1', acceptedAt: null }, canResetPasswordWithoutCurrent: false, personalEnabled: false, ...over,
});
const conversation = (over: Record<string, unknown>) => ({
  id: 'c1', kind: 'direct', title: 'Chị Lan', peerUserId: null, memberIds: [], memberCount: 2, myRole: null, muted: false, pinnedAt: null, unreadCount: 0, unreadMentionCount: 0, avatarVersion: null,
  lastMessage: null, lastMessageAt: '2026-12-20T09:00:00Z', createdAt: '2026-12-01T00:00:00Z', people: [{ id: 'me', type: 'customer', displayName: 'Nguyễn Hùng' }, { id: 's1', type: 'staff', displayName: 'Chị Lan' }], ...over,
});
const last = (senderId: string, excerpt: string) => ({ id: 'x', senderId, kind: 'text', excerpt, attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: '2026-12-20T09:00:00Z' });
const nav = () => within(screen.getByRole('navigation'));

function enterCompany(items: unknown[]) {
  customerApi.me.mockResolvedValue({ id: 'me', displayName: 'Nguyễn Hùng' });
  customerApi.portal.mockResolvedValue({ tenantCode: 'abc', tenantName: 'ABC Logistics' });
  createBackend.mockReturnValue({ conversations: jest.fn(async () => ({ items, unreadTotal: 0 })), markRead: jest.fn() });
}

const channels = () => [
  conversation({ id: 'main', isMainChannel: true, title: 'Chị Lan', unreadCount: 2, lastMessage: last('s1', 'Đơn SO-1042 đã xuất kho') }),
  conversation({ id: 'kt', title: 'Kế toán – Công nợ', isMainChannel: false, lastMessageAt: '2026-12-19T09:00:00Z' }),
  conversation({ id: 'g1', kind: 'group', title: 'Nhóm nội bộ Minh Phát', myRole: 'owner', memberCount: 3, lastMessageAt: '2026-12-18T09:00:00Z', people: [{ id: 'me', type: 'customer', displayName: 'Nguyễn Hùng' }, { id: 's2', type: 'staff', displayName: 'Anh Hùng' }] }),
];

describe('Vỏ cổng khách: Công việc theo doanh nghiệp của tài khoản (sơ đồ: POSO, SAVINA)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it('tài khoản hai doanh nghiệp: trang chính là danh sách doanh nghiệp có số chưa đọc; bấm một dòng thì đổi phiên rồi vào doanh nghiệp đó', async () => {
    accountApi.me.mockResolvedValue(account([company('poso', 'POSO', { lastMessagePreview: 'Hệ thống điện mặt trời mái nhà…' }), company('savina', 'SAVINA', { lastMessagePreview: 'Thí nghiệm…' })]));
    const navigate = jest.fn();
    render(<CustomerPortalApp view="home" navigate={navigate} />);
    expect(await screen.findByText('Hệ thống điện mặt trời mái nhà…')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Công việc/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Cá nhân/ })).toBeTruthy();
    expect(screen.getByPlaceholderText('Tìm kiếm hội thoại, đơn hàng...')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm kiếm hội thoại, đơn hàng' }), { target: { value: 'savina' } });
    expect(screen.queryByText('Hệ thống điện mặt trời mái nhà…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'SAVINA, 1 tin chưa đọc' }));
    await waitFor(() => expect(accountApi.companyToken).toHaveBeenCalledWith('savina'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/savina'));
  });

  it('tài khoản một doanh nghiệp: vào thẳng danh sách kênh (thay trang)', async () => {
    accountApi.me.mockResolvedValue(account([company('poso', 'POSO')]));
    const replace = jest.fn();
    render(<CustomerPortalApp view="home" navigate={jest.fn()} replace={replace} />);
    await waitFor(() => expect(accountApi.companyToken).toHaveBeenCalledWith('poso'));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/poso'));
  });

  it('không có tài khoản: giữ trang chủ cũ (mã doanh nghiệp, ghép máy)', async () => {
    accountApi.me.mockResolvedValue(null);
    render(<CustomerPortalApp view="home" navigate={jest.fn()} />);
    expect(screen.getByRole('heading', { name: 'ERP Connect' })).toBeTruthy();
    await waitFor(() => expect(accountApi.me).toHaveBeenCalled());
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('phiên doanh nghiệp hết hạn nhưng tài khoản có doanh nghiệp đó: đổi phiên rồi vào', async () => {
    accountApi.me.mockResolvedValue(account([company('abc', 'ABC Logistics'), company('poso', 'POSO')]));
    enterCompany(channels());
    customerApi.me.mockRejectedValueOnce(new Error('401')).mockResolvedValue({ id: 'me', displayName: 'Nguyễn Hùng' });
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} />);
    expect(await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho')).toBeTruthy();
    expect(accountApi.companyToken).toHaveBeenCalledWith('abc');
    // Nhiều doanh nghiệp: thanh tiêu đề có nút quay về danh sách doanh nghiệp.
    expect(screen.getByRole('button', { name: 'Về danh sách doanh nghiệp' })).toBeTruthy();
  });
});

describe('Vỏ cổng khách: ô tìm như chat nội bộ (Tất cả · Liên hệ · Tin nhắn · File)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    accountApi.me.mockResolvedValue(null);
  });

  it('gõ từ 2 ký tự: có tab; tin và tệp tìm trên máy chủ, không phân biệt dấu; bấm tin mở đúng hội thoại; tab Tin nhắn có "Xem thêm"', async () => {
    enterCompany(channels());
    mockSearch.mockResolvedValue({
      hits: [{ message: { id: 'm9', conversationId: 'kt', senderId: 's1', senderName: 'Chị Lan', kind: 'text', body: 'Gửi anh THÔNG BÁO công nợ', attachments: [], isDeleted: false, createdAt: '2026-12-20T09:00:00Z' }, conversation: { id: 'kt', kind: 'direct', title: 'Kế toán – Công nợ' } }],
      hasMore: true,
      nextBefore: 'm9',
    });
    mockSearchFiles.mockResolvedValue({
      hits: [{ conversation: { id: 'main', kind: 'direct', title: 'Chị Lan' }, messageId: 'm7', senderId: 'me', senderType: 'customer', senderName: 'Nguyễn Hùng', createdAt: '2026-12-20T09:00:00Z', attachment: { id: 'f1', fileName: 'Thong_Bao_No.pdf', contentType: 'application/pdf', sizeBytes: 4096, isImage: false } }],
      hasMore: false,
    });
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} />);
    await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho');
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm kiếm hội thoại, đơn hàng' }), { target: { value: 'thong bao' } });
    const tabs = within(screen.getByRole('tablist', { name: 'Kết quả tìm kiếm' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Tất cả', 'Liên hệ', 'Tin nhắn', 'File']);
    const mark = await screen.findByText('THÔNG BÁO', {}, { timeout: 3000 });
    expect(mockSearch).toHaveBeenCalledWith('thong bao', null, 20);
    expect(mark.closest('button')?.textContent).toContain('Chị Lan: Gửi anh');
    await waitFor(() => expect(screen.getByText(/4 KB · Bạn · Chị Lan/)).toBeTruthy());
    expect(mockSearchFiles).toHaveBeenCalledWith('thong bao', 30);
    fireEvent.click(screen.getByRole('tab', { name: 'Tin nhắn' }));
    expect(await screen.findByRole('button', { name: 'Xem thêm' }, { timeout: 3000 })).toBeTruthy();
    fireEvent.click((await screen.findByText('THÔNG BÁO', {}, { timeout: 3000 })).closest('button') as HTMLElement);
    expect(await screen.findByText('Đang mở kt')).toBeTruthy();
  });
});

/** Cấu hình "Giao diện" thật của SAVINA (24/12) đã dựng như `uiThemeCss` (rút gọn các biến cần kiểm). */
const SAVINA_THEME = { vars: { '--ept-accent': '#8eceff', '--ept-accent-strong': '#7db5e0', '--ept-primary-100': '#edf7ff', '--ept-primary-900': '#395266', '--ept-primary-contrast': '#18181b', '--ept-info-500': '#004f8b', '--ept-bg': '#eef6fb', '--ept-neutral-100': '#f3f4f6' }, fonts: [], flags: ['accent', 'c-primary'] };
const shellEl = () => document.querySelector('[data-cx-shell]') as HTMLElement;
const cssVar = (el: HTMLElement, name: string) => el.style.getPropertyValue(name).trim();

describe('Vỏ cổng khách: giao diện theo công ty (24/12)', () => {
  beforeEach(() => {
    forgetPortalThemes();
    jest.clearAllMocks();
    localStorage.clear();
    accountApi.me.mockResolvedValue(null);
  });

  it('doanh nghiệp đã chỉnh giao diện trong ERP: vỏ khách dùng đúng biến của công ty (màu nhấn, nền), phần còn lại mặc định ERP', async () => {
    enterCompany(channels());
    customerApi.portal.mockResolvedValue({ tenantCode: 'abc', tenantName: 'ABC Logistics', theme: SAVINA_THEME });
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} />);
    expect(await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho')).toBeTruthy();
    await waitFor(() => expect(cssVar(shellEl(), '--ept-accent')).toBe('#8eceff'));
    expect(cssVar(shellEl(), '--ept-bg')).toBe('#eef6fb');
    expect(cssVar(shellEl(), '--ept-info-500')).toBe('#004f8b');
    // Biến công ty không đổi thì giữ mặc định ERP.
    expect(cssVar(shellEl(), '--ept-danger-500')).toBe('#dc2626');
    expect(customerApi.portal).toHaveBeenCalledWith('abc');
  });

  it('công ty chưa đổi giao diện (hoặc máy chủ cũ không trả theme): mặc định ERP, màu nhấn vàng', async () => {
    enterCompany(channels());
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} />);
    expect(await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho')).toBeTruthy();
    expect(cssVar(shellEl(), '--ept-accent')).toBe('#ffc90a');
    expect(cssVar(shellEl(), '--ept-primary-contrast')).toBe('#18181b');
  });

  it('vùng Cá nhân dùng mặc định ERP dù doanh nghiệp đang mở có giao diện riêng; về Công việc thì lại màu công ty', async () => {
    enterCompany(channels());
    customerApi.portal.mockResolvedValue({ tenantCode: 'abc', tenantName: 'ABC Logistics', theme: SAVINA_THEME });
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} slots={{ personalSpace: <p>Vùng cá nhân</p> }} />);
    expect(await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho')).toBeTruthy();
    await waitFor(() => expect(cssVar(shellEl(), '--ept-accent')).toBe('#8eceff'));
    fireEvent.click(screen.getByRole('tab', { name: /Cá nhân/ }));
    expect(await screen.findByText('Vùng cá nhân')).toBeTruthy();
    expect(cssVar(shellEl(), '--ept-accent')).toBe('#ffc90a');
    expect(shellEl().getAttribute('data-cx-theme')).toBe('default');
    fireEvent.click(screen.getByRole('tab', { name: /Công việc/ }));
    expect(cssVar(shellEl(), '--ept-accent')).toBe('#8eceff');
  });

  it('danh sách doanh nghiệp (chưa mở công ty nào): vỏ mặc định ERP, ô logo mỗi dòng theo màu nhấn riêng của công ty đó', async () => {
    accountApi.me.mockResolvedValue(account([company('savina', 'SAVINA', { accent: '#8eceff' }), company('poso', 'POSOTEC', { accent: null })]));
    render(<CustomerPortalApp view="home" navigate={jest.fn()} />);
    const savina = await screen.findByRole('button', { name: 'SAVINA, 1 tin chưa đọc' });
    expect(cssVar(shellEl(), '--ept-accent')).toBe('#ffc90a');
    const tile = savina.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(tile.textContent).toBe('SA');
    // Tông nhạt (bậc 100) và đậm (bậc 900) của #8eceff, như ramp của uiThemeCss.
    expect(tile.style.background).toBe('rgb(237, 247, 255)');
    expect(tile.style.color).toBe('rgb(57, 82, 102)');
    const poso = screen.getByRole('button', { name: 'POSOTEC, 1 tin chưa đọc' }).querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(poso.style.background).toBe('');
    expect(customerApi.portal).not.toHaveBeenCalled();
  });
});

describe('Vỏ cổng khách: danh sách kênh (mẫu màn 3), menu ＋, tab', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    accountApi.me.mockResolvedValue(null);
  });

  it('kênh chính mang tên doanh nghiệp + nhãn "Kênh chính"; nhóm khách làm trưởng có "Nhóm của tôi"; thanh tiêu đề trắng mang tên doanh nghiệp (không dòng phụ thừa), tab đủ 4 mục', async () => {
    enterCompany(channels());
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} />);
    expect(await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho')).toBeTruthy();
    const main = screen.getByRole('button', { name: /^ABC Logistics/ });
    expect(within(main).getByText('Kênh chính')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /^Nhóm nội bộ Minh Phát/ })).getByText('Nhóm của tôi')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /^Kế toán – Công nợ/ })).queryByText('Kênh chính')).toBeNull();
    expect(screen.queryByText('ERP Connect')).toBeNull();
    expect(screen.getAllByText('ABC Logistics').length).toBeGreaterThanOrEqual(2);
    expect(nav().getAllByRole('button').map((b) => b.textContent?.replace(/\d+/g, '').trim())).toEqual(['Chat', 'Đơn hàng', 'Danh bạ', 'Cài đặt']);
    expect(nav().getByRole('button', { name: /Chat/ }).getAttribute('aria-current')).toBe('page');
  });

  it('＋: "Nhắn nhân viên…" mở danh sách nhân viên đã trao đổi; mục cắm thêm (Tạo nhóm, Mời đồng nghiệp) nhận ngữ cảnh doanh nghiệp', async () => {
    enterCompany(channels());
    const created: string[] = [];
    render(
      <CustomerPortalApp
        view="chat"
        tenantCode="abc"
        navigate={jest.fn()}
        slots={{ extraNewMenuItems: [{ key: 'group', label: 'Tạo nhóm', onSelect: (portal) => created.push(`group:${portal.tenantCode}`) }, { key: 'invite', label: 'Mời đồng nghiệp', onSelect: (portal) => created.push(`invite:${portal.conversations.length}`) }] }}
      />,
    );
    await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho');
    fireEvent.click(screen.getByRole('button', { name: 'Tạo mới' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Nhắn nhân viên…', 'Tạo nhóm', 'Mời đồng nghiệp']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Tạo nhóm/ }));
    expect(created).toEqual(['group:abc']);
    fireEvent.click(screen.getByRole('button', { name: 'Tạo mới' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Nhắn nhân viên/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Chọn nhân viên để nhắn' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Anh Hùng/ }));
    expect(await screen.findByText('Đang mở g1')).toBeTruthy();
  });

  it('chuyển tab: Đơn hàng (chỗ cắm), Danh bạ (nhân viên + Đồng nghiệp + Bạn bè; bấm thì mở hội thoại), Cá nhân (chỗ cắm, có sẵn trang trống)', async () => {
    enterCompany(channels());
    function Orders() {
      const portal = useCustomerPortal();
      return <p>Đơn của {portal.tenantCode}</p>;
    }
    const { rerender } = render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} slots={{ ordersTab: <Orders />, colleaguesSection: <p>Đồng nghiệp W3</p>, friendsSection: <p>Bạn bè W7</p> }} />);
    await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho');
    fireEvent.click(nav().getByRole('button', { name: /Đơn hàng/ }));
    expect(await screen.findByText('Đơn của abc')).toBeTruthy();
    fireEvent.click(nav().getByRole('button', { name: /Danh bạ/ }));
    expect(screen.getByRole('heading', { name: 'Nhân viên ABC Logistics' })).toBeTruthy();
    expect(screen.getByText('Đồng nghiệp W3')).toBeTruthy();
    expect(screen.getByText('Bạn bè W7')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nhắn tin Chị Lan' }));
    expect(await screen.findByText('Đang mở main')).toBeTruthy();
    expect(nav().getByRole('button', { name: /Chat/ }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại danh sách' }));
    fireEvent.click(screen.getByRole('tab', { name: /Cá nhân/ }));
    expect(screen.getByText('Bạn bè, nhóm, sự kiện, nhật ký')).toBeTruthy();
    rerender(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} slots={{ personalSpace: <p>Bạn bè, nhóm, nhật ký</p> }} />);
    expect(screen.getByText('Bạn bè, nhóm, nhật ký')).toBeTruthy();
  });

  it('Cài đặt của khách chưa có tài khoản: có "Tạo tài khoản" (chỗ cắm của phần tài khoản), không có "Xoá tài khoản"', async () => {
    enterCompany(channels());
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} slots={{ claimAccountPanel: <p>Biểu mẫu tạo tài khoản</p> }} />);
    await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho');
    fireEvent.click(nav().getByRole('button', { name: /Cài đặt/ }));
    expect(screen.queryByRole('button', { name: /Xoá tài khoản/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Tạo tài khoản/ }));
    expect(screen.getByText('Biểu mẫu tạo tài khoản')).toBeTruthy();
  });

  it('đổi ngôn ngữ sang English: thanh tab và tiêu đề đổi chữ; có tài khoản thì lưu vào tài khoản', async () => {
    accountApi.me.mockResolvedValue(account([company('abc', 'ABC Logistics')]));
    enterCompany(channels());
    render(<CustomerPortalApp view="chat" tenantCode="abc" navigate={jest.fn()} />);
    await screen.findByText('Chị Lan: Đơn SO-1042 đã xuất kho');
    fireEvent.click(nav().getByRole('button', { name: /Cài đặt/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Ngôn ngữ: Tiếng Việt/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    await waitFor(() => expect(accountApi.updateProfile).toHaveBeenCalledWith({ language: 'en' }));
    expect(nav().getByRole('button', { name: /Orders/ })).toBeTruthy();
    expect(nav().getByRole('button', { name: /Contacts/ })).toBeTruthy();
    expect(localStorage.getItem('connect.lang')).toBe('en');
  });
});

describe('Hàm của vỏ', () => {
  it('tên và nhãn kênh; nhân viên đã trao đổi (1-1 trước nhóm, không trùng, không gồm khách)', () => {
    const [main, kt, group] = channels();
    expect(channelName(main as never, 'ABC Logistics')).toBe('ABC Logistics');
    expect(channelName(kt as never, 'ABC Logistics')).toBe('Kế toán – Công nợ');
    expect([channelTag(main as never), channelTag(kt as never), channelTag(group as never)]).toEqual(['main', null, 'mine']);
    expect(channelTag({ ...group, myRole: 'member' } as never)).toBeNull();
    expect(knownStaff(channels() as never)).toEqual([
      { id: 's2', name: 'Anh Hùng', conversationId: 'g1' },
      { id: 's1', name: 'Chị Lan', conversationId: 'main' },
    ]);
  });

  it('từ điển: thay biến, thiếu bản dịch thì dùng tiếng Việt', () => {
    expect(cxT('vi', 'shell.noMatch', { q: 'abc' })).toBe('Không thấy cuộc trò chuyện nào khớp “abc”.');
    expect(cxT('en', 'tab.orders')).toBe('Orders');
    expect(cxT('en', 'settings.language', { lang: 'English' })).toBe('Language: English');
  });
});
