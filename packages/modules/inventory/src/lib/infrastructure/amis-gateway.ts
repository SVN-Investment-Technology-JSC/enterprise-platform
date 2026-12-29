import type { AmisAppConfig, AmisGatewayPort } from '../application/amis.port.js';
import { AmisApiError, parseEnvelope, tokenFromData, type AmisEnvelope } from '../domain/amis.js';

/** Khoảng cách tối thiểu giữa hai lời gọi trong một tiến trình: ≤ 120 lần/phút, dưới mức 200 của MISA. */
const MIN_GAP_MS = 500;
const TIMEOUT_MS = 30_000;
/** Chờ `RetryAt` tối đa bấy nhiêu; xa hơn thì bỏ lượt, lần sau làm tiếp. */
const MAX_RETRY_WAIT_MS = 120_000;

function date(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

type Sleep = (ms: number) => Promise<void>;

/**
 * Gọi Open API MISA AMIS Kế toán bằng `fetch` (không thêm dependency). Một bản cho cả tiến trình inventory-api: Client ID dùng chung
 * mọi công ty nên nhịp gọi và trạng thái "MISA đang khoá" cũng dùng chung (30 lời gọi lỗi/10 giây là MISA khoá theo Client ID).
 * Không ghi log Client ID, token hay mã kết nối.
 */
export class HttpAmisGateway implements AmisGatewayPort {
  private lastCallAt = 0;
  private queue: Promise<void> = Promise.resolve();
  private blocked?: Date;

  constructor(
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly clock: () => number = () => Date.now(),
    private readonly minGapMs = MIN_GAP_MS,
  ) {}

  blockedUntil(): Date | undefined {
    if (this.blocked && this.blocked.getTime() <= this.clock()) this.blocked = undefined;
    return this.blocked;
  }

  async token(app: AmisAppConfig, accessCode: string, orgCompanyCode: string): Promise<{ token: string; expiresAt: Date }> {
    const envelope = await this.request(app, undefined, '/amiskt/v1/token', { access_code: accessCode, org_company_code: orgCompanyCode });
    const token = tokenFromData(envelope.data, new Date(this.clock()));
    if (!token) throw new AmisApiError('AMIS_TOKEN_REJECTED', 200);
    return token;
  }

  call(app: AmisAppConfig, token: string, path: string, body: unknown): Promise<AmisEnvelope> {
    return this.request(app, token, path, body);
  }

  private async request(app: AmisAppConfig, token: string | undefined, path: string, body: unknown, retried = false): Promise<AmisEnvelope> {
    const blocked = this.blockedUntil();
    if (blocked) throw new AmisApiError('KeyBlocked', 0, undefined, blocked);
    await this.pace();
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json', ClientID: app.clientId };
    if (token) headers['X-MISA-AccessToken'] = token;
    let response: Response;
    try {
      response = await this.fetcher(`${app.baseUrl.replace(/\/+$/, '')}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (error) {
      const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new AmisApiError(timeout ? 'AMIS_TIMEOUT' : 'AMIS_NETWORK', 0);
    }
    const payload: unknown = await response.json().catch(() => undefined);
    const envelope = parseEnvelope(payload);
    if (envelope?.errorCode === 'TooManyRequests' || response.status === 429) {
      const retryAt = date(envelope?.retryAt) ?? new Date(this.clock() + 60_000);
      const wait = retryAt.getTime() - this.clock();
      if (!retried && wait <= MAX_RETRY_WAIT_MS) {
        await this.sleep(Math.max(0, wait) + 250);
        return this.request(app, token, path, body, true);
      }
      throw new AmisApiError('TooManyRequests', response.status, retryAt);
    }
    if (envelope?.errorCode === 'KeyBlocked' || envelope?.errorCode === 'KeyPermanentlyBlocked') {
      const until = envelope.errorCode === 'KeyPermanentlyBlocked' ? new Date(this.clock() + 365 * 86_400_000) : date(envelope.unblockAt) ?? new Date(this.clock() + 10 * 60_000);
      this.blocked = until;
      throw new AmisApiError(envelope.errorCode, response.status, undefined, until);
    }
    if (!envelope) throw new AmisApiError(response.ok ? 'AMIS_BAD_RESPONSE' : `HTTP_${response.status}`, response.status);
    if (!envelope.success) throw new AmisApiError(envelope.errorCode ?? (response.ok ? 'Exception' : `HTTP_${response.status}`), response.status);
    return envelope;
  }

  /** Xếp hàng mọi lời gọi của tiến trình để giữ khoảng cách tối thiểu. */
  private pace(): Promise<void> {
    const turn = this.queue.then(async () => {
      const wait = this.lastCallAt + this.minGapMs - this.clock();
      if (wait > 0) await this.sleep(wait);
      this.lastCallAt = this.clock();
    });
    this.queue = turn.catch(() => undefined);
    return turn;
  }
}
