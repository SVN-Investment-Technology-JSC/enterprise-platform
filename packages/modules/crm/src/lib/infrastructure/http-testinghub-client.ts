import type { TestinghubVolumeDetail, TestinghubVolumeDevice } from '../domain/testinghub-inbound.js';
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
  /** Chỉ rỗng khi báo cho Testinghub một báo giá đã xoá mà bên đó không còn phiếu. */
  readonly volumeListId: string | null;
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
  /** Lúc tạo phiếu (ISO); rỗng khi Testinghub không trả. */
  readonly createdAt: string | null;
}

export interface TestinghubChangesPage {
  readonly items: readonly TestinghubChange[];
  readonly cursor: string;
  readonly hasMore: boolean;
}

export interface TestinghubClient {
  importVolumeList(payload: TestinghubVolumePayload): Promise<TestinghubImported>;
  changes(after: string | null, limit: number): Promise<TestinghubChangesPage>;
  /** Chi tiết một phiếu; rỗng khi phiếu không còn. */
  volumeList(id: string): Promise<TestinghubVolumeDetail | null>;
  /** Tên các loại thiết bị ở Cài đặt › Thiết bị; rỗng khi Testinghub chưa có đường này (chưa nhận đề xuất). */
  deviceTypes(): Promise<string[] | null>;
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
    // Báo giá đã xoá mà Testinghub không còn phiếu: không có gì để gỡ.
    if (payload.quote_state === 'deleted' && id === undefined) return { created: false, volumeListId: null, volumeStatus: 'deleted' };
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
        createdAt: typeof row['created_at'] === 'string' ? row['created_at'] : null,
      })),
      cursor,
      hasMore: body?.['has_more'] === true,
    };
  }

  async volumeList(id: string): Promise<TestinghubVolumeDetail | null> {
    let body: Record<string, unknown> | null;
    try {
      body = await this.call('GET', `/integrations/erp/volume-lists/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error instanceof TestinghubRejectedError && error.status === 404) return null;
      throw error;
    }
    const data = body?.['data'];
    if (!data || typeof data !== 'object') return null;
    return parseVolumeDetail(data as Record<string, unknown>);
  }

  async deviceTypes(): Promise<string[] | null> {
    let body: Record<string, unknown> | null;
    try {
      body = await this.call('GET', '/integrations/erp/device-types');
    } catch (error) {
      if (error instanceof TestinghubRejectedError && error.status === 404) return null;
      throw error;
    }
    const names = Array.isArray(body?.['data']) ? body['data'].filter((name): name is string => typeof name === 'string' && name.trim() !== '') : [];
    return names.length ? names : null;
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

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const numberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/**
 * Chi tiết phiếu Testinghub (`GET /integrations/erp/volume-lists/:id`) thành nội dung phẳng: mỗi nút thiết bị một thiết
 * bị, nhà máy là nút `plant` gần nhất phía trên, cấp áp là `effective_voltage_kv`, chỉ tiêu lấy số lượng thực.
 */
export function parseVolumeDetail(data: Record<string, unknown>): TestinghubVolumeDetail {
  const nodes = Array.isArray(data['nodes']) ? (data['nodes'] as Record<string, unknown>[]) : [];
  const byId = new Map(nodes.map((node) => [String(node['volume_node_id']), node]));
  const plantOf = (node: Record<string, unknown>): string => {
    let current: Record<string, unknown> | undefined = node;
    for (let depth = 0; current && depth < 20; depth += 1) {
      if (current['node_type'] === 'plant') return text(current['node_name']) ?? '';
      const parent: unknown = current['parent_id'];
      current = parent === null || parent === undefined ? undefined : byId.get(String(parent));
    }
    return '';
  };
  const devices = nodes
    .filter((node) => node['node_type'] === 'device')
    .map((node): TestinghubVolumeDevice => {
      const indicators = Array.isArray(node['indicators']) ? (node['indicators'] as Record<string, unknown>[]) : [];
      return {
        plantName: plantOf(node),
        voltageKv: numberOrNull(node['effective_voltage_kv'] ?? node['voltage_kv']),
        deviceName: text(node['node_name']) ?? '',
        deviceType: text(node['device_type']),
        indicators: indicators.map((indicator) => ({
          priceCode: text(indicator['price_code']),
          categoryName: text(indicator['testing_category_name']) ?? '',
          quantity: numberOrNull(indicator['effective_quantity']) ?? numberOrNull(indicator['quantity']) ?? 1,
          unitPrice: numberOrNull(indicator['unit_price']),
        })),
      };
    });
  const root = data['root_volume_list_id'];
  return {
    id: String(data['volume_list_id']),
    rootId: root === null || root === undefined ? null : String(root),
    versionNo: Number(data['version_no']) || 1,
    status: text(data['volume_status']) ?? 'draft',
    code: text(data['volume_code']),
    externalRef: text(data['external_ref']),
    customerName: text(data['customer_name']) ?? '',
    customerAddress: text(data['customer_address']),
    scopeName: text(data['scope_name']) ?? '',
    receivedDate: text(data['received_date']),
    note: text(data['volume_note']),
    discountPercent: numberOrNull(data['discount_percent']) ?? 0,
    createdByEmail: text(data['created_by_email'])?.toLowerCase() ?? null,
    createdByName: text(data['created_by_name']),
    devices,
  };
}
