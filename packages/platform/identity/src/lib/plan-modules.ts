import { type createPostgresPool, type PostgresClient } from '@enterprise-platform/adapter-database';
import type { PlanModuleOption } from '@enterprise-platform/contracts-tenancy';
import { BadRequestException } from '@nestjs/common';

type Pool = ReturnType<typeof createPostgresPool>;

/** Kích hoạt một phân hệ cho tenant bằng đúng luồng cấp phân hệ hiện có (`PlatformIdentityService.setEntitlement`). */
export interface ModuleEntitlementEnabler {
  enableModule(tenantId: string, moduleKey: string, actorId: string): Promise<void>;
}

/** Phân hệ của gói (`subscription_schema.plan_modules`) và việc kích hoạt chúng cho tenant. */
export class PlanModulesService {
  constructor(
    private readonly pool: Pool,
    private readonly enabler: ModuleEntitlementEnabler,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  /** Phân hệ đang hoạt động trong registry, để chọn cho gói. */
  async listModules(): Promise<PlanModuleOption[]> {
    const result = await this.pool.query<{ key: string; name: string; description: string; icon: string | null }>(
      `SELECT key, name, description, icon FROM module_registry_schema.modules WHERE status = 'active' ORDER BY name, key`,
    );
    return result.rows;
  }

  async keysByPlan(planIds: readonly string[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (!planIds.length) return map;
    const result = await this.pool.query<{ plan_id: string; key: string }>(
      `SELECT pm.plan_id, mo.key FROM subscription_schema.plan_modules pm
         JOIN module_registry_schema.modules mo ON mo.id = pm.module_id
        WHERE pm.plan_id = ANY($1::uuid[]) ORDER BY mo.key`,
      [planIds],
    );
    for (const row of result.rows) map.set(row.plan_id, [...(map.get(row.plan_id) ?? []), row.key]);
    return map;
  }

  /** Thay toàn bộ phân hệ của gói; key không có thật (hoặc không hoạt động) thì 400. Gọi trong transaction của nơi gọi. */
  async replaceModules(client: PostgresClient, planId: string, keys: readonly string[]): Promise<void> {
    const found = keys.length
      ? await client.query<{ id: string; key: string }>(
          `SELECT id, key FROM module_registry_schema.modules WHERE key = ANY($1::text[]) AND status = 'active'`,
          [keys],
        )
      : { rows: [] as { id: string; key: string }[] };
    const known = new Set(found.rows.map((row) => row.key));
    const unknown = keys.filter((key) => !known.has(key));
    if (unknown.length) {
      throw new BadRequestException({ code: 'MODULE_NOT_FOUND', message: `Phân hệ chưa được đăng ký: ${unknown.join(', ')}.` });
    }
    await client.query(`DELETE FROM subscription_schema.plan_modules WHERE plan_id = $1`, [planId]);
    for (const row of found.rows) {
      await client.query(`INSERT INTO subscription_schema.plan_modules (plan_id, module_id) VALUES ($1, $2)`, [planId, row.id]);
    }
  }

  /**
   * Kích hoạt cho tenant các phân hệ của gói mà tenant CHƯA có entitlement (không có dòng nào). Phân hệ đã có dòng (đang
   * chạy, đang cấp, hoặc super admin đã tắt) không bị đụng: không bao giờ thu hồi. Trả key những phân hệ vừa kích hoạt.
   */
  async enableForTenant(tenantId: string, planId: string, actorId: string): Promise<string[]> {
    const missing = await this.pool.query<{ key: string }>(
      `SELECT mo.key FROM subscription_schema.plan_modules pm
         JOIN module_registry_schema.modules mo ON mo.id = pm.module_id AND mo.status = 'active'
        WHERE pm.plan_id = $1
          AND NOT EXISTS (SELECT 1 FROM subscription_schema.tenant_entitlements e WHERE e.tenant_id = $2 AND e.module_id = pm.module_id)
        ORDER BY mo.key`,
      [planId, tenantId],
    );
    const enabled: string[] = [];
    for (const row of missing.rows) {
      await this.enabler.enableModule(tenantId, row.key, actorId);
      enabled.push(row.key);
    }
    return enabled;
  }
}
