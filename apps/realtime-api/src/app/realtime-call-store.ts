import type { CallState } from '@enterprise-platform/contracts-realtime';
import type { createClient } from 'redis';

type RedisClient = ReturnType<typeof createClient>;

/**
 * Nơi giữ trạng thái cuộc gọi dùng chung giữa các replica realtime-api. Hai thứ:
 * - "dấu bận" của từng người (một người một lúc chỉ ở trong một cuộc gọi), có hạn: người đó còn gửi nhịp tim thì được gia hạn,
 *   máy sập thì dấu tự hết, không cần ai dọn;
 * - bản ghi cuộc gọi (người tham gia + trạng thái), sửa trong một "khoá" ngắn để hai replica không ghi đè nhau.
 * Không ghi DB: cuộc gọi là tín hiệu tạm.
 */
export interface CallStore {
  /** Đánh dấu người này đang ở cuộc `callId`. Trả `null` nếu được; trả id cuộc gọi khác nếu người đó đang bận. */
  claimUser(tenantId: string, userId: string, callId: string, ttlMs: number): Promise<string | null>;
  /** Gia hạn dấu bận (chỉ khi dấu còn là của đúng cuộc này). */
  refreshUser(tenantId: string, userId: string, callId: string, ttlMs: number): Promise<void>;
  /** Bỏ dấu bận (chỉ khi dấu là của đúng cuộc này). */
  releaseUser(tenantId: string, userId: string, callId: string): Promise<void>;
  /** Cuộc gọi người này đang bị giữ bận (đang đổ chuông hoặc đang nghe); không có thì `null`. */
  userCall(tenantId: string, userId: string): Promise<string | null>;
  /**
   * Phòng đang diễn ra của một cuộc họp bằng link (mỗi cuộc họp tối đa một phòng một lúc). Đặt con trỏ `meetingId -> callId` nếu chưa có;
   * trả `null` nếu vừa đặt được (người này là người mở phòng), hoặc id phòng đã có.
   */
  claimMeetingRoom(tenantId: string, meetingId: string, callId: string, ttlMs: number): Promise<string | null>;
  /** Phòng đang diễn ra của cuộc họp (con trỏ), không có thì `null`. */
  meetingRoom(tenantId: string, meetingId: string): Promise<string | null>;
  /** Xoá con trỏ (chỉ khi còn trỏ đúng phòng này): phòng đã đóng hoặc không còn. */
  releaseMeetingRoom(tenantId: string, meetingId: string, callId: string): Promise<void>;
  /**
   * Ghi "vừa thấy thiết bị của người này còn sống trong cuộc `callId`" (nhịp tim, nhận máy), dùng chung giữa các replica: socket ngắt thì máy chủ
   * chờ một lúc rồi mới cho người đó rời; trong lúc chờ mà có nhịp tim mới (ở replica nào cũng được) thì thôi.
   */
  markSeen(tenantId: string, callId: string, userId: string, ttlMs: number): Promise<void>;
  /** Lần cuối thấy người này còn sống trong cuộc `callId` (epoch ms), chưa thấy / đã hết hạn thì `null`. */
  lastSeen(tenantId: string, callId: string, userId: string): Promise<number | null>;
  create(tenantId: string, call: CallState, ttlMs: number): Promise<void>;
  /** Đọc không khoá (chuyển tín hiệu WebRTC rất dày, không được xếp hàng chờ khoá). */
  get(tenantId: string, callId: string): Promise<CallState | null>;
  /**
   * Đọc - sửa - ghi MỘT cuộc gọi trong khoá. `fn` nhận bản hiện có (hoặc `null`), trả bản mới (hoặc `undefined` = giữ nguyên) và kết quả.
   */
  mutate<T>(
    tenantId: string,
    callId: string,
    fn: (call: CallState | null) => { readonly next?: CallState; readonly result: T },
    ttlMs?: number,
  ): Promise<T>;
}

/** Kho trong bộ nhớ: dùng cho một replica và cho test. */
export class InMemoryCallStore implements CallStore {
  private readonly users = new Map<string, { callId: string; expiresAt: number }>();
  private readonly calls = new Map<string, { call: CallState; expiresAt: number }>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly meetingRooms = new Map<string, { callId: string; expiresAt: number }>();
  private readonly seen = new Map<string, { at: number; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async markSeen(tenantId: string, callId: string, userId: string, ttlMs: number): Promise<void> {
    this.seen.set(`${tenantId}:${callId}:${userId}`, { at: this.now(), expiresAt: this.now() + ttlMs });
  }

  async lastSeen(tenantId: string, callId: string, userId: string): Promise<number | null> {
    const entry = this.seen.get(`${tenantId}:${callId}:${userId}`);
    return entry && entry.expiresAt > this.now() ? entry.at : null;
  }

  async claimMeetingRoom(tenantId: string, meetingId: string, callId: string, ttlMs: number): Promise<string | null> {
    const key = `${tenantId}:${meetingId}`;
    const current = this.meetingRooms.get(key);
    if (current && current.expiresAt > this.now()) {
      if (current.callId !== callId) return current.callId;
    }
    this.meetingRooms.set(key, { callId, expiresAt: this.now() + ttlMs });
    return null;
  }

  async meetingRoom(tenantId: string, meetingId: string): Promise<string | null> {
    const current = this.meetingRooms.get(`${tenantId}:${meetingId}`);
    return current && current.expiresAt > this.now() ? current.callId : null;
  }

  async releaseMeetingRoom(tenantId: string, meetingId: string, callId: string): Promise<void> {
    const key = `${tenantId}:${meetingId}`;
    if (this.meetingRooms.get(key)?.callId === callId) this.meetingRooms.delete(key);
  }

  async claimUser(tenantId: string, userId: string, callId: string, ttlMs: number): Promise<string | null> {
    const key = `${tenantId}:${userId}`;
    const current = this.users.get(key);
    if (current && current.expiresAt > this.now() && current.callId !== callId) return current.callId;
    this.users.set(key, { callId, expiresAt: this.now() + ttlMs });
    return null;
  }

  async refreshUser(tenantId: string, userId: string, callId: string, ttlMs: number): Promise<void> {
    const key = `${tenantId}:${userId}`;
    const current = this.users.get(key);
    if (current && current.callId === callId) current.expiresAt = this.now() + ttlMs;
  }

  async releaseUser(tenantId: string, userId: string, callId: string): Promise<void> {
    const key = `${tenantId}:${userId}`;
    if (this.users.get(key)?.callId === callId) this.users.delete(key);
  }

  async userCall(tenantId: string, userId: string): Promise<string | null> {
    const current = this.users.get(`${tenantId}:${userId}`);
    return current && current.expiresAt > this.now() ? current.callId : null;
  }

  async create(tenantId: string, call: CallState, ttlMs: number): Promise<void> {
    this.calls.set(`${tenantId}:${call.callId}`, { call, expiresAt: this.now() + ttlMs });
  }

  async get(tenantId: string, callId: string): Promise<CallState | null> {
    const entry = this.calls.get(`${tenantId}:${callId}`);
    return entry && entry.expiresAt > this.now() ? entry.call : null;
  }

  async mutate<T>(
    tenantId: string,
    callId: string,
    fn: (call: CallState | null) => { readonly next?: CallState; readonly result: T },
    ttlMs?: number,
  ): Promise<T> {
    const key = `${tenantId}:${callId}`;
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.then(() => {
      const entry = this.calls.get(key);
      const live = entry && entry.expiresAt > this.now() ? entry : undefined;
      const { next, result } = fn(live?.call ?? null);
      if (next) this.calls.set(key, { call: next, expiresAt: this.now() + (ttlMs ?? (live ? live.expiresAt - this.now() : 60_000)) });
      return result;
    });
    this.chains.set(key, run.catch(() => undefined));
    return run;
  }
}

const keys = {
  user: (tenantId: string, userId: string) => `enterprise:call:${tenantId}:user:${userId}`,
  call: (tenantId: string, callId: string) => `enterprise:call:${tenantId}:call:${callId}`,
  lock: (tenantId: string, callId: string) => `enterprise:call:${tenantId}:lock:${callId}`,
  meeting: (tenantId: string, meetingId: string) => `enterprise:call:${tenantId}:meeting:${meetingId}`,
  seen: (tenantId: string, callId: string, userId: string) => `enterprise:call:${tenantId}:seen:${callId}:${userId}`,
};

/** Kho trong Valkey, dùng chung giữa các replica. */
export class RedisCallStore implements CallStore {
  constructor(
    private readonly redis: RedisClient,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async claimUser(tenantId: string, userId: string, callId: string, ttlMs: number): Promise<string | null> {
    const key = keys.user(tenantId, userId);
    const set = await this.redis.set(key, callId, { NX: true, PX: ttlMs });
    if (set === 'OK') return null;
    const current = await this.redis.get(key);
    if (current === callId) {
      await this.redis.pExpire(key, ttlMs);
      return null;
    }
    return current ?? (await this.claimUser(tenantId, userId, callId, ttlMs));
  }

  async refreshUser(tenantId: string, userId: string, callId: string, ttlMs: number): Promise<void> {
    const key = keys.user(tenantId, userId);
    if ((await this.redis.get(key)) === callId) await this.redis.pExpire(key, ttlMs);
  }

  async releaseUser(tenantId: string, userId: string, callId: string): Promise<void> {
    const key = keys.user(tenantId, userId);
    if ((await this.redis.get(key)) === callId) await this.redis.del(key);
  }

  async userCall(tenantId: string, userId: string): Promise<string | null> {
    return (await this.redis.get(keys.user(tenantId, userId))) ?? null;
  }

  async claimMeetingRoom(tenantId: string, meetingId: string, callId: string, ttlMs: number): Promise<string | null> {
    const key = keys.meeting(tenantId, meetingId);
    const set = await this.redis.set(key, callId, { NX: true, PX: ttlMs });
    if (set === 'OK') return null;
    const current = await this.redis.get(key);
    if (current === callId) return null;
    return current ?? (await this.claimMeetingRoom(tenantId, meetingId, callId, ttlMs));
  }

  async meetingRoom(tenantId: string, meetingId: string): Promise<string | null> {
    return (await this.redis.get(keys.meeting(tenantId, meetingId))) ?? null;
  }

  async releaseMeetingRoom(tenantId: string, meetingId: string, callId: string): Promise<void> {
    const key = keys.meeting(tenantId, meetingId);
    if ((await this.redis.get(key)) === callId) await this.redis.del(key);
  }

  async markSeen(tenantId: string, callId: string, userId: string, ttlMs: number): Promise<void> {
    await this.redis.set(keys.seen(tenantId, callId, userId), String(Date.now()), { PX: ttlMs });
  }

  async lastSeen(tenantId: string, callId: string, userId: string): Promise<number | null> {
    const raw = await this.redis.get(keys.seen(tenantId, callId, userId));
    const at = raw ? Number(raw) : Number.NaN;
    return Number.isFinite(at) ? at : null;
  }

  async create(tenantId: string, call: CallState, ttlMs: number): Promise<void> {
    await this.redis.set(keys.call(tenantId, call.callId), JSON.stringify(call), { PX: ttlMs });
  }

  async get(tenantId: string, callId: string): Promise<CallState | null> {
    const raw = await this.redis.get(keys.call(tenantId, callId));
    return raw ? (JSON.parse(raw) as CallState) : null;
  }

  async mutate<T>(
    tenantId: string,
    callId: string,
    fn: (call: CallState | null) => { readonly next?: CallState; readonly result: T },
    ttlMs?: number,
  ): Promise<T> {
    const lock = keys.lock(tenantId, callId);
    const token = `${Date.now()}:${Math.random()}`;
    let acquired = false;
    for (let attempt = 0; attempt < 40 && !acquired; attempt += 1) {
      acquired = (await this.redis.set(lock, token, { NX: true, PX: 3_000 })) === 'OK';
      if (!acquired) await this.sleep(25);
    }
    if (!acquired) throw new Error('Không khoá được cuộc gọi.');
    try {
      const key = keys.call(tenantId, callId);
      const raw = await this.redis.get(key);
      const { next, result } = fn(raw ? (JSON.parse(raw) as CallState) : null);
      if (next) {
        const remaining = ttlMs ?? (raw ? Math.max(1_000, await this.redis.pTTL(key)) : 60_000);
        await this.redis.set(key, JSON.stringify(next), { PX: remaining });
      }
      return result;
    } finally {
      if ((await this.redis.get(lock)) === token) await this.redis.del(lock);
    }
  }
}
