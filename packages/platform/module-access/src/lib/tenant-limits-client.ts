/**
 * TenantLimitsClient: phân hệ hỏi Platform "tenant này còn được thêm không / có tính năng này không" trước khi tạo mới.
 *
 * Dùng trong service của phân hệ (không phải guard):
 *
 *   private readonly limits = new TenantLimitsClient();                       // đọc INTERNAL_SERVICE_TOKEN và PLATFORM_TENANT_LIMITS_URL
 *   await this.limits.assertWithinLimit(tenantId, 'projects_total');          // thêm 1; ném HTTP 402 TenantLimitErrorBody
 *   await this.limits.assertWithinLimit(tenantId, 'active_users', 5);         // thêm 5
 *   await this.limits.assertFeature(tenantId, 'feature.video_call');          // ném HTTP 403 TenantFeatureErrorBody
 *   const result = await this.limits.check(tenantId, 'projects_total');       // không ném: { allowed, used, limit, message... } hoặc null
 *
 * Quy ước:
 *  - Gọi TRƯỚC khi ghi dữ liệu; Platform tự đếm mức dùng trong DB của tenant (cache 5 giây), phân hệ không phải đếm.
 *  - `check` / `assertWithinLimit` luôn hỏi Platform (cần mức dùng mới); danh sách hạn mức và tính năng (`limits`,
 *    `assertFeature`) cache 30 giây theo tenant. Tính năng đang bật theo cache thì không gọi mạng.
 *  - Fail open: Platform lỗi, quá 3 giây hoặc không đọc được thì cho qua và ghi cảnh báo, vì hạn mức là chính sách thương mại,
 *    không phải biên bảo mật; một sự cố ở Platform không được chặn việc tạo dữ liệu của tenant. (Khác với quyết định truy cập
 *    của `ModuleAccess`, vốn fail closed.)
 *  - Dung lượng tệp (`storage_gb`) do phân hệ lưu trữ tự đếm; Platform không đo tài nguyên đó.
 */
import type {
  FeatureCheckResponse,
  LimitCheckResponse,
  TenantFeatureErrorBody,
  TenantLimitErrorBody,
  TenantLimitsInternalResponse,
} from '@enterprise-platform/contracts-tenancy';
import { ForbiddenException, HttpException, Logger } from '@nestjs/common';

export interface TenantLimitsClientOptions {
  /** Mặc định `PLATFORM_TENANT_LIMITS_URL` hoặc `http://localhost:3333/api/platform/internal/v1`. */
  readonly baseUrl?: string;
  /** Mặc định `INTERNAL_SERVICE_TOKEN`. */
  readonly serviceToken?: string;
  /** Mặc định 3000 ms. */
  readonly timeoutMs?: number;
  /** Mặc định 30000 ms. */
  readonly cacheMs?: number;
  /** Thay `fetch` trong test. */
  readonly fetcher?: typeof fetch;
  /** Thay đồng hồ trong test. */
  readonly now?: () => number;
}

interface CacheEntry {
  readonly at: number;
  readonly value: TenantLimitsInternalResponse;
}

export class TenantLimitsClient {
  private readonly logger = new Logger(TenantLimitsClient.name);
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly cacheMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly options: TenantLimitsClientOptions = {}) {
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.cacheMs = options.cacheMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  /** Hạn mức và tính năng hiệu lực của tenant (cache 30 giây). `null` khi Platform không trả lời được. */
  async limits(tenantId: string): Promise<TenantLimitsInternalResponse | null> {
    const cached = this.cache.get(tenantId);
    if (cached && this.now() - cached.at < this.cacheMs) return cached.value;
    const value = await this.request<TenantLimitsInternalResponse>('GET', `tenant-limits/${encodeURIComponent(tenantId)}`);
    if (!value) return null;
    this.cache.set(tenantId, { at: this.now(), value });
    return value;
  }

  /** Xoá cache của tenant (hoặc tất cả). */
  invalidate(tenantId?: string): void {
    if (tenantId) this.cache.delete(tenantId);
    else this.cache.clear();
  }

  /** Hỏi Platform; `null` khi Platform lỗi hoặc quá hạn (người gọi coi như cho qua). */
  check(tenantId: string, resourceKey: string, adding = 1): Promise<LimitCheckResponse | null> {
    return this.request<LimitCheckResponse>('POST', `tenant-limits/${encodeURIComponent(tenantId)}/check`, { resourceKey, adding });
  }

  /** Ném HTTP 402 `TenantLimitErrorBody` khi vượt hạn mức hoặc hết dùng thử bị chặn tạo mới. Cho qua nếu Platform lỗi. */
  async assertWithinLimit(tenantId: string, resourceKey: string, adding = 1): Promise<void> {
    const result = await this.check(tenantId, resourceKey, adding);
    if (!result || result.allowed) return;
    const body: TenantLimitErrorBody = {
      statusCode: 402,
      code: result.code ?? 'TENANT_LIMIT_EXCEEDED',
      resourceKey,
      limitValue: result.limit.limitValue,
      used: result.used,
      message: result.message ?? 'Đã vượt hạn mức của gói hiện tại.',
    };
    throw new HttpException(body, 402);
  }

  /** Ném HTTP 403 `TenantFeatureErrorBody` khi tính năng bị tắt. Cho qua nếu Platform lỗi. */
  async assertFeature(tenantId: string, featureKey: string): Promise<void> {
    const limits = await this.limits(tenantId);
    // Tính năng không có trong danh sách (khoá lạ) cũng cho qua: Platform là nguồn quyết định.
    const feature = limits?.features.find((item) => item.featureKey === featureKey);
    if (!feature || feature.enabled) return;
    // Lấy thông báo tiếng Việt (có kèm lời nhắn riêng của tenant) từ Platform; lỗi thì dùng thông báo mặc định.
    const detail = await this.request<FeatureCheckResponse>(
      'GET',
      `tenant-features/${encodeURIComponent(tenantId)}/${encodeURIComponent(featureKey)}`,
    );
    if (detail?.enabled) return;
    const body: TenantFeatureErrorBody = {
      statusCode: 403,
      code: 'TENANT_FEATURE_DISABLED',
      featureKey,
      message: detail?.message ?? 'Tính năng này chưa được bật cho gói của bạn.',
    };
    throw new ForbiddenException(body);
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T | null> {
    // `PLATFORM_TENANT_LIMITS_URL` ở compose trỏ tới `.../internal/v1/tenant-limits` (Kho dùng nguyên giá trị đó); chấp nhận cả hai dạng.
    const baseUrl = (this.options.baseUrl ?? process.env.PLATFORM_TENANT_LIMITS_URL ?? 'http://localhost:3333/api/platform/internal/v1')
      .replace(/\/+$/, '')
      .replace(/\/tenant-limits$/, '');
    const token = this.options.serviceToken ?? process.env.INTERNAL_SERVICE_TOKEN ?? '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetcher(`${baseUrl}/${path}`, {
        method,
        headers: { 'x-service-token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Platform trả ${response.status}`);
      return (await response.json()) as T;
    } catch (error) {
      this.logger.warn(`Không hỏi được hạn mức của Platform (${method} ${path}), cho qua: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
