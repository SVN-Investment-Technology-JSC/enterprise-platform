/** @jest-environment jsdom */
import { CONNECT_PARTNER_ERRORS, type PartnerConversation } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { currentCustomerApiBridge, customerFetch, partnerUrl, pushCustomerApiBridge } from './connect-api';
import { CUSTOMER_TAG, partnerChatListItem } from './chat-list';
import { erpAcceptHref } from './customer-app';
import { resetPartnerCacheForTest } from './partner-api';
import { PartnerAcceptPage, PartnerChatThread, PartnerJoinDialog, PartnerScope, partnerJoinTarget, readPendingAccept } from './partner-chat';

jest.mock('./connect-realtime', () => ({ CUSTOMER_TYPING_TTL_MS: 5_000, useConnectRealtime: () => undefined, useCustomerTyping: () => undefined, sendCustomerTyping: () => undefined }));
jest.mock('./customer-notify', () => ({ closeConversationNotifications: () => Promise.resolve() }));

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe = jest.fn();
    disconnect = jest.fn();
  };
});

const CONV = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';

type Route = (url: string, method: string, body: unknown) => { status?: number; body?: unknown } | unknown;
function mockFetch(route: Route) {
  const calls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, method, body, headers: new Headers(init?.headers) });
    const value = route(url, method, body) as { status?: number; body?: unknown } | undefined;
    const status = value && typeof value === 'object' && 'status' in value ? (value.status as number) : value === undefined ? 204 : 200;
    const payload = value && typeof value === 'object' && 'status' in value ? value.body : value;
    const response = { ok: status < 400, status, json: async () => payload, clone: () => response } as unknown as Response;
    return response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => {
  resetPartnerCacheForTest();
  window.sessionStorage.clear();
  document.cookie = 'ep_csrf=csrf-erp; path=/';
});

describe('Cầu nối API khách trong ERP', () => {
  it('khi mở cầu nối: route khách trong danh sách cho phép đi /partner/<mã-dn>/... bằng phiên ERP (x-csrf-token); route khác giữ nguyên; đóng thì về như cũ', async () => {
    const calls = mockFetch(() => ({}));
    expect(partnerUrl('cty-b', '/api/connect/v1/chat/conversations?x=1')).toBe('/api/platform/v1/connect/partner/cty-b/chat/conversations?x=1');
    expect(partnerUrl('cty-b', '/api/connect/v1/account/me')).toBe('/api/connect/v1/account/me');
    const close = pushCustomerApiBridge('cty-b', 'https://connect.svndts.com');
    expect(currentCustomerApiBridge()).toBe('cty-b');
    await customerFetch('/api/connect/v1/chat/conversations/abc/messages', { method: 'POST', body: '{"body":"x"}' });
    expect(calls[0].url).toBe('/api/platform/v1/connect/partner/cty-b/chat/conversations/abc/messages');
    expect(calls[0].headers.get('x-csrf-token')).toBe('csrf-erp');
    expect(calls[0].headers.get('x-connect-csrf')).toBeNull();
    close();
    expect(currentCustomerApiBridge()).toBeNull();
    await customerFetch('/api/connect/v1/chat/conversations', { method: 'GET' });
    expect(calls[1].url).toBe('/api/connect/v1/chat/conversations');
  });

  it('PartnerScope mở cầu nối TRƯỚC khi dựng nội dung (thành phần con gọi API ngay khi dựng vẫn đi đúng doanh nghiệp)', async () => {
    mockFetch((url) => (url.endsWith('/capabilities') ? { portalOrigin: 'https://connect.svndts.com' } : undefined));
    const seen: Array<string | null> = [];
    function Child() {
      useEffect(() => {
        seen.push(currentCustomerApiBridge());
      }, []);
      return <span>con</span>;
    }
    const view = render(<PartnerScope tenantCode="cty-b"><Child /></PartnerScope>);
    expect(await screen.findByText('con')).toBeTruthy();
    expect(seen).toEqual(['cty-b']);
    view.unmount();
    expect(currentCustomerApiBridge()).toBeNull();
  });
});

describe('Trang nhận lời mời bằng tài khoản ERP', () => {
  it('đọc phần #, hỏi "Tham gia <doanh nghiệp>", bấm thì vào và mở đúng hội thoại trong khung Tin nhắn', async () => {
    window.history.replaceState(null, '', `/connect/nhan-loi-moi#cty-b/chung/AbCdEf123456/qr`);
    const calls = mockFetch((url, method) => {
      if (url.includes('/partner/preview')) return { tenantCode: 'cty-b', tenantName: 'Công ty B', invitation: { kind: 'tenant', label: 'QR', inviterName: null, requireApproval: false }, member: false, displayName: 'Hồ Thọ' };
      if (url.endsWith('/partner/join') && method === 'POST') return { tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: CONV, directConversationId: CONV, pending: false, pendingKind: null, customerId: 'k1', created: true };
      return undefined;
    });
    const navigate = jest.fn();
    render(<PartnerAcceptPage navigate={navigate} />);
    expect(await screen.findByText('Tham gia Công ty B')).toBeTruthy();
    expect(screen.getByText('Bằng tài khoản ERP: Hồ Thọ')).toBeTruthy();
    expect(calls[0].url).toBe('/api/platform/v1/connect/partner/preview?tenantCode=cty-b&invitationCode=AbCdEf123456');
    fireEvent.click(screen.getByRole('button', { name: 'Tham gia' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(`/dashboard#chat/khach/p~cty-b~${CONV}`));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ tenantCode: 'cty-b', invitationCode: 'AbCdEf123456', via: 'qr' });
  });

  it('chưa đăng nhập ERP → sang trang đăng nhập (quay lại trang này), lời mời nhớ trong phiên; link sai thì báo', async () => {
    window.history.replaceState(null, '', `/connect/nhan-loi-moi#cty-b/moi/AbCdEf123456`);
    mockFetch(() => ({ status: 401, body: { message: 'Vui lòng đăng nhập.' } }));
    const navigate = jest.fn();
    render(<PartnerAcceptPage navigate={navigate} />);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/login?next=%2Fconnect%2Fnhan-loi-moi'));
    expect(readPendingAccept('', window.sessionStorage)).toEqual({ tenantCode: 'cty-b', kind: 'moi', invitationCode: 'AbCdEf123456', via: 'link' });
    window.sessionStorage.clear();
    window.history.replaceState(null, '', `/connect/nhan-loi-moi#rac`);
    render(<PartnerAcceptPage navigate={navigate} />);
    expect(await screen.findByText('Link mời không hợp lệ')).toBeTruthy();
  });

  it('chờ duyệt (lời mời đồng nghiệp) thì hiện trạng thái, không mở chat', async () => {
    window.history.replaceState(null, '', `/connect/nhan-loi-moi#cty-b/moi/AbCdEf123456`);
    mockFetch((url) => {
      if (url.includes('/partner/preview')) return { tenantCode: 'cty-b', tenantName: 'Công ty B', invitation: { kind: 'colleague', label: 'Mời', inviterName: 'Lan', requireApproval: true }, member: false, displayName: 'Hồ Thọ' };
      return { tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: null, directConversationId: null, pending: true, pendingKind: 'colleague', customerId: 'k1', created: true };
    });
    const navigate = jest.fn();
    render(<PartnerAcceptPage navigate={navigate} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tham gia' }));
    expect(await screen.findByText('Đang chờ Công ty B duyệt.')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('Nhập link mời (tab Khách hàng)', () => {
  it('dán link cổng khách hoặc gõ mã → vào bằng tài khoản ERP; sai dạng thì báo; lỗi máy chủ (công ty mình) hiện đúng câu', async () => {
    const calls = mockFetch((url, _method, body) => {
      if ((body as { tenantCode?: string } | undefined)?.tenantCode === 'cty-a') return { status: 409, body: { code: CONNECT_PARTNER_ERRORS.ownCompany, message: 'Đây là lời mời của chính công ty bạn.' } };
      return { tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: CONV, directConversationId: CONV, pending: false, pendingKind: null, customerId: 'k1', created: true };
    });
    const onJoined = jest.fn();
    const onClose = jest.fn();
    render(<PartnerJoinDialog onClose={onClose} onJoined={onJoined} />);
    const input = screen.getByLabelText('Link hoặc mã mời');
    fireEvent.change(input, { target: { value: 'xin chào' } });
    fireEvent.click(screen.getByRole('button', { name: 'Vào' }));
    expect(await screen.findByText('Link hoặc mã mời không đúng.')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'https://connect.svndts.com/cty-a/chung/AbCdEf123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Vào' }));
    expect(await screen.findByText('Đây là lời mời của chính công ty bạn.')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'abc7k2q' } });
    fireEvent.click(screen.getByRole('button', { name: 'Vào' }));
    await waitFor(() => expect(onJoined).toHaveBeenCalled());
    expect(calls.at(-1)?.body).toEqual({ invitationCode: 'ABC-7K2Q', via: 'code' });
    expect(onClose).toHaveBeenCalled();
    expect(partnerJoinTarget(onJoined.mock.calls[0][0])).toBe(`#chat/khach/p~cty-b~${CONV}`);
  });
});

describe('Dòng tab Khách hàng của hội thoại mình là khách ở doanh nghiệp khác', () => {
  it('lẫn với khách khác: chỉ tên (kênh chính = tên doanh nghiệp, nhóm = tên nhóm), cùng nhãn như mọi dòng, mã dòng riêng', () => {
    const base = { id: CONV, kind: 'direct', title: null, isMainChannel: true, people: [], lastMessage: { senderId: 'k1', excerpt: 'Chào', kind: 'text', isDeleted: false, attachmentCount: 0 }, lastMessageAt: '2026-12-29T01:00:00.000Z', createdAt: '2026-12-29T00:00:00.000Z', unreadCount: 2, muted: false, tenantCode: 'cty-b', tenantName: 'Công ty B', customerId: 'k1' } as unknown as PartnerConversation;
    const direct = partnerChatListItem(base);
    expect(direct).toMatchObject({ id: `p~cty-b~${CONV}`, title: 'Công ty B', preview: 'Bạn: Chào', tag: CUSTOMER_TAG, kind: 'direct', unreadCount: 2, canAddToGroup: false });
    const group = partnerChatListItem({ ...base, kind: 'group', title: 'Dự án kho', isMainChannel: false } as PartnerConversation);
    expect(group).toMatchObject({ title: 'Dự án kho', kind: 'group', tag: CUSTOMER_TAG });
  });
});

describe('Cổng khách: nút "Vào bằng tài khoản ERP"', () => {
  it('trỏ về trang ERP nhận lời mời, giữ loại link và lối vào QR; không có ERP thì ẩn', () => {
    expect(erpAcceptHref('https://erp.svndts.com/', 'cty-b', 'AbCdEf123456', { pathname: '/cty-b/nhom/AbCdEf123456', search: '?v=qr' })).toBe('https://erp.svndts.com/connect/nhan-loi-moi#cty-b/nhom/AbCdEf123456/qr');
    expect(erpAcceptHref('https://erp.svndts.com', 'cty-b', 'AbCdEf123456', { pathname: '/cty-b/moi/AbCdEf123456', search: '' })).toBe('https://erp.svndts.com/connect/nhan-loi-moi#cty-b/moi/AbCdEf123456');
    expect(erpAcceptHref(undefined, 'cty-b', 'x', { pathname: '/', search: '' })).toBeNull();
  });
});

describe('Khung chat phía khách mở trong ERP', () => {
  it('mọi lời gọi của khung (tin, đã đọc, đang xem, ảnh, nhóm...) đi cầu nối partner/<mã-dn> bằng phiên ERP, không gọi API khách trực tiếp; menu ⋯ có Tạo nhóm, Mời đồng nghiệp', async () => {
    const conversation = { id: CONV, kind: 'direct', title: null, isMainChannel: true, peerUserId: 'staff-1', memberIds: ['k1', 'staff-1'], memberCount: 2, myRole: 'member', muted: false, pinnedAt: null, unreadCount: 1, unreadMentionCount: 0, lastMessage: null, lastMessageAt: null, createdAt: '2026-12-29T00:00:00Z', avatarVersion: null, people: [{ id: 'staff-1', type: 'staff', displayName: 'Chị Lan' }, { id: 'k1', type: 'customer', displayName: 'Hồ Thọ' }] };
    const message = { id: 'm1', conversationId: CONV, senderId: 'staff-1', senderType: 'staff', senderName: 'Chị Lan', kind: 'text', body: 'Chào anh Thọ', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: '2026-12-29T01:00:00Z', updatedAt: '', seq: 1 };
    const calls = mockFetch((url) => {
      if (url.endsWith('/connect/capabilities')) return { portalOrigin: 'https://connect.svndts.com' };
      if (url.endsWith('/partner/tenants')) return { tenants: [{ tenantCode: 'cty-b', tenantName: 'Công ty B', logoUrl: null, unread: 1, customerId: 'k1' }] };
      if (url.endsWith('/partner/cty-b/chat/conversations')) return { items: [conversation], unreadTotal: 1 };
      if (url.includes(`/partner/cty-b/chat/conversations/${CONV}/messages`)) return { conversation, messages: [message], hasMore: false, members: [], people: conversation.people, pins: [] };
      if (url.includes('/avatar')) return { status: 404, body: {} };
      return {};
    });
    render(<PartnerChatThread itemId={`p~cty-b~${CONV}`} onBack={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText('Chào anh Thọ')).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.url.includes(`/partner/cty-b/chat/conversations/${CONV}/read`))).toBe(true));
    expect(calls.filter((c) => c.url.startsWith('/api/connect/v1/'))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác hội thoại' }));
    expect(await screen.findByText('Tạo nhóm')).toBeTruthy();
    expect(screen.getByText('Mời đồng nghiệp')).toBeTruthy();
  });
});

describe('Họp online phía khách trong ERP (cầu nối)', () => {
  it('cấu hình, danh sách họp đi cầu nối partner/<mã-dn>/meetings; vào phòng / nhịp tim đi realtime-api connect-partner/<mã-dn>/calls bằng phiên ERP', async () => {
    const { customerMeetingsApi } = await import('./meetings/connect-meetings-api');
    const meetingId = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
    const calls = mockFetch((url) => (url.includes('/meetings/config') ? { enabled: true, customerCanCreate: false, maxScheduleDays: 30, defaultMinutes: 60 } : url.includes('/join') ? { ok: false, error: 'not_started', message: 'Chưa bắt đầu' } : { items: [] }));
    const close = pushCustomerApiBridge('cty-b');
    try {
      expect((await customerMeetingsApi.config()).enabled).toBe(true);
      expect(calls[0].url).toBe('/api/platform/v1/connect/partner/cty-b/meetings/config');
      await customerMeetingsApi.list(CONV);
      expect(calls[1].url).toBe(`/api/platform/v1/connect/partner/cty-b/meetings?conversationId=${CONV}`);
      await customerMeetingsApi.join(meetingId);
      expect(calls[2]).toMatchObject({ url: `/api/realtime/v1/connect-partner/cty-b/calls/meetings/${meetingId}/join`, method: 'POST' });
      expect(calls[2].headers.get('x-csrf-token')).toBe('csrf-erp');
      await customerMeetingsApi.heartbeat('call-1');
      expect(calls[3].url).toBe('/api/realtime/v1/connect-partner/cty-b/calls/call-1/heartbeat');
    } finally {
      close();
    }
    // Ngoài cầu nối (cổng khách): đường cũ của khách.
    await customerMeetingsApi.config();
    expect(calls.at(-1)?.url).toBe('/api/connect/v1/meetings/config');
  });

  it('khung chat phía khách: công ty bật họp thì có nút Họp online, mở danh sách họp của hội thoại ngay trong ERP', async () => {
    const conversation = { id: CONV, kind: 'direct', title: null, isMainChannel: true, peerUserId: 'staff-1', memberIds: ['k1', 'staff-1'], memberCount: 2, myRole: 'member', muted: false, pinnedAt: null, unreadCount: 0, unreadMentionCount: 0, lastMessage: null, lastMessageAt: null, createdAt: '2026-12-29T00:00:00Z', avatarVersion: null, people: [{ id: 'staff-1', type: 'staff', displayName: 'Chị Lan' }, { id: 'k1', type: 'customer', displayName: 'Hồ Thọ' }] };
    const calls = mockFetch((url) => {
      if (url.endsWith('/connect/capabilities')) return { portalOrigin: 'https://connect.svndts.com' };
      if (url.endsWith('/partner/tenants')) return { tenants: [{ tenantCode: 'cty-b', tenantName: 'Công ty B', logoUrl: null, unread: 0, customerId: 'k1' }] };
      if (url.endsWith('/partner/cty-b/chat/conversations')) return { items: [conversation], unreadTotal: 0 };
      if (url.includes(`/partner/cty-b/chat/conversations/${CONV}/messages`)) return { conversation, messages: [], hasMore: false, members: [], people: conversation.people, pins: [] };
      if (url.includes('/partner/cty-b/meetings/config')) return { enabled: true, customerCanCreate: false, maxScheduleDays: 30, defaultMinutes: 60, groupCallsEnabled: true };
      if (url.includes('/partner/cty-b/meetings')) return { items: [] };
      if (url.includes('/avatar')) return { status: 404, body: {} };
      return {};
    });
    render(<PartnerChatThread itemId={`p~cty-b~${CONV}`} onBack={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Họp online' }));
    await waitFor(() => expect(calls.some((c) => c.url === `/api/platform/v1/connect/partner/cty-b/meetings?conversationId=${CONV}`)).toBe(true));
    expect(document.querySelector('[data-partner-meeting="list"]')).toBeTruthy();
    expect(calls.filter((c) => c.url.startsWith('/api/connect/v1/'))).toEqual([]);
  });
});

describe('Trang nhận lời mời: dòng người mời', () => {
  it('hiện người mời và tên nhóm', async () => {
    const { partnerInviteLine } = await import('./partner-chat');
    expect(partnerInviteLine({ kind: 'colleague', inviterName: 'Nguyễn Văn B' })).toBe('Nguyễn Văn B mời bạn trò chuyện');
    expect(partnerInviteLine({ kind: 'group', label: 'Đơn hàng tháng 1', inviterName: 'Nguyễn Văn B' })).toBe('Nguyễn Văn B mời vào nhóm Đơn hàng tháng 1');
    expect(partnerInviteLine({ kind: 'group', label: 'Đơn hàng tháng 1' })).toBe('Vào nhóm Đơn hàng tháng 1');
    expect(partnerInviteLine({ kind: 'tenant' })).toBe('Lời mời trò chuyện');
  });
});
