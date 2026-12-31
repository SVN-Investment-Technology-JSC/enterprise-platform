import {
  CONNECT_ACCOUNT_ERRORS,
  CONNECT_PARTNER_API_ROOT,
  CUSTOMER_CSRF_COOKIE,
  partnerRouteAllowed,
  CUSTOMER_CSRF_HEADER,
  type ConnectConversationView,
  type ConnectMessagePage,
  type ConnectCompanyLink,
  type ConnectInboxCounts,
  type ConnectPortalInfo,
  type ConnectMessageView,
  type ConnectScopeSettings,
  type CreateCustomerBody,
  type CreateCustomerResponse,
  type UpdateConnectConversationRequest,
  type CustomerShare,
  type ReentryLinkResponse,
  type ResendLinkResponse,
  type ShareLevel,
  type StaffCustomer,
  type ShareCustomerBody,
  type CustomerSessionResponse,
  type IdentitySessionResponse,
  type QuickInviteBody,
  type QuickInviteResponse,
  type StaffConversation,
} from '@enterprise-platform/contracts-connect';
import type { ChatReminder, ChatReminderList, CreateChatReminderRequest, UpdateChatReminderRequest } from '@enterprise-platform/contracts-chat';
import type { ChatSharedPage, ChatGroupSettings, ChatNoteView, ChatPollView, CreateChatPollRequest, SaveChatNoteRequest, ChatAttachmentUrl, ChatLocationTrailResponse, ChatPinList, ChatReaction, SendChatMessageRequest, UpdateChatLocationRequest } from '@enterprise-platform/contracts-chat';
import { authFetch } from '@enterprise-platform/shared-ui';

export class ConnectApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ConnectApiError';
  }
}

/** Máy chủ từ chối vì phiên doanh nghiệp chưa gắn tài khoản (khách vào nhanh kiểu cũ): giao diện chuyển sang màn đặt mật khẩu. */
export function isAccountRequired(cause: unknown): boolean {
  return cause instanceof ConnectApiError && cause.status === 403 && (cause as { code?: unknown }).code === CONNECT_ACCOUNT_ERRORS.accountRequired;
}

/** Máy chủ từ chối vì tài khoản chưa có mật khẩu (vd. tạo qua OTP cũ): giao diện chuyển sang màn đặt mật khẩu. */
export function isPasswordRequired(cause: unknown): boolean {
  return cause instanceof ConnectApiError && cause.status === 403 && (cause as { code?: unknown }).code === CONNECT_ACCOUNT_ERRORS.passwordRequired;
}

export const CUSTOMER_API_ROOT = '/api/connect/v1';
export const STAFF_API_ROOT = '/api/platform/v1/connect';

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

function csrfCookie(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CUSTOMER_CSRF_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(CUSTOMER_CSRF_COOKIE.length + 1)) : '';
}

/**
 * Thẻ thay cho cookie ở LÕI CHAT (`/api/connect/v1/chat/*`) khi đang mở vùng "Cá nhân" (phần W7): vùng cá nhân có thẻ riêng (Bearer, giữ trong bộ nhớ) để không đè
 * phiên doanh nghiệp đang lưu ở cookie. Chỉ `PersonalSpace` đặt khi đang hiện và gỡ khi đóng; các route khác (tài khoản, doanh nghiệp) luôn đi bằng cookie.
 */
let customerChatBearer: (() => string | null) | null = null;
export function setCustomerChatBearer(source: (() => string | null) | null): void {
  customerChatBearer = source;
}

const staffFetch: Fetcher = (url, init) => authFetch(url, { cache: 'no-store', ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string> | undefined) } });

/**
 * CẦU NỐI tài khoản ERP (docs/connect-tai-khoan-erp.md): nhân viên ERP đang mở hội thoại mình là KHÁCH của doanh nghiệp khác. Khi có cầu nối đang mở, mọi lời gọi API
 * KHÁCH (`/api/connect/v1/<đường>`, trong danh sách `CONNECT_PARTNER_ROUTES`) của các thành phần phía khách (khung chat, nhóm, mời đồng nghiệp, tạo nhóm...) đi sang
 * `/api/platform/v1/connect/partner/<mã-dn>/<đường>` bằng phiên ERP (`authFetch`: cookie + `x-csrf-token`). Chỉ `PartnerScope` mở/đóng; mở sau cùng thắng.
 */
const customerBridges: Array<{ readonly token: symbol; readonly tenantCode: string; readonly portalOrigin: string | null }> = [];

/** Mở cầu nối cho doanh nghiệp `tenantCode`; `portalOrigin` (địa chỉ cổng khách) để link mời dựng trong ERP trỏ đúng cổng khách. Trả hàm đóng. */
export function pushCustomerApiBridge(tenantCode: string, portalOrigin: string | null = null): () => void {
  const token = Symbol(tenantCode);
  customerBridges.push({ token, tenantCode, portalOrigin });
  return () => {
    const index = customerBridges.findIndex((entry) => entry.token === token);
    if (index >= 0) customerBridges.splice(index, 1);
  };
}

/** Mã doanh nghiệp của cầu nối đang mở (null: đang là cổng khách thường hoặc không mở hội thoại nào ở doanh nghiệp khác). */
export function currentCustomerApiBridge(): string | null {
  return customerBridges.at(-1)?.tenantCode ?? null;
}

/** Địa chỉ cổng khách của cầu nối đang mở (link mời đồng nghiệp/nhóm tạo trong ERP phải trỏ về cổng khách, không về ERP). */
export function currentCustomerPortalOrigin(): string | null {
  return customerBridges.at(-1)?.portalOrigin ?? null;
}

/** Đường cầu nối tương ứng một đường API khách; đường không dùng được qua cầu nối thì giữ nguyên (máy chủ ERP trả 404). */
export function partnerUrl(tenantCode: string, url: string): string {
  if (!url.startsWith(`${CUSTOMER_API_ROOT}/`)) return url;
  const rest = url.slice(CUSTOMER_API_ROOT.length + 1);
  return partnerRouteAllowed(rest) ? `${CONNECT_PARTNER_API_ROOT}/${encodeURIComponent(tenantCode)}/${rest}` : url;
}

/** Bộ gọi API khách của MỘT doanh nghiệp qua cầu nối (cho `createBackend('customer', partnerFetcher(mã))`). */
export function partnerFetcher(tenantCode: string): Fetcher {
  return (url, init) => staffFetch(partnerUrl(tenantCode, url), init);
}

/** Gọi API KHÁCH: cookie phiên (cùng host cổng khách) + mã chống giả mạo `x-connect-csrf`. Không dùng authFetch của nhân viên (khác cookie, khác CSRF). */
export const customerFetch: Fetcher = (url, init) => {
  const bridge = currentCustomerApiBridge();
  if (bridge) return staffFetch(partnerUrl(bridge, url), init);
  const bearer = customerChatBearer && url.startsWith(`${CUSTOMER_API_ROOT}/chat/`) ? customerChatBearer() : null;
  return fetch(url, {
    credentials: 'same-origin', cache: 'no-store', ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), [CUSTOMER_CSRF_HEADER]: csrfCookie(), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(init.headers as Record<string, string> | undefined) },
  });
};


async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[]; code?: unknown };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    // `code` máy đọc được (vd. `account_required`: phiên chưa có tài khoản, phải đặt mật khẩu trước khi chat).
    throw Object.assign(new ConnectApiError(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status), typeof payload.code === 'string' ? { code: payload.code } : {});
  }
  return payload as T;
}

/**
 * Nguồn dữ liệu của một khung chat Connect. CÙNG MỘT bộ thành phần (`ConnectThread`) phục vụ khách và nhân viên: chỉ khác phần cài đặt này (đường dẫn gốc, cách gọi,
 * kiểu hội thoại). API hai phía mirror nhau (cùng hậu tố `/chat/...`), nên mobile cũng nối vào cùng hợp đồng.
 */
export interface ConnectBackend {
  readonly kind: 'customer' | 'staff';
  conversations(query?: Record<string, string>): Promise<{ items: readonly ConnectConversationView[]; unreadTotal: number }>;
  page(conversationId: string, before?: string): Promise<ConnectMessagePage>;
  send(conversationId: string, request: SendChatMessageRequest): Promise<{ message: ConnectMessageView }>;
  edit(messageId: string, body: string): Promise<ConnectMessageView>;
  recall(messageId: string): Promise<void>;
  react(messageId: string, reaction: ChatReaction | null): Promise<ConnectMessageView>;
  pin(messageId: string, pinned: boolean): Promise<ChatPinList>;
  markRead(conversationId: string): Promise<unknown>;
  /** `before`: mã tin cũ nhất của trang trước (trang kế của kết quả tìm). */
  search(conversationId: string, q: string, before?: string): Promise<{ messages: readonly ConnectMessageView[]; hasMore: boolean }>;
  /** Tải tệp lên (ký trước → PUT → xác nhận); trả mã tệp để gắn vào tin. */
  upload(conversationId: string, file: File): Promise<string>;
  attachmentUrl(attachmentId: string): Promise<ChatAttachmentUrl>;
  /** "Thông tin hội thoại": ảnh/video, tệp, liên kết đã chia sẻ. */
  shared(conversationId: string, kind: 'media' | 'file' | 'link', before?: string): Promise<ChatSharedPage>;
  /**
   * Vị trí trực tiếp (đường như chat nội bộ: `conversations/:id/messages/:messageId/location[/stop|/trail]`); `key` phân biệt kênh (bộ theo dõi vị trí + khoá lưu
   * trình duyệt). Vắng (bản giả trong test) = khung chat không cho chia sẻ trực tiếp.
   */
  readonly location?: ConnectLocationApi;
  /** Nhắc hẹn (`chat/reminders/...`, như chat nội bộ). Vắng (bản giả trong test) = khung chat không có nút nhắc hẹn. */
  readonly reminders?: ConnectReminderApi;
}

export interface ConnectReminderApi {
  list(conversationId: string): Promise<ChatReminderList>;
  create(conversationId: string, input: CreateChatReminderRequest): Promise<ChatReminder>;
  update(reminderId: string, patch: UpdateChatReminderRequest): Promise<ChatReminder>;
  remove(reminderId: string): Promise<void>;
}

export interface ConnectLocationApi {
  readonly key: string;
  update(conversationId: string, messageId: string, body: UpdateChatLocationRequest): Promise<{ live: boolean }>;
  stop(conversationId: string, messageId: string): Promise<unknown>;
  trail(conversationId: string, messageId: string): Promise<ChatLocationTrailResponse>;
}

/** `channel`: tên kênh của khung chat (khách: `connect:<mã-dn>`, cầu nối: `partner:<mã-dn>`; nhân viên mặc định `connect-staff`). */
export function createBackend(kind: 'customer' | 'staff', fetcher?: Fetcher, channel?: string): ConnectBackend {
  const root = kind === 'customer' ? `${CUSTOMER_API_ROOT}/chat` : `${STAFF_API_ROOT}/chat`;
  const call = fetcher ?? (kind === 'customer' ? customerFetch : staffFetch);
  const json = <T,>(path: string, method: string, body?: unknown) => call(`${root}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));
  return {
    kind,
    conversations: (query) => json(`/conversations${query && Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`, 'GET'),
    page: (id, before) => json(`/conversations/${id}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`, 'GET'),
    send: (id, request) => json(`/conversations/${id}/messages`, 'POST', request),
    edit: (messageId, body) => json(`/messages/${messageId}`, 'PATCH', { body }),
    recall: (messageId) => json(`/messages/${messageId}`, 'DELETE'),
    react: (messageId, reaction) => json(`/messages/${messageId}/reaction`, 'PUT', { reaction }),
    pin: (messageId, pinned) => json(`/messages/${messageId}/pin`, pinned ? 'PUT' : 'DELETE'),
    markRead: (id) => json(`/conversations/${id}/read`, 'POST'),
    search: (id, q, before) => json(`/conversations/${id}/messages/search?q=${encodeURIComponent(q)}${before ? `&before=${encodeURIComponent(before)}` : ''}`, 'GET'),
    upload: async (conversationId, file) => {
      const init = await json<{ attachment: { id: string }; uploadUrl: string; uploadHeaders: Record<string, string> }>('/attachments/uploads', 'POST', {
        conversationId, fileName: file.name, contentType: file.type || 'application/octet-stream', sizeBytes: file.size,
      });
      const put = await fetch(init.uploadUrl, { method: 'PUT', headers: init.uploadHeaders, body: file });
      if (!put.ok) throw new ConnectApiError('Không tải được tệp lên. Vui lòng thử lại.', put.status);
      await json(`/attachments/${init.attachment.id}/complete`, 'POST');
      return init.attachment.id;
    },
    attachmentUrl: (id) => json(`/attachments/${id}/url`, 'GET'),
    shared: (id, kind, before) => json(`/conversations/${id}/shared?kind=${kind}${before ? `&before=${encodeURIComponent(before)}` : ''}`, 'GET'),
    location: {
      key: channel ?? (kind === 'staff' ? 'connect-staff' : 'connect-customer'),
      update: (id, messageId, body) => json(`/conversations/${id}/messages/${messageId}/location`, 'POST', body),
      stop: (id, messageId) => json(`/conversations/${id}/messages/${messageId}/location/stop`, 'POST'),
      trail: (id, messageId) => json(`/conversations/${id}/messages/${messageId}/location/trail`, 'GET'),
    },
    reminders: {
      list: (id) => json(`/reminders/conversations/${encodeURIComponent(id)}`, 'GET'),
      create: (id, input) => json(`/reminders/conversations/${encodeURIComponent(id)}`, 'POST', input),
      update: (reminderId, patch) => json(`/reminders/${encodeURIComponent(reminderId)}`, 'PATCH', patch),
      remove: (reminderId) => json(`/reminders/${encodeURIComponent(reminderId)}`, 'DELETE'),
    },
  };
}

/**
 * Gọi một route Connect của MỘT phía (khách: cookie + `x-connect-csrf`; nhân viên: `authFetch`) và đọc JSON/lỗi như mọi hàm ở đây. `path` tính từ gốc của phía đó
 * (`/api/connect/v1` hoặc `/api/platform/v1/connect`), ví dụ `/chat/saved-messages`. Dùng cho các phần thêm sau (thao tác tin nhắn...) để không phải sửa `ConnectBackend`.
 */
export function connectJson<T>(kind: 'customer' | 'staff', path: string, method = 'GET', body?: unknown): Promise<T> {
  const root = kind === 'customer' ? CUSTOMER_API_ROOT : STAFF_API_ROOT;
  const call = kind === 'customer' ? customerFetch : staffFetch;
  return call(`${root}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));
}

/* ------------------------------- Khách: đăng nhập, phiên ------------------------------- */

const postJson = <T,>(path: string, body?: unknown) => customerFetch(`${CUSTOMER_API_ROOT}${path}`, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));

export const customerApi = {
  portal: (tenantCode: string, invitation?: string) =>
    customerFetch(`${CUSTOMER_API_ROOT}/portal/${encodeURIComponent(tenantCode)}${invitation ? `?invitation=${encodeURIComponent(invitation)}` : ''}`, { method: 'GET' }).then((r) =>
      read<ConnectPortalInfo & { captchaSiteKey: string | null }>(r),
    ),
  notifications: () => customerFetch(`${CUSTOMER_API_ROOT}/me/notifications`, { method: 'GET' }).then((r) => read<{ browser: boolean; app: boolean; zalo: boolean; preview: boolean }>(r)),
  setNotifications: (body: Partial<{ browser: boolean; app: boolean; zalo: boolean; preview: boolean }>) => customerFetch(`${CUSTOMER_API_ROOT}/me/notifications`, { method: 'PUT', body: JSON.stringify(body) }).then((r) => read<{ browser: boolean; app: boolean; zalo: boolean; preview: boolean }>(r)),
  removeDevice: (body: { kind: 'webpush' | 'fcm'; token: string }) => postJson<void>('/devices/remove', body),
  /** Nhịp "đang xem hội thoại này": không đẩy thông báo cho hội thoại đang mở. */
  viewing: (conversationId: string) => postJson<void>(`/chat/conversations/${conversationId}/viewing`),
  pushConfig: () => customerFetch(`${CUSTOMER_API_ROOT}/push/config`, { method: 'GET' }).then((r) => read<{ vapidPublicKey: string }>(r)),
  registerDevice: (body: { kind: 'webpush'; token: string; keys: { p256dh: string; auth: string }; platform: 'web' }) => postJson<void>('/devices', body),
  /** `hasAccount`: đã gắn tài khoản chung chưa; `hasPassword`: tài khoản đó đã có mật khẩu chưa (thiếu thì phải đặt trước khi chat); vắng = máy chủ cũ. */
  me: () => customerFetch(`${CUSTOMER_API_ROOT}/me`, { method: 'GET' }).then((r) => read<{ id: string; displayName: string; hasAccount?: boolean; hasPassword?: boolean }>(r)),
  /** Ảnh nhân viên đang chat (chỉ người đã nhắn trong hội thoại); 404 = không có ảnh. */
  staffAvatar: (conversationId: string, staffId: string) => customerFetch(`${CUSTOMER_API_ROOT}/chat/conversations/${conversationId}/people/${staffId}/avatar`, { method: 'GET' }).then((r) => read<{ url: string; version: number }>(r)),
  refresh: () => postJson<CustomerSessionResponse>('/auth/refresh'),
  logout: () => postJson<void>('/auth/logout'),
  requestUpgrade: (phone: string) => postJson<{ requestId: string; expiresInSeconds: number; resendAfterSeconds: number }>('/upgrade/request', { phone }),
  verifyUpgrade: (requestId: string, code: string) => postJson<IdentitySessionResponse>('/upgrade/verify', { requestId, code }),
  pairingStart: (deviceName: string) => postJson<{ pairingId: string; code: string; pollSecret: string; expiresInSeconds: number }>('/pairing/start', { deviceName }),
  pairingClaim: (pairingId: string, pollSecret: string) => postJson<{ status: 'pending' | 'denied' | 'expired' | 'approved'; session?: CustomerSessionResponse }>('/pairing/claim', { pairingId, pollSecret }),
  pairingInfo: (code: string) => customerFetch(`${CUSTOMER_API_ROOT}/pairing/${encodeURIComponent(code)}`, { method: 'GET' }).then((r) => read<{ deviceName: string; userAgent: string; ipHint: string; createdAt: string; expiresAt: string }>(r)),
  pairingDecide: (code: string, approve: boolean) => postJson<void>(`/pairing/${encodeURIComponent(code)}/${approve ? 'approve' : 'deny'}`),
  sessions: () => customerFetch(`${CUSTOMER_API_ROOT}/sessions`, { method: 'GET' }).then((r) => read<Array<{ id: string; platform: string; userAgent: string; lastUsedAt: string; current: boolean }>>(r)),
  revokeSession: (id: string) => customerFetch(`${CUSTOMER_API_ROOT}/sessions/${id}`, { method: 'DELETE' }).then((r) => read<void>(r)),
  /** Tuỳ chọn riêng của khách với một hội thoại: tắt thông báo (có hạn), ghim, đánh dấu chưa đọc, ẩn, tên gợi nhớ (1-1). */
  updateConversation: (conversationId: string, body: UpdateConnectConversationRequest) =>
    customerFetch(`${CUSTOMER_API_ROOT}/chat/conversations/${conversationId}`, { method: 'PATCH', body: JSON.stringify(body) }).then((r) => read<ConnectConversationView>(r)),
  /** Xoá lịch sử trò chuyện ở phía khách (người khác vẫn còn). */
  clearHistory: (conversationId: string) => postJson<void>(`/chat/conversations/${conversationId}/clear`),
  /** Khách rời nhóm. */
  leave: (conversationId: string) => postJson<void>(`/chat/conversations/${conversationId}/leave`),
  /** Chuyển tiếp một tin sang các hội thoại Connect KHÁC của chính khách (máy chủ kiểm khách là thành viên từng hội thoại). */
  forward: (messageId: string, conversationIds: readonly string[]) => postJson<unknown>(`/chat/messages/${messageId}/forward`, { conversationIds }),
  /** Sửa tin kèm danh sách nhắc tên mới (nhóm); máy chủ chỉ giữ người còn trong hội thoại. */
  editMessage: (messageId: string, body: string, mentions: readonly string[]) =>
    customerFetch(`${CUSTOMER_API_ROOT}/chat/messages/${messageId}`, { method: 'PATCH', body: JSON.stringify({ body, mentions }) }).then((r) => read<ConnectMessageView>(r)),
  /** "Đánh dấu đã đọc tất cả": số hội thoại vừa chuyển sang đã đọc. */
  readAll: () => postJson<{ count: number }>('/chat/conversations/read-all'),
  /** Xoá hội thoại ở phía khách (xoá lịch sử phía mình rồi ẩn khỏi danh sách; người khác vẫn còn, tin mới thì hiện lại). */
  deleteConversation: (conversationId: string) => postJson<void>(`/chat/conversations/${conversationId}/delete`),
  /** Trưởng nhóm giải tán nhóm: còn xem lịch sử, không ai gửi tin được nữa. */
  dissolve: (conversationId: string) => postJson<void>(`/chat/conversations/${conversationId}/dissolve`),
};

/* ------------------------------ Nhân viên: hộp thư khách ------------------------------ */

const staffJson = <T,>(path: string, method = 'GET', body?: unknown) => staffFetch(`${STAFF_API_ROOT}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));

export const staffApi = {
  capabilities: () => staffJson<import('@enterprise-platform/contracts-connect').ConnectStaffCapabilities>('/capabilities'),
  conversation: (id: string) => staffJson<StaffConversation>(`/chat/conversations/${id}`),
  /** "Nhận" yêu cầu "Thêm người" của khách (Hộp thư chung): vào nhóm. */
  takeAddRequest: (id: string) => staffJson<StaffConversation>(`/chat/conversations/${id}/add-request/take`, 'POST'),
  /** Hội thoại khách hiện trong danh sách chat nội bộ (khách mình mời/phụ trách, hội thoại mình là thành viên). */
  chatList: () => staffJson<{ items: StaffConversation[]; unreadTotal: number }>('/chat-list'),
  /** "Mời khách nhanh": SĐT (và/hoặc tên) → khách do mình phụ trách + link 1 lần; Zalo OA tự gửi khi đã cấu hình. */
  quickInvite: (body: QuickInviteBody) => staffJson<QuickInviteResponse>('/customers/quick-invite', 'POST', body),
  inbox: (query: Record<string, string>) => staffJson<{ items: StaffConversation[]; unreadTotal: number }>(`/chat/conversations?${new URLSearchParams(query)}`),
  /** Số HỘI THOẠI khách có tin chưa đọc trong phạm vi của mình (huy hiệu tab "Khách hàng" của khung chat; cùng API với mobile). */
  unread: () => staffJson<{ unread: number }>('/unread'),
  /** Số hội thoại tab "Của tôi" và "Chờ nhận". */
  counts: () => staffJson<ConnectInboxCounts>('/inbox/counts'),
  /** QR công ty cố định (chỉ quản trị); `rotate` thu hồi mã cũ và cấp mã mới. */
  companyLink: () => staffJson<ConnectCompanyLink>('/company-link'),
  rotateCompanyLink: () => staffJson<ConnectCompanyLink>('/company-link/rotate', 'POST'),
  labels: () => staffJson<import('@enterprise-platform/contracts-connect').ConnectLabel[]>('/labels'),
  assign: (id: string, userId: string | null) => staffJson<StaffConversation>(`/conversations/${id}/assignee`, 'PUT', { userId }),
  setStatus: (id: string, status: string) => staffJson<StaffConversation>(`/conversations/${id}/status`, 'PUT', { status }),
  setLabels: (id: string, labelIds: string[]) => staffJson<StaffConversation>(`/conversations/${id}/labels`, 'PUT', { labelIds }),
  notes: (id: string) => staffJson<import('@enterprise-platform/contracts-connect').InternalNote[]>(`/conversations/${id}/notes`),
  addNote: (id: string, body: string) => staffJson<import('@enterprise-platform/contracts-connect').InternalNote>(`/conversations/${id}/notes`, 'POST', { body }),
  invitations: () => staffJson<import('@enterprise-platform/contracts-connect').StaffInvitation[]>('/invitations'),
  createInvitation: (body: import('@enterprise-platform/contracts-connect').CreateInvitationBody) => staffJson<import('@enterprise-platform/contracts-connect').CreateInvitationResponse>('/invitations', 'POST', body),
  revokeInvitation: (id: string) => staffJson<void>(`/invitations/${id}`, 'DELETE'),
  /** Khoá (`blocked`) / mở khoá (`active`) tài khoản khách: quyền `connect.moderate`, lý do bắt buộc. */
  setCustomerStatus: (id: string, status: 'active' | 'blocked', reason: string) => staffJson<void>(`/customers/${id}/status`, 'PUT', { status, reason }),
  /** Kiểm duyệt: gỡ tin của khách (lý do bắt buộc). */
  moderateMessage: (messageId: string, reason: string) => staffJson<void>(`/moderation/messages/${messageId}`, 'POST', { reason }),
  /** Nhật ký truy cập của khách ở doanh nghiệp (lọc `customerId`, `from`, `to`, `event`, `limit`). */
  accessLog: (query: Record<string, string>) => staffJson<import('@enterprise-platform/contracts-connect').ConnectAccessLogPage>(`/moderation/access-log?${new URLSearchParams(query)}`),
  /** Nhật ký kiểm duyệt (gỡ tin, khoá, mở khoá). */
  moderationLog: (query: Record<string, string>) => staffJson<import('@enterprise-platform/contracts-connect').ConnectModerationPage>(`/moderation/log?${new URLSearchParams(query)}`),
  customers: (q = '') => staffJson<StaffCustomer[]>(`/customers${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  createCustomer: (body: CreateCustomerBody) => staffJson<CreateCustomerResponse & { messageSent: boolean }>('/customers', 'POST', body),
  openDirect: (customerId: string) => staffJson<StaffConversation>(`/customers/${customerId}/conversation`, 'POST'),
  zaloInvite: (customerId: string) => staffJson<{ sent: boolean; code: string; path: string; reason?: string }>(`/customers/${customerId}/zalo-invite`, 'POST'),
  resendLink: (customerId: string) => staffJson<ResendLinkResponse>(`/customers/${customerId}/link`, 'POST'),
  reentryLink: (customerId: string, sendZalo = false) => staffJson<ReentryLinkResponse>(`/customers/${customerId}/reentry-link`, 'POST', { sendZalo }),
  access: (customerId: string) =>
    staffJson<{ shareLevel: ShareLevel; ownerUserId: string | null; ownerName: string | null; canShare: boolean; colleagues: Array<{ userId: string; name: string }>; shares: CustomerShare[]; activity: Array<{ actorName: string; action: string; at: string }> }>(`/customers/${customerId}/access`),
  setShareLevel: (customerId: string, level: ShareLevel) => staffJson<void>(`/customers/${customerId}/share-level`, 'PUT', { level }),
  share: (customerId: string, body: ShareCustomerBody) => staffJson<CustomerShare[]>(`/customers/${customerId}/shares`, 'POST', body),
  unshare: (customerId: string, shareId: string) => staffJson<void>(`/customers/${customerId}/shares/${shareId}`, 'DELETE'),
  inviteColleagues: (conversationId: string, userIds: string[], note?: string) => staffJson<StaffConversation>(`/conversations/${conversationId}/colleagues`, 'POST', { userIds, ...(note ? { note } : {}) }),
  removeColleague: (conversationId: string, userId: string) => staffJson<void>(`/conversations/${conversationId}/colleagues/${userId}`, 'DELETE'),
  createGroup: (body: { title: string; staffUserIds?: string[]; customerIds?: string[] }) => staffJson<StaffConversation>('/groups', 'POST', body),
  updateGroup: (id: string, body: { addCustomerIds?: string[]; addStaffUserIds?: string[] }) => staffJson<StaffConversation>(`/groups/${id}`, 'PATCH', body),
  settings: () => staffJson<ConnectScopeSettings>('/settings'),
  saveSettings: (body: Partial<ConnectScopeSettings>) => staffJson<ConnectScopeSettings>('/settings', 'PUT', body),
  /** Họp bằng link cho khách (API họp của ERP): `guestUrl` là link khách vào bằng trình duyệt không cần tài khoản. */
  createMeeting: (title: string) => staffFetch('/api/platform/v1/meetings', { method: 'POST', body: JSON.stringify({ title, allowGuests: true }) }).then((r) => read<{ code: string; path: string; guestUrl?: string; url: string }>(r)),
  people: () => staffFetch('/api/platform/v1/people', { method: 'GET' }).then((r) => read<{ people: Array<{ id: string; fullName: string; email: string }> }>(r)),
  /* Ngang bằng chat nội bộ (23/12): tuỳ chọn riêng, xoá lịch sử/hội thoại, rời/giải tán nhóm, chuyển tiếp, sửa tin kèm nhắc tên, bớt thành viên nhóm. */
  /** Tuỳ chọn riêng của mình (ghim, tắt thông báo có hạn, đánh dấu chưa đọc, ẩn, tên gợi nhớ 1-1). */
  updateConversation: (id: string, body: import('@enterprise-platform/contracts-connect').UpdateConnectConversationRequest) =>
    staffJson<import('@enterprise-platform/contracts-connect').ConnectConversationView>(`/chat/conversations/${id}`, 'PATCH', body),
  markRead: (id: string) => staffJson<{ lastReadSeq: number }>(`/chat/conversations/${id}/read`, 'POST'),
  /** "Đánh dấu đã đọc tất cả" hội thoại khách của mình. */
  readAll: () => staffJson<{ count: number }>('/chat/conversations/read-all', 'POST'),
  /** Xoá lịch sử phía mình (người khác vẫn thấy đủ). */
  clearHistory: (id: string) => staffJson<void>(`/chat/conversations/${id}/clear`, 'POST'),
  /** Xoá hội thoại phía mình: xoá lịch sử và ẩn khỏi danh sách. */
  deleteConversation: (id: string) => staffJson<void>(`/chat/conversations/${id}/delete`, 'POST'),
  /** Rời nhóm (trưởng nhóm phải nhường quyền trước: 409). */
  leave: (id: string) => staffJson<void>(`/chat/conversations/${id}/leave`, 'POST'),
  /** Giải tán nhóm (chỉ trưởng nhóm): còn xem lịch sử, không ai gửi tin được nữa. */
  dissolve: (id: string) => staffJson<void>(`/chat/conversations/${id}/dissolve`, 'POST'),
  /** Chuyển tiếp một tin sang các hội thoại Connect KHÁC mình là thành viên (không bao giờ sang chat nội bộ). */
  forward: (messageId: string, conversationIds: readonly string[]) => staffJson<unknown>(`/chat/messages/${messageId}/forward`, 'POST', { conversationIds }),
  /** Sửa tin kèm danh sách người được nhắc tên. */
  editMessage: (messageId: string, body: string, mentions: readonly string[]) => staffJson<ConnectMessageView>(`/chat/messages/${messageId}`, 'PATCH', { body, mentions }),
  /** Thêm/bớt thành viên nhóm (khách và đồng nghiệp); cần quyền quản lý nhóm khách. */
  updateGroupMembers: (id: string, body: { addCustomerIds?: string[]; addStaffUserIds?: string[]; removeMembers?: Array<{ type: 'staff' | 'customer'; id: string }> }) =>
    staffJson<StaffConversation>(`/groups/${id}`, 'PATCH', body),
};

/* --------------------- Nhóm nâng cao (cùng đường dẫn cho khách và nhân viên) --------------------- */

export interface GroupInfo {
  readonly settings: ChatGroupSettings;
  readonly members: ReadonlyArray<{ userId: string; type: 'staff' | 'customer'; role: 'owner' | 'deputy' | 'member'; joinedAt: string }>;
  readonly joinRequests: ReadonlyArray<{ userId: string; name: string; requestedAt: string }>;
  readonly canManage: boolean;
  readonly isOwner: boolean;
}

export function createGroupApi(kind: 'customer' | 'staff') {
  const root = kind === 'customer' ? `${CUSTOMER_API_ROOT}/chat/conversations` : `${STAFF_API_ROOT}/chat/conversations`;
  const call = kind === 'customer' ? customerFetch : staffFetch;
  const json = <T,>(id: string, path: string, method = 'GET', body?: unknown) => call(`${root}/${id}/${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));
  return {
    info: (id: string) => json<GroupInfo>(id, 'group-info'),
    settings: (id: string, patch: Partial<ChatGroupSettings>) => json<ChatGroupSettings>(id, 'group-settings', 'PATCH', patch),
    setRole: (id: string, memberId: string, role: 'deputy' | 'member') => json<void>(id, `members/${memberId}/role`, 'PUT', { role }),
    transferOwner: (id: string, userId: string) => json<void>(id, 'transfer-owner', 'POST', { userId }),
    decideJoin: (id: string, customerId: string, approve: boolean) => json<void>(id, `join-requests/${customerId}/${approve ? 'approve' : 'reject'}`, 'POST'),
    rename: (id: string, title: string) => json<void>(id, 'title', 'PATCH', { title }),
    setAvatar: (id: string, attachmentId: string) => json<{ avatarVersion: number }>(id, 'group-avatar', 'PUT', { attachmentId }),
    removeAvatar: (id: string) => json<void>(id, 'group-avatar', 'DELETE'),
    avatarUrl: (id: string) => json<{ url: string; version: number }>(id, 'group-avatar'),
    notes: (id: string) => json<ChatNoteView[]>(id, 'group-notes'),
    createNote: (id: string, body: SaveChatNoteRequest) => json<ChatNoteView>(id, 'group-notes', 'POST', body),
    updateNote: (id: string, noteId: string, body: SaveChatNoteRequest) => json<ChatNoteView>(id, `group-notes/${noteId}`, 'PATCH', body),
    deleteNote: (id: string, noteId: string) => json<void>(id, `group-notes/${noteId}`, 'DELETE'),
    polls: (id: string) => json<ChatPollView[]>(id, 'polls'),
    createPoll: (id: string, body: CreateChatPollRequest) => json<ChatPollView>(id, 'polls', 'POST', body),
    vote: (id: string, pollId: string, optionIds: string[]) => json<ChatPollView>(id, `polls/${pollId}/votes`, 'PUT', { optionIds }),
    addOption: (id: string, pollId: string, label: string) => json<ChatPollView>(id, `polls/${pollId}/options`, 'POST', { label }),
    closePoll: (id: string, pollId: string) => json<ChatPollView>(id, `polls/${pollId}/close`, 'POST'),
  };
}
