import type { CrmDataScopeArea } from '@enterprise-platform/contracts-crm';
import type { CrmBranchScopeReader } from '../application/data-scope.js';

/**
 * Gốc API phạm vi: biến riêng nếu có, không thì suy từ `TENANT_CORE_ORGANIZATION_CONTEXT_URL` (cùng máy chủ Platform mà
 * cơ cấu tổ chức đang dùng), cuối cùng là máy chủ cục bộ.
 */
export function defaultCrmDataScopeRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env['TENANT_CORE_DATA_SCOPE_URL']) return env['TENANT_CORE_DATA_SCOPE_URL'];
  const organization = env['TENANT_CORE_ORGANIZATION_CONTEXT_URL'];
  if (organization?.includes('/organization-contexts')) return organization.replace(/\/organization-contexts\/?$/, '/data-scopes');
  return 'http://localhost:3333/api/platform/internal/v1/data-scopes';
}

/**
 * Hỏi Tenant Core phạm vi xem theo nhánh (`/internal/v1/data-scopes/:tenantId/users/:userId?area=crm.*`), cùng
 * `x-service-token` với cơ cấu tổ chức. Chỉ lấy `userIds` (bản ghi CRM xét theo người phụ trách). Giữ 15 giây. Lỗi hay
 * hết giờ thì coi như KHÔNG có phạm vi (đóng lại, không mở rộng): người dùng vẫn thấy đúng phạm vi cũ.
 */
export class HttpCrmBranchScope implements CrmBranchScopeReader {
  private readonly cache = new Map<string, { at: number; value: Promise<readonly string[] | null> }>();

  constructor(
    private readonly root: string = defaultCrmDataScopeRoot(),
    private readonly serviceToken: string = process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly ttlMs = 15_000,
    private readonly now: () => number = Date.now,
  ) {}

  branchUserIds(tenantId: string, userId: string, area: CrmDataScopeArea): Promise<readonly string[] | null> {
    const key = `${tenantId}:${userId}:${area}`;
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.ttlMs) return cached.value;
    const value = this.load(tenantId, userId, area);
    if (this.cache.size > 2000) this.cache.clear();
    this.cache.set(key, { at: this.now(), value });
    return value;
  }

  private async load(tenantId: string, userId: string, area: CrmDataScopeArea): Promise<readonly string[] | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const response = await this.fetcher(
        `${this.root}/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}?area=${encodeURIComponent(area)}`,
        { headers: { 'x-service-token': this.serviceToken }, signal: controller.signal },
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as { scope?: { userIds?: unknown } | null };
      const ids = payload?.scope?.userIds;
      if (!Array.isArray(ids)) return null;
      return ids.filter((id): id is string => typeof id === 'string').map((id) => id.toLowerCase());
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
