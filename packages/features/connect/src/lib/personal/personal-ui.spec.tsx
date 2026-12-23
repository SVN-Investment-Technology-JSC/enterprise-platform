/** @jest-environment jsdom */
import { CONNECT_PERSONAL_PRIVACY_NOTE, type ConnectPersonalHome } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FriendsSection } from './friends-section';
import { PersonalSpace } from './personal-space';
import { PersonalInviteLanding } from './personal-invite';
import { customerFetch, setCustomerChatBearer } from '../connect-api';

jest.mock('../ui-parts', () => {
  const actual = jest.requireActual('../ui-parts');
  return { ...actual, useQr: (value?: string) => (value ? `data:image/png;base64,${encodeURIComponent(value)}` : undefined), copyText: jest.fn(async () => true) };
});
jest.mock('../connect-realtime', () => ({ useConnectRealtime: () => undefined }));
jest.mock('../connect-thread', () => ({ ConnectThread: ({ conversation }: { conversation: { title: string | null } }) => <div>Khung chat: {conversation.title}</div> }));

type Route = (url: string, method: string, body: unknown, headers: Record<string, string>) => unknown;
function mockFetch(route: Route) {
  const calls: Array<{ url: string; method: string; body: unknown; headers: Record<string, string> }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, method, body, headers });
    const value = route(url, method, body, headers);
    if (value instanceof Error) return { ok: false, status: 404, json: async () => ({ message: value.message }) } as Response;
    return { ok: true, status: value === undefined ? 204 : 200, json: async () => value } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

const session = { profile: { id: 'me', displayName: 'Nguyễn Hùng', tenantCode: 'ca-nhan', tenantName: 'Cá nhân', verification: 'verified', logoUrl: null, phoneMasked: '' }, csrfToken: 'x', accessExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), joinedConversationId: null, accessToken: 'cx1.personal', settings: { relayTtlDays: 7, relayFileMaxMb: 50, diaryMaxImages: 9, diaryImageMaxMb: 10, groupMaxMembers: 200 } };
const home: ConnectPersonalHome = {
  me: { id: 'me', displayName: 'Nguyễn Hùng', avatarUrl: null },
  chats: [
    { conversationId: 'g1', kind: 'group', title: 'Gia đình Hùng', memberCount: 6, friendId: null, avatarUrl: null, lastMessagePreview: 'Mẹ: Chủ nhật về ăn cơm nhé', lastMessageAt: null, unread: 3, upcomingEvent: null, readOnly: false },
    { conversationId: 'g2', kind: 'group', title: 'Lớp 12A – K2005', memberCount: 32, friendId: null, avatarUrl: null, lastMessagePreview: null, lastMessageAt: null, unread: 9, upcomingEvent: { title: 'Gặp mặt lớp', date: '2027-02-24', icon: '🎉' }, readOnly: false },
    { conversationId: 'd1', kind: 'friend', title: 'Trần Lan', memberCount: 2, friendId: 'lan', avatarUrl: null, lastMessagePreview: 'Hẹn mai nhé', lastMessageAt: null, unread: 0, upcomingEvent: null, readOnly: false },
  ],
  unreadTotal: 12, incomingRequests: 1, friendCount: 4, relayTtlDays: 7,
};

describe('W7 · vùng Cá nhân (mẫu màn 19)', () => {
  afterEach(() => setCustomerChatBearer(null));

  it('danh sách như mẫu: tên + "6 người", xem trước, sự kiện sắp tới, số chưa đọc, nút "＋ Tạo nhóm / Mời bạn bè", câu cam kết; lọc theo ô tìm', async () => {
    const calls = mockFetch((url) => {
      if (url.endsWith('/personal/session')) return session;
      if (url.endsWith('/personal/home')) return home;
      return undefined;
    });
    const { rerender } = render(<PersonalSpace />);
    expect(await screen.findByText('Gia đình Hùng')).toBeTruthy();
    expect(screen.getByText('6 người')).toBeTruthy();
    expect(screen.getByText('Mẹ: Chủ nhật về ăn cơm nhé')).toBeTruthy();
    expect(screen.getByText('🎉 Sự kiện: Gặp mặt lớp 24/02')).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();
    expect(screen.getByText('＋ Tạo nhóm / Mời bạn bè')).toBeTruthy();
    expect(screen.getByText(CONNECT_PERSONAL_PRIVACY_NOTE)).toBeTruthy();
    // Thẻ cá nhân đi bằng Bearer, không cookie (không đè phiên doanh nghiệp).
    const homeCall = calls.find((c) => c.url.endsWith('/personal/home'));
    expect(homeCall?.headers.authorization).toBe('Bearer cx1.personal');
    rerender(<PersonalSpace query="lop" />);
    expect(screen.queryByText('Gia đình Hùng')).toBeNull();
    expect(screen.getByText('Lớp 12A – K2005')).toBeTruthy();
  });

  it('đang mở vùng cá nhân: lõi chat dùng thẻ cá nhân; route tài khoản vẫn đi bằng cookie', async () => {
    mockFetch((url) => (url.endsWith('/personal/session') ? session : url.endsWith('/personal/home') ? home : undefined));
    render(<PersonalSpace />);
    await screen.findByText('Gia đình Hùng');
    const calls = mockFetch(() => ({}));
    await customerFetch('/api/connect/v1/chat/conversations', { method: 'GET' });
    await customerFetch('/api/connect/v1/account/me', { method: 'GET' });
    expect((calls[0].headers as Record<string, string>).authorization).toBe('Bearer cx1.personal');
    expect((calls[1].headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('mở chat bạn bè: khung chat dùng lại ConnectThread, tiêu đề là tên bạn, có ghi chú "chỉ lưu điện thoại"', async () => {
    mockFetch((url) => {
      if (url.endsWith('/personal/session')) return session;
      if (url.endsWith('/personal/home')) return home;
      if (url.endsWith('/chat/conversations/d1')) return { id: 'd1', kind: 'group', title: null, lastMessageAt: null };
      return undefined;
    });
    render(<PersonalSpace />);
    fireEvent.click(await screen.findByText('Trần Lan'));
    expect(await screen.findByText('Khung chat: Trần Lan')).toBeTruthy();
    expect(screen.getByText(/Tệp và ảnh chỉ lưu trên điện thoại/)).toBeTruthy();
  });

  it('chưa đăng nhập tài khoản: lời nhắc đăng nhập', async () => {
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 401, json: async () => ({ message: 'Phiên đã hết hạn.' }) })) as unknown as typeof fetch;
    jest.resetModules();
    const { PersonalSpace: Fresh } = await import('./personal-space');
    render(<Fresh />);
    expect(await screen.findByText(/Đăng nhập tài khoản để dùng vùng Cá nhân/)).toBeTruthy();
  });
});

describe('W7 · Danh bạ › Bạn bè', () => {
  it('lời mời [Đồng ý] [Từ chối], bạn bè, thêm bạn bằng số', async () => {
    const calls = mockFetch((url, method) => {
      if (url.endsWith('/personal/session')) return session;
      if (url.endsWith('/personal/friends') && method === 'GET') return { friends: [{ id: 'lan', displayName: 'Trần Lan', avatarUrl: null, since: '2026-12-02T00:00:00.000Z', conversationId: 'd1' }], incoming: [{ id: 'r1', direction: 'incoming', person: { id: 'nam', displayName: 'Hoàng Nam', avatarUrl: null }, via: 'phone', message: null, createdAt: '2026-12-02T00:00:00.000Z' }], outgoing: [], blocked: [] };
      if (url.endsWith('/friends/requests/r1/accept')) return { friends: [], incoming: [], outgoing: [], blocked: [] };
      if (url.endsWith('/personal/friends/requests') && method === 'POST') return { status: 'sent' };
      return undefined;
    });
    render(<FriendsSection />);
    expect(await screen.findByText('Hoàng Nam')).toBeTruthy();
    expect(screen.getByText('Trần Lan')).toBeTruthy();
    fireEvent.click(screen.getByText('Đồng ý'));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/friends/requests/r1/accept') && c.method === 'POST')).toBe(true));
    fireEvent.click(screen.getByText('＋ Thêm bạn'));
    fireEvent.change(screen.getByLabelText('Số điện thoại của bạn bè'), { target: { value: '0901 234 567' } });
    fireEvent.click(screen.getByText('Gửi lời mời kết bạn'));
    expect(await screen.findByText('Đã gửi lời mời kết bạn.')).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith('/personal/friends/requests'))?.body).toEqual({ phone: '0901 234 567' });
  });
});

describe('W7 · lời mời nhóm cá nhân (mẫu màn 21)', () => {
  it('đã đăng nhập: "Được mời bởi …", "Xin tham gia" → chờ duyệt', async () => {
    const calls = mockFetch((url) => {
      if (url.includes('/personal/invite-preview')) return { kind: 'group', title: 'Lớp 12A – K2005', memberCount: 32, inviterName: 'Nguyễn Hùng', inviterRoleLabel: 'Quản trị viên nhóm', code: 'L12A-5Q9X', requireApproval: true };
      if (url.endsWith('/account/me')) return { account: { displayName: 'Vũ Mai' }, companies: [], privacy: {}, terms: {}, canResetPasswordWithoutCurrent: false, personalEnabled: false };
      if (url.endsWith('/personal/invites/accept')) return { kind: 'group', conversationId: null, pending: true };
      return undefined;
    });
    render(<PersonalInviteLanding invitationCode="L12A-5Q9X" navigate={() => undefined} />);
    expect(await screen.findByText('Được mời bởi Nguyễn Hùng')).toBeTruthy();
    expect(screen.getByText('32 thành viên')).toBeTruthy();
    expect(screen.getByText('Quản trị viên nhóm · mã L12A-5Q9X')).toBeTruthy();
    fireEvent.click(await screen.findByText('Xin tham gia'));
    expect(await screen.findByText(/Quản trị viên nhóm sẽ duyệt/)).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith('/personal/invites/accept'))?.body).toEqual({ code: 'L12A-5Q9X', via: 'code' });
  });
});
