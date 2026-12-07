import { HttpException, Logger } from '@nestjs/common';
import type { TenantLimitsGate } from '../application/tenant-limits.port.js';

/** Phản hồi `POST tenant-limits/:tenantId/check` của Platform (chỉ phần dùng ở đây). */
interface LimitCheckResponse {
  readonly allowed: boolean;
  readonly used: number;
  readonly limit: { readonly limitValue: number | null };
  readonly code?: 'TENANT_LIMIT_EXCEEDED' | 'TENANT_TRIAL_EXPIRED';
  readonly message?: string;
}

/**
 * Hỏi Platform qua endpoint nội bộ (service token). Platform tự đếm mức dùng trong DB tenant.
 * Lỗi mạng, quá 3 giây hoặc Platform trả không phải 2xx thì cho qua và ghi cảnh báo.
 * Mã và thông báo của Platform (kể cả `TENANT_TRIAL_EXPIRED`) được giữ nguyên trong lỗi 402.
 */
export class HttpTenantLimitsGate implements TenantLimitsGate {
  private readonly logger = new Logger(HttpTenantLimitsGate.name);

  constructor(
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly timeoutMs = 3_000,
  ) {}

  async assertWithinLimit(tenantId: string, resourceKey: string, adding = 1): Promise<void> {
    const root = (
      process.env.PLATFORM_TENANT_LIMITS_URL ?? 'http://localhost:3333/api/platform/internal/v1/tenant-limits'
    ).replace(/\/+$/, '');
    // Biến cấu hình trỏ tới `.../tenant-limits` (dùng chung với Kho); chấp nhận cả gốc `.../internal/v1`.
    const base = root.endsWith('/tenant-limits') ? root : `${root}/tenant-limits`;
    let result: LimitCheckResponse;
    try {
      const response = await this.fetcher(`${base}/${encodeURIComponent(tenantId)}/check`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-service-token': process.env.INTERNAL_SERVICE_TOKEN ?? '',
        },
        body: JSON.stringify({ resourceKey, adding }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new Error(`Platform trả ${response.status}`);
      result = (await response.json()) as LimitCheckResponse;
    } catch (error) {
      this.logger.warn(
        `Không hỏi được hạn mức ${resourceKey} của Platform, cho qua: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (result.allowed) return;
    throw new HttpException(
      {
        statusCode: 402,
        code: result.code ?? 'TENANT_LIMIT_EXCEEDED',
        resourceKey,
        limitValue: result.limit?.limitValue ?? null,
        used: result.used,
        message: result.message ?? 'Đã vượt hạn mức của gói hiện tại.',
      },
      402,
    );
  }
}
