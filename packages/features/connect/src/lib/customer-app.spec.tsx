/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomerPortalApp, deviceKind, openAppHref, previewText, sortConversations } from './customer-app';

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
jest.mock('./connect-api', () => ({
  ConnectApiError: class extends Error {},
  createBackend: jest.fn(),
  createGroupApi: () => ({ avatarUrl: () => Promise.reject(new Error('404')) }),
  customerApi: { portal: jest.fn(), startGuest: jest.fn(), me: jest.fn(), refresh: jest.fn(), staffAvatar: jest.fn() },
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { customerApi, createBackend } = require('./connect-api') as { customerApi: { portal: jest.Mock; startGuest: jest.Mock; me: jest.Mock }; createBackend: jest.Mock };

const info = (over: Record<string, unknown> = {}) => ({
  tenantCode: 'cty-a', tenantName: 'Công ty A', logoUrl: null, channels: { zalo: false }, captchaSiteKey: null,
  invitation: { kind: 'tenant', label: 'Anh Nam', inviteeName: 'Anh Nam', prepared: true, inviterName: 'Hồ Thọ' },
  app: { name: 'SVN ERP', iosUrl: 'https://apps.apple.com/vn/app/svn-erp/id1', androidUrl: 'https://play.google.com/store/apps/details?id=x', androidPackage: 'com.savina.enterprise.platform' },
  ...over,
});

describe('Trang đích của khách (link/QR)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete (window as unknown as { turnstile?: unknown }).turnstile;
  });

  it('máy tính: "Trò chuyện với <nhân viên>" + tên doanh nghiệp, QR để quét bằng điện thoại, "Chat trên trình duyệt" mở ô Bắt đầu chat (không Turnstile thì không gửi token)', async () => {
    customerApi.portal.mockResolvedValue(info());
    customerApi.startGuest.mockResolvedValue({});
    const navigate = jest.fn();
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={navigate} />);
    expect(await screen.findByRole('heading', { name: 'Trò chuyện với Hồ Thọ' })).toBeTruthy();
    expect(screen.getAllByText('Công ty A').length).toBeGreaterThan(0);
    expect(screen.getByText('App Store')).toBeTruthy();
    expect(screen.getByText('CH Play')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bắt đầu chat' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat trên trình duyệt' }));
    const start = await screen.findByRole('button', { name: 'Bắt đầu chat' });
    expect(screen.queryByTestId('turnstile')).toBeNull();
    fireEvent.click(start);
    await waitFor(() => expect(customerApi.startGuest).toHaveBeenCalledWith({ tenantCode: 'cty-a', invitationCode: 'code', displayName: 'Anh Nam' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/cty-a'));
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

  it('điện thoại Android: hiện Tải app (CH Play), Mở app, Chat tạm trên trình duyệt', async () => {
    const ua = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile');
    customerApi.portal.mockResolvedValue(info());
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={jest.fn()} />);
    const download = await screen.findByRole('link', { name: /Tải app SVN ERP/ });
    expect(download.getAttribute('href')).toBe('https://play.google.com/store/apps/details?id=x');
    expect(screen.getByRole('link', { name: /Đã có app\? Mở app/ }).getAttribute('href')).toMatch(/^intent:\/\/.+package=com\.savina\.enterprise\.platform;/);
    fireEvent.click(screen.getByRole('button', { name: 'Chat tạm trên trình duyệt' }));
    expect(await screen.findByRole('button', { name: 'Bắt đầu chat' })).toBeTruthy();
    ua.mockRestore();
  });

  it('có khoá Turnstile: nút khoá tới khi có token, rồi gửi token cho máy chủ; token hết hạn thì khoá lại', async () => {
    let callbacks: { callback: (t: string) => void; 'expired-callback': () => void } | undefined;
    (window as unknown as { turnstile: unknown }).turnstile = {
      render: (_el: HTMLElement, options: { callback: (t: string) => void; 'expired-callback': () => void }) => {
        callbacks = options;
        return 'w1';
      },
      remove: jest.fn(),
    };
    customerApi.portal.mockResolvedValue(info({ captchaSiteKey: '0xSITE' }));
    customerApi.startGuest.mockResolvedValue({});
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="code" navigate={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Chat trên trình duyệt' }));
    const start = (await screen.findByRole('button', { name: 'Bắt đầu chat' })) as HTMLButtonElement;
    await waitFor(() => expect(callbacks).toBeDefined());
    expect(start.disabled).toBe(true);
    act(() => callbacks?.callback('tok-123'));
    expect(start.disabled).toBe(false);
    act(() => callbacks?.['expired-callback']());
    expect(start.disabled).toBe(true);
    act(() => callbacks?.callback('tok-456'));
    fireEvent.click(start);
    await waitFor(() => expect(customerApi.startGuest).toHaveBeenCalledWith(expect.objectContaining({ captchaToken: 'tok-456' })));
  });

  it('link hết hạn: báo ngắn, không có nút bắt đầu', async () => {
    customerApi.portal.mockResolvedValue(info({ invitation: null }));
    render(<CustomerPortalApp view="invite" tenantCode="cty-a" invitationCode="x" navigate={jest.fn()} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bắt đầu chat' })).toBeNull();
  });
});

const conversation = (over: Record<string, unknown>) => ({
  id: 'c1', kind: 'direct', title: null, peerUserId: 's1', memberIds: [], memberCount: 2, myRole: 'member', muted: false, pinnedAt: null, unreadCount: 0, unreadMentionCount: 0, avatarVersion: null,
  lastMessage: null, lastMessageAt: '2026-12-20T09:00:00Z', createdAt: '2026-12-01T00:00:00Z', people: [{ id: 'me', type: 'customer', displayName: 'Anh Nam' }, { id: 's1', type: 'staff', displayName: 'Hồ Thọ' }], ...over,
});
const last = (senderId: string, excerpt: string, extra: Record<string, unknown> = {}) => ({ id: 'x', senderId, kind: 'text', excerpt, attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: '2026-12-20T09:00:00Z', ...extra });

describe('Cổng khách: danh sách hội thoại như chat nội bộ', () => {
  beforeEach(() => jest.clearAllMocks());

  it('xem trước tin: "Bạn: …" cho tin của mình, "<Tên>: …" cho người khác, ảnh/tệp/thu hồi có chữ rõ', () => {
    expect(previewText(conversation({ lastMessage: last('me', 'Cảm ơn em') }) as never, 'me')).toBe('Bạn: Cảm ơn em');
    expect(previewText(conversation({ lastMessage: last('s1', 'Em gửi báo giá') }) as never, 'me')).toBe('Hồ Thọ: Em gửi báo giá');
    expect(previewText(conversation({ lastMessage: last('s1', '', { hasImage: true, attachmentCount: 1 }) }) as never, 'me')).toBe('Hồ Thọ: [Hình ảnh]');
    expect(previewText(conversation({ lastMessage: last('s1', 'x', { isDeleted: true }) }) as never, 'me')).toBe('Hồ Thọ: Tin nhắn đã được thu hồi');
    expect(previewText(conversation({}) as never, 'me')).toBe('Chưa có tin nhắn');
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
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm cuộc trò chuyện' }), { target: { value: 'phuc thinh' } });
    expect(screen.queryByText('Hồ Thọ: Em gửi báo giá')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Nhóm Phúc Thịnh/ }));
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
