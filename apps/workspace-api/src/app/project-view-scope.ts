import {
  concreteDataScope,
  dataScopeFor,
  dataScopeOrgFromPayload,
  type DataScopeOrg,
  type PermissionScopes,
} from '@enterprise-platform/contracts-identity';
import type { ProjectViewScope } from '@enterprise-platform/module-workspace';

const VIEW_SCOPE_ACTION = 'workspace.project.view_scope';
const CACHE_TTL_MS = 30_000;
const TIMEOUT_MS = 3_000;

const EMPTY: ProjectViewScope = { userIds: new Set(), unitIds: new Set() };

/**
 * Đọc sơ đồ tổ chức của Tenant Core (cùng endpoint với danh bạ Workspace) để đổi phạm vi dữ liệu đã cấp thành tập
 * người và đơn vị. Lỗi mạng thì dùng bản cũ nếu còn, không thì trả rỗng: không đọc được sơ đồ thì KHÔNG nới thêm.
 */
export class OrganizationScopeReader {
  private readonly cache = new Map<string, { value: DataScopeOrg; expiresAt: number }>();

  constructor(
    private readonly root: string = process.env['TENANT_CORE_ORGANIZATION_CONTEXT_URL'] ??
      'http://localhost:3333/api/platform/internal/v1/organization-contexts',
    private readonly serviceToken: string = process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async org(tenantId: string): Promise<DataScopeOrg | undefined> {
    const cached = this.cache.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    try {
      const response = await this.fetcher(`${this.root}/${encodeURIComponent(tenantId)}`, {
        headers: { 'x-service-token': this.serviceToken },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`organization context ${response.status}`);
      const value = dataScopeOrgFromPayload(await response.json());
      this.cache.set(tenantId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
      return value;
    } catch {
      return cached?.value;
    }
  }
}

/**
 * Hàm lười tính phạm vi xem dự án của một người; `undefined` khi người đó không được cấp
 * `workspace.project.view_scope`. Chưa cấu hình phạm vi (`module_default`) nghĩa là vẫn theo quy tắc hiện tại của
 * Workspace: chỉ dự án mình tham gia.
 */
export function projectViewScopeResolver(
  reader: OrganizationScopeReader,
  tenantId: string,
  userId: string,
  held: readonly string[],
  permissionScopes: PermissionScopes | undefined,
): (() => Promise<ProjectViewScope>) | undefined {
  if (!held.includes(VIEW_SCOPE_ACTION)) return undefined;
  const resolved = dataScopeFor(permissionScopes ?? {}, VIEW_SCOPE_ACTION);
  if (!resolved.all && resolved.sources.length === 0) return undefined;
  let memo: Promise<ProjectViewScope> | undefined;
  return () =>
    (memo ??= (async () => {
      const org = await reader.org(tenantId);
      if (!org) return EMPTY;
      if (resolved.all) {
        return {
          userIds: new Set(org.members.map((member) => member.userId)),
          unitIds: new Set(org.units.map((unit) => unit.id)),
        };
      }
      const concrete = concreteDataScope(resolved, userId, org);
      return { userIds: concrete.userIds, unitIds: concrete.unitIds };
    })());
}
