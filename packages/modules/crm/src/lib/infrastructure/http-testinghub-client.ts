import type { TestinghubVolumePayload } from '../domain/testinghub-volume.js';

/**
 * Kết nối Testinghub (phiếu khối lượng thí nghiệm) của một tenant, đặt ở biến môi trường của worker:
 * - `TESTINGHUB_API_URL`: gốc API, ví dụ `https://<máy chủ Testinghub>/api/v1`;
 * - `TESTINGHUB_API_TOKEN`: API token tạo ở Testinghub (Cài đặt › API token, phạm vi ERP), gắn tài khoản "ERP đồng bộ";
 * - `TESTINGHUB_TENANT_ID`: id tenant ERP được đồng bộ (chỉ một tenant).
 * Thiếu một trong ba thì không đồng bộ.
 */
export interface TestinghubConfig {
  readonly baseUrl: string;
  readonly token: string;
  readonly tenantId: string;
}

export function testinghubConfigFromEnv(env: NodeJS.ProcessEnv = process.env): TestinghubConfig | undefined {
  const baseUrl = env['TESTINGHUB_API_URL']?.trim().replace(/\/+$/, '');
  const token = env['TESTINGHUB_API_TOKEN']?.trim();
  const tenantId = env['TESTINGHUB_TENANT_ID']?.trim().toLowerCase();
  if (!baseUrl || !token || !tenantId) return undefined;
  return { baseUrl, token, tenantId };
}

/** Phiếu Testinghub đã nhập (mới tạo hoặc đã có từ lần gửi trước cùng `external_ref`). */
export interface TestinghubImported {
  readonly created: boolean;
  readonly volumeListId: string;
  readonly volumeStatus: string | null;
}

/** Một phiếu trong danh sách thay đổi (`GET /integrations/erp/changes`). */
export interface TestinghubChange {
  readonly volumeListId: string;
  readonly rootVolumeListId: string | null;
  readonly versionNo: number;
  readonly volumeStatus: string;
  readonly volumeCode: string | null;
  readonly externalRef: string | null;
  readonly deleted: boolean;
}

export interface TestinghubChangesPage {
  readonly items: readonly TestinghubChange[];
  readonly cursor: string;
  readonly hasMore: boolean;
}

export interface TestinghubClient {
  importVolumeList(payload: TestinghubVolumePayload): Promise<TestinghubImported>;
  changes(after: string | null, limit: number): Promise<TestinghubChangesPage>;
}

/** Testinghub từ chối nội dung (400, 404): ghi lên báo giá, không thử lại tới khi báo giá đổi hoặc quá thời gian chờ. */
export class TestinghubRejectedError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`Testinghub từ chối (${status}).`);
  }
}

/** Không gọi được Testinghub (mạng, token, 5xx): dừng lượt này, lượt sau thử lại. */
export class TestinghubUnavailableError extends Error {}

const TIMEOUT_MS = 30_000;

export class HttpTestinghubClient implements TestinghubClient {
  constructor(
    private readonly config: TestinghubConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async importVolumeList(payload: TestinghubVolumePayload): Promise<TestinghubImported> {
    const body = await this.call('POST', '/integrations/erp/volume-lists', payload);
    const data = (body?.['data'] ?? {}) as Record<string, unknown>;
    const id = data['volume_list_id'];
    if (typeof id !== 'number' && typeof id !== 'string') throw new TestinghubUnavailableError('Testinghub trả phiếu không có id.');
    return {
      created: body?.['created'] === true,
      volumeListId: String(id),
      volumeStatus: typeof data['volume_status'] === 'string' ? data['volume_status'] : null,
    };
  }

  async changes(after: string | null, limit: number): Promise<TestinghubChangesPage> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (after) query.set('after', after);
    const body = await this.call('GET', `/integrations/erp/changes?${query.toString()}`);
    const rows = Array.isArray(body?.['data']) ? (body['data'] as Record<string, unknown>[]) : [];
    const cursor = body?.['cursor'];
    if (typeof cursor !== 'string' || !cursor) throw new TestinghubUnavailableError('Testinghub trả danh sách thay đổi không có con trỏ.');
    return {
      items: rows.map((row) => ({
        volumeListId: String(row['volume_list_id']),
        rootVolumeListId: row['root_volume_list_id'] === null || row['root_volume_list_id'] === undefined ? null : String(row['root_volume_list_id']),
        versionNo: Number(row['version_no']) || 1,
        volumeStatus: String(row['volume_status'] ?? ''),
        volumeCode: typeof row['volume_code'] === 'string' ? row['volume_code'] : null,
        externalRef: typeof row['external_ref'] === 'string' ? row['external_ref'] : null,
        deleted: row['deleted'] === true,
      })),
      cursor,
      hasMore: body?.['has_more'] === true,
    };
  }

  private async call(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<Record<string, unknown> | null> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.config.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.config.token}`,
          accept: 'application/json',
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new TestinghubUnavailableError(`Không kết nối được Testinghub: ${(error as Error).message}`);
    }
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok) return body;
    if (response.status === 400 || response.status === 404) throw new TestinghubRejectedError(response.status, body?.['message']);
    const message = typeof body?.['message'] === 'string' ? ` ${body['message']}` : '';
    throw new TestinghubUnavailableError(`Testinghub trả ${response.status}.${message}`);
  }
}
