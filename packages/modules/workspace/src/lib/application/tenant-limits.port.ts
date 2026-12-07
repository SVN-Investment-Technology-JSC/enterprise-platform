export const TENANT_LIMITS_GATE = Symbol('TENANT_LIMITS_GATE');

/**
 * Hỏi Platform "tenant này còn được thêm không" trước khi tạo mới (hạn mức theo gói).
 *
 * Ném `HttpException` 402 (`TENANT_LIMIT_EXCEEDED` hoặc `TENANT_TRIAL_EXPIRED`, kèm `message` tiếng Việt) khi bị chặn.
 * Platform không trả lời được thì cho qua: hạn mức là chính sách thương mại, không phải biên bảo mật. Vắng mặt (test,
 * InMemory) thì không chặn gì, như trước khi có hạn mức.
 *
 * Phân hệ này không được phụ thuộc package của Platform, nên cổng là port; bản HTTP ở
 * `infrastructure/http-tenant-limits.gate.ts`.
 */
export interface TenantLimitsGate {
  assertWithinLimit(tenantId: string, resourceKey: string, adding?: number): Promise<void>;
}
