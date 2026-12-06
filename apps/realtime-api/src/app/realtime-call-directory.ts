import { readCookie } from './realtime-runtime';
import type { CallDirectoryClient } from './realtime-call-ports';

type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Hỏi danh bạ công ty (core API, bằng cookie của người đang mời) những id nào là người dùng của công ty. Danh bạ do core quyết định
 * ai thấy ai nên người mời chỉ mời được người họ nhìn thấy; kết quả nhớ ngắn để mời liên tục không gọi lại.
 */
export class HttpCallDirectoryClient implements CallDirectoryClient {
  private readonly baseUrl: string;
  private readonly cache = new Map<string, { expiresAt: number; ids: ReadonlySet<string> }>();

  constructor(
    baseUrl: string,
    private readonly fetcher: FetchLike = globalThis.fetch as unknown as FetchLike,
    private readonly timeoutMs = 3_000,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async existing(cookieHeader: string | undefined, userIds: readonly string[]): Promise<ReadonlySet<string> | null> {
    const access = readCookie(cookieHeader, 'ep_access');
    if (!access) return null;
    const key = access.slice(-24);
    let entry = this.cache.get(key);
    if (!entry || entry.expiresAt <= this.now()) {
      const response = await this.fetcher(`${this.baseUrl}/api/platform/v1/people`, {
        headers: { cookie: `ep_access=${access}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { people?: unknown };
      if (!Array.isArray(body.people)) return null;
      const ids = new Set(
        body.people.flatMap((person) => {
          const id = (person as { id?: unknown })?.id;
          return typeof id === 'string' ? [id] : [];
        }),
      );
      if (this.cache.size > 200) this.cache.clear();
      entry = { expiresAt: this.now() + this.ttlMs, ids };
      this.cache.set(key, entry);
    }
    const found = entry.ids;
    return new Set(userIds.filter((id) => found.has(id)));
  }
}
