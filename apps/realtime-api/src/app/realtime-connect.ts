import { randomUUID } from 'node:crypto';
import { CustomerTokens, customerTokenFrom, type CustomerAccessClaims } from '@enterprise-platform/platform-connect/tokens';
import { CONNECT_CUSTOMER_SIGNAL_EVENT, CONNECT_STAFF_SIGNAL_EVENT, CONNECT_TYPING_EVENT, type ConnectSignal } from '@enterprise-platform/contracts-connect';
import type { RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';

/**
 * SVN Connect ở realtime-api: loại socket thứ ba "customer" (xem docs/svn-connect.md). Socket khách CHỈ vào phòng riêng của chính khách
 * (`connect:customer:<tenant>:<khách>`): KHÔNG vào phòng `tenant:<id>`, không có phòng phiên `session:<id>` của nhân viên, không tính presence, không nhận bất kỳ sự kiện
 * chat nội bộ nào. Sự kiện `connect.*` giao tới khách theo từng người nhận (phòng riêng) và tới nhân viên qua phòng tenant (chỉ mang id hội thoại; nhân viên gọi lại API
 * có kiểm quyền để lấy nội dung).
 */
export const connectCustomerRoom = (tenantId: string, accountId: string): string => `connect:customer:${tenantId}:${accountId}`;

export const CONNECT_CUSTOMER_REVALIDATE_MS = 60_000;
const TYPING_MIN_INTERVAL_MS = 2_000;
const TYPING_CACHE_MS = 30_000;

type FetchLike = (input: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface ConnectTypingRecipients {
  readonly customers: readonly string[];
  readonly staffUserIds: readonly string[];
}

/** Hỏi `api` (đường nội bộ, `x-service-token`): phiên khách còn sống không, và ai nhận "đang nhập" của khách trong một hội thoại. */
export class HttpConnectDirectory {
  private readonly baseUrl: string;
  private readonly typingCache = new Map<string, { readonly at: number; readonly value: ConnectTypingRecipients | null }>();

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

  async sessionAlive(claims: CustomerAccessClaims): Promise<'alive' | 'dead' | 'unknown'> {
    try {
      const response = await this.fetcher(this.url(`session/${claims.tenantId}/${claims.accountId}/${claims.sessionId}`), { headers: { 'x-service-token': this.serviceToken }, signal: AbortSignal.timeout(3_000) });
      if (response.status === 204 || response.ok) return 'alive';
      return response.status === 404 ? 'dead' : 'unknown';
    } catch {
      return 'unknown';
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
    readonly directory: Pick<HttpConnectDirectory, 'sessionAlive' | 'typingRecipients'>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Thẻ khách từ cookie `ep_connect` hoặc `auth.token` (Bearer cho app); thẻ nhân viên/danh tính không bao giờ được nhận ở đây. */
  claimsFrom(cookieValue: string | undefined, authToken: unknown): CustomerAccessClaims | undefined {
    const bearer = typeof authToken === 'string' && authToken ? `Bearer ${authToken}` : undefined;
    return this.tokens.verify(customerTokenFrom(bearer, cookieValue));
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
  /** Gửi tới nhân viên của tenant (phòng tenant); chỉ mang id hội thoại. */
  readonly staff: RealtimeEventEnvelope | null;
}

/**
 * Chuyển một sự kiện outbox `connect.*` thành các bao thư realtime. KHÔNG bao giờ đưa nội dung tin, tên hay mã nhân viên vào tín hiệu của khách: chỉ id hội thoại/tin
 * và loại thay đổi; khách gọi lại API (có kiểm thành viên) để lấy dữ liệu.
 */
export function connectDeliveries(event: { id: string; type: string; tenantId: string; occurredAt: string; payload: unknown }): ConnectDeliveries {
  const payload = (typeof event.payload === 'object' && event.payload !== null ? event.payload : {}) as Record<string, unknown>;
  const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : null;
  if (!conversationId) return { customers: [], staff: null };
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
    id: `${event.id}:${userId || 'staff'}`,
    event: name,
    version: 1,
    tenantId: event.tenantId,
    userId,
    sequence: 1,
    occurredAt: event.occurredAt,
    // Tín hiệu tới MỌI nhân viên của tenant chỉ báo "có thay đổi, hãy tải lại": KHÔNG mang id hội thoại/tin/khách (khách ngoài phạm vi của nhân viên không được lộ dù chỉ là mã).
    // Máy khách nhân viên tải lại qua API đã áp phạm vi.
    data: name === 'connect.staff.changed' ? { conversationId: '', messageId: null, change: signal.change, actorType: signal.actorType, actorId: null } : signal,
  });
  return {
    customers: customers.map((accountId) => ({ room: connectCustomerRoom(event.tenantId, accountId), event: envelope(CONNECT_CUSTOMER_SIGNAL_EVENT, accountId) })),
    staff: envelope(CONNECT_STAFF_SIGNAL_EVENT, ''),
  };
}

export function typingEnvelope(tenantId: string, customerId: string, conversationId: string, name: string): RealtimeEventEnvelope {
  return { id: randomUUID(), event: CONNECT_TYPING_EVENT as RealtimeEventEnvelope['event'], version: 1, tenantId, userId: customerId, sequence: 1, occurredAt: new Date().toISOString(), data: { conversationId, customerId, name, typing: true } };
}
