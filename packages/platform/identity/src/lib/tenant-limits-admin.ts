import { randomUUID } from 'node:crypto';
import { type createPostgresPool, inTransaction } from '@enterprise-platform/adapter-database';
import {
  type EffectiveLimit,
  type ClearTenantOverridesResult,
  type TenantFeatureRow,
  type TenantLimitAddon,
  type TenantLimitRow,
  type TenantLimitsAdminView,
  type TenantLimitUsage,
  type TenantOwnLimitsView,
  LIMIT_FEATURES,
  LIMIT_RESOURCES,
  limitResource,
  limitState,
} from '@enterprise-platform/contracts-tenancy';
import { Logger, NotFoundException } from '@nestjs/common';
import { estimateBilling } from './tenant-limit-check.js';
import {
  type AddonInput,
  type FeatureOverrideInput,
  type LimitOverrideInput,
  type SubscriptionInput,
  type TenantSettingsInput,
} from './tenant-limits-input.js';
import { applySubscription, audit } from './tenant-limits-db.js';
import type { PlanModulesService } from './plan-modules.js';
import type { PlatformLimitConfigService } from './tenant-limits-config.js';
import {
  isUuid,
  resolveEffectiveFeatures,
  resolveEffectiveLimits,
  trialDaysLeft,
  toIso,
  toPrice,
  type TenantLimitsService,
  type TenantLimitsSnapshot,
} from './tenant-limits.js';
import type { TenantUsageService } from './tenant-usage.js';

type Pool = ReturnType<typeof createPostgresPool>;

/** Phân hệ luôn hiển thị với tenant (dung lượng là chung). */
const ALWAYS_VISIBLE_MODULES = new Set<string | null>([null, 'shared']);

/**
 * Nghiệp vụ super admin đặt hạn mức / tính năng / gói cho tenant, và dựng các màn xem.
 * Mọi thay đổi ghi `audit_schema.audit_logs` (giá trị cũ -> mới) trong cùng transaction với thay đổi.
 */
export class TenantLimitsAdminService {
  private readonly logger = new Logger(TenantLimitsAdminService.name);

  constructor(
    private readonly pool: Pool,
    private readonly limits: TenantLimitsService,
    private readonly usage: TenantUsageService,
    private readonly config: PlatformLimitConfigService,
    private readonly modules: PlanModulesService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  catalog() {
    return { resources: LIMIT_RESOURCES, features: LIMIT_FEATURES };
  }

  /** Màn "Hạn mức và tính năng" của super admin cho một tenant. */
  async adminView(tenantId: string): Promise<TenantLimitsAdminView> {
    const snapshot = await this.requireSnapshot(tenantId);
    const effective = resolveEffectiveLimits(snapshot);
    const usages = await this.usages(tenantId, effective, snapshot.policy.warnPercent);
    const features = resolveEffectiveFeatures(snapshot);
    const [settingsOverride, contactView] = await Promise.all([this.config.tenantSettings(tenantId), this.config.tenantContactView(tenantId)]);

    const resources: TenantLimitRow[] = LIMIT_RESOURCES.map((definition) => {
      const limit = effective.find((item) => item.resourceKey === definition.key) as EffectiveLimit;
      const override = snapshot.overrides.find((row) => row.resource_key === definition.key);
      const plan = snapshot.planLimits.find((row) => row.resource_key === definition.key);
      return {
        definition,
        effective: limit,
        usage: usages.get(definition.key) as TenantLimitUsage,
        override: override
          ? {
              mode: override.mode,
              limitValue: override.mode === 'limited' ? Number(override.limit_value) : null,
              enforcement: override.enforcement,
              overageUnitPrice: toPrice(override.overage_unit_price),
              expiresAt: toIso(override.expires_at),
              note: override.note ?? null,
              updatedAt: toIso(override.updated_at) ?? '',
            }
          : null,
        planValue: plan
          ? {
              mode: plan.mode ?? 'limited',
              limitValue: (plan.mode ?? 'limited') === 'limited' ? Number(plan.limit_value) : null,
              enforcement: plan.enforcement,
            }
          : null,
      };
    });

    const featureRows: TenantFeatureRow[] = LIMIT_FEATURES.map((definition) => {
      const effectiveFeature = features.find((item) => item.featureKey === definition.key);
      const override = snapshot.featureOverrides.find((row) => row.feature_key === definition.key);
      const plan = snapshot.planFeatures.find((row) => row.feature_key === definition.key);
      return {
        definition,
        enabled: effectiveFeature?.enabled ?? definition.defaultEnabled !== false,
        source: effectiveFeature?.source ?? 'default',
        override: override
          ? { enabled: override.enabled, expiresAt: toIso(override.expires_at), note: override.note ?? null }
          : null,
        planEnabled: plan ? plan.enabled : null,
      };
    });

    const usedByResource = new Map([...usages].map(([key, value]) => [key, value.used]));
    return {
      tenantId,
      subscription: {
        planKey: snapshot.subscription.planKey,
        planName: snapshot.subscription.planName,
        status: snapshot.subscription.status,
        trialEndsAt: snapshot.subscription.trialEndsAt,
        subscriptionState: snapshot.policy.subscriptionState,
      },
      warnPercent: snapshot.policy.warnPercent,
      onTrialExpired: snapshot.policy.onTrialExpired,
      fallbackPlanKey: snapshot.policy.fallbackPlanKey,
      customLimitMessage: snapshot.policy.customLimitMessage,
      fallbackApplied: snapshot.policy.fallbackApplied,
      settingsOverride,
      supportContactOverride: contactView.override,
      supportContact: contactView.effective,
      resources,
      features: featureRows,
      addons: snapshot.allAddons.map(toAddon),
      estimate: estimateBilling({ now: snapshot.now, addons: snapshot.allAddons, limits: effective, usedByResource }),
    };
  }

  /**
   * Tenant xem hạn mức của chính mình. Phần tính năng ai đăng nhập cũng xem được; phần hạn mức chỉ khi `includeResources`
   * (quản trị tenant). Chỉ liệt kê tài nguyên đã áp dụng thật (`enforced`) và thuộc phân hệ công ty đang dùng.
   */
  async ownView(tenantId: string, includeResources: boolean): Promise<TenantOwnLimitsView> {
    const snapshot = await this.requireSnapshot(tenantId);
    const modules = await this.activeModuleKeys(tenantId);
    const visible = (moduleKey: string | null) => ALWAYS_VISIBLE_MODULES.has(moduleKey) || modules.has(moduleKey as string);
    const effective = resolveEffectiveLimits(snapshot);
    const definitions = LIMIT_RESOURCES.filter((item) => item.enforced && visible(item.moduleKey));
    const usages = includeResources
      ? await this.usages(tenantId, effective.filter((limit) => definitions.some((item) => item.key === limit.resourceKey)), snapshot.policy.warnPercent)
      : new Map<string, TenantLimitUsage>();
    const features = resolveEffectiveFeatures(snapshot);
    return {
      planName: snapshot.subscription.planName,
      trialEndsAt: snapshot.subscription.trialEndsAt,
      daysLeft: trialDaysLeft(snapshot.subscription.trialEndsAt, snapshot.now),
      subscriptionState: snapshot.policy.subscriptionState,
      contact: await this.config.effectiveContact(tenantId),
      warnPercent: snapshot.policy.warnPercent,
      onTrialExpired: snapshot.policy.onTrialExpired,
      customLimitMessage: snapshot.policy.customLimitMessage,
      resources: includeResources
        ? definitions.map((definition) => {
            const limit = effective.find((item) => item.resourceKey === definition.key) as EffectiveLimit;
            const usage = usages.get(definition.key) as TenantLimitUsage;
            return {
              resourceKey: definition.key,
              label: definition.label,
              unit: definition.unit,
              period: definition.period,
              mode: limit.mode,
              limitValue: limit.limitValue,
              used: usage.used,
              state: usage.state,
              enforcement: limit.enforcement,
            };
          })
        : [],
      features: LIMIT_FEATURES.filter((item) => visible(item.moduleKey)).map((definition) => ({
        featureKey: definition.key,
        label: definition.label,
        enabled: features.find((item) => item.featureKey === definition.key)?.enabled ?? definition.defaultEnabled !== false,
      })),
    };
  }

  async setLimitOverride(tenantId: string, resourceKey: string, input: LimitOverrideInput, actorId: string): Promise<TenantLimitsAdminView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const before = await client.query(
        `SELECT mode, limit_value, enforcement, overage_unit_price, expires_at, note
           FROM subscription_schema.tenant_limit_overrides WHERE tenant_id = $1 AND resource_key = $2 FOR UPDATE`,
        [tenantId, resourceKey],
      );
      await client.query(
        `INSERT INTO subscription_schema.tenant_limit_overrides
           (tenant_id, resource_key, mode, limit_value, enforcement, overage_unit_price, expires_at, note, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         ON CONFLICT (tenant_id, resource_key) DO UPDATE SET
           mode = EXCLUDED.mode, limit_value = EXCLUDED.limit_value, enforcement = EXCLUDED.enforcement,
           overage_unit_price = EXCLUDED.overage_unit_price, expires_at = EXCLUDED.expires_at, note = EXCLUDED.note,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [tenantId, resourceKey, input.mode, input.limitValue, input.enforcement, input.overageUnitPrice, input.expiresAt, input.note, actorId],
      );
      await audit(client, actorId, tenantId, 'tenant.limit.override.set', {
        resourceKey,
        before: before.rows[0] ? overrideAudit(before.rows[0]) : null,
        after: input,
      });
    });
    return this.adminView(tenantId);
  }

  async removeLimitOverride(tenantId: string, resourceKey: string, actorId: string): Promise<TenantLimitsAdminView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const removed = await client.query(
        `DELETE FROM subscription_schema.tenant_limit_overrides WHERE tenant_id = $1 AND resource_key = $2
         RETURNING mode, limit_value, enforcement, overage_unit_price, expires_at, note`,
        [tenantId, resourceKey],
      );
      if (!removed.rowCount) throw new NotFoundException({ code: 'OVERRIDE_NOT_FOUND', message: 'Tenant chưa có ghi đè cho tài nguyên này.' });
      await audit(client, actorId, tenantId, 'tenant.limit.override.removed', {
        resourceKey,
        before: overrideAudit(removed.rows[0]),
        after: null,
      });
    });
    return this.adminView(tenantId);
  }

  async setFeatureOverride(tenantId: string, featureKey: string, input: FeatureOverrideInput, actorId: string): Promise<TenantLimitsAdminView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const before = await client.query(
        `SELECT enabled, expires_at, note FROM subscription_schema.tenant_feature_overrides
          WHERE tenant_id = $1 AND feature_key = $2 FOR UPDATE`,
        [tenantId, featureKey],
      );
      await client.query(
        `INSERT INTO subscription_schema.tenant_feature_overrides (tenant_id, feature_key, enabled, expires_at, note, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (tenant_id, feature_key) DO UPDATE SET
           enabled = EXCLUDED.enabled, expires_at = EXCLUDED.expires_at, note = EXCLUDED.note,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [tenantId, featureKey, input.enabled, input.expiresAt, input.note, actorId],
      );
      await audit(client, actorId, tenantId, 'tenant.feature.override.set', {
        featureKey,
        before: before.rows[0] ? featureAudit(before.rows[0]) : null,
        after: input,
      });
    });
    return this.adminView(tenantId);
  }

  async removeFeatureOverride(tenantId: string, featureKey: string, actorId: string): Promise<TenantLimitsAdminView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const removed = await client.query(
        `DELETE FROM subscription_schema.tenant_feature_overrides WHERE tenant_id = $1 AND feature_key = $2
         RETURNING enabled, expires_at, note`,
        [tenantId, featureKey],
      );
      if (!removed.rowCount) throw new NotFoundException({ code: 'OVERRIDE_NOT_FOUND', message: 'Tenant chưa có ghi đè cho tính năng này.' });
      await audit(client, actorId, tenantId, 'tenant.feature.override.removed', {
        featureKey,
        before: featureAudit(removed.rows[0]),
        after: null,
      });
    });
    return this.adminView(tenantId);
  }

  async createAddon(tenantId: string, input: AddonInput, actorId: string): Promise<TenantLimitsAdminView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const id = randomUUID();
      await client.query(
        `INSERT INTO subscription_schema.tenant_limit_addons
           (id, tenant_id, resource_key, amount, starts_on, ends_on, unit_price, price_period, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, tenantId, input.resourceKey, input.amount, input.startsOn, input.endsOn, input.unitPrice, input.pricePeriod, input.note, actorId],
      );
      await audit(client, actorId, tenantId, 'tenant.limit.addon.created', { addonId: id, before: null, after: input });
    });
    return this.adminView(tenantId);
  }

  async removeAddon(tenantId: string, addonId: string, actorId: string): Promise<TenantLimitsAdminView> {
    await this.requireTenant(tenantId);
    if (!isUuid(addonId)) throw new NotFoundException({ code: 'ADDON_NOT_FOUND', message: 'Không tìm thấy gói mua thêm.' });
    await inTransaction(this.pool, async (client) => {
      const removed = await client.query(
        `DELETE FROM subscription_schema.tenant_limit_addons WHERE tenant_id = $1 AND id = $2
         RETURNING resource_key, amount, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
                   unit_price, price_period, note`,
        [tenantId, addonId],
      );
      if (!removed.rowCount) throw new NotFoundException({ code: 'ADDON_NOT_FOUND', message: 'Không tìm thấy gói mua thêm.' });
      await audit(client, actorId, tenantId, 'tenant.limit.addon.removed', { addonId, before: removed.rows[0], after: null });
    });
    return this.adminView(tenantId);
  }

  /** Gắn gói cho tenant (hoặc bỏ gói khi `planKey = null`), kèm ngày hết dùng thử. */
  async setSubscription(tenantId: string, input: SubscriptionInput, actorId: string): Promise<TenantLimitsAdminView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, (client) => applySubscription(client, tenantId, input, actorId));
    let enabledModules: string[] | undefined;
    if (input.enableModules && input.planKey !== null) {
      const plan = await this.pool.query<{ id: string }>(`SELECT id FROM subscription_schema.plans WHERE key = $1`, [input.planKey]);
      if (plan.rows[0]) enabledModules = await this.modules.enableForTenant(tenantId, plan.rows[0].id, actorId);
    }
    const view = await this.adminView(tenantId);
    return enabledModules ? { ...view, enabledModules } : view;
  }

  /** Cấu hình riêng của tenant (ngưỡng cảnh báo, việc làm khi hết dùng thử, gói dự phòng, thông báo riêng). */
  async setSettings(tenantId: string, input: TenantSettingsInput, actorId: string): Promise<TenantLimitsAdminView> {
    await this.config.setTenantSettings(tenantId, input, actorId);
    return this.adminView(tenantId);
  }

  async clearSettings(tenantId: string, actorId: string): Promise<TenantLimitsAdminView> {
    await this.config.clearTenantSettings(tenantId, actorId);
    return this.adminView(tenantId);
  }

  /** Xoá hết ghi đè hạn mức và tính năng của tenant (về hẳn theo gói); trả danh sách đã xoá. Gói mua thêm không bị xoá. */
  async clearOverrides(tenantId: string, actorId: string): Promise<ClearTenantOverridesResult> {
    await this.requireTenant(tenantId);
    const removed = await inTransaction(this.pool, async (client) => {
      const limits = await client.query(
        `DELETE FROM subscription_schema.tenant_limit_overrides WHERE tenant_id = $1 RETURNING resource_key, mode, limit_value, enforcement, overage_unit_price, expires_at, note`,
        [tenantId],
      );
      const features = await client.query(
        `DELETE FROM subscription_schema.tenant_feature_overrides WHERE tenant_id = $1 RETURNING feature_key, enabled, expires_at, note`,
        [tenantId],
      );
      await audit(client, actorId, tenantId, 'tenant.overrides.cleared', {
        before: {
          limits: limits.rows.map((row) => ({ resourceKey: (row as { resource_key: string }).resource_key, ...overrideAudit(row) })),
          features: features.rows.map((row) => ({ featureKey: (row as { feature_key: string }).feature_key, ...featureAudit(row) })),
        },
        after: null,
      });
      return {
        removedLimits: limits.rows.map((row) => (row as { resource_key: string }).resource_key),
        removedFeatures: features.rows.map((row) => (row as { feature_key: string }).feature_key),
      };
    });
    return { ...removed, view: await this.adminView(tenantId) };
  }

  // --- nội bộ -----------------------------------------------------------------------------------------------------

  private async requireSnapshot(tenantId: string): Promise<TenantLimitsSnapshot> {
    const snapshot = await this.limits.snapshot(tenantId);
    if (!snapshot) throw new NotFoundException({ code: 'TENANT_NOT_FOUND', message: 'Không tìm thấy công ty.' });
    return snapshot;
  }

  private async requireTenant(tenantId: string): Promise<void> {
    const found = isUuid(tenantId) && (await this.pool.query('SELECT 1 FROM tenancy_schema.tenants WHERE id = $1', [tenantId])).rowCount;
    if (!found) throw new NotFoundException({ code: 'TENANT_NOT_FOUND', message: 'Không tìm thấy công ty.' });
  }

  private async activeModuleKeys(tenantId: string): Promise<Set<string>> {
    try {
      const result = await this.pool.query<{ key: string }>(
        `SELECT mo.key FROM subscription_schema.tenant_entitlements e
           JOIN module_registry_schema.modules mo ON mo.id = e.module_id
          WHERE e.tenant_id = $1 AND e.status = 'active' AND mo.status = 'active'`,
        [tenantId],
      );
      return new Set(result.rows.map((row) => row.key));
    } catch (error) {
      if ((error as { code?: string }).code === '42P01') return new Set();
      throw error;
    }
  }

  /** Mức dùng mọi tài nguyên đã giải quyết; một tài nguyên đếm lỗi thì ghi cảnh báo và coi là 0 (không làm hỏng cả màn). */
  private async usages(tenantId: string, effective: readonly EffectiveLimit[], warnPercent: number): Promise<Map<string, TenantLimitUsage>> {
    const entries = await Promise.all(
      effective
        .filter((limit) => limitResource(limit.resourceKey))
        .map(async (limit): Promise<[string, TenantLimitUsage]> => {
          let used = 0;
          let periodKey: string | null = null;
          try {
            const value = await this.usage.usage(tenantId, limit.resourceKey);
            used = value.used;
            periodKey = value.periodKey;
          } catch (error) {
            this.logger.warn(`Không đếm được mức dùng ${limit.resourceKey} của tenant ${tenantId}: ${(error as Error).message}`);
          }
          const overage = limit.mode === 'limited' && limit.limitValue !== null ? Math.max(0, used - limit.limitValue) : 0;
          return [limit.resourceKey, { resourceKey: limit.resourceKey, used, overage, state: limitState(used, limit, warnPercent), periodKey }];
        }),
    );
    return new Map(entries);
  }
}

function toAddon(row: TenantLimitsSnapshot['allAddons'][number]): TenantLimitAddon {
  return {
    id: row.id,
    resourceKey: row.resource_key,
    amount: row.amount,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    unitPrice: row.unit_price,
    pricePeriod: row.price_period,
    note: row.note,
    createdAt: row.created_at,
  };
}

function overrideAudit(row: unknown) {
  const value = row as { mode: string; limit_value: number; enforcement: string; overage_unit_price: string | null; expires_at: Date | string | null; note: string | null };
  return {
    mode: value.mode,
    limitValue: value.mode === 'limited' ? Number(value.limit_value) : null,
    enforcement: value.enforcement,
    overageUnitPrice: toPrice(value.overage_unit_price),
    expiresAt: toIso(value.expires_at),
    note: value.note,
  };
}

function featureAudit(row: unknown) {
  const value = row as { enabled: boolean; expires_at: Date | string | null; note: string | null };
  return { enabled: value.enabled, expiresAt: toIso(value.expires_at), note: value.note };
}
