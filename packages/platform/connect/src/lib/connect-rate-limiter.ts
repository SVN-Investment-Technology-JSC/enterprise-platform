import { createClient } from 'redis';

/**
 * Bộ đếm giới hạn tốc độ DÙNG CHUNG mọi replica (Valkey/Redis, biến VALKEY_URL). Không có VALKEY_URL thì dùng bộ nhớ trong tiến trình
 * (chỉ đúng khi chạy MỘT replica / dev) và ghi cảnh báo: production nhiều replica phải đặt VALKEY_URL (docs/svn-connect.md).
 */
export interface RateStore {
  /** Tăng bộ đếm của `key` (tạo với hạn `windowSeconds` nếu mới); trả giá trị mới và số giây còn lại của cửa sổ. */
  hit(key: string, windowSeconds: number): Promise<{ readonly count: number; readonly ttlSeconds: number }>;
  get(key: string): Promise<number>;
  /** Đặt cờ (khoá tạm) có hạn; `true` nếu cờ mới được tạo. */
  setFlag(key: string, ttlSeconds: number): Promise<boolean>;
  flagTtl(key: string): Promise<number>;
  clear(key: string): Promise<void>;
  close?(): Promise<void>;
}

export class MemoryRateStore implements RateStore {
  private readonly entries = new Map<string, { count: number; expiresAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string): { count: number; expiresAt: number } | undefined {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  async hit(key: string, windowSeconds: number) {
    const entry = this.live(key) ?? { count: 0, expiresAt: this.now() + windowSeconds * 1000 };
    entry.count += 1;
    this.entries.set(key, entry);
    if (this.entries.size > 50_000) for (const [k, v] of this.entries) if (v.expiresAt <= this.now()) this.entries.delete(k);
    return { count: entry.count, ttlSeconds: Math.max(1, Math.ceil((entry.expiresAt - this.now()) / 1000)) };
  }

  async get(key: string): Promise<number> {
    return this.live(key)?.count ?? 0;
  }

  async setFlag(key: string, ttlSeconds: number): Promise<boolean> {
    if (this.live(key)) return false;
    this.entries.set(key, { count: 1, expiresAt: this.now() + ttlSeconds * 1000 });
    return true;
  }

  async flagTtl(key: string): Promise<number> {
    const entry = this.live(key);
    return entry ? Math.max(1, Math.ceil((entry.expiresAt - this.now()) / 1000)) : 0;
  }

  async clear(key: string): Promise<void> {
    this.entries.delete(key);
  }
}

type RedisLike = ReturnType<typeof createClient>;

export class ValkeyRateStore implements RateStore {
  private readonly client: RedisLike;
  private ready: Promise<unknown> | undefined;

  constructor(url: string, private readonly prefix = 'connect:rl:') {
    this.client = createClient({ url, socket: { reconnectStrategy: (retries) => Math.min(retries * 200, 3_000) } });
    this.client.on('error', () => undefined);
  }

  private async connected(): Promise<RedisLike> {
    this.ready ??= this.client.connect();
    await this.ready;
    return this.client;
  }

  async hit(key: string, windowSeconds: number) {
    const client = await this.connected();
    const k = this.prefix + key;
    // INCR rồi đặt hạn chỉ khi khoá mới (một lượt, nguyên tử).
    const result = (await client.eval(
      `local c = redis.call('INCR', KEYS[1]); if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return {c, redis.call('TTL', KEYS[1])}`,
      { keys: [k], arguments: [String(windowSeconds)] },
    )) as [number, number];
    return { count: Number(result[0]), ttlSeconds: Math.max(1, Number(result[1])) };
  }

  async get(key: string): Promise<number> {
    const client = await this.connected();
    return Number((await client.get(this.prefix + key)) ?? 0);
  }

  async setFlag(key: string, ttlSeconds: number): Promise<boolean> {
    const client = await this.connected();
    return (await client.set(this.prefix + key, '1', { NX: true, EX: ttlSeconds })) === 'OK';
  }

  async flagTtl(key: string): Promise<number> {
    const client = await this.connected();
    return Math.max(0, Number(await client.ttl(this.prefix + key)));
  }

  async clear(key: string): Promise<void> {
    const client = await this.connected();
    await client.del(this.prefix + key);
  }

  async close(): Promise<void> {
    if (this.client.isOpen) await this.client.quit().catch(() => undefined);
  }
}

export function rateStoreFromEnv(env: NodeJS.ProcessEnv = process.env, warn: (message: string) => void = () => undefined): RateStore {
  const url = env['VALKEY_URL']?.trim();
  if (url) return new ValkeyRateStore(url);
  warn('SVN Connect: chưa đặt VALKEY_URL, giới hạn OTP chỉ đếm trong từng replica (chỉ chấp nhận khi chạy một replica).');
  return new MemoryRateStore();
}
