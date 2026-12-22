/**
 * "core API" GIẢ cho robot: chỉ những đường realtime-api hỏi khi gọi (xác thực phiên, ai trong hội thoại, danh bạ, cuộc họp, SVN Connect).
 * realtime-api dùng ĐÚNG các máy khách HTTP thật của nó (HttpRealtimeAuthClient, HttpCoreChatTypingClient, HttpCallDirectoryClient, ...)
 * trỏ vào đây, nên đường HTTP, thời gian chờ và cách đọc kết quả đều là mã thật; chỉ dữ liệu là giả (người dùng thử, không dữ liệu thật).
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export interface FakeSession {
  readonly token: string;
  readonly sessionId: string;
  readonly userId: string;
}

export interface FakeConversation {
  readonly id: string;
  readonly kind: 'direct' | 'group' | 'company';
  readonly members: readonly string[];
  readonly title: string;
}

export interface FakeConnectConversation {
  readonly id: string;
  readonly customerId: string;
  readonly customerName: string;
  /** Nhân viên đổ chuông khi KHÁCH gọi. */
  readonly staffIds: readonly string[];
  /** Nhân viên được phép gọi khách (phạm vi hộp thư). */
  readonly allowedStaff: readonly string[];
}

export class FakeCore {
  readonly tenantId = randomUUID();
  readonly tenantSlug = 'robot';
  private readonly users = new Map<string, FakeUser>();
  private readonly sessions = new Map<string, FakeSession>();
  private readonly conversations = new Map<string, FakeConversation>();
  private readonly connectConversations = new Map<string, FakeConnectConversation>();
  private readonly deadCustomerSessions = new Set<string>();
  private server: Server | null = null;
  /** Số lần mỗi đường được hỏi (để báo cáo). */
  readonly hits = new Map<string, number>();
  /** Độ trễ giả lập của core (ms) cho mọi yêu cầu. */
  delayMs = 0;
  private counter = 0;

  constructor(readonly serviceToken: string) {}

  async start(): Promise<string> {
    this.server = createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  user(label: string): FakeUser {
    this.counter += 1;
    const user: FakeUser = { id: randomUUID(), name: `Robot ${label}`, email: `robot-${this.counter}@robot.test` };
    this.users.set(user.id, user);
    return user;
  }

  /** Một phiên đăng nhập (mỗi thiết bị một phiên). */
  session(user: FakeUser): FakeSession {
    const session: FakeSession = { token: `robot.${randomUUID()}.${randomUUID()}`, sessionId: randomUUID(), userId: user.id };
    this.sessions.set(session.token, session);
    return session;
  }

  conversation(members: readonly FakeUser[], kind: FakeConversation['kind'] = members.length > 2 ? 'group' : 'direct', title = 'Hội thoại thử'): FakeConversation {
    const conversation: FakeConversation = { id: randomUUID(), kind, members: members.map((m) => m.id), title };
    this.conversations.set(conversation.id, conversation);
    return conversation;
  }

  connectConversation(input: Omit<FakeConnectConversation, 'id'>): FakeConnectConversation {
    const conversation: FakeConnectConversation = { id: randomUUID(), ...input };
    this.connectConversations.set(conversation.id, conversation);
    return conversation;
  }

  nameOf(userId: string): string {
    return this.users.get(userId.toLowerCase())?.name ?? 'Người dùng';
  }

  private principal(session: FakeSession) {
    const user = this.users.get(session.userId)!;
    return {
      kind: 'tenant-user',
      tenantId: this.tenantId,
      tenantSlug: this.tenantSlug,
      membershipId: randomUUID(),
      userId: user.id,
      sessionId: session.sessionId,
      email: user.email,
      displayName: user.name,
      roles: ['tenant-user'],
      permissions: ['core.chat.call.record'],
    };
  }

  private sessionOf(request: IncomingMessage): FakeSession | undefined {
    const cookie = request.headers.cookie ?? '';
    const match = /(?:^|;\s*)ep_access=([^;]+)/.exec(cookie);
    return match ? this.sessions.get(match[1]!) : undefined;
  }

  private count(key: string): void {
    this.hits.set(key, (this.hits.get(key) ?? 0) + 1);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const url = new URL(request.url ?? '/', 'http://core.local');
    const path = url.pathname;
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    try {
      if (path === '/api/auth/v1/me') {
        this.count('auth.me');
        const session = this.sessionOf(request);
        return session ? json(200, this.principal(session)) : json(401, { message: 'Session is not active.' });
      }
      const typing = /^\/api\/platform\/v1\/chat\/conversations\/([^/]+)\/typing-recipients$/.exec(path);
      if (typing) {
        this.count('chat.typing-recipients');
        const session = this.sessionOf(request);
        const conversation = this.conversations.get(decodeURIComponent(typing[1]!));
        if (!session) return json(401, { message: 'unauthorized' });
        if (!conversation || !conversation.members.includes(session.userId)) return json(403, { message: 'forbidden' });
        if (conversation.kind === 'company') return json(200, { audience: 'company' });
        return json(200, { audience: 'members', userIds: conversation.members.filter((id) => id !== session.userId) });
      }
      if (path === '/api/platform/v1/people') {
        this.count('people');
        if (!this.sessionOf(request)) return json(401, { message: 'unauthorized' });
        return json(200, { people: [...this.users.values()].map((u) => ({ id: u.id, fullName: u.name })) });
      }
      // SVN Connect (đường nội bộ bằng mã dịch vụ + đường của nhân viên bằng cookie).
      const internal = /^\/api\/platform\/internal\/v1\/connect\/(.+)$/.exec(path);
      if (internal) {
        if (request.headers['x-service-token'] !== this.serviceToken) return json(401, { message: 'service token' });
        const rest = internal[1]!;
        const session = /^session\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(rest);
        if (session) {
          this.count('connect.session');
          return this.deadCustomerSessions.has(session[3]!) ? json(404, { alive: false }) : json(200, { alive: true });
        }
        const target = /^calls\/target\/([^/]+)\/([^/]+)$/.exec(rest);
        if (target) {
          this.count('connect.customer-target');
          const conversation = this.connectConversations.get(decodeURIComponent(target[2]!));
          const customerId = url.searchParams.get('customerId');
          if (!conversation || conversation.customerId !== customerId) return json(404, { reason: 'not_found' });
          return json(200, this.connectTarget(conversation));
        }
        const typingTarget = /^typing\/([^/]+)\/([^/]+)$/.exec(rest);
        if (typingTarget) return json(200, { customers: [], staffUserIds: [] });
        return json(404, { message: 'not found' });
      }
      const staffTarget = /^\/api\/platform\/v1\/connect\/chat\/conversations\/([^/]+)\/call-target$/.exec(path);
      if (staffTarget) {
        this.count('connect.staff-target');
        const session = this.sessionOf(request);
        const conversation = this.connectConversations.get(decodeURIComponent(staffTarget[1]!));
        if (!session) return json(401, { message: 'unauthorized' });
        if (!conversation) return json(404, { ok: false, reason: 'not_found' });
        if (!conversation.allowedStaff.includes(session.userId)) return json(403, { ok: false, reason: 'forbidden' });
        return json(200, { ...this.connectTarget(conversation), staffIds: [] });
      }
      if (path === '/api/auth/v1/refresh') return json(401, { message: 'no refresh in robot' });
      return json(404, { message: 'not found' });
    } catch (error) {
      return json(500, { message: String((error as Error)?.message ?? error) });
    }
  }

  private connectTarget(conversation: FakeConnectConversation) {
    return {
      ok: true,
      customerId: conversation.customerId,
      customerName: conversation.customerName,
      tenantCode: 'ROBOT',
      businessName: 'Doanh nghiệp thử',
      staffIds: conversation.staffIds,
    };
  }
}
