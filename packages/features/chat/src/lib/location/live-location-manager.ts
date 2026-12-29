import { CHAT_LOCATION_MIN_INTERVAL_SECONDS, type UpdateChatLocationRequest } from '@enterprise-platform/contracts-chat';

/**
 * Giữ các lần CHIA SẺ VỊ TRÍ TRỰC TIẾP của mình đang chạy: theo dõi vị trí thiết bị (`watchPosition`) và gửi lên máy chủ mỗi vài giây cho tới khi hết
 * hạn hoặc bấm dừng. Là đối tượng riêng (không phải React) nên không đứt khi đổi cuộc trò chuyện hay đóng khung chat; ghi vào bộ nhớ trình duyệt để tiếp
 * tục sau khi tải lại trang (cửa sổ trợ lý máy tính mở lâu). Trang phải còn mở thì mới gửi được (web không chạy nền như ứng dụng điện thoại).
 */

export interface LiveShare {
  readonly conversationId: string;
  readonly messageId: string;
  /** Hạn chia sẻ (ISO). */
  readonly liveUntil: string;
}

export interface GeoLike {
  watchPosition(
    success: (position: { coords: { latitude: number; longitude: number; accuracy: number } }) => void,
    error: (error: { code: number; message: string }) => void,
    options?: { enableHighAccuracy?: boolean; maximumAge?: number; timeout?: number },
  ): number;
  clearWatch(id: number): void;
}

export interface LiveApi {
  update(conversationId: string, messageId: string, body: UpdateChatLocationRequest): Promise<{ live: boolean }>;
  stop(conversationId: string, messageId: string): Promise<unknown>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ManagerDeps {
  readonly geo: GeoLike | undefined;
  readonly api: LiveApi;
  readonly storage?: StorageLike | undefined;
  /** Khoá lưu trong bộ nhớ trình duyệt (mỗi kênh chat một khoá: chat nội bộ, chat khách của từng doanh nghiệp). Vắng = {@link STORAGE_KEY}. */
  readonly storageKey?: string;
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (id: unknown) => void;
}

export const STORAGE_KEY = 'ep-chat-live-locations';
/** Gửi vị trí lên máy chủ tối đa chừng này mili giây một lần (máy chủ cũng bỏ qua lần đến dưới 5 giây). */
export const SEND_EVERY_MS = 15_000;
/** Mã lỗi `GeolocationPositionError`: 1 = từ chối quyền. */
const PERMISSION_DENIED = 1;

export type LiveEvent =
  | { readonly type: 'started'; readonly share: LiveShare }
  | { readonly type: 'stopped'; readonly share: LiveShare; readonly reason: 'user' | 'expired' | 'ended-by-server' | 'permission-denied' | 'gone' }
  | { readonly type: 'error'; readonly share: LiveShare; readonly message: string };

interface Active {
  readonly share: LiveShare;
  watchId: number;
  timer: unknown;
  last: { lat: number; lng: number; accuracy: number } | null;
  lastSentAt: number;
}

export class LiveLocationManager {
  private readonly active = new Map<string, Active>();
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly deps: ManagerDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  subscribe(listener: (event: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: LiveEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  /** Các lần chia sẻ của mình đang chạy. */
  list(): readonly LiveShare[] {
    return [...this.active.values()].map((entry) => entry.share);
  }

  isSharing(messageId: string): boolean {
    return this.active.has(messageId);
  }

  /** Bắt đầu theo dõi và gửi vị trí cho một lần chia sẻ. Thiết bị không có định vị thì trả false. */
  start(share: LiveShare): boolean {
    if (this.active.has(share.messageId)) return true;
    const geo = this.deps.geo;
    if (!geo || Date.parse(share.liveUntil) <= this.now()) return false;
    const entry: Active = { share, watchId: -1, timer: undefined, last: null, lastSentAt: 0 };
    entry.watchId = geo.watchPosition(
      (position) => {
        entry.last = { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy };
        // Vị trí đầu tiên gửi ngay; sau đó theo nhịp.
        if (this.now() - entry.lastSentAt >= SEND_EVERY_MS) void this.push(entry);
      },
      (error) => {
        if (error.code === PERMISSION_DENIED) this.finish(entry, 'permission-denied');
        else this.emit({ type: 'error', share, message: 'Chưa lấy được vị trí của bạn. Hãy kiểm tra GPS / quyền vị trí.' });
      },
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
    this.active.set(share.messageId, entry);
    this.schedule(entry);
    this.persist();
    this.emit({ type: 'started', share });
    return true;
  }

  /** Nhịp gửi định kỳ (kể cả khi đứng yên: máy chủ cần biết vẫn còn chia sẻ) và tự dừng khi hết hạn. */
  private schedule(entry: Active): void {
    entry.timer = this.setTimer(() => {
      if (!this.active.has(entry.share.messageId)) return;
      if (Date.parse(entry.share.liveUntil) <= this.now()) {
        this.finish(entry, 'expired');
        return;
      }
      if (entry.last) void this.push(entry);
      this.schedule(entry);
    }, SEND_EVERY_MS);
  }

  private async push(entry: Active): Promise<void> {
    if (!entry.last || !this.active.has(entry.share.messageId)) return;
    entry.lastSentAt = this.now();
    try {
      const result = await this.deps.api.update(entry.share.conversationId, entry.share.messageId, { lat: entry.last.lat, lng: entry.last.lng, accuracy: entry.last.accuracy });
      if (!result.live) this.finish(entry, 'ended-by-server');
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      // Tin đã bị thu hồi / không còn quyền: dừng hẳn. Lỗi mạng tạm thời thì thử lại ở nhịp sau.
      if (status === 404 || status === 403) this.finish(entry, 'gone');
    }
  }

  /** Người dùng bấm dừng chia sẻ: báo máy chủ rồi thôi theo dõi. */
  async stop(messageId: string): Promise<void> {
    const entry = this.active.get(messageId);
    const share = entry?.share;
    if (entry) this.finish(entry, 'user');
    if (share) {
      try {
        await this.deps.api.stop(share.conversationId, share.messageId);
      } catch {
        // Hết hạn tự dừng ở máy chủ; không báo lỗi thêm.
      }
    }
  }

  private finish(entry: Active, reason: 'user' | 'expired' | 'ended-by-server' | 'permission-denied' | 'gone'): void {
    if (!this.active.delete(entry.share.messageId)) return;
    this.deps.geo?.clearWatch(entry.watchId);
    this.clearTimer(entry.timer);
    this.persist();
    this.emit({ type: 'stopped', share: entry.share, reason });
  }

  /** Dừng mọi lần chia sẻ (đăng xuất). Không báo máy chủ: hết hạn sẽ tự dừng. */
  dispose(): void {
    for (const entry of [...this.active.values()]) this.finish(entry, 'user');
  }

  private persist(): void {
    try {
      this.deps.storage?.setItem(this.deps.storageKey ?? STORAGE_KEY, JSON.stringify(this.list()));
    } catch {
      // Trình duyệt chặn bộ nhớ: chỉ không tiếp tục được sau khi tải lại trang.
    }
  }

  /** Nối lại các lần chia sẻ còn hạn đã lưu (sau khi tải lại trang). */
  resume(): void {
    let saved: unknown;
    try {
      saved = JSON.parse(this.deps.storage?.getItem(this.deps.storageKey ?? STORAGE_KEY) ?? '[]');
    } catch {
      return;
    }
    if (!Array.isArray(saved)) return;
    for (const item of saved) {
      const share = item as Partial<LiveShare> | null;
      if (share && typeof share.conversationId === 'string' && typeof share.messageId === 'string' && typeof share.liveUntil === 'string') {
        this.start({ conversationId: share.conversationId, messageId: share.messageId, liveUntil: share.liveUntil });
      }
    }
    this.persist();
  }
}

export const MIN_SEND_INTERVAL_MS = CHAT_LOCATION_MIN_INTERVAL_SECONDS * 1_000;
