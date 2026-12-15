import type { WorkspaceDataScopeArea } from '@enterprise-platform/contracts-workspace';
import type { ProjectBranchScope, ProjectDataScopeReader } from '../application/project-data-scope.port.js';

/**
 * Gốc API phạm vi: biến riêng nếu có, không thì suy từ `TENANT_CORE_ORGANIZATION_CONTEXT_URL` (cùng máy chủ Platform mà
 * danh bạ đang dùng), cuối cùng là máy chủ cục bộ.
 */
export function defaultDataScopeRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env['TENANT_CORE_DATA_SCOPE_URL']) return env['TENANT_CORE_DATA_SCOPE_URL'];
  const organization = env['TENANT_CORE_ORGANIZATION_CONTEXT_URL'];
  if (organization?.includes('/organization-contexts')) return organization.replace(/\/organization-contexts\/?$/, '/data-scopes');
  return 'http://localhost:3333/api/platform/internal/v1/data-scopes';
}

/**
 * Hỏi Tenant Core phạm vi xem theo nhánh (`/internal/v1/data-scopes/:tenantId/users/:userId?area=workspace.project|workspace.task`),
 * cùng `x-service-token` với danh bạ. Giữ 15 giây. Lỗi hay hết giờ thì coi như KHÔNG có phạm vi (đóng lại, không mở rộng).
 */
export class HttpProjectDataScope implements ProjectDataScopeReader {
  private readonly cache = new Map<string, { at: number; value: Promise<ProjectBranchScope | null> }>();

  constructor(
    private readonly root: string = defaultDataScopeRoot(),
    private readonly serviceToken: string = process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
    private readonly fetcher: typeof fetch = fetch,
    private readonly ttlMs = 15_000,
    private readonly now: () => number = Date.now,
  ) {}

  projectScope(tenantId: string, userId: string): Promise<ProjectBranchScope | null> {
    return this.scope(tenantId, userId, 'workspace.project');
  }

  taskScope(tenantId: string, userId: string): Promise<ProjectBranchScope | null> {
    return this.scope(tenantId, userId, 'workspace.task');
  }

  private scope(tenantId: string, userId: string, area: WorkspaceDataScopeArea): Promise<ProjectBranchScope | null> {
    const key = `${tenantId}:${userId}:${area}`;
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.ttlMs) return cached.value;
    const value = this.load(tenantId, userId, area);
    if (this.cache.size > 2000) this.cache.clear();
    this.cache.set(key, { at: this.now(), value });
    return value;
  }

  private async load(tenantId: string, userId: string, area: WorkspaceDataScopeArea): Promise<ProjectBranchScope | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const response = await this.fetcher(
        `${this.root}/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}?area=${area}`,
        { headers: { 'x-service-token': this.serviceToken }, signal: controller.signal },
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as { scope?: { unitIds?: unknown; userIds?: unknown } | null };
      const scope = payload?.scope;
      if (!scope) return null;
      const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
      return { unitIds: strings(scope.unitIds), userIds: strings(scope.userIds) };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
