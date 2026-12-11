import { ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * Cloudflare Turnstile cho form đăng nhập (docs/turnstile.md).
 *
 * Hai chế độ, chọn bằng `TURNSTILE_ENFORCE`:
 * - chạy thử (mặc định): có mã thì gọi Cloudflare kiểm và ghi log kết quả, nhưng KHÔNG chặn ai. Dùng để xem mã của web có
 *   hợp lệ không và còn client nào đăng nhập không kèm mã (app mobile, tích hợp n8n) trước khi bật thật;
 * - bắt buộc (`true`): thiếu mã, mã sai, sai hostname/action đều bị chặn 403; không gọi được Cloudflare thì chặn 503.
 */
export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Khoá thử công khai của Cloudflare (`1x...AA` luôn qua, `2x...` luôn trượt, `3x...` báo mã đã dùng). */
const TEST_SECRET = /^[123]x0+AA$/;
/** Cloudflare nhận tối đa 2048 ký tự cho mỗi mã. */
const MAX_TOKEN_LENGTH = 2048;
const VERIFY_TIMEOUT_MS = 4_000;

export type CaptchaErrorCode = 'CAPTCHA_REQUIRED' | 'CAPTCHA_INVALID' | 'CAPTCHA_UNAVAILABLE';

const MESSAGES: Record<CaptchaErrorCode, string> = {
  CAPTCHA_REQUIRED: 'Chưa hoàn tất bước xác minh. Vui lòng thử lại.',
  CAPTCHA_INVALID: 'Bước xác minh không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.',
  CAPTCHA_UNAVAILABLE: 'Chưa kiểm tra được bước xác minh. Vui lòng thử lại sau ít phút.',
};

export interface TurnstileConfig {
  readonly siteKey: string;
  readonly secretKey: string;
  /** Hostname được nhận (chữ thường). Rỗng thì không đối chiếu hostname. */
  readonly expectedHostnames: readonly string[];
  readonly enforce: boolean;
  /** Đang dùng khoá thử: Cloudflare luôn trả hostname `example.com` và không có `action`, nên bỏ qua hai phép so đó. */
  readonly testKeys: boolean;
}

export type TurnstileConfigResult =
  | { readonly config: TurnstileConfig; readonly warning?: string }
  | { readonly config: null; readonly warning?: string };

/** Đọc cấu hình; thiếu site key hoặc secret là tắt. Production không nhận khoá thử (khoá thử cho mọi mã giả đi qua). */
export function turnstileConfigFromEnv(env: NodeJS.ProcessEnv = process.env): TurnstileConfigResult {
  const siteKey = env['TURNSTILE_SITE_KEY']?.trim() ?? '';
  const secretKey = env['TURNSTILE_SECRET_KEY']?.trim() ?? '';
  if (!siteKey || !secretKey) return { config: null };
  const testKeys = TEST_SECRET.test(secretKey);
  if (testKeys && env['NODE_ENV'] === 'production')
    return { config: null, warning: 'TURNSTILE_SECRET_KEY là khoá thử của Cloudflare: production bỏ qua và tắt Turnstile.' };
  const expectedHostnames = (env['TURNSTILE_EXPECTED_HOSTNAMES'] ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  const config: TurnstileConfig = {
    siteKey,
    secretKey,
    expectedHostnames,
    enforce: env['TURNSTILE_ENFORCE']?.trim().toLowerCase() === 'true',
    testKeys,
  };
  const warning =
    !testKeys && expectedHostnames.length === 0
      ? 'TURNSTILE_EXPECTED_HOSTNAMES trống: không đối chiếu hostname của mã Turnstile.'
      : undefined;
  return { config, warning };
}

interface SiteverifyResponse {
  readonly success?: unknown;
  readonly hostname?: unknown;
  readonly action?: unknown;
  readonly 'error-codes'?: unknown;
}

export interface CaptchaCheck {
  readonly token: unknown;
  /** IP người dùng (đã qua trust proxy); gửi kèm cho Cloudflare để chấm điểm. */
  readonly ip: string;
  /** `action` mà ô Turnstile của màn hình này được vẽ với. */
  readonly action: string;
  /** User agent rút gọn, chỉ để ghi log ở chế độ chạy thử. */
  readonly client?: string;
}

function captchaError(code: CaptchaErrorCode) {
  const body = { statusCode: code === 'CAPTCHA_UNAVAILABLE' ? 503 : 403, code, message: MESSAGES[code] };
  return code === 'CAPTCHA_UNAVAILABLE' ? new ServiceUnavailableException(body) : new ForbiddenException(body);
}

@Injectable()
export class TurnstileService {
  private readonly logger = new Logger('Turnstile');
  private readonly config: TurnstileConfig | null;

  constructor(
    configResult: TurnstileConfigResult = turnstileConfigFromEnv(),
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {
    this.config = configResult.config;
    if (configResult.warning) this.logger.warn(configResult.warning);
  }

  /** Site key công khai cho trang đăng nhập; `null` khi chưa bật. */
  get siteKey(): string | null {
    return this.config?.siteKey ?? null;
  }

  get enforced(): boolean {
    return this.config?.enforce ?? false;
  }

  /** Ném 403/503 khi phải chặn; trả về bình thường khi cho qua (kể cả chạy thử gặp mã sai, chỉ ghi log). */
  async check(input: CaptchaCheck): Promise<void> {
    const config = this.config;
    if (!config) return;
    const token = typeof input.token === 'string' ? input.token.trim() : '';
    if (!token) return this.reject(config, 'CAPTCHA_REQUIRED', `không kèm mã (${input.action}, ${input.client || 'không rõ client'})`);
    if (token.length > MAX_TOKEN_LENGTH) return this.reject(config, 'CAPTCHA_INVALID', 'mã dài quá giới hạn');

    const outcome = await this.siteverify(config, token, input.ip);
    if (!outcome) return this.reject(config, 'CAPTCHA_UNAVAILABLE', 'không gọi được Cloudflare siteverify');
    const problem = this.problem(config, outcome, input.action);
    if (problem) return this.reject(config, 'CAPTCHA_INVALID', problem);
  }

  private reject(config: TurnstileConfig, code: CaptchaErrorCode, detail: string): void {
    if (config.enforce) throw captchaError(code);
    this.logger.log(`Chạy thử, cho qua: ${detail}.`);
  }

  private async siteverify(config: TurnstileConfig, token: string, ip: string): Promise<SiteverifyResponse | undefined> {
    try {
      const response = await this.fetcher(SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: config.secretKey, response: token, ...(ip && ip !== 'unknown' ? { remoteip: ip } : {}) }),
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`Cloudflare siteverify trả HTTP ${response.status}.`);
        return undefined;
      }
      return (await response.json()) as SiteverifyResponse;
    } catch (error) {
      this.logger.warn(`Không gọi được Cloudflare siteverify: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** Lý do mã không hợp lệ; `undefined` nếu hợp lệ. */
  private problem(config: TurnstileConfig, outcome: SiteverifyResponse, action: string): string | undefined {
    if (outcome.success !== true) {
      const codes = Array.isArray(outcome['error-codes']) ? outcome['error-codes'].join(',') : '';
      return `Cloudflare từ chối mã${codes ? ` (${codes})` : ''}`;
    }
    if (config.testKeys) return undefined;
    const hostname = typeof outcome.hostname === 'string' ? outcome.hostname.toLowerCase() : '';
    if (config.expectedHostnames.length > 0 && !config.expectedHostnames.includes(hostname))
      return `sai hostname (${hostname || 'trống'})`;
    if (outcome.action !== action) return `sai action (${typeof outcome.action === 'string' ? outcome.action : 'trống'})`;
    return undefined;
  }
}
