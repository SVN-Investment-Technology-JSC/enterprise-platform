import {
  CUSTOMER_CSRF_COOKIE,
  CUSTOMER_CSRF_HEADER,
  type ColleagueInviteOptions,
  type ColleagueInviteView,
  type ColleagueRequestView,
  type ConnectColleaguesResponse,
  type ConnectConversationView,
  type ConnectGroupEventView,
  type ConnectGroupInvitePreview,
  type ConnectGroupMeta,
  type ConnectInviteGroupSettings,
  type ConnectMemberReportView,
  type ConnectMemberTree,
  type ConnectRsvp,
  type CreateColleagueInviteBody,
  type CreateColleagueInviteResponse,
  type CreateCustomerGroupBody,
  type CreateGroupInviteLinkBody,
  type CreateGroupInviteLinkResponse,
  type CustomerGroupOptions,
  type GroupInviteLinkView,
  type MyColleagueRequestStatus,
  type RemoveGroupMemberBody,
  type RemoveGroupMemberResponse,
  type ReportGroupMemberBody,
  type ReportGroupMemberResponse,
  type SaveGroupEventBody,
  type StaffColleagueRequestView,
  type StaffCustomerInviteTrace,
  type UpdateConnectGroupMetaBody,
} from '@enterprise-platform/contracts-connect';
import { authFetch } from '@enterprise-platform/shared-ui';
import { ConnectApiError, CUSTOMER_API_ROOT, STAFF_API_ROOT } from './connect-api';

/**
 * Gọi API phần W3 (mời đồng nghiệp, nhóm do khách tạo, cây người mời, sự kiện nhóm). Khách: cookie cổng khách + `x-connect-csrf`; nhân viên: `authFetch` của ERP.
 * Các route nhóm `chat/conversations/:id/...` cùng hậu tố ở hai phía nên giao diện nhóm dùng chung một bộ (`groupW3Api(side)`).
 */
export type ConnectSide = 'customer' | 'staff';
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

function csrfCookie(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CUSTOMER_CSRF_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(CUSTOMER_CSRF_COOKIE.length + 1)) : '';
}

const customerFetch: Fetcher = (url, init) =>
  fetch(url, { credentials: 'same-origin', cache: 'no-store', ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), [CUSTOMER_CSRF_HEADER]: csrfCookie(), ...(init.headers as Record<string, string> | undefined) } });
const staffFetch: Fetcher = (url, init) => authFetch(url, { cache: 'no-store', ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string> | undefined) } });

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw new ConnectApiError(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status);
  }
  return payload as T;
}

function caller(side: ConnectSide) {
  const root = side === 'customer' ? CUSTOMER_API_ROOT : STAFF_API_ROOT;
  const call = side === 'customer' ? customerFetch : staffFetch;
  // `async`: lỗi đồng bộ (không có `fetch`/`authFetch`) cũng thành promise bị từ chối, để phần gọi `.catch` được (thành phần tự ẩn thay vì làm vỡ trang).
  return async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> => read<T>(await call(`${root}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
}

const customer = caller('customer');
const staff = caller('staff');

/** Phía KHÁCH: mời đồng nghiệp (màn 5), duyệt, danh bạ đồng nghiệp, tạo nhóm (màn 6), xem trước lời mời nhóm (màn 21). */
export const customerW3Api = {
  colleagueOptions: () => customer<ColleagueInviteOptions>('/colleague-invites/options'),
  colleagueInvites: () => customer<ColleagueInviteView[]>('/colleague-invites'),
  createColleagueInvite: (body: CreateColleagueInviteBody) => customer<CreateColleagueInviteResponse>('/colleague-invites', 'POST', body),
  revokeColleagueInvite: (id: string) => customer<void>(`/colleague-invites/${id}`, 'DELETE'),
  colleagueRequests: () => customer<ColleagueRequestView[]>('/colleague-requests'),
  myColleagueStatus: () => customer<MyColleagueRequestStatus>('/colleague-requests/mine'),
  decideColleague: (id: string, approve: boolean) => customer<ColleagueRequestView>(`/colleague-requests/${id}/${approve ? 'approve' : 'reject'}`, 'POST'),
  colleagues: () => customer<ConnectColleaguesResponse>('/colleagues'),
  groupOptions: () => customer<CustomerGroupOptions>('/groups/new-options'),
  createGroup: (body: CreateCustomerGroupBody) => customer<ConnectConversationView>('/groups', 'POST', body),
  invitePreview: (tenantCode: string, invitation: string) => customer<ConnectGroupInvitePreview>(`/invite-preview/${encodeURIComponent(tenantCode)}?invitation=${encodeURIComponent(invitation)}`),
};

/** Phía NHÂN VIÊN: cấu hình, duyệt đồng nghiệp của khách, lưu vết người mời của khách. */
export const staffW3Api = {
  settings: () => staff<ConnectInviteGroupSettings>('/invite-group-settings'),
  saveSettings: (body: Partial<ConnectInviteGroupSettings>) => staff<ConnectInviteGroupSettings>('/invite-group-settings', 'PUT', body),
  colleagueRequests: (customerId?: string) => staff<StaffColleagueRequestView[]>(`/colleague-requests${customerId ? `?customerId=${encodeURIComponent(customerId)}` : ''}`),
  decideColleague: (id: string, approve: boolean) => staff<StaffColleagueRequestView>(`/colleague-requests/${id}/${approve ? 'approve' : 'reject'}`, 'POST'),
  inviteTrace: (customerId: string) => staff<StaffCustomerInviteTrace>(`/customers/${customerId}/invite-trace`),
  memberReports: (conversationId: string) => staff<ConnectMemberReportView[]>(`/chat/conversations/${conversationId}/member-reports`),
};

/** Nhóm (cùng hậu tố hai phía): thông tin thêm, link mời có truy vết, cây người mời, gỡ cả nhánh, báo cáo, sự kiện. */
export function groupW3Api(side: ConnectSide) {
  const json = caller(side);
  const g = (id: string, path: string) => `/chat/conversations/${id}/${path}`;
  return {
    meta: (id: string) => json<ConnectGroupMeta>(g(id, 'group-meta')),
    updateMeta: (id: string, body: UpdateConnectGroupMetaBody) => json<ConnectGroupMeta>(g(id, 'group-meta'), 'PATCH', body),
    links: (id: string) => json<GroupInviteLinkView[]>(g(id, 'invite-links')),
    createLink: (id: string, body: CreateGroupInviteLinkBody) => json<CreateGroupInviteLinkResponse>(g(id, 'invite-links'), 'POST', body),
    revokeLink: (id: string, linkId: string) => json<void>(g(id, `invite-links/${linkId}`), 'DELETE'),
    tree: (id: string) => json<ConnectMemberTree>(g(id, 'member-tree')),
    remove: (id: string, body: RemoveGroupMemberBody) => json<RemoveGroupMemberResponse>(g(id, 'members/remove'), 'POST', body),
    report: (id: string, memberId: string, body: ReportGroupMemberBody) => json<ReportGroupMemberResponse>(g(id, `members/${memberId}/report`), 'POST', body),
    events: (id: string, upcoming = false) => json<ConnectGroupEventView[]>(g(id, `events${upcoming ? '?upcoming=1' : ''}`)),
    event: (id: string, eventId: string) => json<ConnectGroupEventView>(g(id, `events/${eventId}`)),
    createEvent: (id: string, body: SaveGroupEventBody) => json<ConnectGroupEventView>(g(id, 'events'), 'POST', body),
    updateEvent: (id: string, eventId: string, body: SaveGroupEventBody) => json<ConnectGroupEventView>(g(id, `events/${eventId}`), 'PATCH', body),
    cancelEvent: (id: string, eventId: string) => json<void>(g(id, `events/${eventId}`), 'DELETE'),
    rsvp: (id: string, eventId: string, response: ConnectRsvp | null) => json<ConnectGroupEventView>(g(id, `events/${eventId}/rsvp`), 'PUT', { response }),
    contribute: (id: string, eventId: string, contributed: boolean) => json<ConnectGroupEventView>(g(id, `events/${eventId}/contribution`), 'PUT', { contributed }),
  };
}
export type GroupW3Api = ReturnType<typeof groupW3Api>;

/** Đường dẫn đầy đủ của link mời trên cổng khách (khách: origin của chính trang; nhân viên: `portalOrigin` từ capabilities). QR thêm `?v=qr` để lưu vết "Qua QR". */
export function portalUrl(path: string, origin: string | null | undefined, via?: 'qr'): string {
  const base = (origin ?? (typeof window === 'undefined' ? '' : window.location.origin)).replace(/\/+$/, '');
  return `${base}${path}${via ? `${path.includes('?') ? '&' : '?'}v=${via}` : ''}`;
}

/** Chia sẻ: Web Share API (điện thoại: Zalo, Messenger, Email…); không có thì mở thư soạn sẵn (mailto). Trả cách đã dùng. */
export async function shareInvite(input: { title: string; text: string; url: string }): Promise<'shared' | 'mail' | 'cancelled'> {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { share?: (data: ShareData) => Promise<void> });
  if (nav?.share) {
    try {
      await nav.share({ title: input.title, text: input.text, url: input.url });
      return 'shared';
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') return 'cancelled';
    }
  }
  if (typeof window !== 'undefined') window.location.href = `mailto:?subject=${encodeURIComponent(input.title)}&body=${encodeURIComponent(`${input.text}\n${input.url}`)}`;
  return 'mail';
}

/** Tên gọi ngắn (chữ cuối): "Nguyễn Hùng" → "Hùng" — như mẫu "Do Hùng mời (14)". */
export function shortName(name: string): string {
  return name.trim().split(/\s+/).pop() ?? name;
}
