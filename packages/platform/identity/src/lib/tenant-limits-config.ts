import { type createPostgresPool, inTransaction, type PostgresClient } from '@enterprise-platform/adapter-database';
import {
  LIMIT_CATALOG_DEFAULTS,
  LIMIT_FEATURES,
  LIMIT_RESOURCES,
  LIMIT_WARN_PERCENT,
  type PlatformLimitDefaults,
  type PlatformSupportContact,
  type TenantLimitSettingsOverride,
  type TenantSupportContactView,
  type TrialExpiredPolicy,
} from '@enterprise-platform/contracts-tenancy';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { audit, mergeContact, toContact, toContactFields } from './tenant-limits-db.js';
import type { DefaultsInput, SupportContactInput, TenantSettingsInput } from './tenant-limits-input.js';
import { INITIAL_TRIAL_POLICY, isUuid, toIso, toPrice } from './tenant-limits.js';

type Pool = ReturnType<typeof createPostgresPool>;

const CONTACT_SELECT = `display_name, phone, email, zalo, website, working_hours, message, updated_at`;

function missingTable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === '42P01' || code === '42703';
}

/**
 * Cấu hình mọi tầng ở super admin: mặc định hệ thống (hạn mức, tính năng, hành vi), cấu hình riêng từng tenant, và thông tin
 * liên hệ quản trị (hệ thống + ghi đè theo tenant). Mọi thay đổi ghi `audit_schema.audit_logs`.
 */
export class PlatformLimitConfigService {
  constructor(private readonly pool: Pool) {}

  // --- Liên hệ ---------------------------------------------------------------------------------------------------

  /** Mặc định toàn hệ thống; chưa cấu hình thì mọi trường `null`. */
  async systemContact(): Promise<PlatformSupportContact> {
    try {
      const result = await this.pool.query(`SELECT ${CONTACT_SELECT} FROM subscription_schema.platform_support_contact WHERE id = 1`);
      return toContact(result.rows[0]);
    } catch (error) {
      if (missingTable(error)) return toContact(undefined);
      throw error;
    }
  }

  async setSystemContact(input: SupportContactInput, actorId: string): Promise<PlatformSupportContact> {
    await inTransaction(this.pool, async (client) => {
      const before = await client.query(`SELECT ${CONTACT_SELECT} FROM subscription_schema.platform_support_contact WHERE id = 1 FOR UPDATE`);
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
      await audit(client, actorId, null, 'platform.support-contact.set', {
        before: before.rows[0] ? toContactFields(before.rows[0]) : null,
        after: input,
      });
    });
    return this.systemContact();
  }

  /** Bản đã gộp mà người dùng của tenant nhìn thấy. */
  async effectiveContact(tenantId: string): Promise<PlatformSupportContact> {
    const [system, override] = await Promise.all([this.systemContact(), this.tenantContactOverride(tenantId)]);
    return mergeContact(system, override);
  }

  async tenantContactView(tenantId: string): Promise<TenantSupportContactView> {
    await this.requireTenant(tenantId);
    const [system, override] = await Promise.all([this.systemContact(), this.tenantContactOverride(tenantId)]);
    return { override, effective: mergeContact(system, override) };
  }

  async setTenantContact(tenantId: string, input: SupportContactInput, actorId: string): Promise<TenantSupportContactView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const before = await client.query(
        `SELECT ${CONTACT_SELECT} FROM subscription_schema.tenant_support_contact_overrides WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId],
      );
      await client.query(
        `INSERT INTO subscription_schema.tenant_support_contact_overrides
           (tenant_id, display_name, phone, email, zalo, website, working_hours, message, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         ON CONFLICT (tenant_id) DO UPDATE SET
           display_name = EXCLUDED.display_name, phone = EXCLUDED.phone, email = EXCLUDED.email, zalo = EXCLUDED.zalo,
           website = EXCLUDED.website, working_hours = EXCLUDED.working_hours, message = EXCLUDED.message,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [tenantId, input.displayName, input.phone, input.email, input.zalo, input.website, input.workingHours, input.message, actorId],
      );
      await audit(client, actorId, tenantId, 'tenant.support-contact.set', {
        before: before.rows[0] ? toContactFields(before.rows[0]) : null,
        after: input,
      });
    });
    return this.tenantContactView(tenantId);
  }

  async clearTenantContact(tenantId: string, actorId: string): Promise<TenantSupportContactView> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const removed = await client.query(
        `DELETE FROM subscription_schema.tenant_support_contact_overrides WHERE tenant_id = $1 RETURNING ${CONTACT_SELECT}`,
        [tenantId],
      );
      if (!removed.rowCount) throw new NotFoundException({ code: 'OVERRIDE_NOT_FOUND', message: 'Công ty chưa có thông tin liên hệ riêng.' });
      await audit(client, actorId, tenantId, 'tenant.support-contact.removed', { before: toContactFields(removed.rows[0]), after: null });
    });
    return this.tenantContactView(tenantId);
  }

  private async tenantContactOverride(tenantId: string): Promise<(ReturnType<typeof toContactFields> & { updatedAt: string | null }) | null> {
    try {
      const result = await this.pool.query(
        `SELECT ${CONTACT_SELECT} FROM subscription_schema.tenant_support_contact_overrides WHERE tenant_id = $1`,
        [tenantId],
      );
      return result.rows[0] ? { ...toContactFields(result.rows[0]), updatedAt: toIso((result.rows[0] as { updated_at: Date }).updated_at) } : null;
    } catch (error) {
      if (missingTable(error)) return null;
      throw error;
    }
  }

  // --- Mặc định hệ thống ------------------------------------------------------------------------------------------

  async defaults(): Promise<PlatformLimitDefaults> {
    const read = async <T extends object>(sql: string): Promise<T[]> => {
      try {
        return (await this.pool.query<T>(sql)).rows;
      } catch (error) {
        if (missingTable(error)) return [];
        throw error;
      }
    };
    const [limits, features, settings] = await Promise.all([
      read<{ resource_key: string; mode: 'limited' | 'unlimited' | 'blocked'; limit_value: number; enforcement: 'hard' | 'soft'; overage_unit_price: string | null; updated_at: Date }>(
        `SELECT resource_key, mode, limit_value, enforcement, overage_unit_price, updated_at FROM subscription_schema.platform_limit_defaults`,
      ),
      read<{ feature_key: string; enabled: boolean; updated_at: Date }>(
        `SELECT feature_key, enabled, updated_at FROM subscription_schema.platform_feature_defaults`,
      ),
      read<{ warn_percent: number | null; on_trial_expired: TrialExpiredPolicy | null; fallback_plan_key: string | null; updated_at: Date }>(
        `SELECT warn_percent, on_trial_expired, fallback_plan_key, updated_at FROM subscription_schema.platform_limit_settings WHERE id = 1`,
      ),
    ]);
    const settingsRow = settings[0];
    return {
      resources: LIMIT_RESOURCES.map((definition) => {
        const row = limits.find((item) => item.resource_key === definition.key);
        const initial = LIMIT_CATALOG_DEFAULTS[definition.key];
        if (row) {
          return {
            resourceKey: definition.key,
            mode: row.mode,
            limitValue: row.mode === 'limited' ? Number(row.limit_value) : row.mode === 'blocked' ? 0 : null,
            enforcement: row.enforcement,
            overageUnitPrice: toPrice(row.overage_unit_price),
            isCustom: true,
            updatedAt: toIso(row.updated_at),
          };
        }
        return {
          resourceKey: definition.key,
          mode: initial?.mode ?? 'unlimited',
          limitValue: initial ? initial.limitValue : null,
          enforcement: initial?.enforcement ?? 'hard',
          overageUnitPrice: null,
          isCustom: false,
          updatedAt: null,
        };
      }),
      features: LIMIT_FEATURES.map((definition) => {
        const row = features.find((item) => item.feature_key === definition.key);
        return { featureKey: definition.key, enabled: row ? row.enabled : definition.defaultEnabled !== false, isCustom: !!row, updatedAt: toIso(row?.updated_at) };
      }),
      settings: {
        warnPercent: Number(settingsRow?.warn_percent ?? LIMIT_WARN_PERCENT),
        onTrialExpired: settingsRow?.on_trial_expired ?? INITIAL_TRIAL_POLICY,
        fallbackPlanKey: settingsRow?.fallback_plan_key ?? null,
        isCustom: !!settingsRow,
        updatedAt: toIso(settingsRow?.updated_at),
      },
    };
  }

  async setDefaults(input: DefaultsInput, actorId: string): Promise<PlatformLimitDefaults> {
    const before = await this.defaults();
    await inTransaction(this.pool, async (client) => {
      for (const row of input.resources) {
        if (row.reset) {
          await client.query(`DELETE FROM subscription_schema.platform_limit_defaults WHERE resource_key = $1`, [row.resourceKey]);
        } else {
          await client.query(
            `INSERT INTO subscription_schema.platform_limit_defaults (resource_key, mode, limit_value, enforcement, overage_unit_price, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, now())
             ON CONFLICT (resource_key) DO UPDATE SET mode = EXCLUDED.mode, limit_value = EXCLUDED.limit_value,
               enforcement = EXCLUDED.enforcement, overage_unit_price = EXCLUDED.overage_unit_price,
               updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [row.resourceKey, row.mode, row.limitValue, row.enforcement, row.overageUnitPrice, actorId],
          );
        }
      }
      for (const row of input.features) {
        if (row.reset) {
          await client.query(`DELETE FROM subscription_schema.platform_feature_defaults WHERE feature_key = $1`, [row.featureKey]);
        } else {
          await client.query(
            `INSERT INTO subscription_schema.platform_feature_defaults (feature_key, enabled, updated_by, updated_at) VALUES ($1, $2, $3, now())
             ON CONFLICT (feature_key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [row.featureKey, row.enabled, actorId],
          );
        }
      }
      const { warnPercent, onTrialExpired, fallbackPlanKey } = input.settings;
      if (warnPercent !== undefined || onTrialExpired !== undefined || fallbackPlanKey !== undefined) {
        const merged = {
          warnPercent: warnPercent ?? before.settings.warnPercent,
          onTrialExpired: onTrialExpired ?? before.settings.onTrialExpired,
          fallbackPlanKey: fallbackPlanKey === undefined ? before.settings.fallbackPlanKey : fallbackPlanKey,
        };
        await this.requireFallback(client, merged.onTrialExpired, merged.fallbackPlanKey);
        await client.query(
          `INSERT INTO subscription_schema.platform_limit_settings (id, warn_percent, on_trial_expired, fallback_plan_key, updated_by, updated_at)
           VALUES (1, $1, $2, $3, $4, now())
           ON CONFLICT (id) DO UPDATE SET warn_percent = EXCLUDED.warn_percent, on_trial_expired = EXCLUDED.on_trial_expired,
             fallback_plan_key = EXCLUDED.fallback_plan_key, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [merged.warnPercent, merged.onTrialExpired, merged.fallbackPlanKey, actorId],
        );
      }
      await audit(client, actorId, null, 'platform.limit-defaults.set', {
        before: { resources: before.resources, features: before.features, settings: before.settings },
        change: input,
      });
    });
    return this.defaults();
  }

  // --- Cấu hình riêng từng tenant ---------------------------------------------------------------------------------

  async tenantSettings(tenantId: string): Promise<TenantLimitSettingsOverride> {
    try {
      const result = await this.pool.query<{
        warn_percent: number | null;
        on_trial_expired: TrialExpiredPolicy | null;
        fallback_plan_key: string | null;
        custom_limit_message: string | null;
      }>(
        `SELECT warn_percent, on_trial_expired, fallback_plan_key, custom_limit_message
           FROM subscription_schema.tenant_limit_settings WHERE tenant_id = $1`,
        [tenantId],
      );
      return rowToSettings(result.rows[0]);
    } catch (error) {
      if (missingTable(error)) return rowToSettings(undefined);
      throw error;
    }
  }

  /** Trường vắng = giữ nguyên; `null` = theo mặc định hệ thống. */
  async setTenantSettings(tenantId: string, input: TenantSettingsInput, actorId: string): Promise<void> {
    await this.requireTenant(tenantId);
    const system = (await this.defaults()).settings;
    await inTransaction(this.pool, async (client) => {
      const current = await client.query(
        `SELECT warn_percent, on_trial_expired, fallback_plan_key, custom_limit_message
           FROM subscription_schema.tenant_limit_settings WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId],
      );
      const before = rowToSettings(current.rows[0]);
      const next: TenantLimitSettingsOverride = {
        warnPercent: input.warnPercent === undefined ? before.warnPercent : input.warnPercent,
        onTrialExpired: input.onTrialExpired === undefined ? before.onTrialExpired : input.onTrialExpired,
        fallbackPlanKey: input.fallbackPlanKey === undefined ? before.fallbackPlanKey : input.fallbackPlanKey,
        customLimitMessage: input.customLimitMessage === undefined ? before.customLimitMessage : input.customLimitMessage,
      };
      await this.requireFallback(client, next.onTrialExpired ?? system.onTrialExpired, next.fallbackPlanKey ?? system.fallbackPlanKey);
      await client.query(
        `INSERT INTO subscription_schema.tenant_limit_settings
           (tenant_id, warn_percent, on_trial_expired, fallback_plan_key, custom_limit_message, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (tenant_id) DO UPDATE SET warn_percent = EXCLUDED.warn_percent, on_trial_expired = EXCLUDED.on_trial_expired,
           fallback_plan_key = EXCLUDED.fallback_plan_key, custom_limit_message = EXCLUDED.custom_limit_message,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [tenantId, next.warnPercent, next.onTrialExpired, next.fallbackPlanKey, next.customLimitMessage, actorId],
      );
      await audit(client, actorId, tenantId, 'tenant.limit-settings.set', { before, after: next });
    });
  }

  async clearTenantSettings(tenantId: string, actorId: string): Promise<void> {
    await this.requireTenant(tenantId);
    await inTransaction(this.pool, async (client) => {
      const removed = await client.query(
        `DELETE FROM subscription_schema.tenant_limit_settings WHERE tenant_id = $1
         RETURNING warn_percent, on_trial_expired, fallback_plan_key, custom_limit_message`,
        [tenantId],
      );
      if (!removed.rowCount) throw new NotFoundException({ code: 'OVERRIDE_NOT_FOUND', message: 'Công ty chưa có cấu hình riêng.' });
      await audit(client, actorId, tenantId, 'tenant.limit-settings.removed', { before: rowToSettings(removed.rows[0]), after: null });
    });
  }

  /** `fallback_plan` phải có gói dự phòng đang hoạt động. */
  private async requireFallback(client: PostgresClient, policy: TrialExpiredPolicy, planKey: string | null): Promise<void> {
    if (planKey !== null) {
      const plan = await client.query(`SELECT 1 FROM subscription_schema.plans WHERE key = $1 AND status = 'active'`, [planKey]);
      if (!plan.rowCount) throw new BadRequestException({ code: 'PLAN_NOT_FOUND', message: 'Gói dự phòng không tồn tại hoặc đã lưu trữ.' });
    }
    if (policy === 'fallback_plan' && planKey === null) {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Chọn gói dự phòng khi hết dùng thử chuyển sang gói dự phòng.' });
    }
  }

  private async requireTenant(tenantId: string): Promise<void> {
    const found = isUuid(tenantId) && (await this.pool.query('SELECT 1 FROM tenancy_schema.tenants WHERE id = $1', [tenantId])).rowCount;
    if (!found) throw new NotFoundException({ code: 'TENANT_NOT_FOUND', message: 'Không tìm thấy công ty.' });
  }
}

function rowToSettings(
  row: { warn_percent: number | null; on_trial_expired: TrialExpiredPolicy | null; fallback_plan_key: string | null; custom_limit_message: string | null } | undefined,
): TenantLimitSettingsOverride {
  return {
    warnPercent: row?.warn_percent ?? null,
    onTrialExpired: row?.on_trial_expired ?? null,
    fallbackPlanKey: row?.fallback_plan_key ?? null,
    customLimitMessage: row?.custom_limit_message ?? null,
  };
}
