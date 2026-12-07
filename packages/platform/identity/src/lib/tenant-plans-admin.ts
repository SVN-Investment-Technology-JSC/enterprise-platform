import { randomUUID } from 'node:crypto';
import { type createPostgresPool, inTransaction, type PostgresClient } from '@enterprise-platform/adapter-database';
import {
  type AssignPlanResult,
  type PlanDetail,
  type PlanPreviewResult,
  type PlanTenantRef,
  limitFeature,
} from '@enterprise-platform/contracts-tenancy';
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type { PlanModulesService } from './plan-modules.js';
import { applySubscription, audit } from './tenant-limits-db.js';
import type { PlanInput } from './tenant-limits-input.js';
import {
  isUuid,
  resolveEffectiveFeatures,
  resolveEffectiveLimits,
  toIso,
  toPrice,
  type TenantLimitsService,
} from './tenant-limits.js';
import type { TenantUsageService } from './tenant-usage.js';

type Pool = ReturnType<typeof createPostgresPool>;

/** Gói của tenant đang chạy: không xoá, không đổi cờ `unlimited_by_default`. */
export const FULL_PLAN_KEY = 'full';

/** Gói dịch vụ: cấu hình theo gói là cách chính, ghi đè theo tenant là ngoại lệ. */
export class TenantPlansAdminService {
  private readonly logger = new Logger(TenantPlansAdminService.name);

  constructor(
    private readonly pool: Pool,
    private readonly limits: TenantLimitsService,
    private readonly usage: TenantUsageService,
    private readonly modules: PlanModulesService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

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
          `INSERT INTO subscription_schema.plans (id, key, name, description, version, status, unlimited_by_default)
           VALUES ($1, $2, $3, $4, 1, $5, $6)`,
          [id, input.key, input.name, input.description, input.status, input.unlimitedByDefault ?? false],
        );
        await writePlanChildren(client, id, input);
        await this.modules.replaceModules(client, id, input.modules ?? []);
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
    const current = await this.getPlan(planId);
    if (input.key && input.key !== current.key) {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Không đổi được mã gói; tạo gói mới nếu cần.' });
    }
    if (current.key === FULL_PLAN_KEY && input.unlimitedByDefault !== undefined && input.unlimitedByDefault !== true) {
      throw new ConflictException({ code: 'PLAN_PROTECTED', message: 'Gói "full" luôn không giới hạn mặc định, không đổi được.' });
    }
    if (current.key === FULL_PLAN_KEY && input.status === 'archived') {
      throw new ConflictException({ code: 'PLAN_PROTECTED', message: 'Gói "full" đang dùng cho công ty đang vận hành, không lưu trữ được.' });
    }
    const flag = current.key === FULL_PLAN_KEY ? true : (input.unlimitedByDefault ?? current.unlimitedByDefault);
    await inTransaction(this.pool, async (client) => {
      const locked = await client.query(`SELECT id FROM subscription_schema.plans WHERE id = $1 FOR UPDATE`, [planId]);
      if (!locked.rowCount) throw new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'Không tìm thấy gói.' });
      await client.query(
        `UPDATE subscription_schema.plans SET name = $2, description = $3, status = $4, unlimited_by_default = $5,
                version = version + 1, updated_at = now() WHERE id = $1`,
        [planId, input.name, input.description, input.status, flag],
      );
      await client.query(`DELETE FROM subscription_schema.plan_limits WHERE plan_id = $1`, [planId]);
      await client.query(`DELETE FROM subscription_schema.plan_features WHERE plan_id = $1`, [planId]);
      await writePlanChildren(client, planId, input);
      if (input.modules !== undefined) await this.modules.replaceModules(client, planId, input.modules);
      await audit(client, actorId, null, 'plan.updated', {
        planId,
        key: current.key,
        before: planAudit(current),
        after: planAudit({ ...input, unlimitedByDefault: flag, modules: input.modules ?? current.modules }),
      });
    });
    return this.getPlan(planId);
  }

  /** Không xoá gói còn tenant dùng (409 kèm số tenant) và không xoá gói `full`. */
  async deletePlan(planId: string, actorId: string): Promise<{ deleted: true; key: string }> {
    const plan = await this.getPlan(planId);
    if (plan.key === FULL_PLAN_KEY) {
      throw new ConflictException({ code: 'PLAN_PROTECTED', message: 'Gói "full" đang dùng cho công ty đang vận hành, không xoá được.' });
    }
    await inTransaction(this.pool, async (client) => {
      await client.query(`SELECT id FROM subscription_schema.plans WHERE id = $1 FOR UPDATE`, [planId]);
      const used = await client.query(`SELECT count(*)::int AS n FROM subscription_schema.subscriptions WHERE plan_id = $1`, [planId]);
      const tenantCount = Number((used.rows[0] as { n: number }).n);
      if (tenantCount > 0) {
        throw new ConflictException({
          code: 'PLAN_IN_USE',
          tenantCount,
          message: `Gói đang được ${tenantCount} công ty sử dụng; chuyển các công ty sang gói khác trước khi xoá.`,
        });
      }
      await client.query(`DELETE FROM subscription_schema.plan_modules WHERE plan_id = $1`, [planId]);
      await client.query(`DELETE FROM subscription_schema.plans WHERE id = $1`, [planId]);
      await audit(client, actorId, null, 'plan.deleted', { planId, key: plan.key, before: planAudit(plan), after: null });
    });
    return { deleted: true, key: plan.key };
  }

  async clonePlan(planId: string, key: string, name: string | null, actorId: string): Promise<PlanDetail> {
    const source = await this.getPlan(planId);
    return this.createPlan(
      {
        key,
        name: name ?? `${source.name} (bản sao)`.slice(0, 180),
        description: source.description,
        status: 'active',
        unlimitedByDefault: source.unlimitedByDefault,
        modules: source.modules,
        limits: source.limits.map((limit) => ({
          resourceKey: limit.resourceKey,
          mode: limit.mode,
          limitValue: limit.limitValue ?? 0,
          enforcement: limit.enforcement,
          overageUnitPrice: limit.overageUnitPrice,
        })),
        features: source.features.map((feature) => ({ ...feature })),
      },
      actorId,
    );
  }

  async planTenants(planId: string): Promise<PlanTenantRef[]> {
    await this.getPlan(planId);
    const result = await this.pool.query<{ id: string; slug: string; name: string; trial_ends_at: Date | string | null }>(
      `SELECT t.id, t.slug, t.name, s.trial_ends_at
         FROM subscription_schema.subscriptions s JOIN tenancy_schema.tenants t ON t.id = s.tenant_id
        WHERE s.plan_id = $1 ORDER BY t.name, t.slug`,
      [planId],
    );
    return result.rows.map((row) => ({ id: row.id, slug: row.slug, name: row.name, trialEndsAt: toIso(row.trial_ends_at) }));
  }

  /**
   * Trước khi lưu: với từng tenant đang dùng gói, tài nguyên nào sẽ vượt hạn mức MỚI (mức dùng thật) và tính năng nào sẽ bị
   * tắt. Tài nguyên mà tenant có ghi đè riêng không bị tính (ghi đè thắng gói).
   */
  async previewPlan(planId: string, input: PlanInput): Promise<PlanPreviewResult> {
    const plan = await this.getPlan(planId);
    const tenants = await this.planTenants(planId);
    const flag = plan.key === FULL_PLAN_KEY ? true : (input.unlimitedByDefault ?? plan.unlimitedByDefault);
    const result: PlanPreviewResult['tenants'][number][] = [];
    for (const tenant of tenants) {
      const snapshot = await this.limits.snapshot(tenant.id);
      if (!snapshot) continue;
      const next = {
        ...snapshot,
        planKey: plan.key,
        planUnlimitedByDefault: flag,
        planLimits: input.limits.map((limit) => ({
          resource_key: limit.resourceKey,
          mode: limit.mode,
          limit_value: limit.limitValue,
          enforcement: limit.enforcement,
          overage_unit_price: limit.overageUnitPrice,
          plan_key: plan.key,
        })),
        planFeatures: input.features.map((feature) => ({ feature_key: feature.featureKey, enabled: feature.enabled, plan_key: plan.key })),
      };
      const exceeded: PlanPreviewResult['tenants'][number]['exceeded'][number][] = [];
      for (const limit of resolveEffectiveLimits(next)) {
        if (limit.source === 'override' || limit.mode === 'unlimited' || limit.limitValue === null) continue;
        let used = 0;
        try {
          used = (await this.usage.usage(tenant.id, limit.resourceKey)).used;
        } catch (error) {
          this.logger.warn(`Không đếm được ${limit.resourceKey} của tenant ${tenant.id} khi xem trước gói: ${(error as Error).message}`);
          continue;
        }
        if (used > limit.limitValue) {
          exceeded.push({
            resourceKey: limit.resourceKey,
            used,
            newLimitValue: limit.limitValue,
            newMode: limit.mode,
            newEnforcement: limit.enforcement,
          });
        }
      }
      const before = resolveEffectiveFeatures(snapshot);
      const featuresDisabled = resolveEffectiveFeatures(next)
        .filter((feature) => !feature.enabled && feature.source !== 'override' && before.find((item) => item.featureKey === feature.featureKey)?.enabled)
        .map((feature) => feature.featureKey);
      result.push({ tenantId: tenant.id, slug: tenant.slug, name: tenant.name, exceeded, featuresDisabled });
    }
    return { planId, tenants: result };
  }

  /** Gán gói hàng loạt; mỗi tenant một transaction riêng, tenant lỗi không làm hỏng các tenant còn lại. */
  async assignPlan(planId: string, tenantIds: readonly string[], trialEndsAt: string | null, enableModules: boolean, actorId: string): Promise<AssignPlanResult> {
    const plan = await this.getPlan(planId);
    if (plan.status !== 'active') throw new BadRequestException({ code: 'PLAN_NOT_FOUND', message: 'Gói đã lưu trữ, không gán được.' });
    const assigned: string[] = [];
    const failed: { tenantId: string; reason: string }[] = [];
    const enabledModules: { tenantId: string; modules: string[] }[] = [];
    for (const tenantId of tenantIds) {
      try {
        const exists = isUuid(tenantId) && (await this.pool.query('SELECT 1 FROM tenancy_schema.tenants WHERE id = $1', [tenantId])).rowCount;
        if (!exists) {
          failed.push({ tenantId, reason: 'Không tìm thấy công ty.' });
          continue;
        }
        await inTransaction(this.pool, (client) => applySubscription(client, tenantId, { planKey: plan.key, trialEndsAt }, actorId));
        assigned.push(tenantId);
        if (enableModules) {
          const enabled = await this.modules.enableForTenant(tenantId, planId, actorId);
          if (enabled.length) enabledModules.push({ tenantId, modules: enabled });
        }
      } catch (error) {
        failed.push({ tenantId, reason: (error as Error).message });
      }
    }
    return { assigned, failed, enabledModules };
  }

  private async loadPlans(planId?: string): Promise<PlanDetail[]> {
    if (planId && !isUuid(planId)) return [];
    const where = planId ? 'WHERE p.id = $1' : '';
    const values = planId ? [planId] : [];
    const plans = await this.pool.query<{
      id: string;
      key: string;
      name: string;
      description: string | null;
      version: number;
      status: 'active' | 'archived';
      unlimited_by_default: boolean;
      tenant_count: number;
    }>(
      `SELECT p.id, p.key, p.name, p.description, p.version, p.status, p.unlimited_by_default,
              (SELECT count(*)::int FROM subscription_schema.subscriptions s WHERE s.plan_id = p.id) AS tenant_count
         FROM subscription_schema.plans p ${where} ORDER BY p.key`,
      values,
    );
    if (!plans.rowCount) return [];
    const ids = plans.rows.map((row) => row.id);
    const moduleKeys = await this.modules.keysByPlan(ids);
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
      unlimitedByDefault: plan.unlimited_by_default === true,
      modules: moduleKeys.get(plan.id) ?? [],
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
}

function planAudit(plan: Pick<PlanInput, 'name' | 'description' | 'status' | 'limits' | 'features' | 'unlimitedByDefault' | 'modules'> | PlanDetail) {
  return {
    name: plan.name,
    description: plan.description,
    status: plan.status,
    unlimitedByDefault: plan.unlimitedByDefault,
    modules: plan.modules ?? [],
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
