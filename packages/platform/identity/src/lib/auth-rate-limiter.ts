import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Giới hạn số lần đăng nhập/refresh/đặt lại mật khẩu thất bại theo khóa (IP, email chuẩn hóa).
 * In-memory, có TTL: mỗi instance API có bộ đếm riêng, nên khi chạy nhiều instance giới hạn
 * thực tế là (ngưỡng x số instance). Muốn chính xác toàn cục cần Redis/DB (chưa làm).
 * Chỉ đếm lần THẤT BẠI; đăng nhập thành công xóa bộ đếm email để không phá người dùng hợp lệ.
 */
export interface RateLimitRule {
  readonly max: number;
  readonly windowMs: number;
}

export interface AuthRateLimiterOptions {
  readonly enabled: boolean;
  readonly emailRule: RateLimitRule;
  readonly ipRule: RateLimitRule;
  readonly maxKeys: number;
  /**
   * Hai lần đăng nhập sai cùng IP, cùng email và cùng mật khẩu (dấu vân tay) trong khoảng này chỉ tính MỘT lần sai.
   * Chống đếm đôi khi ứng dụng gửi 2 request cho mỗi lần bấm. 0 hoặc bỏ trống = tắt.
   */
  readonly dedupeMs?: number;
}

const num = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export function authRateLimiterOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AuthRateLimiterOptions {
  const windowMs = num(env.AUTH_RATE_LIMIT_WINDOW_SECONDS, 15 * 60) * 1000;
  return {
    enabled: env.AUTH_RATE_LIMIT_ENABLED !== 'false',
    // Mặc định 5 lần sai liên tiếp/email thì khoá `windowMs` (15 phút) hoặc tới khi quản trị viên mở khoá.
    emailRule: { max: num(env.AUTH_RATE_LIMIT_EMAIL_MAX, 5), windowMs },
    ipRule: { max: num(env.AUTH_RATE_LIMIT_IP_MAX, 50), windowMs },
    maxKeys: num(env.AUTH_RATE_LIMIT_MAX_KEYS, 10_000),
    dedupeMs: Number(env.AUTH_RATE_LIMIT_DEDUPE_MS ?? 1000) || 0,
  };
}

export const RATE_LIMIT_MESSAGE =
  'Quá nhiều yêu cầu. Vui lòng thử lại sau ít phút.';

/**
 * Áp cho MỌI chuỗi email (kể cả email không tồn tại) nên không lộ tài khoản có thật hay không; chỉ gợi ý cách xử lý.
 */
export function emailLockMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Đăng nhập sai quá nhiều lần nên tạm bị chặn. Thử lại sau khoảng ${minutes} phút hoặc liên hệ quản trị viên để mở khoá.`;
}

/** Scope có đếm theo IP. */
const AUTH_SCOPES = ['login', 'refresh', 'reset', 'password-change'] as const;
/** Scope có đếm theo email (login và đổi mật khẩu; refresh/reset chỉ theo IP). */
const EMAIL_SCOPES = ['login', 'password-change'] as const;

export interface AuthLockBucket {
  readonly blocked: boolean;
  readonly failures: number;
  readonly retryAfterSeconds: number;
  readonly max: number;
  /** Thời điểm (epoch ms) của lần sai gần nhất còn trong cửa sổ; null nếu chưa có. */
  readonly lastFailureAt: number | null;
  /** Thời điểm (epoch ms) tự hết chặn; null nếu không bị chặn. */
  readonly lockedUntil: number | null;
}

export interface AuthLockStatus {
  readonly enabled: boolean;
  readonly email: AuthLockBucket;
  readonly ip: AuthLockBucket | null;
}

export class AuthRateLimiter {
  private readonly hits = new Map<string, number[]>();
  /** Lần sai gần nhất theo (scope, ip, email, dấu vân tay mật khẩu) để loại request gửi đôi. */
  private readonly recent = new Map<string, number>();
  constructor(
    private readonly options: AuthRateLimiterOptions = authRateLimiterOptionsFromEnv(),
    private readonly now: () => number = Date.now,
  ) {}

  static normalizeEmail(email: unknown) {
    return typeof email === 'string' ? email.trim().toLowerCase() : '';
  }

  private live(key: string, windowMs: number) {
    const cutoff = this.now() - windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  private blocked(key: string, rule: RateLimitRule) {
    return this.live(key, rule.windowMs).length >= rule.max;
  }

  private add(key: string, rule: RateLimitRule) {
    const list = this.live(key, rule.windowMs);
    list.push(this.now());
    if (!this.hits.has(key) && this.hits.size >= this.options.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    this.hits.set(key, list);
  }

  /** Ném 429 (thông báo chung, không lộ trạng thái khóa tài khoản) nếu đã vượt ngưỡng. */
  assertAllowed(scope: string, ip: string, email?: unknown) {
    if (!this.options.enabled) return;
    const mail = AuthRateLimiter.normalizeEmail(email);
    if (mail && this.blocked(`${scope}:email:${mail}`, this.options.emailRule)) {
      const { retryAfterSeconds } = this.worst([[`${scope}:email:${mail}`, this.options.emailRule]]);
      throw new HttpException(emailLockMessage(retryAfterSeconds), HttpStatus.TOO_MANY_REQUESTS);
    }
    if (this.blocked(`${scope}:ip:${ip}`, this.options.ipRule))
      throw new HttpException(RATE_LIMIT_MESSAGE, HttpStatus.TOO_MANY_REQUESTS);
  }

  /**
   * `fingerprint`: dấu vân tay ngắn của mật khẩu vừa thử (không phải mật khẩu); cùng IP + email + dấu vân tay trong
   * `dedupeMs` chỉ tính một lần sai. Không truyền thì không loại trùng (khác mật khẩu luôn tính riêng).
   */
  recordFailure(scope: string, ip: string, email?: unknown, fingerprint?: string) {
    if (!this.options.enabled) return;
    const mail = AuthRateLimiter.normalizeEmail(email);
    const dedupeMs = this.options.dedupeMs ?? 0;
    if (dedupeMs > 0 && fingerprint) {
      const key = `${scope}:${ip}:${mail}:${fingerprint}`;
      const now = this.now();
      const last = this.recent.get(key);
      if (last !== undefined && now - last < dedupeMs) return;
      if (this.recent.size >= this.options.maxKeys) {
        for (const [k, t] of this.recent) if (now - t >= dedupeMs) this.recent.delete(k);
        if (this.recent.size >= this.options.maxKeys) this.recent.clear();
      }
      this.recent.set(key, now);
    }
    this.add(`${scope}:ip:${ip}`, this.options.ipRule);
    if (mail) this.add(`${scope}:email:${mail}`, this.options.emailRule);
  }

  recordSuccess(scope: string, email?: unknown) {
    const mail = AuthRateLimiter.normalizeEmail(email);
    if (mail) this.hits.delete(`${scope}:email:${mail}`);
  }

  /**
   * Trạng thái chặn của một email (mọi scope có đếm theo email) và/hoặc một IP, cho quản trị viên xem trước khi mở khoá.
   * `retryAfterSeconds` là thời gian còn lại cho tới khi số lần sai trong cửa sổ tụt xuống dưới ngưỡng (0 nếu không bị chặn).
   * Chỉ dùng cho màn quản trị: API đăng nhập công khai vẫn trả thông báo chung, không lộ trạng thái.
   */
  lockStatus(target: { email?: unknown; ip?: string }): AuthLockStatus {
    const mail = AuthRateLimiter.normalizeEmail(target.email);
    const email = mail ? this.worst(EMAIL_SCOPES.map((scope) => [`${scope}:email:${mail}`, this.options.emailRule] as const)) : null;
    const ip = target.ip ? this.worst(AUTH_SCOPES.map((scope) => [`${scope}:ip:${target.ip}`, this.options.ipRule] as const)) : null;
    return {
      enabled: this.options.enabled,
      email: email ?? { blocked: false, failures: 0, retryAfterSeconds: 0, max: this.options.emailRule.max, lastFailureAt: null, lockedUntil: null },
      ip,
    };
  }

  private worst(entries: ReadonlyArray<readonly [string, RateLimitRule]>): AuthLockBucket {
    let result: AuthLockBucket | null = null;
    for (const [key, rule] of entries) {
      const list = this.live(key, rule.windowMs);
      const blocked = list.length >= rule.max;
      // Hết chặn khi mốc cũ thứ (n - max + 1) rời khỏi cửa sổ: số lần sai còn lại = max - 1.
      const retryAfterSeconds = blocked ? Math.max(1, Math.ceil((list[list.length - rule.max] + rule.windowMs - this.now()) / 1000)) : 0;
      const bucket: AuthLockBucket = {
        blocked,
        failures: list.length,
        retryAfterSeconds,
        max: rule.max,
        lastFailureAt: list.length ? list[list.length - 1] : null,
        lockedUntil: blocked ? this.now() + retryAfterSeconds * 1000 : null,
      };
      if (!result || bucket.retryAfterSeconds > result.retryAfterSeconds || (!result.blocked && bucket.failures > result.failures)) result = bucket;
    }
    return result ?? { blocked: false, failures: 0, retryAfterSeconds: 0, max: 0, lastFailureAt: null, lockedUntil: null };
  }

  /**
   * Mở khoá: xoá bộ đếm lần sai của email (login, đổi mật khẩu) và/hoặc của IP (mọi scope). Trả số khoá đã xoá.
   * Bộ đếm nằm trong bộ nhớ của TỪNG instance api: nếu chạy nhiều instance, chỉ instance nhận request được mở khoá.
   */
  unlock(target: { email?: unknown; ip?: string }): number {
    let cleared = 0;
    const mail = AuthRateLimiter.normalizeEmail(target.email);
    if (mail) {
      for (const scope of EMAIL_SCOPES) if (this.hits.delete(`${scope}:email:${mail}`)) cleared += 1;
      for (const key of this.recent.keys()) if (key.includes(`:${mail}:`)) this.recent.delete(key);
    }
    if (target.ip) for (const scope of AUTH_SCOPES) if (this.hits.delete(`${scope}:ip:${target.ip}`)) cleared += 1;
    return cleared;
  }
}

export const defaultAuthRateLimiter = new AuthRateLimiter();
