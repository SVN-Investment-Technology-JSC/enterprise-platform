import { randomUUID } from 'node:crypto';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { PRESENCE_KEYS, type PresenceSignal, type PresenceSnapshot, type RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import type { createClient } from 'redis';

/**
 * Nơi giữ trạng thái trực tuyến dùng chung giữa các replica realtime-api (Valkey). Mỗi socket là một mục có hạn:
 * replica còn sống gia hạn định kỳ; replica chết thì mục của nó tự hết hạn, không cần ai dọn.
 */
export interface PresenceStore {
  /** Thêm socket, trả số socket còn hạn của người đó sau khi thêm. */
  addSocket(tenantId: string, userId: string, socketId: string, expiresAt: number, now: number): Promise<number>;
  /** Bỏ socket, trả số socket còn hạn của người đó sau khi bỏ. */
  removeSocket(tenantId: string, userId: string, socketId: string, now: number): Promise<number>;
  /** Số socket còn hạn của một người. */
  liveSockets(tenantId: string, userId: string, now: number): Promise<number>;
  /**
   * Như `liveSockets` nhưng KHÔNG tính socket của cửa sổ chat trong trợ lý máy tính (mục 5c): dùng để biết người dùng có đang mở web
   * không. Kho không có hàm này thì dùng `liveSockets`.
   */
  liveWebSockets?(tenantId: string, userId: string, now: number): Promise<number>;
  /**
   * Số socket còn hạn của trang chat trong trợ lý máy tính có đổ chuông cuộc gọi (tiền tố {@link DESKTOP_CALL_SOCKET_PREFIX}): có thì cuộc
   * gọi đến chỉ đổ chuông ở trợ lý. Kho không có hàm này thì coi như không có trợ lý (web đổ chuông như cũ).
   */
  liveDesktopCallSockets?(tenantId: string, userId: string, now: number): Promise<number>;
  /**
   * Ghi (hoặc gia hạn) trạng thái "ĐANG NHÌN trang ERP" của một socket web: tab đang hiện VÀ cửa sổ đang được chọn. Có hạn tự hết (replica chết, trang
   * đóng đột ngột thì tự thành "không nhìn"). Kho không có hàm này thì trạng thái "đang nhìn" luôn là `false` (trợ lý luôn báo).
   */
  setLooking?(tenantId: string, userId: string, socketId: string, expiresAt: number, now: number): Promise<void>;
  /** Bỏ trạng thái "đang nhìn" của một socket (trang ẩn, mất focus, ngắt kết nối). */
  clearLooking?(tenantId: string, userId: string, socketId: string): Promise<void>;
  /** Số socket web đang báo "đang nhìn" còn hạn của một người. */
  liveLooking?(tenantId: string, userId: string, now: number): Promise<number>;
  /** Gia hạn các socket đang mở trên replica này. */
  refresh(entries: readonly PresenceEntry[], expiresAt: number): Promise<void>;
  /** Người dùng không còn socket nào: bỏ khỏi danh sách trực tuyến, ghi lần cuối còn kết nối. */
  markOffline(tenantId: string, userId: string, lastSeenAt: string): Promise<void>;
  snapshot(tenantId: string, now: number): Promise<PresenceSnapshot>;
}

export interface PresenceEntry {
  readonly tenantId: string;
  readonly userId: string;
  readonly socketId: string;
}

type RedisClient = ReturnType<typeof createClient>;

/** Socket của cửa sổ chat trong trợ lý máy tính được ghi với tiền tố này: vẫn tính là trực tuyến, nhưng không tính là "đang mở web". */
export const DESKTOP_CHAT_SOCKET_PREFIX = 'desktop-chat:';
/**
 * Trang chat của trợ lý có đổ chuông cuộc gọi (`auth.calls === true`): vẫn mang tiền tố {@link DESKTOP_CHAT_SOCKET_PREFIX} (không tính
 * "đang mở web"), thêm phần `calls:` để biết người dùng đang có trợ lý nhận cuộc gọi.
 */
export const DESKTOP_CALL_SOCKET_PREFIX = `${DESKTOP_CHAT_SOCKET_PREFIX}calls:`;

/** Khoá dùng chung với api (api đọc trạng thái trực tuyến cho chat với khách): `PRESENCE_KEYS` của contracts-realtime. */
const keys = PRESENCE_KEYS;

/**
 * Hạn của một lần báo "đang nhìn": trang gửi lại mỗi 30 giây khi còn nhìn; quá hạn thì coi như không nhìn (trợ lý báo). Phải lớn hơn
 * nhịp gửi của trang (30 giây) cộng độ trễ; trình duyệt chỉ cho hẹn giờ ở tab nền chạy ~1 phút/lần nhưng tab nền không "đang nhìn".
 */
export const LOOKING_TTL_MS = 75_000;

export class RedisPresenceStore implements PresenceStore {
  constructor(
    private readonly redis: RedisClient,
    /** Khoá tự hết hạn nếu không replica nào gia hạn (đề phòng dữ liệu mồ côi). */
    private readonly keyTtlSeconds = 600,
  ) {}

  async addSocket(tenantId: string, userId: string, socketId: string, expiresAt: number, now: number): Promise<number> {
    const socketsKey = keys.sockets(tenantId, userId);
    const replies = await this.redis
      .multi()
      .zRemRangeByScore(socketsKey, '-inf', now)
      .zAdd(socketsKey, { score: expiresAt, value: socketId })
      .zCard(socketsKey)
      .zAdd(keys.online(tenantId), { score: expiresAt, value: userId })
      .expire(socketsKey, this.keyTtlSeconds)
      .expire(keys.online(tenantId), this.keyTtlSeconds)
      .exec();
    return Number(replies[2] ?? 0);
  }

  async removeSocket(tenantId: string, userId: string, socketId: string, now: number): Promise<number> {
    const socketsKey = keys.sockets(tenantId, userId);
    const replies = await this.redis
      .multi()
      .zRem(socketsKey, socketId)
      .zRemRangeByScore(socketsKey, '-inf', now)
      .zCard(socketsKey)
      .exec();
    return Number(replies[2] ?? 0);
  }

  async liveSockets(tenantId: string, userId: string, now: number): Promise<number> {
    return Number(await this.redis.zCount(keys.sockets(tenantId, userId), now, '+inf'));
  }

  async liveWebSockets(tenantId: string, userId: string, now: number): Promise<number> {
    const members = await this.redis.zRangeByScore(keys.sockets(tenantId, userId), now, '+inf');
    return members.filter((member) => !member.startsWith(DESKTOP_CHAT_SOCKET_PREFIX)).length;
  }

  async liveDesktopCallSockets(tenantId: string, userId: string, now: number): Promise<number> {
    const members = await this.redis.zRangeByScore(keys.sockets(tenantId, userId), now, '+inf');
    return members.filter((member) => member.startsWith(DESKTOP_CALL_SOCKET_PREFIX)).length;
  }

  async setLooking(tenantId: string, userId: string, socketId: string, expiresAt: number, now: number): Promise<void> {
    const key = keys.looking(tenantId, userId);
    await this.redis
      .multi()
      .zRemRangeByScore(key, '-inf', now)
      .zAdd(key, { score: expiresAt, value: socketId })
      .expire(key, this.keyTtlSeconds)
      .exec();
  }

  async clearLooking(tenantId: string, userId: string, socketId: string): Promise<void> {
    await this.redis.zRem(keys.looking(tenantId, userId), socketId);
  }

  async liveLooking(tenantId: string, userId: string, now: number): Promise<number> {
    return Number(await this.redis.zCount(keys.looking(tenantId, userId), now, '+inf'));
  }

  async refresh(entries: readonly PresenceEntry[], expiresAt: number): Promise<void> {
    if (entries.length === 0) return;
    const multi = this.redis.multi();
    const tenants = new Set<string>();
    for (const entry of entries) {
      const socketsKey = keys.sockets(entry.tenantId, entry.userId);
      multi.zAdd(socketsKey, { score: expiresAt, value: entry.socketId });
      multi.expire(socketsKey, this.keyTtlSeconds);
      multi.zAdd(keys.online(entry.tenantId), { score: expiresAt, value: entry.userId });
      tenants.add(entry.tenantId);
    }
    for (const tenantId of tenants) multi.expire(keys.online(tenantId), this.keyTtlSeconds);
    await multi.exec();
  }

  async markOffline(tenantId: string, userId: string, lastSeenAt: string): Promise<void> {
    await this.redis
      .multi()
      .zRem(keys.online(tenantId), userId)
      .hSet(keys.lastSeen(tenantId), userId, lastSeenAt)
      .exec();
  }

  async snapshot(tenantId: string, now: number): Promise<PresenceSnapshot> {
    const [online, lastSeen] = await Promise.all([
      this.redis.zRangeByScore(keys.online(tenantId), now, '+inf'),
      this.redis.hGetAll(keys.lastSeen(tenantId)),
    ]);
    const onlineIds = online.map(String);
    const seen: Record<string, string> = {};
    for (const [userId, at] of Object.entries(lastSeen as Record<string, string>)) {
      if (!onlineIds.includes(userId)) seen[userId] = String(at);
    }
    return { online: onlineIds, lastSeen: seen };
  }
}

type Schedule = (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
type Repeat = (callback: () => void, intervalMs: number) => ReturnType<typeof setInterval>;

/**
 * Trạng thái trực tuyến của người dùng doanh nghiệp. Người dùng trực tuyến khi còn ít nhất một socket ở bất kỳ replica
 * nào. Socket cuối đóng thì chờ một khoảng ngắn mới báo ngoại tuyến: chuyển trang giữa các phân hệ (mỗi phân hệ là một
 * ứng dụng web riêng) đóng rồi mở lại socket ngay, không được làm người khác thấy "vừa ngoại tuyến".
 */
export class RealtimePresence {
  private readonly local = new Map<string, PresenceEntry>();
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  /** Gateway gắn hàm gửi vào phòng của công ty khi khởi tạo (tránh phụ thuộc vòng gateway ↔ presence). */
  private emit: ((tenantId: string, event: RealtimeEventEnvelope) => Promise<void>) | undefined;

  constructor(
    private readonly store: PresenceStore,
    private readonly enabled = true,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = 90_000,
    private readonly heartbeatMs = 30_000,
    private readonly offlineGraceMs = 8_000,
    private readonly schedule: Schedule = setTimeout,
    private readonly repeat: Repeat = setInterval,
  ) {}

  attach(emit: (tenantId: string, event: RealtimeEventEnvelope) => Promise<void>): void {
    this.emit = emit;
    this.start();
  }

  start(): void {
    if (!this.enabled || this.heartbeat) return;
    this.heartbeat = this.repeat(() => {
      void this.store.refresh([...this.local.values()], this.now() + this.ttlMs).catch(() => undefined);
    }, this.heartbeatMs);
    (this.heartbeat as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  /**
   * `desktopChat`: socket của cửa sổ chat trong trợ lý máy tính (vẫn là trực tuyến với đồng nghiệp, nhưng không tính "đang mở web").
   * `desktopCalls`: trang đó có đổ chuông cuộc gọi (chỉ có nghĩa cùng `desktopChat`).
   */
  async connected(
    principal: TenantUserPrincipal,
    socketId: string,
    options: { readonly desktopChat?: boolean; readonly desktopCalls?: boolean } = {},
  ): Promise<void> {
    if (!this.enabled) return;
    const member = options.desktopChat
      ? `${options.desktopCalls ? DESKTOP_CALL_SOCKET_PREFIX : DESKTOP_CHAT_SOCKET_PREFIX}${socketId}`
      : socketId;
    await this.track(principal.tenantId, principal.userId, socketId, member);
  }

  /**
   * Ghi một kết nối vào "không gian" trạng thái `space` (id công ty với nhân viên; `connect:<tenant>` với khách ERP Connect, xem `connectPresenceSpace`). `localKey` là
   * khoá để {@link disconnected} bỏ đúng kết nối này (một socket nhân viên có thể là khách ở nhiều doanh nghiệp: mỗi doanh nghiệp một khoá).
   */
  async track(space: string, userId: string, localKey: string, member: string = localKey): Promise<void> {
    if (!this.enabled) return;
    const entry: PresenceEntry = { tenantId: space, userId, socketId: member };
    this.local.set(localKey, entry);
    const now = this.now();
    const live = await this.store.addSocket(entry.tenantId, entry.userId, member, now + this.ttlMs, now);
    if (live === 1) await this.announce(entry.tenantId, { userId: entry.userId, online: true, lastSeenAt: null });
  }

  async disconnected(socketId: string): Promise<void> {
    if (!this.enabled) return;
    const entry = this.local.get(socketId);
    if (!entry) return;
    this.local.delete(socketId);
    await this.store.clearLooking?.(entry.tenantId, entry.userId, socketId).catch(() => undefined);
    const live = await this.store.removeSocket(entry.tenantId, entry.userId, entry.socketId, this.now());
    if (live > 0) return;
    const timer = this.schedule(() => {
      void this.settleOffline(entry).catch(() => undefined);
    }, this.offlineGraceMs);
    (timer as { unref?: () => void }).unref?.();
  }

  /** Người dùng đang mở web (còn ít nhất một socket web còn hạn ở bất kỳ replica nào). Socket của trợ lý không tính. */
  async isOnline(tenantId: string, userId: string): Promise<boolean> {
    const now = this.now();
    const live = this.store.liveWebSockets
      ? await this.store.liveWebSockets(tenantId, userId, now)
      : await this.store.liveSockets(tenantId, userId, now);
    return live > 0;
  }

  /**
   * Trang web (không phải cửa sổ của trợ lý) báo "đang nhìn" (`looking = true`: tab đang hiện và cửa sổ đang được chọn) hay không. Gọi lại định kỳ
   * khi còn nhìn để gia hạn. Chỉ socket đã đăng ký trên replica này mới ghi được (không cho ghi hộ socket lạ).
   */
  async setLooking(socketId: string, looking: boolean): Promise<void> {
    if (!this.enabled) return;
    const entry = this.local.get(socketId);
    // Socket của trợ lý (đã mang tiền tố) không bao giờ là "web đang nhìn".
    if (!entry || entry.socketId !== socketId) return;
    if (!looking) {
      await this.store.clearLooking?.(entry.tenantId, entry.userId, socketId);
      return;
    }
    const now = this.now();
    await this.store.setLooking?.(entry.tenantId, entry.userId, socketId, now + LOOKING_TTL_MS, now);
  }

  /**
   * Người dùng đang THỰC SỰ nhìn trang ERP trong trình duyệt (có socket web báo "đang nhìn" còn hạn). Khác {@link isOnline}: mở tab nhưng ẩn hoặc
   * không được chọn thì KHÔNG tính, socket cũ không biết báo trạng thái cũng không tính (trợ lý báo, thà thừa còn hơn thiếu).
   */
  async isLookingAtWeb(tenantId: string, userId: string): Promise<boolean> {
    if (!this.enabled || !this.store.liveLooking) return false;
    return (await this.store.liveLooking(tenantId, userId, this.now())) > 0;
  }

  /**
   * Người dùng có trợ lý máy tính đang mở trang chat (đổ chuông được cuộc gọi) ở bất kỳ replica nào không. Tắt trạng thái trực tuyến hoặc kho
   * không hỗ trợ thì `false` (web đổ chuông như cũ).
   */
  async hasDesktopCalls(tenantId: string, userId: string): Promise<boolean> {
    if (!this.enabled || !this.store.liveDesktopCallSockets) return false;
    return (await this.store.liveDesktopCallSockets(tenantId, userId, this.now())) > 0;
  }

  snapshot(tenantId: string): Promise<PresenceSnapshot> {
    if (!this.enabled) return Promise.resolve({ online: [], lastSeen: {} });
    return this.store.snapshot(tenantId, this.now());
  }

  private async settleOffline(entry: PresenceEntry): Promise<void> {
    if ((await this.store.liveSockets(entry.tenantId, entry.userId, this.now())) > 0) return;
    const lastSeenAt = new Date(this.now()).toISOString();
    await this.store.markOffline(entry.tenantId, entry.userId, lastSeenAt);
    await this.announce(entry.tenantId, { userId: entry.userId, online: false, lastSeenAt });
  }

  private async announce(tenantId: string, signal: PresenceSignal): Promise<void> {
    if (!this.emit) return;
    await this.emit(tenantId, {
      id: randomUUID(),
      event: 'core.presence.changed',
      version: 1,
      tenantId,
      // Sự kiện theo phòng của công ty: `userId` là người vừa đổi trạng thái.
      userId: signal.userId,
      sequence: 1,
      occurredAt: new Date(this.now()).toISOString(),
      data: signal,
    });
  }
}
