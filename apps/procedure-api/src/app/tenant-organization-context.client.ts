import type { TenantOrganizationContext } from '@enterprise-platform/contracts-organization';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';

/** Giữ ngữ cảnh tổ chức chừng này (cùng mức với phạm vi xem theo nhánh của `TenantDataScopeClient`). */
export const ORGANIZATION_CONTEXT_TTL_MS = 15_000;

/**
 * Integration boundary: Procedure consumes Tenant Core's read-only contract.
 *
 * Mỗi request của Quy trình cần ngữ cảnh tổ chức để dựng actor; Tenant Core dựng nó từ cả sơ đồ tổ chức, người dùng và
 * bổ nhiệm (nhiều câu đọc). Giữ 15 giây theo tenant và gộp các lần gọi đang chạy, nên một màn mở nhiều request cùng lúc
 * chỉ tốn một lần gọi. Người dùng chưa có trong bản đang giữ (vừa được bổ nhiệm) thì gọi lại ngay, không đợi hết hạn;
 * lỗi không được giữ.
 */
@Injectable()
export class TenantOrganizationContextClient {
  private readonly cache = new Map<string, { at: number; value: Promise<TenantOrganizationContext> }>();

  async load(tenantId: string, membershipId?: string): Promise<TenantOrganizationContext> {
    const cached = this.cache.get(tenantId);
    if (cached && Date.now() - cached.at < ORGANIZATION_CONTEXT_TTL_MS) {
      const context = await cached.value.catch(() => undefined);
      if (context && (!membershipId || context.membershipSubjects?.[membershipId])) return context;
    }
    const value = this.fetchContext(tenantId);
    if (this.cache.size > 200) this.cache.clear();
    const entry = { at: Date.now(), value };
    this.cache.set(tenantId, entry);
    value.catch(() => {
      if (this.cache.get(tenantId) === entry) this.cache.delete(tenantId);
    });
    return value;
  }

  private async fetchContext(tenantId: string): Promise<TenantOrganizationContext> {
    const root = process.env.TENANT_CORE_ORGANIZATION_CONTEXT_URL ??
      'http://localhost:3333/api/platform/internal/v1/organization-contexts';
    try {
      const response = await fetch(`${root}/${encodeURIComponent(tenantId)}`, {
        headers: { 'x-service-token': process.env.INTERNAL_SERVICE_TOKEN ?? '' },
      });
      if (!response.ok)
        throw new Error(`Tenant Core organization context returned ${response.status}.`);
      return await response.json() as TenantOrganizationContext;
    } catch {
      throw new ServiceUnavailableException({
        code: 'TENANT_CORE_ORGANIZATION_UNAVAILABLE',
        message: 'Không thể lấy ngữ cảnh sơ đồ tổ chức từ Tenant Core.',
      });
    }
  }
}
