import { randomUUID } from 'node:crypto';
import { type createPostgresPool, inTransaction, type PostgresClient } from '@enterprise-platform/adapter-database';
import {
  type EffectiveLimit,
  type PlanDetail,
  type PlatformSupportContact,
  type TenantFeatureRow,
  type TenantLimitAddon,
  type TenantLimitRow,
  type TenantLimitsAdminView,
  type TenantLimitUsage,
  type TenantOwnLimitsView,
  LIMIT_FEATURES,
  LIMIT_RESOURCES,
  limitFeature,
  limitResource,
  limitState,
} from '@enterprise-platform/contracts-tenancy';
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { estimateBilling } from './tenant-limit-check.js';
import {
  type AddonInput,
  type FeatureOverrideInput,
  type LimitOverrideInput,
  type PlanInput,
  type SupportContactInput,
  type SubscriptionInput,
} from './tenant-limits-input.js';
import {
  isUuid,
  resolveEffectiveFeatures,
  resolveEffectiveLimits,
  subscriptionState,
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
    const usages = await this.usages(tenantId, effective);
    const features = resolveEffectiveFeatures(snapshot);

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
        enabled: effectiveFeature?.enabled ?? true,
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
        subscriptionState: subscriptionState(snapshot.subscription, snapshot.now),
      },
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
      ? await this.usages(tenantId, effective.filter((limit) => definitions.some((item) => item.key === limit.resourceKey)))
      : new Map<string, TenantLimitUsage>();
    const features = resolveEffectiveFeatures(snapshot);
    return {
      planName: snapshot.subscription.planName,
      trialEndsAt: snapshot.subscription.trialEndsAt,
      daysLeft: trialDaysLeft(snapshot.subscription.trialEndsAt, snapshot.now),
      subscriptionState: subscriptionState(snapshot.subscription, snapshot.now),
      contact: await this.supportContact(),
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
        enabled: features.find((item) => item.featureKey === definition.key)?.enabled ?? true,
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
    await inTransaction(this.pool, async (client) => {
      let planId: string | null = null;
      if (input.planKey !== null) {
        const plan = await client.query(`SELECT id FROM subscription_schema.plans WHERE key = $1 AND status = 'active'`, [input.planKey]);
        if (!plan.rowCount) throw new BadRequestException({ code: 'PLAN_NOT_FOUND', message: 'Gói không tồn tại hoặc đã lưu trữ.' });
        planId = (plan.rows[0] as { id: string }).id;
      }
      const before = await client.query(
        `SELECT p.key AS plan_key, s.status, s.trial_ends_at FROM subscription_schema.subscriptions s
           LEFT JOIN subscription_schema.plans p ON p.id = s.plan_id WHERE s.tenant_id = $1 FOR UPDATE OF s`,
        [tenantId],
      );
      const status = input.trialEndsAt ? 'trial' : 'active';
      await client.query(
        `INSERT INTO subscription_schema.subscriptions (id, tenant_id, plan_id, status, starts_at, trial_ends_at)
         VALUES ($1, $2, $3, $4, now(), $5)
         ON CONFLICT (tenant_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = EXCLUDED.status, trial_ends_at = EXCLUDED.trial_ends_at`,
        [randomUUID(), tenantId, planId, status, input.trialEndsAt],
      );
      const prior = before.rows[0] as { plan_key: string | null; status: string; trial_ends_at: Date | string | null } | undefined;
      await audit(client, actorId, tenantId, 'tenant.subscription.set', {
        before: prior ? { planKey: prior.plan_key, status: prior.status, trialEndsAt: toIso(prior.trial_ends_at) } : null,
        after: { planKey: input.planKey, status, trialEndsAt: input.trialEndsAt },
      });
    });
    return this.adminView(tenantId);
  }

  // --- Thông tin liên hệ quản trị ----------------------------------------------------------------------------------

  /** Chưa cấu hình (hoặc DB chưa có bảng) thì mọi trường là `null`. */
  async supportContact(): Promise<PlatformSupportContact> {
    try {
      const result = await this.pool.query(
        `SELECT display_name, phone, email, zalo, website, working_hours, message, updated_at
           FROM subscription_schema.platform_support_contact WHERE id = 1`,
      );
      return toContact(result.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === '42P01') return toContact(undefined);
      throw error;
    }
  }

  async setSupportContact(input: SupportContactInput, actorId: string): Promise<PlatformSupportContact> {
    await inTransaction(this.pool, async (client) => {
      const before = await client.query(
        `SELECT display_name, phone, email, zalo, website, working_hours, message, updated_at
           FROM subscription_schema.platform_support_contact WHERE id = 1 FOR UPDATE`,
      );
      await client.query(
        `INSERT INTO subscription_schema.platform_support_contact
           (id, display_name, phone, email, zalo, website, working_hours, message, updated_by, updated_at)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (id) DO UPDATE SET
           display_name = EXCLUDED.display_name, phone = EXCLUDED.phone, email = EXCLUDED.email, zalo = EXCLUDED.zalo,
           website = EXCLUDED.website, working_hours = EXCLUDED.working_hours, message = EXCLUDED.message,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [input.displayName, input.phone, input.email, input.zalo, input.website, input.workingHours, input.message, actorId],
      );
      const prior = before.rows[0] ? toContact(before.rows[0]) : null;
      await audit(client, actorId, null, 'platform.support-contact.set', {
        before: prior ? { ...prior, updatedAt: undefined } : null,
        after: input,
      });
    });
    return this.supportContact();
  }

  // --- Gói dịch vụ -------------------------------------------------------------------------------------------------

  async listPlans(): Promise<PlanDetail[]> {
    return this.loadPlans();
  }

  async getPlan(planId: string): Promise<PlanDetail> {
    const [plan] = await this.loadPlans(planId);
    if (!plan) throw new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'Không tìm thấy gói.' });
    return plan;
  }

  async createPlan(input: PlanInput, actorId: string): Promise<PlanDetail> {
    if (!input.key) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Mã gói bắt buộc.' });
    const id = randomUUID();
    try {
      await inTransaction(this.pool, async (client) => {
        await client.query(
          `INSERT INTO subscription_schema.plans (id, key, name, description, version, status) VALUES ($1, $2, $3, $4, 1, $5)`,
          [id, input.key, input.name, input.description, input.status],
        );
        await writePlanChildren(client, id, input);
        await audit(client, actorId, null, 'plan.created', { planId: id, key: input.key, before: null, after: planAudit(input) });
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException({ code: 'PLAN_KEY_EXISTS', message: 'Mã gói đã tồn tại.' });
      }
      throw error;
    }
    return this.getPlan(id);
  }

  async updatePlan(planId: string, input: PlanInput, actorId: string): Promise<PlanDetail> {
    if (!isUuid(planId)) throw new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'Không tìm thấy gói.' });
    const current = await this.getPlan(planId);
    if (input.key && input.key !== current.key) {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Không đổi được mã gói; tạo gói mới nếu cần.' });
    }
    await inTransaction(this.pool, async (client) => {
      const locked = await client.query(`SELECT id FROM subscription_schema.plans WHERE id = $1 FOR UPDATE`, [planId]);
      if (!locked.rowCount) throw new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'Không tìm thấy gói.' });
      await client.query(
        `UPDATE subscription_schema.plans SET name = $2, description = $3, status = $4, version = version + 1, updated_at = now()
          WHERE id = $1`,
        [planId, input.name, input.description, input.status],
      );
      await client.query(`DELETE FROM subscription_schema.plan_limits WHERE plan_id = $1`, [planId]);
      await client.query(`DELETE FROM subscription_schema.plan_features WHERE plan_id = $1`, [planId]);
      await writePlanChildren(client, planId, input);
      await audit(client, actorId, null, 'plan.updated', {
        planId,
        key: current.key,
        before: planAudit(current),
        after: planAudit(input),
      });
    });
    return this.getPlan(planId);
  }

  // --- nội bộ -----------------------------------------------------------------------------------------------------

  private async loadPlans(planId?: string): Promise<PlanDetail[]> {
    const where = planId ? 'WHERE p.id = $1' : '';
    const values = planId ? [planId] : [];
    if (planId && !isUuid(planId)) return [];
    const plans = await this.pool.query<{
      id: string;
      key: string;
      name: string;
      description: string | null;
      version: number;
      status: 'active' | 'archived';
      tenant_count: number;
    }>(
      `SELECT p.id, p.key, p.name, p.description, p.version, p.status,
              (SELECT count(*)::int FROM subscription_schema.subscriptions s WHERE s.plan_id = p.id) AS tenant_count
         FROM subscription_schema.plans p ${where} ORDER BY p.key`,
      values,
    );
    if (!plans.rowCount) return [];
    const ids = plans.rows.map((row) => row.id);
    const [limits, features] = await Promise.all([
      this.pool.query<{
        plan_id: string;
        resource_key: string;
        mode: 'limited' | 'unlimited' | 'blocked';
        limit_value: number;
        enforcement: 'hard' | 'soft';
        overage_unit_price: string | null;
      }>(
        `SELECT plan_id, resource_key, mode, limit_value, enforcement, overage_unit_price
           FROM subscription_schema.plan_limits WHERE plan_id = ANY($1::uuid[]) ORDER BY resource_key`,
        [ids],
      ),
      this.pool.query<{ plan_id: string; feature_key: string; enabled: boolean }>(
        `SELECT plan_id, feature_key, enabled FROM subscription_schema.plan_features WHERE plan_id = ANY($1::uuid[]) ORDER BY feature_key`,
        [ids],
      ),
    ]);
    return plans.rows.map((plan) => ({
      id: plan.id,
      key: plan.key,
      name: plan.name,
      description: plan.description,
      version: Number(plan.version),
      status: plan.status === 'archived' ? 'archived' : 'active',
      limits: limits.rows
        .filter((row) => row.plan_id === plan.id)
        .map((row) => ({
          resourceKey: row.resource_key,
          mode: row.mode,
          limitValue: row.mode === 'limited' ? Number(row.limit_value) : null,
          enforcement: row.enforcement,
          overageUnitPrice: toPrice(row.overage_unit_price),
        })),
      features: features.rows
        .filter((row) => row.plan_id === plan.id)
        .map((row) => ({ featureKey: row.feature_key, enabled: row.enabled })),
      tenantCount: Number(plan.tenant_count),
    }));
  }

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
  private async usages(tenantId: string, effective: readonly EffectiveLimit[]): Promise<Map<string, TenantLimitUsage>> {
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
          return [limit.resourceKey, { resourceKey: limit.resourceKey, used, overage, state: limitState(used, limit), periodKey }];
        }),
    );
    return new Map(entries);
  }
}

function toContact(row: unknown): PlatformSupportContact {
  const value = (row ?? {}) as Record<string, string | Date | null | undefined>;
  const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : null);
  return {
    displayName: text('display_name'),
    phone: text('phone'),
    email: text('email'),
    zalo: text('zalo'),
    website: text('website'),
    workingHours: text('working_hours'),
    message: text('message'),
    updatedAt: toIso(value.updated_at as Date | string | null | undefined),
  };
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

function planAudit(plan: Pick<PlanInput, 'name' | 'description' | 'status' | 'limits' | 'features'> | PlanDetail) {
  return {
    name: plan.name,
    description: plan.description,
    status: plan.status,
    limits: plan.limits,
    features: plan.features,
  };
}

async function writePlanChildren(client: PostgresClient, planId: string, input: PlanInput): Promise<void> {
  for (const limit of input.limits) {
    await client.query(
      `INSERT INTO subscription_schema.plan_limits (id, plan_id, resource_key, limit_value, enforcement, mode, overage_unit_price)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), planId, limit.resourceKey, limit.limitValue, limit.enforcement, limit.mode, limit.overageUnitPrice],
    );
  }
  for (const feature of input.features) {
    if (!limitFeature(feature.featureKey)) continue;
    await client.query(`INSERT INTO subscription_schema.plan_features (plan_id, feature_key, enabled) VALUES ($1, $2, $3)`, [
      planId,
      feature.featureKey,
      feature.enabled,
    ]);
  }
}

/** Ghi nhật ký trong cùng transaction với thay đổi: ghi nhật ký lỗi thì thay đổi cũng bị huỷ. */
async function audit(
  client: PostgresClient,
  actorId: string,
  tenantId: string | null,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata) VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [randomUUID(), actorId, tenantId, action, JSON.stringify(metadata)],
  );
}
