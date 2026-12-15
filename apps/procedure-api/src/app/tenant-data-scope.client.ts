import { PROCEDURE_DATA_SCOPE } from '@enterprise-platform/contracts-procedure-engine';
import { Injectable } from '@nestjs/common';

/** Nhánh được xem của một người cho hồ sơ quy trình: tài khoản và đơn vị (đã gồm đơn vị con). */
export interface ProcedureBranchScopeIds {
  readonly unitIds: readonly string[];
  readonly userIds: readonly string[];
}

const AREA = PROCEDURE_DATA_SCOPE.areas[0].key;

/**
 * Gốc API phạm vi: biến riêng nếu có, không thì suy từ `TENANT_CORE_ORGANIZATION_CONTEXT_URL` (cùng máy chủ Platform),
 * cuối cùng là máy chủ cục bộ.
 */
export function defaultDataScopeRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env['TENANT_CORE_DATA_SCOPE_URL']) return env['TENANT_CORE_DATA_SCOPE_URL'];
  const organization = env['TENANT_CORE_ORGANIZATION_CONTEXT_URL'];
  if (organization?.includes('/organization-contexts')) return organization.replace(/\/organization-contexts\/?$/, '/data-scopes');
  return 'http://localhost:3333/api/platform/internal/v1/data-scopes';
}

/**
 * Hỏi Tenant Core phạm vi xem hồ sơ quy trình theo nhánh (`/internal/v1/data-scopes/:tenantId/users/:userId?area=
 * procedure.instance`), cùng `x-service-token` với ngữ cảnh tổ chức. Giữ 15 giây. Lỗi hay hết giờ thì coi như KHÔNG có
 * phạm vi (đóng lại, không mở rộng) — người dùng vẫn thấy hồ sơ mình tham gia như thường.
 */
@Injectable()
export class TenantDataScopeClient {
  private readonly cache = new Map<string, { at: number; value: Promise<ProcedureBranchScopeIds | null> }>();
  private readonly ttlMs = 15_000;

  procedureScope(tenantId: string, userId: string): Promise<ProcedureBranchScopeIds | null> {
    const key = `${tenantId}:${userId}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < this.ttlMs) return cached.value;
    const value = this.load(tenantId, userId);
    if (this.cache.size > 2000) this.cache.clear();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private async load(tenantId: string, userId: string): Promise<ProcedureBranchScopeIds | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const response = await fetch(
        `${defaultDataScopeRoot()}/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}?area=${AREA}`,
        { headers: { 'x-service-token': process.env['INTERNAL_SERVICE_TOKEN'] ?? '' }, signal: controller.signal },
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
