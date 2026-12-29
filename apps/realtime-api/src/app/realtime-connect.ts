import { randomUUID } from 'node:crypto';
import { CustomerTokens, customerTokenFrom, type CustomerAccessClaims } from '@enterprise-platform/platform-connect/tokens';
import { CONNECT_CUSTOMER_SIGNAL_EVENT, CONNECT_PARTNER_CALL_EVENT, CONNECT_PRESENCE_EVENT, CONNECT_STAFF_SIGNAL_EVENT, CONNECT_TYPING_EVENT, type ConnectPartnerCallSignal, type ConnectPresenceSignal, type ConnectSignal, type ConnectSignalPreview, type ConnectTypingSignal } from '@enterprise-platform/contracts-connect';
import { REALTIME_TENANT_BROADCAST_USER_ID, type RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { CHAT_MENTION_ALL_ID } from '@enterprise-platform/contracts-chat';
import type { ConnectCallAddCheck, ConnectCallDirectory, ConnectCallTarget, ConnectMeetingAccess } from './realtime-call-ports';
import type { RealtimePresence } from './realtime-presence';
import { readCookie } from './realtime-runtime';

/**
 * ERP Connect ở realtime-api: loại socket thứ ba "customer" (xem docs/svn-connect.md). Socket khách CHỈ vào phòng riêng của chính khách
 * (`connect:customer:<tenant>:<khách>`): KHÔNG vào phòng `tenant:<id>`, không có phòng phiên `session:<id>` của nhân viên, không tính presence, không nhận bất kỳ sự kiện
 * chat nội bộ nào. Sự kiện `connect.*` giao tới khách theo từng người nhận (phòng riêng) và tới nhân viên qua phòng tenant (chỉ mang id hội thoại; nhân viên gọi lại API
 * có kiểm quyền để lấy nội dung).
 */
export const connectCustomerRoom = (tenantId: string, accountId: string): string => `connect:customer:${tenantId}:${accountId}`;

/**
 * Socket NHÂN VIÊN có liên kết tài khoản ERP (là khách của doanh nghiệp khác, docs/connect-tai-khoan-erp.md) vào thêm phòng khách của mình ở các doanh nghiệp đó, để nhận
 * tín hiệu `connect.customer.changed` / `connect.typing` như app khách. Socket đó cũng vào phòng đánh dấu này: sự kiện CUỘC GỌI tới phòng khách bỏ qua các socket này
 * (màn cuộc gọi nội bộ của ERP nghe `call.*`: không được đổ chuông cuộc gọi phía khách); chúng nhận bản bọc ở {@link connectPartnerCallRoom}.
 */
export const CONNECT_PARTNER_SOCKETS_ROOM = 'connect:partner-sockets';
/** Làm mới định kỳ danh sách phòng khách của socket nhân viên (liên kết mới, bị khoá, rời). */
export const CONNECT_PARTNER_REFRESH_MS = 5 * 60_000;

/**
 * Phòng CUỘC GỌI phía khách cho socket NHÂN VIÊN có liên kết tài khoản ERP: chỉ socket nhân viên vào (cùng lúc với phòng khách của mình ở doanh nghiệp đó), socket khách
 * không bao giờ vào. Sự kiện cuộc gọi tới khách được gửi thêm vào đây dưới tên bọc `connect.partner.call`: giao diện cuộc gọi NỘI BỘ của ERP không nghe tên này nên không đổ
 * chuông lạ; khung phía khách trong ERP nghe và lọc theo mã khách của từng doanh nghiệp.
 */
export const connectPartnerCallRoom = (tenantId: string, accountId: string): string => `connect:partner-call:${tenantId}:${accountId}`;

/** Bao thư `connect.partner.call` bọc một sự kiện cuộc gọi gửi tới khách (`tenantId`/`userId` giữ nguyên: doanh nghiệp đó và mã khách). */
export function partnerCallEnvelope(event: RealtimeEventEnvelope): RealtimeEventEnvelope {
  const data: ConnectPartnerCallSignal = { type: event.event, data: event.data };
  return { ...event, event: CONNECT_PARTNER_CALL_EVENT, data };
}

/** Một phòng khách của nhân viên ở doanh nghiệp khác (đường nội bộ `partner-rooms` của api trả). */
export interface ConnectPartnerRoomRef {
  readonly tenantId: string;
  readonly tenantCode: string;
  readonly customerId: string;
}

/** Đọc phản hồi `partner-rooms` của api: bỏ mục sai dạng, tối đa 30 doanh nghiệp. */
export function parsePartnerRooms(body: unknown): ConnectPartnerRoomRef[] {
  const rooms = (typeof body === 'object' && body !== null ? (body as { rooms?: unknown }).rooms : null) ?? [];
  if (!Array.isArray(rooms)) return [];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return rooms
    .map((item) => (typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {}))
    .filter((item) => typeof item['tenantId'] === 'string' && uuid.test(item['tenantId']) && typeof item['customerId'] === 'string' && uuid.test(item['customerId']) && typeof item['tenantCode'] === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item['tenantCode']))
    .slice(0, 30)
    .map((item) => ({ tenantId: (item['tenantId'] as string).toLowerCase(), tenantCode: item['tenantCode'] as string, customerId: (item['customerId'] as string).toLowerCase() }));
}

export const CONNECT_CUSTOMER_REVALIDATE_MS = 60_000;
const TYPING_MIN_INTERVAL_MS = 2_000;
const TYPING_CACHE_MS = 30_000;

type FetchLike = (input: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const TARGET_REASONS = new Set(['not_found', 'not_supported', 'forbidden', 'feature_disabled', 'unavailable']);

/** Đọc phản hồi "ai gọi được ai" của api (cùng hình dạng cho nhân viên và khách); sai dạng = không gọi được. */
export function parseConnectCallTarget(status: number, body: unknown): ConnectCallTarget {
  if (status === 404) return { ok: false, reason: 'not_found' };
  if (status === 401 || status === 403) return { ok: false, reason: 'forbidden' };
  if (status < 200 || status >= 300) return { ok: false, reason: 'unavailable' };
  const value = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (value['ok'] === false) {
    const reason = typeof value['reason'] === 'string' && TARGET_REASONS.has(value['reason']) ? (value['reason'] as Exclude<ConnectCallTarget, { ok: true }>['reason']) : 'unavailable';
    return { ok: false, reason, ...(typeof value['message'] === 'string' ? { message: value['message'].slice(0, 200) } : {}) };
  }
  const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : '');
  const customerId = text('customerId');
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) return { ok: false, reason: 'unavailable' };
  const staffIds = Array.isArray(value['staffIds']) ? value['staffIds'].filter((id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 50) : [];
  const personal = value['personal'] === true ? { personal: true as const } : {};
  const base = { ok: true as const, customerId: customerId.toLowerCase(), customerName: text('customerName').slice(0, 80), tenantCode: text('tenantCode'), businessName: text('businessName').slice(0, 120), staffIds: staffIds.slice(0, value['group'] === true ? 50 : 20), ...personal };
  if (value['group'] !== true) return base;
  // Hội thoại NHÓM: mọi khách đang hoạt động (kèm tên) + trần số người theo cài đặt công ty.
  const max = Number(value['maxParticipants']);
  const staffNames = typeof value['staffNames'] === 'object' && value['staffNames'] !== null ? (value['staffNames'] as Record<string, unknown>) : {};
  return {
    ...base,
    group: true,
    customers: people(value['customers']).slice(0, 50),
    maxParticipants: Number.isInteger(max) && max >= 2 && max <= 50 ? max : 8,
    conversationTitle: typeof value['conversationTitle'] === 'string' ? value['conversationTitle'].slice(0, 120) : null,
    staffNames: Object.fromEntries(
      Object.entries(staffNames)
        .filter(([id, name]) => /^[0-9a-f-]{36}$/i.test(id) && typeof name === 'string')
        .map(([id, name]) => [id.toLowerCase(), (name as string).slice(0, 80)]),
    ),
  };
}

/** Danh sách `{ id, name }` (người trong hội thoại) từ api; mục sai dạng bị bỏ. */
function people(raw: unknown): { id: string; name: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {}))
    .filter((item) => typeof item['id'] === 'string' && /^[0-9a-f-]{36}$/i.test(item['id'] as string))
    .map((item) => ({ id: (item['id'] as string).toLowerCase(), name: typeof item['name'] === 'string' ? (item['name'] as string).slice(0, 80) : '' }));
}

const ADD_REASONS = new Set(['not_found', 'not_supported', 'forbidden', 'unavailable']);

/** Đọc phản hồi "mời thêm được ai" của api (nhân viên và khách cùng dạng). */
export function parseConnectCallAddCheck(status: number, body: unknown): ConnectCallAddCheck {
  if (status === 404) return { ok: false, reason: 'not_found' };
  if (status === 401 || status === 403) return { ok: false, reason: 'forbidden' };
  if (status < 200 || status >= 300) return { ok: false, reason: 'unavailable' };
  const value = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (value['ok'] === false) {
    const reason = typeof value['reason'] === 'string' && ADD_REASONS.has(value['reason']) ? (value['reason'] as Exclude<ConnectCallAddCheck, { ok: true }>['reason']) : 'unavailable';
    return { ok: false, reason, ...(typeof value['message'] === 'string' ? { message: value['message'].slice(0, 200) } : {}) };
  }
  if (value['ok'] !== true) return { ok: false, reason: 'unavailable' };
  const max = Number(value['maxParticipants']);
  return { ok: true, staff: people(value['staff']).slice(0, 50), customers: people(value['customers']).slice(0, 50), maxParticipants: Number.isInteger(max) && max >= 2 && max <= 50 ? max : 8 };
}

/** Đọc phản hồi "khách vào được phòng họp này không" của api. */
export function parseConnectMeetingAccess(status: number, body: unknown): ConnectMeetingAccess {
  if (status === 404 || status === 401 || status === 403) return { ok: false, reason: 'not_found' };
  if (status < 200 || status >= 300) return { ok: false, reason: 'unavailable' };
  const value = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const meeting = (typeof value['meeting'] === 'object' && value['meeting'] !== null ? value['meeting'] : {}) as Record<string, unknown>;
  const uuid = (v: unknown) => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v.toLowerCase() : null);
  const id = uuid(meeting['id']);
  const createdBy = uuid(meeting['createdBy']);
  const conversationId = uuid(value['conversationId']);
  const code = typeof meeting['code'] === 'string' ? meeting['code'] : '';
  if (value['ok'] !== true || !id || !createdBy || !conversationId || !/^[0-9a-z]{12}$/.test(code)) return { ok: false, reason: value['ok'] === false ? 'not_found' : 'unavailable' };
  return {
    ok: true,
    meeting: { id, code, title: typeof meeting['title'] === 'string' ? meeting['title'].slice(0, 120) : 'Cuộc họp', createdBy },
    customerName: typeof value['customerName'] === 'string' ? value['customerName'].slice(0, 80) : 'Khách hàng',
    conversationId,
  };
}

export interface ConnectTypingRecipients {
  readonly customers: readonly string[];
  readonly staffUserIds: readonly string[];
}

/** Người nhận "đang gõ" của NHÂN VIÊN (api trả, đã kiểm quyền bằng cookie của chính nhân viên): kèm tên và việc khách có được biết nhân viên này chưa. */
export interface ConnectStaffTypingRecipients extends ConnectTypingRecipients {
  readonly name: string;
  readonly visibleToCustomers: boolean;
}

/** Hỏi `api` (đường nội bộ, `x-service-token`): phiên khách còn sống không, ai nhận "đang nhập" của khách, và ai gọi được ai (cuộc gọi khách ↔ nhân viên). */
export class HttpConnectDirectory implements ConnectCallDirectory {
  private readonly baseUrl: string;
  private readonly typingCache = new Map<string, { readonly at: number; readonly value: ConnectTypingRecipients | null }>();
  private readonly staffTypingCache = new Map<string, { readonly at: number; readonly value: ConnectStaffTypingRecipients | null }>();

  constructor(
    baseUrl: string,
    private readonly serviceToken: string,
    private readonly fetcher: FetchLike = globalThis.fetch as unknown as FetchLike,
    private readonly now: () => number = Date.now,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private url(path: string): string {
    return `${this.baseUrl}/api/platform/internal/v1/connect/${path}`;
  }

  /** Phòng khách của nhân viên ở các doanh nghiệp khác (liên kết tài khoản ERP). Lỗi/không có: rỗng (không vào thêm phòng nào). */
  async partnerRooms(tenantId: string, userId: string): Promise<ConnectPartnerRoomRef[]> {
    try {
      const response = await this.fetcher(this.url(`partner-rooms/${encodeURIComponent(tenantId)}/${encodeURIComponent(userId)}`), { headers: { 'x-service-token': this.serviceToken }, signal: AbortSignal.timeout(3_000) });
      return response.ok ? parsePartnerRooms(await response.json().catch(() => null)) : [];
    } catch {
      return [];
    }
  }

  async sessionAlive(claims: CustomerAccessClaims): Promise<'alive' | 'dead' | 'unknown'> {
    try {
      const response = await this.fetcher(this.url(`session/${claims.tenantId}/${claims.accountId}/${claims.sessionId}`), { headers: { 'x-service-token': this.serviceToken }, signal: AbortSignal.timeout(3_000) });
      if (response.status === 204 || response.ok) return 'alive';
      return response.status === 404 ? 'dead' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** Nhân viên gọi khách: api kiểm bằng COOKIE của chính nhân viên (quyền hộp thư + phạm vi xem khách), không bằng mã dịch vụ. */
  async staffTarget(cookieHeader: string | undefined, conversationId: string): Promise<ConnectCallTarget> {
    // Chỉ chuyển cookie phiên nhân viên (như các đường hỏi core khác), không chuyển cookie nào khác.
    const access = readCookie(cookieHeader, 'ep_access');
    if (!access) return { ok: false, reason: 'forbidden' };
    const response = await this.fetcher(`${this.baseUrl}/api/platform/v1/connect/chat/conversations/${encodeURIComponent(conversationId)}/call-target`, {
      headers: { cookie: `ep_access=${access}`, accept: 'application/json' },
      signal: AbortSignal.timeout(4_000),
    });
    return parseConnectCallTarget(response.status, response.ok ? await response.json().catch(() => null) : null);
  }

  /** Khách gọi doanh nghiệp: đường nội bộ trả nhân viên đổ chuông (KHÔNG BAO GIỜ đi tới khách). */
  async customerTarget(tenantId: string, customerId: string, conversationId: string): Promise<ConnectCallTarget> {
    const response = await this.fetcher(this.url(`calls/target/${tenantId}/${encodeURIComponent(conversationId)}?customerId=${encodeURIComponent(customerId)}`), {
      headers: { 'x-service-token': this.serviceToken },
      signal: AbortSignal.timeout(4_000),
    });
    return parseConnectCallTarget(response.status, response.ok ? await response.json().catch(() => null) : null);
  }

  /** Nhân viên mời thêm người vào cuộc gọi Connect: api kiểm bằng COOKIE của chính nhân viên (phạm vi hội thoại, cài đặt gọi nhóm). */
  async staffAddCheck(cookieHeader: string | undefined, conversationId: string, userIds: readonly string[], customerIds: readonly string[]): Promise<ConnectCallAddCheck> {
    const access = readCookie(cookieHeader, 'ep_access');
    if (!access) return { ok: false, reason: 'forbidden' };
    const query = new URLSearchParams({ userIds: userIds.join(','), customerIds: customerIds.join(',') });
    const response = await this.fetcher(`${this.baseUrl}/api/platform/v1/connect/chat/conversations/${encodeURIComponent(conversationId)}/call-add-check?${query.toString()}`, {
      headers: { cookie: `ep_access=${access}`, accept: 'application/json' },
      signal: AbortSignal.timeout(4_000),
    });
    return parseConnectCallAddCheck(response.status, response.ok ? await response.json().catch(() => null) : null);
  }

  /** Khách mời thêm người (đường nội bộ, mã dịch vụ): chỉ người của chính hội thoại. */
  async customerAddCheck(tenantId: string, customerId: string, conversationId: string, userIds: readonly string[], customerIds: readonly string[]): Promise<ConnectCallAddCheck> {
    const query = new URLSearchParams({ customerId, userIds: userIds.join(','), customerIds: customerIds.join(',') });
    const response = await this.fetcher(this.url(`calls/add-check/${tenantId}/${encodeURIComponent(conversationId)}?${query.toString()}`), {
      headers: { 'x-service-token': this.serviceToken },
      signal: AbortSignal.timeout(4_000),
    });
    return parseConnectCallAddCheck(response.status, response.ok ? await response.json().catch(() => null) : null);
  }

  /** Khách vào phòng họp Connect (đường nội bộ): khách thuộc hội thoại của cuộc họp, cuộc họp chưa huỷ. */
  async customerMeeting(tenantId: string, customerId: string, meetingId: string): Promise<ConnectMeetingAccess> {
    const response = await this.fetcher(this.url(`meetings/${tenantId}/${encodeURIComponent(meetingId)}/access?customerId=${encodeURIComponent(customerId)}`), {
      headers: { 'x-service-token': this.serviceToken },
      signal: AbortSignal.timeout(4_000),
    });
    return parseConnectMeetingAccess(response.status, response.ok ? await response.json().catch(() => null) : null);
  }

  /**
   * Nhân viên gõ trong hội thoại khách: api kiểm bằng COOKIE `ep_access` của chính nhân viên (như `staffTarget`), ngoài phạm vi/không tồn tại/nhóm đã giải tán thì null.
   * Nhớ tạm 30 giây theo (tenant, nhân viên, hội thoại) để gõ liên tục không thành mỗi lần một lời gọi.
   */
  async staffTypingRecipients(tenantId: string, userId: string, cookieHeader: string | undefined, conversationId: string): Promise<ConnectStaffTypingRecipients | null> {
    const key = `staff:${tenantId}:${userId}:${conversationId}`;
    const cached = this.staffTypingCache.get(key);
    if (cached && this.now() - cached.at < TYPING_CACHE_MS) return cached.value;
    const access = readCookie(cookieHeader, 'ep_access');
    if (!access) return null;
    let value: ConnectStaffTypingRecipients | null = null;
    try {
      const response = await this.fetcher(`${this.baseUrl}/api/platform/v1/connect/chat/conversations/${encodeURIComponent(conversationId)}/typing-recipients`, {
        headers: { cookie: `ep_access=${access}`, accept: 'application/json' },
        signal: AbortSignal.timeout(3_000),
      });
      if (response.ok) {
        const body = (await response.json()) as { customers?: unknown; staffUserIds?: unknown; name?: unknown; visibleToCustomers?: unknown };
        const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)) : []);
        value = { customers: strings(body.customers), staffUserIds: strings(body.staffUserIds), name: typeof body.name === 'string' ? body.name.slice(0, 80) : '', visibleToCustomers: body.visibleToCustomers === true };
      }
    } catch {
      value = null;
    }
    if (this.staffTypingCache.size > 5_000) this.staffTypingCache.clear();
    this.staffTypingCache.set(key, { at: this.now(), value });
    return value;
  }

  /**
   * Nhân viên nhận tín hiệu khi một KHÁCH vào/rời mạng (api trả theo hội thoại 1-1 của khách và cài đặt riêng tư "Hiện trạng thái trực tuyến"). Lỗi: rỗng (không ai nhận,
   * giao diện vẫn hỏi lại định kỳ).
   */
  async presenceRecipients(tenantId: string, customerId: string): Promise<string[]> {
    try {
      const response = await this.fetcher(this.url(`presence-recipients/${encodeURIComponent(tenantId)}/${encodeURIComponent(customerId)}`), { headers: { 'x-service-token': this.serviceToken }, signal: AbortSignal.timeout(3_000) });
      if (!response.ok) return [];
      const body = (await response.json().catch(() => null)) as { staffUserIds?: unknown } | null;
      return Array.isArray(body?.staffUserIds) ? body.staffUserIds.filter((id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 50).map((id) => id.toLowerCase()) : [];
    } catch {
      return [];
    }
  }

  async typingRecipients(claims: CustomerAccessClaims, conversationId: string): Promise<ConnectTypingRecipients | null> {
    const key = `${claims.tenantId}:${claims.accountId}:${conversationId}`;
    const cached = this.typingCache.get(key);
    if (cached && this.now() - cached.at < TYPING_CACHE_MS) return cached.value;
    let value: ConnectTypingRecipients | null = null;
    try {
      const response = await this.fetcher(this.url(`typing/${claims.tenantId}/${encodeURIComponent(conversationId)}?customerId=${claims.accountId}`), { headers: { 'x-service-token': this.serviceToken }, signal: AbortSignal.timeout(3_000) });
      if (response.ok) {
        const body = (await response.json()) as { customers?: unknown; staffUserIds?: unknown };
        const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
        value = { customers: strings(body.customers), staffUserIds: strings(body.staffUserIds) };
      }
    } catch {
      value = null;
    }
    if (this.typingCache.size > 5_000) this.typingCache.clear();
    this.typingCache.set(key, { at: this.now(), value });
    return value;
  }
}

export class RealtimeConnect {
  private readonly lastTyping = new Map<string, number>();

  constructor(
    readonly tokens: CustomerTokens,
    readonly directory: Pick<HttpConnectDirectory, 'sessionAlive' | 'typingRecipients'> & Partial<Pick<HttpConnectDirectory, 'staffTypingRecipients' | 'partnerRooms' | 'presenceRecipients'>>,
    private readonly now: () => number = Date.now,
    /**
     * Trạng thái trực tuyến của KHÁCH (không gian riêng `connect:<tenant>`, không bao giờ là danh sách trực tuyến của công ty; api đọc cùng Valkey). Vắng = không ghi.
     */
    readonly presence: RealtimePresence | null = null,
  ) {}

  /** Thẻ khách từ cookie `ep_connect` hoặc `auth.token` (Bearer cho app); thẻ nhân viên/danh tính không bao giờ được nhận ở đây. */
  claimsFrom(cookieValue: string | undefined, authToken: unknown): CustomerAccessClaims | undefined {
    const bearer = typeof authToken === 'string' && authToken ? `Bearer ${authToken}` : undefined;
    return this.tokens.verify(customerTokenFrom(bearer, cookieValue));
  }

  /** Lượt bắt tay của trình duyệt khách: có cookie `ep_connect` hợp lệ không (gateway vẫn kiểm lại đầy đủ khi vào). */
  fromCookie(cookieHeader: string | undefined): boolean {
    return Boolean(this.claimsFrom(readCookie(cookieHeader, 'ep_connect'), undefined));
  }

  /** Chặn gõ dồn dập: tối đa một tín hiệu mỗi socket mỗi 2 giây. */
  allowTyping(socketId: string): boolean {
    const last = this.lastTyping.get(socketId) ?? 0;
    if (this.now() - last < TYPING_MIN_INTERVAL_MS) return false;
    this.lastTyping.set(socketId, this.now());
    return true;
  }

  forget(socketId: string): void {
    this.lastTyping.delete(socketId);
  }
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);
const CHANGES = new Set(['message', 'read', 'members', 'conversation', 'assignment']);

export interface ConnectDeliveries {
  /** Gửi vào phòng riêng của từng khách nhận. */
  readonly customers: ReadonlyArray<{ readonly room: string; readonly event: RealtimeEventEnvelope }>;
  /** DỰ PHÒNG tới mọi nhân viên của tenant (phòng tenant): không mang mã hội thoại, chỉ báo "tải lại". Chỉ dùng khi không tính được ai thấy hội thoại. */
  readonly staff: RealtimeEventEnvelope | null;
  /** Bản đầy đủ cho nhân viên THẤY ĐƯỢC hội thoại (gửi từng người qua {@link staffSignalEnvelopes}). */
  readonly staffSignal: ConnectSignal | null;
  /** Nhân viên nhận thêm dù có thể không còn thấy hội thoại (người phụ trách cũ khi chuyển phụ trách: để danh sách của họ bỏ dòng đó). */
  readonly extraStaff: readonly string[];
  /** Người được @nhắc trong tin (để đánh dấu `preview.mentionsMe` theo từng người). */
  readonly mentioned: readonly string[];
  /** Tin mới (`connect.message.sent`): loại báo cho người được báo (`ConnectSignal.alert`); thay đổi khác: null. */
  readonly alert: 'message' | 'call' | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuids = (value: unknown): string[] => strings(value).filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase());

/**
 * Chuyển một sự kiện outbox `connect.*` thành các bao thư realtime. KHÔNG bao giờ đưa nội dung tin, tên hay mã nhân viên vào tín hiệu của khách: chỉ id hội thoại/tin
 * và loại thay đổi; khách gọi lại API (có kiểm thành viên) để lấy dữ liệu. Nhân viên thấy được hội thoại nhận bản đầy đủ (kèm dòng xem trước của tin mới) theo từng người.
 */
export function connectDeliveries(event: { id: string; type: string; tenantId: string; occurredAt: string; payload: unknown }): ConnectDeliveries {
  const payload = (typeof event.payload === 'object' && event.payload !== null ? event.payload : {}) as Record<string, unknown>;
  const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : null;
  if (!conversationId) return { customers: [], staff: null, staffSignal: null, extraStaff: [], mentioned: [], alert: null };
  const isMessage = event.type === 'connect.message.sent';
  const change = isMessage ? 'message' : typeof payload.change === 'string' && CHANGES.has(payload.change) ? (payload.change as ConnectSignal['change']) : 'conversation';
  const actorType = isMessage ? payload.senderType : payload.actorType;
  const actorId = typeof (isMessage ? payload.senderId : payload.actorId) === 'string' ? ((isMessage ? payload.senderId : payload.actorId) as string) : null;
  const signal: ConnectSignal = {
    conversationId,
    messageId: isMessage && typeof payload.messageId === 'string' ? payload.messageId : null,
    change,
    actorType: actorType === 'staff' || actorType === 'customer' ? actorType : 'system',
    // Mã nhân viên không đi tới khách: chỉ khách mới thấy mã của khách khác trong cùng hội thoại.
    actorId: actorType === 'customer' ? actorId : null,
  };
  const customers = event.type === 'connect.conversation.assigned' || event.type === 'connect.customer.registered' ? [] : [...new Set(strings(payload.customerRecipientIds))].slice(0, 1_000);
  const envelope = (name: 'connect.customer.changed' | 'connect.staff.changed', userId: string): RealtimeEventEnvelope<ConnectSignal> => ({
    id: `${event.id}:${userId === REALTIME_TENANT_BROADCAST_USER_ID ? 'staff' : userId}`,
    event: name,
    version: 1,
    tenantId: event.tenantId,
    userId,
    sequence: 1,
    occurredAt: event.occurredAt,
    // Bản dự phòng tới MỌI nhân viên của tenant chỉ báo "có thay đổi, hãy tải lại": KHÔNG mang id hội thoại/tin/khách (khách ngoài phạm vi của nhân viên không được lộ dù chỉ là mã).
    data: name === 'connect.staff.changed' ? { conversationId: '', messageId: null, change: signal.change, actorType: signal.actorType, actorId: null } : signal,
  });
  // Tin thường của khách/nhân viên: kèm dòng xem trước cho nhân viên (cùng chữ với cột xem trước của hội thoại). Tin hệ thống, thẻ cuộc gọi: không kèm (tải lại).
  const sender: ConnectSignalPreview['senderType'] | null = payload.senderType === 'customer' ? 'customer' : payload.senderType === 'staff' ? 'staff' : null;
  const listText = typeof payload.listPreview === 'string' ? payload.listPreview : typeof payload.excerpt === 'string' ? payload.excerpt : null;
  const preview = isMessage && sender && listText !== null && payload.messageKind !== 'call'
    ? { excerpt: listText.slice(0, 200), senderType: sender, senderId: actorId, hasAttachments: payload.hasAttachments === true, at: event.occurredAt, mentionsMe: false }
    : undefined;
  const staffSignal: ConnectSignal = { ...signal, actorId, ...(preview ? { preview } : {}) };
  const previousOwner = event.type === 'connect.conversation.assigned' && typeof payload.previousUserId === 'string' && UUID_RE.test(payload.previousUserId) ? [payload.previousUserId.toLowerCase()] : [];
  return {
    customers: customers.map((accountId) => ({ room: connectCustomerRoom(event.tenantId, accountId), event: envelope(CONNECT_CUSTOMER_SIGNAL_EVENT, accountId) })),
    staff: envelope(CONNECT_STAFF_SIGNAL_EVENT, REALTIME_TENANT_BROADCAST_USER_ID),
    staffSignal,
    extraStaff: previousOwner,
    mentioned: isMessage ? uuids(payload.mentionedIds) : [],
    alert: isMessage ? (payload.messageKind === 'call' ? 'call' : 'message') : null,
  };
}

/**
 * Bao thư `connect.staff.changed` KÈM mã hội thoại cho từng nhân viên thấy được hội thoại (phòng riêng `tenant:<id>:user:<id>`). `mentionsMe` theo từng người (`@all`
 * nhắc cả nhóm, như chat nội bộ); người trong `alert.userIds` (được báo tin này, cùng người nhận thông báo đẩy) có thêm `alert`.
 */
export function staffSignalEnvelopes(
  event: { id: string; tenantId: string; occurredAt: string },
  signal: ConnectSignal,
  userIds: readonly string[],
  mentioned: readonly string[] = [],
  alert: { readonly kind: 'message' | 'call'; readonly userIds: readonly string[] } | null = null,
): RealtimeEventEnvelope<ConnectSignal>[] {
  const mentions = new Set(mentioned.map((id) => id.toLowerCase()));
  const everyone = mentions.has(CHAT_MENTION_ALL_ID);
  const alerted = new Set((alert?.userIds ?? []).map((id) => id.toLowerCase()));
  return [...new Set([...userIds, ...alerted].map((id) => id.toLowerCase()))].map((userId) => {
    const base = signal.preview ? { ...signal, preview: { ...signal.preview, mentionsMe: everyone || mentions.has(userId) } } : signal;
    return {
      id: `${event.id}:staff:${userId}`,
      event: CONNECT_STAFF_SIGNAL_EVENT,
      version: 1,
      tenantId: event.tenantId,
      userId,
      sequence: 1,
      occurredAt: event.occurredAt,
      data: alert && alerted.has(userId) ? { ...base, alert: alert.kind } : base,
    };
  });
}

/** Thay đổi cấu trúc (thành viên, phụ trách, trạng thái...): người vừa MẤT quyền thấy cũng cần tín hiệu để danh sách của họ bỏ dòng đó. */
export const isStructuralConnectChange = (change: ConnectSignal['change']): boolean => change !== 'message' && change !== 'read';

/**
 * Nhớ người thấy được của các hội thoại vừa có tín hiệu (mỗi tiến trình realtime một bản, tối đa vài nghìn hội thoại): khi thành viên/phụ trách đổi, người ở lần trước
 * (đã biết mã hội thoại) cũng nhận tín hiệu. Chưa nhớ (tiến trình mới chạy, hội thoại lâu không động) thì bên gọi gửi thêm bản dự phòng không mã cho cả công ty.
 */
export class ConnectAudienceMemory {
  private readonly entries = new Map<string, readonly string[]>();

  constructor(private readonly max = 5_000) {}

  /** Lưu người thấy mới, trả người thấy lần trước (undefined = chưa nhớ). */
  swap(tenantId: string, conversationId: string, audience: readonly string[]): readonly string[] | undefined {
    const key = `${tenantId}:${conversationId.toLowerCase()}`;
    const previous = this.entries.get(key);
    this.entries.delete(key);
    if (this.entries.size >= this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, audience);
    return previous;
  }
}

/** "Đang gõ" của KHÁCH (`data`: `ConnectTypingSignal`, `actorType: 'customer'`). */
export function typingEnvelope(tenantId: string, customerId: string, conversationId: string, name: string): RealtimeEventEnvelope {
  const data: ConnectTypingSignal = { conversationId, actorType: 'customer', actorId: customerId, customerId, name, typing: true };
  return { id: randomUUID(), event: CONNECT_TYPING_EVENT as RealtimeEventEnvelope['event'], version: 1, tenantId, userId: customerId, sequence: 1, occurredAt: new Date().toISOString(), data };
}

/**
 * "Đang gõ" của NHÂN VIÊN (`actorType: 'staff'`). `staffId` null = gửi cho khách chưa được biết nhân viên này: không mang mã hay tên (khách chỉ hiện "đang soạn tin"),
 * `userId` của bao thư khi đó là `*` (bao thư bắt buộc có `userId`).
 */
export function staffTypingEnvelope(tenantId: string, conversationId: string, staffId: string | null, name: string): RealtimeEventEnvelope {
  const data: ConnectTypingSignal = { conversationId, actorType: 'staff', actorId: staffId, customerId: null, name: staffId ? name : '', typing: true };
  return { id: randomUUID(), event: CONNECT_TYPING_EVENT as RealtimeEventEnvelope['event'], version: 1, tenantId, userId: staffId ?? REALTIME_TENANT_BROADCAST_USER_ID, sequence: 1, occurredAt: new Date().toISOString(), data };
}

/** Khoá trạng thái trực tuyến của socket NHÂN VIÊN đang là khách ở doanh nghiệp `tenantId` (một socket có thể là khách ở nhiều doanh nghiệp). */
export const partnerPresenceKey = (socketId: string, tenantId: string): string => `${socketId}|partner:${tenantId}`;

/** Không gian `connect:<tenant>` → id doanh nghiệp; không gian khác (của công ty) → null. */
export function connectTenantOfSpace(space: string): string | null {
  const match = /^connect:([0-9a-f-]{36})$/i.exec(space);
  return match ? match[1].toLowerCase() : null;
}

/** Tín hiệu "khách vào/rời mạng" tới MỘT nhân viên (phòng cá nhân). Chỉ mã khách và thời điểm, không tên hay nội dung. */
export function presenceEnvelope(tenantId: string, staffUserId: string, signal: ConnectPresenceSignal, occurredAt: string): RealtimeEventEnvelope {
  return { id: randomUUID(), event: CONNECT_PRESENCE_EVENT as RealtimeEventEnvelope['event'], version: 1, tenantId, userId: staffUserId, sequence: 1, occurredAt, data: signal };
}

/**
 * Nhớ tạm người được báo của MỘT tin Connect (theo tenant + mã tin) để bộ giao tín hiệu (`alert`) và trợ lý máy tính dùng chung một lần tính (mỗi lần là vài truy vấn
 * DB). Lỗi không được nhớ (lần sau tính lại). Gói không có mã tin thì luôn tính.
 */
export function memoConnectRecipients(
  compute: (tenantId: string, payload: unknown) => Promise<readonly string[]>,
  ttlMs = 60_000,
  max = 500,
  now: () => number = Date.now,
): (tenantId: string, payload: unknown) => Promise<readonly string[]> {
  const entries = new Map<string, { readonly at: number; readonly value: Promise<readonly string[]> }>();
  return (tenantId, payload) => {
    const messageId = (payload as { messageId?: unknown } | null)?.messageId;
    if (typeof messageId !== 'string' || !messageId) return compute(tenantId, payload);
    const key = `${tenantId}:${messageId}`;
    const cached = entries.get(key);
    if (cached && now() - cached.at < ttlMs) return cached.value;
    if (entries.size >= max) {
      for (const [entryKey, entry] of entries) if (now() - entry.at >= ttlMs) entries.delete(entryKey);
      if (entries.size >= max) entries.delete(entries.keys().next().value as string);
    }
    const value = compute(tenantId, payload);
    value.catch(() => entries.delete(key));
    entries.set(key, { at: now(), value });
    return value;
  };
}
