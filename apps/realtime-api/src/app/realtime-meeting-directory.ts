import type { MeetingDirectoryClient, MeetingLookup } from './realtime-call-ports';
import { readCookie } from './realtime-runtime';

type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Tra cuộc họp ở core API (`GET /api/platform/v1/meetings/by-code/:code`) bằng cookie của chính người vào: core kiểm theo công ty của phiên
 * nên người công ty khác chỉ nhận 404. Không nhớ kết quả (mỗi lần vào đều kiểm lại để thu hồi có hiệu lực ngay).
 */
export class HttpMeetingDirectoryClient implements MeetingDirectoryClient {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly fetcher: FetchLike = globalThis.fetch as unknown as FetchLike,
    private readonly timeoutMs = 3_000,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async lookup(cookieHeader: string | undefined, code: string): Promise<MeetingLookup> {
    const access = readCookie(cookieHeader, 'ep_access');
    if (!access) return { ok: false, reason: 'not_found' };
    const response = await this.fetcher(`${this.baseUrl}/api/platform/v1/meetings/by-code/${encodeURIComponent(code)}`, {
      headers: { cookie: `ep_access=${access}` },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (response.status === 429) return { ok: false, reason: 'rate_limited' };
    if (response.status === 404 || response.status === 401 || response.status === 403) return { ok: false, reason: 'not_found' };
    if (!response.ok) return { ok: false, reason: 'unavailable' };
    const body = (await response.json()) as Record<string, unknown>;
    const { id, title, createdBy } = body;
    if (typeof id !== 'string' || !UUID.test(id) || typeof title !== 'string' || typeof createdBy !== 'string' || !UUID.test(createdBy)) {
      return { ok: false, reason: 'unavailable' };
    }
    return { ok: true, meeting: { id: id.toLowerCase(), code, title, createdBy: createdBy.toLowerCase() } };
  }
}
