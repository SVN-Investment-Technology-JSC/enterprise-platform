import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  CALL_ACCEPT_CLIENT_EVENT,
  CALL_ADD_CLIENT_EVENT,
  CALL_DECLINE_CLIENT_EVENT,
  CALL_END_CLIENT_EVENT,
  CALL_HEARTBEAT_CLIENT_EVENT,
  CALL_INVITE_CLIENT_EVENT,
  CALL_MEETING_JOIN_CLIENT_EVENT,
  CALL_MODERATE_CLIENT_EVENT,
  CONNECT_CALL_INVITE_CLIENT_EVENT,
  CONNECT_MEETING_JOIN_CLIENT_EVENT,
  type CallAck,
  type RealtimeEventEnvelope,
} from '@enterprise-platform/contracts-realtime';
import { randomUUID } from 'node:crypto';
import { Inject, Optional, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import {
  ASSISTANT_NOTICE_EVENT,
  ASSISTANT_NOTICE_REMOVED_EVENT,
  ASSISTANT_REVOKED_EVENT,
  assistantDeviceRoom,
  assistantRoom,
  type AssistantNotice,
  type AssistantNoticeRemoval,
} from './realtime-assistant';
import { RealtimeChatTyping } from './realtime-chat-typing';
import { RealtimeCalls, type ConnectCustomerCaller } from './realtime-calls';
import { RealtimeCoreChatTyping } from './realtime-core-chat-typing';
import { RealtimePresence } from './realtime-presence';
import { RealtimeProcedureRooms } from './realtime-procedure-rooms';
import { RealtimeSocialRooms } from './realtime-social-rooms';
import type { DeviceIdentity, RealtimeAuthClient } from './realtime-runtime';
import { REALTIME_AUTH_CLIENT } from './realtime-tokens';
import { readCookie } from './realtime-runtime';
import { RealtimeMetrics } from './realtime-health';
import { verifiedSocketGuest, verifiedSocketPrincipal } from './realtime-recovery-security';
import { RealtimeConnect, connectCustomerRoom, connectPartnerCallRoom, connectTenantOfSpace, partnerCallEnvelope, partnerPresenceKey, presenceEnvelope, staffTypingEnvelope, typingEnvelope, CONNECT_CUSTOMER_REVALIDATE_MS, CONNECT_PARTNER_REFRESH_MS, CONNECT_PARTNER_SOCKETS_ROOM, type ConnectPartnerRoomRef } from './realtime-connect';
import { connectPresenceSpace } from '@enterprise-platform/contracts-realtime';
import { guestAsPrincipal, MEETING_GUEST_TTL_MS, MeetingGuestTokens, type MeetingGuest } from './realtime-meeting-guests';

export const REALTIME_SOCKET_PATH = '/realtime/socket.io';
export const REALTIME_RECOVERY_MS = 2 * 60_000;
const SOCKET_IO_EVENT_PACKET = 2;
const SOCKET_IO_CLUSTER_BROADCAST = 3;
const SOCKET_IO_CLUSTER_DISCONNECT = 6;

interface ReliableRedisStreamsAdapter {
  readonly uid: string;
  doPublish(message: {
    readonly uid: string;
    readonly nsp: string;
    readonly type: number;
    readonly data: unknown;
  }): Promise<string>;
}

export function userRoom(tenantId: string, userId: string): string {
  return `tenant:${tenantId}:user:${userId}`;
}

/** Mọi phiên của một công ty; chỉ dùng cho tín hiệu không mang dữ liệu riêng của ai. */
export function tenantRoom(tenantId: string): string {
  return `tenant:${tenantId}`;
}

export function sessionRoom(sessionId: string): string {
  return `session:${sessionId}`;
}

export class RealtimeOriginPolicy {
  private readonly allowed: ReadonlySet<string>;

  constructor(origins: readonly string[]) {
    this.allowed = new Set(
      origins.map((value) => normalizeOrigin(value)).filter((value): value is string => Boolean(value)),
    );
  }

  allows(origin: string | undefined): boolean {
    const normalized = normalizeOrigin(origin);
    return Boolean(normalized && this.allowed.has(normalized));
  }
}

type Schedule = (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;

/** Dịch vụ xác thực lỗi tạm (quá tải, mất kết nối nội bộ) liên tiếp quá chừng này lần thì mới ngắt socket. */
export const REVALIDATE_MAX_TRANSIENT_FAILURES = 3;
/** Sau một lần lỗi tạm, hỏi lại sớm hơn nhịp thường. */
export const REVALIDATE_RETRY_MS = 15_000;

/**
 * Kiểm lại phiên của socket định kỳ bằng cookie lúc bắt tay. Phiên không còn (401/403: hết hạn, bị thu hồi, đổi người) thì ngắt NGAY như trước.
 * Dịch vụ xác thực lỗi TẠM (503: VPS quá tải, core chậm quá 5 giây) thì KHÔNG ngắt ngay hàng loạt socket đang sống (trước đây một lần core chậm là
 * mọi người mất chuông cuộc gọi đến và rớt cuộc gọi): hỏi lại sau 15 giây, lỗi tạm liên tiếp {@link REVALIDATE_MAX_TRANSIENT_FAILURES} lần mới ngắt.
 * Thu hồi phiên chủ động vẫn ngắt tức thì qua `disconnectSession` (sự kiện `session.revoked`), không phụ thuộc vòng kiểm này.
 */
export class RealtimeSessionRevalidator {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly failures = new Map<string, number>();

  constructor(
    private readonly auth: RealtimeAuthClient,
    private readonly schedule: Schedule = setTimeout,
    private readonly random: () => number = Math.random,
    private readonly intervalMs = 60_000,
  ) {}

  watch(client: Socket, cookieHeader: string | undefined, expected: TenantUserPrincipal): void {
    this.unwatch(client);
    const scheduleNext = (retry = false) => {
      if (!client.connected) return;
      const delay = retry ? REVALIDATE_RETRY_MS : this.intervalMs * (0.8 + this.random() * 0.4);
      const timer = this.schedule(() => {
        void this.revalidate(client, cookieHeader, expected, scheduleNext);
      }, delay);
      this.timers.set(client.id, timer);
    };
    scheduleNext();
  }

  unwatch(client: Pick<Socket, 'id'>): void {
    const timer = this.timers.get(client.id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(client.id);
    this.failures.delete(client.id);
  }

  private async revalidate(
    client: Socket,
    cookieHeader: string | undefined,
    expected: TenantUserPrincipal,
    scheduleNext: (retry?: boolean) => void,
  ): Promise<void> {
    try {
      const current = await this.auth.authenticate(cookieHeader);
      if (!client.connected) { this.unwatch(client); return; }
      if (
        current.sessionId !== expected.sessionId ||
        current.tenantId !== expected.tenantId ||
        current.userId !== expected.userId
      ) {
        client.disconnect(true);
        this.unwatch(client);
        return;
      }
      this.failures.delete(client.id);
      scheduleNext();
    } catch (error) {
      if (error instanceof ServiceUnavailableException && client.connected) {
        const count = (this.failures.get(client.id) ?? 0) + 1;
        if (count < REVALIDATE_MAX_TRANSIENT_FAILURES) {
          this.failures.set(client.id, count);
          scheduleNext(true);
          return;
        }
      }
      client.disconnect(true);
      this.unwatch(client);
    }
  }
}

@WebSocketGateway({
  path: REALTIME_SOCKET_PATH,
  transports: ['websocket'],
  serveClient: false,
  connectionStateRecovery: {
    maxDisconnectionDuration: REALTIME_RECOVERY_MS,
    skipMiddlewares: false,
  },
})
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;
  private readonly authenticatedSockets = new Set<string>();
  /** Lần báo "đang nhìn" gần nhất của từng socket (chặn gửi dồn dập). */
  private readonly lookingAt = new Map<string, { looking: boolean; at: number }>();
  /** Socket của trợ lý máy tính: tách hẳn khỏi socket web (không vào phòng của web, không tính trực tuyến, không gửi sự kiện). */
  private readonly assistantSockets = new Map<string, ReturnType<typeof setTimeout> | undefined>();
  /** Socket của KHÁCH vào họp: chỉ vào phòng cá nhân của mã khách, chỉ dùng 3 lệnh họp; hẹn giờ ngắt khi thẻ khách hết hạn. */
  private readonly guestSockets = new Map<string, ReturnType<typeof setTimeout>>();
  /** Socket của KHÁCH ERP Connect: chỉ vào phòng riêng của khách, xác thực lại định kỳ, không bao giờ tính trực tuyến. */
  private readonly customerSockets = new Map<string, ReturnType<typeof setInterval>>();
  /** Socket NHÂN VIÊN đang vào thêm phòng khách ở doanh nghiệp khác (liên kết tài khoản ERP): hẹn giờ làm mới danh sách phòng. */
  private readonly partnerTimers = new Map<string, ReturnType<typeof setInterval>>();
  /** Lần xin làm mới phòng khách gần nhất của từng socket (chặn gửi dồn dập). */
  private readonly partnerRefreshAt = new Map<string, number>();

  constructor(
    @Inject(REALTIME_AUTH_CLIENT)
    private readonly auth: RealtimeAuthClient,
    private readonly origins: RealtimeOriginPolicy,
    private readonly revalidator: RealtimeSessionRevalidator,
    private readonly metrics: RealtimeMetrics = new RealtimeMetrics(),
    @Optional() private readonly typing?: RealtimeChatTyping,
    @Optional() private readonly rooms?: RealtimeProcedureRooms,
    @Optional() private readonly socialRooms?: RealtimeSocialRooms,
    @Optional() private readonly coreChatTyping?: RealtimeCoreChatTyping,
    @Optional() private readonly presence?: RealtimePresence,
    @Optional() private readonly calls?: RealtimeCalls,
    @Optional() @Inject(MeetingGuestTokens) private readonly guestTokens?: MeetingGuestTokens | null,
    @Optional() @Inject(RealtimeConnect) private readonly connect?: RealtimeConnect | null,
  ) {
    this.presence?.attach((tenantId, event) => this.emitRoomEvent(tenantRoom(tenantId), event));
    // Khách ERP Connect vào/rời mạng: chỉ tới nhân viên api trả (người phụ trách, được giao, trong hội thoại 1-1 của khách), theo cài đặt riêng tư của khách.
    this.connect?.presence?.attach((space, event) => this.announceCustomerPresence(space, event));
  }

  private async announceCustomerPresence(space: string, event: RealtimeEventEnvelope): Promise<void> {
    const tenantId = connectTenantOfSpace(space);
    const directory = this.connect?.directory;
    if (!tenantId || !directory?.presenceRecipients) return;
    const signal = event.data as { userId: string; online: boolean; lastSeenAt: string | null };
    const staff = await directory.presenceRecipients(tenantId, signal.userId);
    for (const staffUserId of staff) {
      await this.emitRoomEvent(userRoom(tenantId, staffUserId), presenceEnvelope(tenantId, staffUserId, { participantType: 'customer', participantId: signal.userId, online: signal.online, lastSeenAt: signal.lastSeenAt }, event.occurredAt));
    }
  }

  async handleConnection(client: Socket): Promise<void> {
    // Trợ lý máy tính xác thực bằng khoá thiết bị, không phải trình duyệt nên không có Origin và không dùng cookie.
    const deviceToken = assistantDeviceToken(client);
    if (deviceToken) {
      await this.handleAssistantConnection(client, deviceToken);
      return;
    }
    const origin = headerText(client.handshake.headers.origin);
    const cookieHeader = headerText(client.handshake.headers.cookie);
    const authToken = (client.handshake.auth as { token?: unknown } | undefined)?.token;
    // App khách ERP Connect: không Origin, không cookie, thẻ `cx1` trong `auth.token` (không phải thông tin trình duyệt tự gửi kèm nên không cần kiểm Origin).
    if (!origin && !cookieHeader && this.connect) {
      const appClaims = this.connect.claimsFrom(undefined, authToken);
      if (appClaims) {
        await this.handleCustomerConnection(client, appClaims);
        return;
      }
    }
    if (!this.origins.allows(origin)) {
      this.metrics.authFailed('origin');
      client.disconnect(true);
      return;
    }
    // Khách ERP Connect (thẻ `cx1`): đi đường riêng, không bao giờ qua xác thực của nhân viên.
    const customerClaims = this.connect?.claimsFrom(readCookie(cookieHeader, 'ep_connect'), authToken);
    if (customerClaims && this.connect) {
      await this.handleCustomerConnection(client, customerClaims);
      return;
    }
    let principal: TenantUserPrincipal;
    try {
      principal = verifiedSocketPrincipal(client.request) ?? await this.auth.authenticate(cookieHeader);
    } catch {
      // Không có phiên đăng nhập: khách vào họp (thẻ ký gắn một cuộc họp) hoặc từ chối.
      const guest = verifiedSocketGuest(client.request) ?? this.guestTokens?.fromCookie(cookieHeader);
      if (guest && this.calls?.guestsEnabled) {
        await this.handleGuestConnection(client, guest);
        return;
      }
      this.metrics.authFailed('session');
      client.disconnect(true);
      return;
    }
    try {
      if (!client.connected) return;
      await client.join(userRoom(principal.tenantId, principal.userId));
      await client.join(sessionRoom(principal.sessionId));
      await client.join(tenantRoom(principal.tenantId));
      if (!client.connected) return;
      client.data.principal = principal;
      this.authenticatedSockets.add(client.id);
      this.metrics.socketConnected();
      if (client.recovered) this.metrics.reconnected();
      // Per-connection control frames must not inflate the shared recovery log.
      this.server.local.to(client.id).emit('session.ready', {
        sessionId: principal.sessionId,
        tenantId: principal.tenantId,
        userId: principal.userId,
      });
      this.revalidator.watch(client, cookieHeader, principal);
      // Nhân viên là khách của doanh nghiệp khác bằng tài khoản ERP: vào thêm phòng khách của mình ở đó (api nội bộ trả, không bao giờ theo dữ liệu của client).
      void this.joinPartnerRooms(client, principal).catch(() => undefined);
      // Trạng thái trực tuyến là phụ: Valkey chậm hay lỗi không được làm hỏng kết nối.
      // Cửa sổ chat của trợ lý máy tính tự báo (auth.client); chỉ đổi việc có tính là "đang mở web" không (mục 5c), không đổi quyền.
      // `auth.calls`: trang đó đổ chuông cuộc gọi; có thì cuộc gọi đến của người này chỉ đổ chuông ở trợ lý (docs/internal-calls.md).
      const handshake = client.handshake.auth as { client?: unknown; calls?: unknown } | undefined;
      const desktopChat = handshake?.client === 'desktop-chat';
      const desktopCalls = desktopChat && handshake?.calls === true;
      client.data.desktopCalls = desktopCalls;
      void this.presence?.connected(principal, client.id, { desktopChat, desktopCalls }).catch(() => undefined);
    } catch {
      this.metrics.authFailed('session');
      client.disconnect(true);
    }
  }

  /**
   * KHÁCH của ERP Connect: xác thực thẻ + phiên còn sống (hỏi `api` nội bộ), rồi CHỈ vào phòng riêng của khách. Không vào phòng tenant/phiên, không presence, không nhận
   * sự kiện chat nội bộ. Phiên bị thu hồi/khách bị chặn: tối đa một phút sau socket bị ngắt (xác thực lại định kỳ).
   */
  private async handleCustomerConnection(client: Socket, claims: import('@enterprise-platform/platform-connect/tokens').CustomerAccessClaims): Promise<void> {
    const connect = this.connect;
    if (!connect) return client.disconnect(true) as unknown as void;
    if ((await connect.directory.sessionAlive(claims)) !== 'alive') {
      this.metrics.authFailed('session');
      client.disconnect(true);
      return;
    }
    if (!client.connected) return;
    await client.join(connectCustomerRoom(claims.tenantId, claims.accountId));
    if (!client.connected) return;
    client.data.customer = claims;
    const timer = setInterval(() => {
      void (async () => {
        const state = await connect.directory.sessionAlive(claims);
        if (state === 'dead' || claims.expiresAt + 30 * 24 * 3_600_000 < Date.now()) client.disconnect(true);
      })();
    }, CONNECT_CUSTOMER_REVALIDATE_MS);
    timer.unref?.();
    this.customerSockets.set(client.id, timer);
    this.metrics.socketConnected();
    // Trạng thái trực tuyến của khách: không gian riêng của doanh nghiệp (không vào danh sách trực tuyến của công ty). Phụ: lỗi không làm hỏng kết nối.
    void connect.presence?.track(connectPresenceSpace(claims.tenantId), claims.accountId, client.id).catch(() => undefined);
    this.server.local.to(client.id).emit('session.ready', { sessionId: `customer:${claims.sessionId}`, tenantId: claims.tenantId, userId: claims.accountId, customer: true });
  }

  /**
   * Phòng khách của nhân viên ở các doanh nghiệp khác (`connect:customer:<B>:<khách>`, theo liên kết tài khoản ERP do api nội bộ trả): vào phòng mới, rời phòng không còn
   * (bị khoá, rời, thu hồi liên kết), kèm phòng đánh dấu để sự kiện cuộc gọi phía khách không tới socket nhân viên. Làm mới định kỳ và khi client xin (vừa nhận lời mời).
   */
  private async joinPartnerRooms(client: Socket, principal: TenantUserPrincipal): Promise<void> {
    const directory = this.connect?.directory;
    if (!directory?.partnerRooms) return;
    const rooms = await directory.partnerRooms(principal.tenantId, principal.userId);
    if (!client.connected) return;
    const previous = (client.data.partnerRooms as readonly ConnectPartnerRoomRef[] | undefined) ?? [];
    const next = new Set(rooms.map((room) => connectCustomerRoom(room.tenantId, room.customerId)));
    for (const room of previous) {
      const name = connectCustomerRoom(room.tenantId, room.customerId);
      if (!next.has(name)) {
        await client.leave(name);
        await client.leave(connectPartnerCallRoom(room.tenantId, room.customerId));
        void this.connect?.presence?.disconnected(partnerPresenceKey(client.id, room.tenantId)).catch(() => undefined);
      }
    }
    for (const name of next) await client.join(name);
    // Cuộc gọi phía khách của chính mình ở doanh nghiệp đó: bản bọc `connect.partner.call` (chỉ socket nhân viên vào phòng này).
    for (const room of rooms) await client.join(connectPartnerCallRoom(room.tenantId, room.customerId));
    if (rooms.length > 0) await client.join(CONNECT_PARTNER_SOCKETS_ROOM);
    else if (previous.length > 0) await client.leave(CONNECT_PARTNER_SOCKETS_ROOM);
    client.data.partnerRooms = rooms;
    // Nhân viên đang là khách ở doanh nghiệp khác: trực tuyến như khách đó ở doanh nghiệp đó (mỗi doanh nghiệp một khoá). Ghi SAU khi đã lưu danh sách phòng để lúc
    // ngắt kết nối bỏ được đúng các khoá này.
    const known = new Set(previous.map((room) => connectCustomerRoom(room.tenantId, room.customerId)));
    // Đã bật "Ẩn trạng thái hoạt động": không hiện là khách trực tuyến ở doanh nghiệp khác (nhân viên ở đó không thấy).
    const hidden = rooms.length > 0 && typeof this.presence?.isHidden === 'function'
      ? await this.presence.isHidden(principal.tenantId, principal.userId).catch(() => false)
      : false;
    for (const room of hidden ? [] : rooms) {
      if (client.connected && !known.has(connectCustomerRoom(room.tenantId, room.customerId))) {
        void this.connect?.presence?.track(connectPresenceSpace(room.tenantId), room.customerId, partnerPresenceKey(client.id, room.tenantId)).catch(() => undefined);
      }
    }
    if (!this.partnerTimers.has(client.id) && client.connected) {
      const timer = setInterval(() => void this.joinPartnerRooms(client, principal).catch(() => undefined), CONNECT_PARTNER_REFRESH_MS);
      timer.unref?.();
      this.partnerTimers.set(client.id, timer);
    }
  }

  /** Client nhân viên vừa nhận lời mời bằng tài khoản ERP: xin làm mới phòng khách ngay (tối đa một lần mỗi 5 giây mỗi socket). */
  @SubscribeMessage('connect.partner.refresh')
  async handlePartnerRefresh(@ConnectedSocket() client: Socket): Promise<{ ok: boolean }> {
    const principal = client.data?.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.authenticatedSockets.has(client.id)) return { ok: false };
    const last = this.partnerRefreshAt.get(client.id) ?? 0;
    if (Date.now() - last < 5_000) return { ok: false };
    this.partnerRefreshAt.set(client.id, Date.now());
    try {
      await this.joinPartnerRooms(client, principal);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /**
   * "Đang nhập" trong một hội thoại ERP Connect, cả hai chiều: socket KHÁCH (thẻ cx1) hoặc socket NHÂN VIÊN (phiên ERP). Chỉ tới người của chính hội thoại (api kiểm quyền:
   * khách bằng đường nội bộ, nhân viên bằng cookie của chính nhân viên), không tới ai khác, không phát vào phòng công ty.
   */
  @SubscribeMessage('connect.typing')
  async handleConnectTyping(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<void> {
    const claims = client.data?.customer as import('@enterprise-platform/platform-connect/tokens').CustomerAccessClaims | undefined;
    const connect = this.connect;
    if (!claims) {
      // Nhân viên gõ ở PHÍA KHÁCH của doanh nghiệp khác (`{ conversationId, tenantCode }`): chỉ khi socket đã vào phòng khách của doanh nghiệp đó.
      const partnerCode = (body as { tenantCode?: unknown } | null)?.tenantCode;
      if (typeof partnerCode === 'string') {
        await this.handlePartnerTyping(client, partnerCode, body);
        return;
      }
      await this.handleStaffConnectTyping(client, body);
      return;
    }
    if (!connect || !this.customerSockets.has(client.id) || !connect.allowTyping(client.id)) return;
    const conversationId = (body as { conversationId?: unknown } | null)?.conversationId;
    if (typeof conversationId !== 'string' || conversationId.length > 64) return;
    try {
      const recipients = await connect.directory.typingRecipients(claims, conversationId);
      if (!recipients) return;
      const envelope = typingEnvelope(claims.tenantId, claims.accountId, conversationId, '');
      for (const accountId of recipients.customers) await this.emitRoomEvent(connectCustomerRoom(claims.tenantId, accountId), envelope);
      // "Đang nhập" của khách chỉ tới ĐÚNG những nhân viên API đã trả (người phụ trách, được giao, thành viên): không phát vào phòng công ty nên nhân viên ngoài phạm vi không biết khách/hội thoại nào đang nhập.
      for (const staffUserId of recipients.staffUserIds.slice(0, 50)) await this.emitRoomEvent(userRoom(claims.tenantId, staffUserId), envelope);
    } catch {
      // Tín hiệu tạm: best-effort.
    }
  }

  /**
   * Nhân viên là KHÁCH của doanh nghiệp khác (tài khoản ERP) đang gõ: đi đúng đường "đang nhập" của khách (api nội bộ kiểm khách là thành viên hội thoại ở doanh nghiệp đó),
   * người gõ là tài khoản khách của chính socket này ở doanh nghiệp đó (lấy từ danh sách phòng api đã trả, không từ dữ liệu client).
   */
  private async handlePartnerTyping(client: Socket, tenantCode: string, body: unknown): Promise<void> {
    const connect = this.connect;
    const room = ((client.data?.partnerRooms as readonly ConnectPartnerRoomRef[] | undefined) ?? []).find((r) => r.tenantCode === tenantCode);
    if (!connect || !room || !this.authenticatedSockets.has(client.id) || !connect.allowTyping(client.id)) return;
    const conversationId = (body as { conversationId?: unknown } | null)?.conversationId;
    if (typeof conversationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(conversationId)) return;
    try {
      const recipients = await connect.directory.typingRecipients({ tenantId: room.tenantId, accountId: room.customerId, sessionId: '', expiresAt: 0 }, conversationId.toLowerCase());
      if (!recipients) return;
      const envelope = typingEnvelope(room.tenantId, room.customerId, conversationId.toLowerCase(), '');
      for (const accountId of recipients.customers.filter((id) => id !== room.customerId)) await this.emitRoomEvent(connectCustomerRoom(room.tenantId, accountId), envelope);
      for (const staffUserId of recipients.staffUserIds.slice(0, 50)) await this.emitRoomEvent(userRoom(room.tenantId, staffUserId), envelope);
    } catch {
      // Tín hiệu tạm: best-effort.
    }
  }

  /**
   * NHÂN VIÊN gõ trong hội thoại khách: người gõ lấy từ phiên của socket; api (bằng cookie `ep_access` của chính họ) quyết hội thoại có trong phạm vi không và ai nhận.
   * Khách nhận ở phòng riêng của mình; khách chưa được biết nhân viên này (chưa nhắn, không phải người phụ trách) thì tín hiệu không mang mã/tên. Nhân viên khác cùng hội thoại
   * nhận ở phòng cá nhân của họ. Tín hiệu tạm: mọi lỗi đều nuốt.
   */
  private async handleStaffConnectTyping(client: Socket, body: unknown): Promise<void> {
    const principal = client.data?.principal as TenantUserPrincipal | undefined;
    const connect = this.connect;
    if (!principal || !connect?.directory.staffTypingRecipients || !this.authenticatedSockets.has(client.id)) return;
    const conversationId = (body as { conversationId?: unknown } | null)?.conversationId;
    if (typeof conversationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(conversationId) || !connect.allowTyping(client.id)) return;
    try {
      const recipients = await connect.directory.staffTypingRecipients(principal.tenantId, principal.userId, headerText(client.handshake.headers.cookie), conversationId.toLowerCase());
      if (!recipients) return;
      const toCustomers = staffTypingEnvelope(principal.tenantId, conversationId.toLowerCase(), recipients.visibleToCustomers ? principal.userId : null, recipients.name);
      for (const accountId of recipients.customers.slice(0, 1_000)) await this.emitRoomEvent(connectCustomerRoom(principal.tenantId, accountId), toCustomers);
      const toStaff = staffTypingEnvelope(principal.tenantId, conversationId.toLowerCase(), principal.userId, recipients.name);
      for (const staffUserId of recipients.staffUserIds.filter((id) => id !== principal.userId).slice(0, 50)) await this.emitRoomEvent(userRoom(principal.tenantId, staffUserId), toStaff);
    } catch {
      // Tín hiệu tạm: best-effort.
    }
  }

  /**
   * KHÁCH vào họp: không vào phòng công ty, phiên, trực tuyến; chỉ vào phòng cá nhân của mã khách (để nhận `call.state` của cuộc họp). Hết hạn thẻ
   * thì ngắt (khách nhập tên lại). Không tính trực tuyến, không xác thực lại định kỳ (thẻ tự hết hạn, không có phiên để thu hồi).
   */
  private async handleGuestConnection(client: Socket, guest: MeetingGuest): Promise<void> {
    if (!client.connected) return;
    await client.join(userRoom(guest.tenantId, guest.guestId));
    if (!client.connected) return;
    client.data.guest = guest;
    const remaining = Math.max(1_000, Math.min(MEETING_GUEST_TTL_MS, guest.expiresAt - Date.now()));
    const timer = setTimeout(() => client.disconnect(true), remaining);
    timer.unref?.();
    this.guestSockets.set(client.id, timer);
    this.metrics.socketConnected();
    this.server.local.to(client.id).emit('session.ready', {
      sessionId: `guest:${guest.guestId}`,
      tenantId: guest.tenantId,
      userId: guest.guestId,
      guest: true,
    });
  }

  /**
   * Máy của trợ lý: xác thực khoá thiết bị, vào đúng hai phòng riêng (mọi máy của người đó; máy này), rồi xác thực lại định kỳ để
   * gỡ máy có hiệu lực trong chừng một phút. Khoá bị từ chối (sai, đã gỡ, công ty bị khoá) thì báo `assistant.revoked` để app dừng
   * nối lại; lỗi tạm của dịch vụ xác thực thì chỉ ngắt, app tự nối lại.
   */
  private async handleAssistantConnection(client: Socket, token: string): Promise<void> {
    const authenticate = this.auth.authenticateDevice?.bind(this.auth);
    if (!authenticate) {
      client.disconnect(true);
      return;
    }
    let identity: DeviceIdentity;
    try {
      identity = await authenticate(token);
    } catch (error) {
      this.metrics.authFailed('device');
      if (error instanceof UnauthorizedException) client.emit(ASSISTANT_REVOKED_EVENT, { reason: 'invalid' });
      client.disconnect(true);
      return;
    }
    if (!client.connected) return;
    await client.join(assistantRoom(identity.tenantId, identity.userId));
    await client.join(assistantDeviceRoom(identity.tenantId, identity.deviceId));
    if (!client.connected) return;
    client.data.assistant = identity;
    this.assistantSockets.set(client.id, undefined);
    this.metrics.socketConnected();
    this.server.local.to(client.id).emit('session.ready', {
      sessionId: `device:${identity.deviceId}`,
      tenantId: identity.tenantId,
      userId: identity.userId,
    });
    this.watchAssistant(client, token, authenticate);
  }

  private watchAssistant(client: Socket, token: string, authenticate: (token: string) => Promise<DeviceIdentity>): void {
    const scheduleNext = () => {
      if (!client.connected || !this.assistantSockets.has(client.id)) return;
      const delay = 60_000 * (0.8 + Math.random() * 0.4);
      this.assistantSockets.set(client.id, setTimeout(() => void check(), delay));
    };
    const check = async () => {
      try {
        await authenticate(token);
        scheduleNext();
      } catch (error) {
        if (error instanceof UnauthorizedException) {
          client.emit(ASSISTANT_REVOKED_EVENT, { reason: 'revoked' });
          client.disconnect(true);
        } else {
          scheduleNext();
        }
      }
    };
    scheduleNext();
  }

  /** Giao một thông báo tới mọi máy trợ lý của người dùng (kể cả các replica khác qua Redis Streams). */
  async emitAssistantNotice(tenantId: string, userId: string, notice: AssistantNotice): Promise<void> {
    if (!this.server) throw new Error('Realtime gateway is not ready.');
    const room = assistantRoom(tenantId, userId);
    const offset = await this.publishClusterEvent(room, ASSISTANT_NOTICE_EVENT, notice);
    this.metrics.deliveryPublished(ASSISTANT_NOTICE_EVENT, notice.occurredAt);
    this.server.local.to(room).emit(ASSISTANT_NOTICE_EVENT, notice, offset);
  }

  /** Báo mọi máy trợ lý của người dùng gỡ các mục thông báo đã bị xoá khỏi chuông (kể cả các replica khác qua Redis Streams). */
  async emitAssistantNoticeRemoved(tenantId: string, userId: string, removal: AssistantNoticeRemoval): Promise<void> {
    if (!this.server) throw new Error('Realtime gateway is not ready.');
    const room = assistantRoom(tenantId, userId);
    const offset = await this.publishClusterEvent(room, ASSISTANT_NOTICE_REMOVED_EVENT, removal);
    this.metrics.deliveryPublished(ASSISTANT_NOTICE_REMOVED_EVENT, removal.occurredAt);
    this.server.local.to(room).emit(ASSISTANT_NOTICE_REMOVED_EVENT, removal, offset);
  }

  /**
   * Client báo "tôi đang gõ / ngừng gõ" ở một node chat.
   *
   * Chỉ socket đã xác thực mới được gửi; người gõ lấy từ phiên chứ không từ nội
   * dung tin. Đây là tín hiệu tạm nên mọi lỗi đều bị nuốt: mất một lần "đang gõ"
   * không được làm hỏng kết nối hay chặn các tin chat thật.
   */
  @SubscribeMessage('chat.typing')
  async handleChatTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<void> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.typing || !this.authenticatedSockets.has(client.id)) return;
    try {
      await this.typing.handle(
        principal,
        client.id,
        headerText(client.handshake.headers.cookie),
        body,
        (event) => this.emitUserEvent(event),
      );
    } catch {
      // Best-effort.
    }
  }

  /**
   * Trang web báo "tôi đang nhìn trang ERP" (`{ looking: boolean }`: tab đang hiện và cửa sổ đang được chọn), gửi khi đổi trạng thái và nhắc lại
   * định kỳ khi còn nhìn. Máy chủ dùng để quyết định trợ lý máy tính có báo hay không (`alert`). Chỉ socket web đã xác thực; socket của cửa sổ trợ lý
   * không bao giờ tính. Tín hiệu tạm nên mọi lỗi đều bị nuốt, và bị chặn nếu gửi dồn dập.
   */
  @SubscribeMessage('presence.looking')
  async handlePresenceLooking(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<void> {
    if (!this.presence || !client.data.principal || !this.authenticatedSockets.has(client.id)) return;
    const looking = (body as { looking?: unknown } | null)?.looking;
    if (typeof looking !== 'boolean') return;
    const now = Date.now();
    const last = this.lookingAt.get(client.id);
    // Cùng trạng thái gửi dồn trong 1 giây (trang lỗi hoặc cố tình) thì bỏ; đổi trạng thái luôn được nhận.
    if (last && last.looking === looking && now - last.at < 1_000) return;
    this.lookingAt.set(client.id, { looking, at: now });
    try {
      await this.presence.setLooking(client.id, looking);
    } catch {
      // Best-effort.
    }
  }

  /**
   * "Đang nhập" ở một cuộc trò chuyện của chat core. Core API (bằng cookie của người gõ) quyết định ai nhận; cuộc chung
   * toàn công ty gửi cho mọi phiên của công ty trừ chính socket đang gõ. Tín hiệu tạm nên mọi lỗi đều bị nuốt.
   */
  @SubscribeMessage('core-chat.typing')
  async handleCoreChatTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<void> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.coreChatTyping || !this.authenticatedSockets.has(client.id)) return;
    try {
      await this.coreChatTyping.handle(principal, client.id, headerText(client.handshake.headers.cookie), body, {
        user: (event) => this.emitUserEvent(event),
        company: (event, exceptSocketId) => this.emitRoomEvent(tenantRoom(principal.tenantId), event, [exceptSocketId]),
      });
    } catch {
      // Best-effort.
    }
  }


  /**
   * Cuộc gọi thoại/video của chat nội bộ (xem `realtime-calls.ts`). Chỉ socket web đã xác thực; người gọi/người gửi lấy từ phiên.
   * Mỗi thao tác trả `CallAck` qua acknowledgement của socket (lỗi thành `{ ok: false, error, message }`, không ném).
   */
  @SubscribeMessage(CALL_INVITE_CLIENT_EVENT)
  async handleCallInvite(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    return this.callAction(client, (calls, principal) =>
      calls.invite(principal, client.id, headerText(client.handshake.headers.cookie), body, this.callEmitter()),
    );
  }

  /** Vào họp bằng link (xem `RealtimeCalls.joinMeeting`): ack là trạng thái phòng; thẻ LiveKit xin ở `POST calls/:callId/token`. */
  @SubscribeMessage(CALL_MEETING_JOIN_CLIENT_EVENT)
  async handleMeetingJoin(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    const guest = this.guestOf(client);
    if (guest) return this.guestCallAction((calls) => calls.joinMeetingAsGuest(guest, client.id, body, this.callEmitter()));
    return this.callAction(client, (calls, principal) =>
      calls.joinMeeting(principal, client.id, headerText(client.handshake.headers.cookie), body, this.callEmitter()),
    );
  }

  /**
   * Gọi trong hội thoại ERP Connect: socket của KHÁCH (khách gọi doanh nghiệp) hoặc của NHÂN VIÊN (nhân viên gọi khách). Người gọi lấy từ phiên của socket;
   * quyền vào hội thoại do api quyết (nhân viên bằng cookie của chính họ, khách bằng đường nội bộ).
   */
  @SubscribeMessage(CONNECT_CALL_INVITE_CLIENT_EVENT)
  async handleConnectCallInvite(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    const customer = this.customerOf(client);
    if (customer) return this.customerCallAction((calls) => calls.startConnect({ kind: 'customer', customer }, client.id, body, this.callEmitter()));
    return this.callAction(client, (calls, principal) =>
      calls.startConnect({ kind: 'staff', principal, cookieHeader: headerText(client.handshake.headers.cookie) }, client.id, body, this.callEmitter()),
    );
  }

  @SubscribeMessage(CALL_ACCEPT_CLIENT_EVENT)
  async handleCallAccept(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    const customer = this.customerOf(client);
    if (customer) return this.customerCallAction((calls) => calls.customerAccept(customer, client.id, body, this.callEmitter()));
    return this.callAction(client, (calls, principal) => calls.accept(principal, client.id, body, this.callEmitter()));
  }

  @SubscribeMessage(CALL_DECLINE_CLIENT_EVENT)
  async handleCallDecline(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    const customer = this.customerOf(client);
    if (customer) return this.customerCallAction((calls) => calls.customerDecline(customer, body, this.callEmitter()));
    return this.callAction(client, (calls, principal) => calls.decline(principal, body, this.callEmitter()));
  }

  @SubscribeMessage(CALL_END_CLIENT_EVENT)
  async handleCallEnd(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    const customer = this.customerOf(client);
    if (customer) return this.customerCallAction((calls) => calls.customerEnd(customer, body, this.callEmitter()));
    const guest = this.guestOf(client);
    if (guest) return this.guestCallAction((calls) => calls.end(guestAsPrincipal(guest), body, this.callEmitter()));
    return this.callAction(client, (calls, principal) => calls.end(principal, body, this.callEmitter()));
  }

  /** Khách ERP Connect vào phòng họp của cuộc họp gắn hội thoại (`{ meetingId }`); thẻ LiveKit xin ở `POST /api/connect/v1/calls/:callId/token`. */
  @SubscribeMessage(CONNECT_MEETING_JOIN_CLIENT_EVENT)
  async handleConnectMeetingJoin(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    const customer = this.customerOf(client);
    if (!customer) return { ok: false, error: 'forbidden', message: 'Chỉ khách hàng vào họp bằng đường này.' };
    return this.customerCallAction((calls) => calls.joinMeetingAsCustomer(customer, client.id, body, this.callEmitter()));
  }

  @SubscribeMessage(CALL_ADD_CLIENT_EVENT)
  async handleCallAdd(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    // Khách ERP Connect "👥 Thêm người" (chỉ người của chính hội thoại; api kiểm).
    const customer = this.customerOf(client);
    if (customer) return this.customerCallAction((calls) => calls.customerAdd(customer, body, this.callEmitter()));
    return this.callAction(client, (calls, principal) =>
      calls.add(principal, headerText(client.handshake.headers.cookie), body, this.callEmitter()),
    );
  }

  @SubscribeMessage(CALL_MODERATE_CLIENT_EVENT)
  async handleCallModerate(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    return this.callAction(client, (calls, principal) => calls.moderate(principal, body, this.callEmitter()));
  }

  @SubscribeMessage(CALL_HEARTBEAT_CLIENT_EVENT)
  async handleCallHeartbeat(@ConnectedSocket() client: Socket, @MessageBody() body: unknown): Promise<CallAck> {
    const customer = this.customerOf(client);
    if (customer) return this.customerCallAction((calls) => calls.customerHeartbeat(customer, body, client.id, this.callEmitter()));
    const guest = this.guestOf(client);
    // Nhịp tim từ socket này cũng cho socket này giữ người đó trong cuộc (socket vừa nối lại sau khi rớt mạng không làm rớt cuộc gọi).
    if (guest) return this.guestCallAction((calls) => calls.heartbeat(guestAsPrincipal(guest), body, client.id, this.callEmitter()));
    return this.callAction(client, (calls, principal) => calls.heartbeat(principal, body, client.id, this.callEmitter()));
  }

  /** Khách ERP Connect của socket này (chỉ socket khách đã xác thực; không bao giờ là socket nhân viên). */
  private customerOf(client: Socket): ConnectCustomerCaller | undefined {
    if (!this.customerSockets.has(client.id) || this.authenticatedSockets.has(client.id)) return undefined;
    const claims = client.data?.customer as { tenantId?: string; accountId?: string; sessionId?: string } | undefined;
    if (!claims?.tenantId || !claims.accountId) return undefined;
    // Phiên của thẻ khách: để chỉ một máy của khách nhận được cuộc gọi (máy khác bị `answered_elsewhere`).
    return { tenantId: claims.tenantId, customerId: claims.accountId, ...(claims.sessionId ? { sessionId: claims.sessionId } : {}) };
  }

  private async customerCallAction(run: (calls: RealtimeCalls) => Promise<CallAck>): Promise<CallAck> {
    if (!this.calls?.connectEnabled) return { ok: false, error: 'not_supported', message: 'Tính năng gọi chưa được bật.' };
    try {
      return await run(this.calls);
    } catch {
      return { ok: false, error: 'unavailable', message: 'Chưa xử lý được cuộc gọi, vui lòng thử lại.' };
    }
  }

  /** Khách của socket này (chỉ khi socket là socket khách, không phải người dùng đăng nhập). */
  private guestOf(client: Socket): MeetingGuest | undefined {
    if (!this.guestSockets.has(client.id) || this.authenticatedSockets.has(client.id)) return undefined;
    return client.data?.guest as MeetingGuest | undefined;
  }

  private async guestCallAction(run: (calls: RealtimeCalls) => Promise<CallAck>): Promise<CallAck> {
    if (!this.calls?.guestsEnabled) return { ok: false, error: 'not_supported', message: 'Khách chưa vào họp được trên hệ thống này.' };
    try {
      return await run(this.calls);
    } catch {
      return { ok: false, error: 'unavailable', message: 'Chưa xử lý được cuộc họp, vui lòng thử lại.' };
    }
  }

  private async callAction(
    client: Socket,
    run: (calls: RealtimeCalls, principal: TenantUserPrincipal) => Promise<CallAck>,
  ): Promise<CallAck> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.authenticatedSockets.has(client.id)) {
      return { ok: false, error: 'forbidden', message: 'Phiên đăng nhập không hợp lệ.' };
    }
    if (!this.calls) return { ok: false, error: 'not_supported', message: 'Tính năng gọi chưa bật.' };
    try {
      return await run(this.calls, principal);
    } catch {
      return { ok: false, error: 'unavailable', message: 'Chưa xử lý được cuộc gọi, vui lòng thử lại.' };
    }
  }

  /** Bộ phát sự kiện cuộc gọi (vào phòng cá nhân của từng người, mọi replica). Dùng cả ở REST (`RealtimeCallsController`). */
  callEmitter() {
    return {
      user: (event: RealtimeEventEnvelope) => this.emitUserEvent(event),
      // Khách ERP Connect: chỉ phòng riêng của chính khách (`event.userId` là mã khách).
      // Socket nhân viên vào phòng khách qua liên kết tài khoản ERP không nhận bản gốc (phòng đánh dấu bị loại: màn cuộc gọi nội bộ không đổ chuông lạ) mà nhận bản bọc
      // `connect.partner.call` ở phòng cuộc gọi riêng của khách đó (chỉ socket nhân viên của đúng người dùng ERP liên kết với khách này).
      customer: async (event: RealtimeEventEnvelope) => {
        await this.emitRoomEvent(connectCustomerRoom(event.tenantId, event.userId), event, [CONNECT_PARTNER_SOCKETS_ROOM]);
        await this.emitRoomEvent(connectPartnerCallRoom(event.tenantId, event.userId), partnerCallEnvelope(event));
      },
    };
  }

  /**
   * Xin vào phòng của một hồ sơ quy trình (khi người dùng mở hồ sơ).
   *
   * Chỉ socket đã xác thực; mỗi lần đều được procedure-api kiểm quyền bằng cookie của chính người đó. Trả về
   * `{ ok }` làm xác nhận (acknowledgement) để client biết đã vào phòng; mọi lỗi đều thành `ok: false`.
   */
  @SubscribeMessage('procedure.subscribe')
  async handleProcedureSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: boolean }> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.rooms || !this.authenticatedSockets.has(client.id)) return { ok: false };
    try {
      const ok = await this.rooms.subscribe(
        principal,
        client,
        headerText(client.handshake.headers.cookie),
        body,
      );
      this.metrics.procedureJoin(ok ? 'joined' : 'denied');
      return { ok };
    } catch {
      this.metrics.procedureJoin('error');
      return { ok: false };
    }
  }

  @SubscribeMessage('procedure.unsubscribe')
  async handleProcedureUnsubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<void> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.rooms || !this.authenticatedSockets.has(client.id)) return;
    try {
      await this.rooms.unsubscribe(principal, client, body);
    } catch {
      // Best-effort: rời phòng lỗi thì phòng tự dọn khi socket đóng.
    }
  }

  /**
   * Xin vào phòng tín hiệu của một nhóm Mạng nội bộ (khi người dùng mở nhóm). Payload `{ groupId }`.
   * social-api kiểm tư cách thành viên bằng cookie của chính người đó; trả `{ ok }` làm xác nhận.
   */
  @SubscribeMessage('social.subscribe')
  async handleSocialSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: boolean }> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.socialRooms || !this.authenticatedSockets.has(client.id)) return { ok: false };
    try {
      const ok = await this.socialRooms.subscribe(
        principal,
        client,
        headerText(client.handshake.headers.cookie),
        body,
      );
      this.metrics.socialJoin(ok ? 'joined' : 'denied');
      return { ok };
    } catch {
      this.metrics.socialJoin('error');
      return { ok: false };
    }
  }

  @SubscribeMessage('social.unsubscribe')
  async handleSocialUnsubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<void> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.socialRooms || !this.authenticatedSockets.has(client.id)) return;
    try {
      await this.socialRooms.unsubscribe(principal, client, body);
    } catch {
      // Best-effort: phòng tự dọn khi socket đóng.
    }
  }

  /** "Đang nhập" trong hồ sơ: chỉ socket đã vào phòng của hồ sơ đó; không gửi ngược lại cho chính socket đó. */
  @SubscribeMessage('procedure.typing')
  async handleProcedureTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<void> {
    const principal = client.data.principal as TenantUserPrincipal | undefined;
    if (!principal || !this.rooms || !this.authenticatedSockets.has(client.id)) return;
    try {
      await this.rooms.typing(principal, client.id, body, (room, signal) =>
        this.emitRoomEvent(
          room,
          {
            id: randomUUID(),
            event: 'procedure.comment.typing',
            version: 1,
            tenantId: principal.tenantId,
            userId: principal.userId,
            // Tín hiệu tạm, không nằm trong chuỗi thông báo có thứ tự.
            sequence: 1,
            occurredAt: new Date().toISOString(),
            data: signal,
          },
          [client.id],
        ),
      );
    } catch {
      // Best-effort như "đang nhập" của Workspace.
    }
  }

  handleDisconnect(client: Socket): void {
    this.rooms?.forget(client.id);
    this.socialRooms?.forget(client.id);
    this.typing?.forget(client.id);
    this.coreChatTyping?.forget(client.id);
    // Nhân viên cũng gõ được trong hội thoại khách: quên nhịp gõ của mọi socket, không chỉ socket khách.
    this.connect?.forget(client.id);
    this.lookingAt.delete(client.id);
    void this.calls?.forgetSocket(client.id, this.callEmitter()).catch(() => undefined);
    // Trợ lý (nơi đang đổ chuông thay web) mất kết nối: nếu không nối lại ngay thì web phải đổ chuông.
    const principal = client.data?.principal as TenantUserPrincipal | undefined;
    if (client.data?.desktopCalls === true && principal) this.calls?.desktopLeft(principal.tenantId, principal.userId, this.callEmitter());
    void this.presence?.disconnected(client.id).catch(() => undefined);
    // Khách ERP Connect, và socket nhân viên đang là khách ở doanh nghiệp khác: hết kết nối thì (sau thời gian chờ ngắn) thành ngoại tuyến.
    void this.connect?.presence?.disconnected(client.id).catch(() => undefined);
    for (const room of (client.data?.partnerRooms as readonly ConnectPartnerRoomRef[] | undefined) ?? []) {
      void this.connect?.presence?.disconnected(partnerPresenceKey(client.id, room.tenantId)).catch(() => undefined);
    }
    this.revalidator.unwatch(client);
    const partnerTimer = this.partnerTimers.get(client.id);
    if (partnerTimer !== undefined) clearInterval(partnerTimer);
    this.partnerTimers.delete(client.id);
    this.partnerRefreshAt.delete(client.id);
    if (this.authenticatedSockets.delete(client.id)) {
      this.metrics.socketDisconnected();
    }
    const customerTimer = this.customerSockets.get(client.id);
    if (customerTimer !== undefined) {
      clearInterval(customerTimer);
      this.customerSockets.delete(client.id);
      this.connect?.forget(client.id);
      this.metrics.socketDisconnected();
    }
    const guestTimer = this.guestSockets.get(client.id);
    if (guestTimer !== undefined) {
      clearTimeout(guestTimer);
      this.guestSockets.delete(client.id);
      this.metrics.socketDisconnected();
    }
    if (this.assistantSockets.has(client.id)) {
      const timer = this.assistantSockets.get(client.id);
      if (timer) clearTimeout(timer);
      this.assistantSockets.delete(client.id);
      this.metrics.socketDisconnected();
    }
  }

  async emitUserEvent(event: RealtimeEventEnvelope): Promise<void> {
    if (!this.server) throw new Error('Realtime gateway is not ready.');
    const room = userRoom(event.tenantId, event.userId);
    const offset = await this.publishClusterEvent(room, event.event, event);
    this.metrics.deliveryPublished(event.event, event.occurredAt);
    this.server.local.to(room).emit(event.event, event, offset);
  }

  /**
   * Đẩy một bao thư vào MỘT PHÒNG (khác phòng cá nhân), kể cả các replica khác qua Redis Streams.
   * `except` là id socket không nhận (ví dụ chính người đang gõ). Với sự kiện theo phòng, `userId` của
   * bao thư là người thực hiện chứ không phải người nhận.
   */
  async emitRoomEvent(
    room: string,
    event: RealtimeEventEnvelope,
    except: readonly string[] = [],
  ): Promise<void> {
    if (!this.server) throw new Error('Realtime gateway is not ready.');
    const offset = await this.publishClusterEvent(room, event.event, event, except);
    this.metrics.deliveryPublished(event.event, event.occurredAt);
    const target = this.server.local.to(room);
    (except.length > 0 ? target.except([...except]) : target).emit(event.event, event, offset);
  }

  async disconnectSession(
    sessionId: string,
    event: { readonly tenantId: string; readonly userId: string; readonly reason: string },
  ): Promise<void> {
    if (!this.server) throw new Error('Realtime gateway is not ready.');
    const room = sessionRoom(sessionId);
    const payload = {
      sessionId,
      tenantId: event.tenantId,
      userId: event.userId,
      reason: event.reason,
    };
    const offset = await this.publishClusterEvent(room, 'session.revoked', payload);
    await this.publishClusterDisconnect(room);
    this.metrics.sessionRevoked();
    this.server.local.to(room).emit('session.revoked', payload, offset);
    this.server.local.in(room).disconnectSockets(true);
  }

  private adapter(): { readonly namespace: string; readonly adapter: ReliableRedisStreamsAdapter } {
    const namespace = this.server.of('/');
    const adapter = namespace.adapter as unknown as ReliableRedisStreamsAdapter;
    if (!adapter || typeof adapter.uid !== 'string' || typeof adapter.doPublish !== 'function') {
      throw new Error('Redis Streams Socket.IO adapter is not configured.');
    }
    return { namespace: namespace.name, adapter };
  }

  private async publishClusterEvent(
    room: string,
    eventName: string,
    payload: unknown,
    except: readonly string[] = [],
  ): Promise<string> {
    const { namespace, adapter } = this.adapter();
    return adapter.doPublish({
      uid: adapter.uid,
      nsp: namespace,
      type: SOCKET_IO_CLUSTER_BROADCAST,
      data: {
        packet: {
          type: SOCKET_IO_EVENT_PACKET,
          nsp: namespace,
          data: [eventName, payload],
        },
        opts: { rooms: [room], except: [...except], flags: {} },
      },
    });
  }

  private async publishClusterDisconnect(room: string): Promise<void> {
    const { namespace, adapter } = this.adapter();
    await adapter.doPublish({
      uid: adapter.uid,
      nsp: namespace,
      type: SOCKET_IO_CLUSTER_DISCONNECT,
      data: {
        opts: { rooms: [room], except: [], flags: {} },
        close: true,
      },
    });
  }
}

function normalizeOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function headerText(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Khoá thiết bị của trợ lý nếu kết nối này là của trợ lý (`auth.kind === 'assistant'`); không thì `undefined` (kết nối web). */
function assistantDeviceToken(client: Socket): string | undefined {
  const auth = client.handshake.auth as { kind?: unknown; deviceToken?: unknown } | undefined;
  if (auth?.kind !== 'assistant' || typeof auth.deviceToken !== 'string') return undefined;
  const token = auth.deviceToken.trim();
  return token.length >= 20 && token.length <= 200 ? token : undefined;
}
