import type { createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  type EffectiveFeature,
  type EffectiveLimit,
  LIMIT_CATALOG_DEFAULTS,
  LIMIT_FEATURES,
  LIMIT_RESOURCES,
  LIMIT_WARN_PERCENT,
  type LimitEnforcementPolicy,
  type LimitMode,
  type SubscriptionState,
  type TenantLimitsInternalResponse,
  type TrialExpiredPolicy,
} from '@enterprise-platform/contracts-tenancy';

type Pool = ReturnType<typeof createPostgresPool>;

/** Một dòng `subscription_schema.plan_limits` của gói đang áp cho tenant. */
export interface PlanLimitRow {
  readonly resource_key: string;
  /** Có thể vắng ở dữ liệu cũ (trước 0019): coi như `limited`. */
  readonly mode?: LimitMode | null;
  readonly limit_value: number;
  readonly enforcement: LimitEnforcementPolicy;
  readonly overage_unit_price?: number | string | null;
  readonly plan_key: string;
}

export interface PlanFeatureRow {
  readonly feature_key: string;
  readonly enabled: boolean;
  readonly plan_key: string;
}

export interface LimitOverrideRow {
  readonly resource_key: string;
  readonly mode: LimitMode;
  readonly limit_value: number;
  readonly enforcement: LimitEnforcementPolicy;
  readonly overage_unit_price: number | string | null;
  readonly expires_at: Date | string | null;
  readonly note?: string | null;
  readonly updated_at?: Date | string;
}

export interface FeatureOverrideRow {
  readonly feature_key: string;
  readonly enabled: boolean;
  readonly expires_at: Date | string | null;
  readonly note?: string | null;
  readonly updated_at?: Date | string;
}

/** Gói mua thêm đang hiệu lực, đã cộng dồn theo tài nguyên. */
export interface LimitAddonRow {
  readonly resource_key: string;
  readonly amount: number;
}

/** Một dòng `platform_limit_defaults` (mặc định hệ thống sửa được). */
export interface SystemLimitDefaultRow {
  readonly resource_key: string;
  readonly mode: LimitMode;
  readonly limit_value: number;
  readonly enforcement: LimitEnforcementPolicy;
  readonly overage_unit_price: number | string | null;
  readonly updated_at?: Date | string;
}

export interface SystemFeatureDefaultRow {
  readonly feature_key: string;
  readonly enabled: boolean;
  readonly updated_at?: Date | string;
}

export interface LimitResolutionInput {
  /** Thời điểm xét hết hạn của ghi đè. */
  readonly now?: Date;
  /** Mã gói đang áp (để ghi `planKey` cho tài nguyên không khai báo rõ trong gói không giới hạn mặc định). */
  readonly planKey?: string | null;
  /** Gói đang áp có cờ `unlimited_by_default`: tài nguyên/tính năng không khai báo rõ trong gói là không giới hạn / bật. */
  readonly planUnlimitedByDefault?: boolean;
  /** Mặc định hệ thống sửa được; thiếu dòng thì dùng hằng khởi tạo của danh mục. */
  readonly systemLimitDefaults?: readonly SystemLimitDefaultRow[];
  readonly systemFeatureDefaults?: readonly SystemFeatureDefaultRow[];
  readonly planLimits?: readonly PlanLimitRow[];
  readonly planFeatures?: readonly PlanFeatureRow[];
  readonly overrides?: readonly LimitOverrideRow[];
  readonly featureOverrides?: readonly FeatureOverrideRow[];
  readonly addons?: readonly LimitAddonRow[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function toPrice(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Ghi đè còn hiệu lực: không có hạn, hoặc hạn còn ở tương lai. */
export function isOverrideActive(expiresAt: Date | string | null | undefined, now: Date): boolean {
  const iso = toIso(expiresAt);
  return iso === null || new Date(iso).getTime() > now.getTime();
}

/** Ngày dương lịch giờ Việt Nam (YYYY-MM-DD) của một thời điểm. */
export function vietnamDate(at: Date): string {
  return new Date(at.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Trạng thái đăng ký để hiển thị: có ngày hết dùng thử thì `trial` (còn hạn) hoặc `trial_expired` (đã qua); không thì
 * `active` khi đã gắn gói, `none` khi chưa. Chỉ để hiển thị/cảnh báo: hết dùng thử KHÔNG tự đổi hạn mức hay chặn thêm.
 */
export function subscriptionState(
  subscription: { readonly planKey: string | null; readonly trialEndsAt: string | null },
  now: Date,
): SubscriptionState {
  if (subscription.trialEndsAt) {
    return new Date(subscription.trialEndsAt).getTime() > now.getTime() ? 'trial' : 'trial_expired';
  }
  return subscription.planKey ? 'active' : 'none';
}

/** Số ngày còn lại của dùng thử (làm tròn lên, tối thiểu 0); `null` khi không dùng thử. */
export function trialDaysLeft(trialEndsAt: string | null, now: Date): number | null {
  if (!trialEndsAt) return null;
  const remaining = new Date(trialEndsAt).getTime() - now.getTime();
  return Math.max(0, Math.ceil(remaining / 86_400_000));
}

interface Base {
  readonly mode: LimitMode;
  readonly limitValue: number;
  readonly enforcement: LimitEnforcementPolicy;
  readonly overageUnitPrice: number | null;
  readonly source: EffectiveLimit['source'];
  readonly expiresAt: string | null;
}

/**
 * Giải quyết hạn mức hiệu lực của MỌI tài nguyên trong danh mục (và tài nguyên lạ mà gói đã khai báo từ trước):
 * ghi đè theo tenant chưa hết hạn > gói đang dùng > mặc định của danh mục (không giới hạn, trừ dung lượng).
 * Gói mua thêm đang hiệu lực chỉ cộng vào chế độ `limited`; `unlimited` và `blocked` bỏ qua gói mua thêm.
 */
export function resolveEffectiveLimits(input: LimitResolutionInput): EffectiveLimit[] {
  const now = input.now ?? new Date();
  const planRows = input.planLimits ?? [];
  const overrides = (input.overrides ?? []).filter((row) => isOverrideActive(row.expires_at, now));
  const addons = input.addons ?? [];

  const keys = new Set<string>([
    ...LIMIT_RESOURCES.map((resource) => resource.key),
    ...Object.keys(LIMIT_CATALOG_DEFAULTS),
    ...(input.systemLimitDefaults ?? []).map((row) => row.resource_key),
    ...planRows.map((row) => row.resource_key),
    ...overrides.map((row) => row.resource_key),
  ]);

  return [...keys].sort().map((resourceKey): EffectiveLimit => {
    const override = overrides.find((row) => row.resource_key === resourceKey);
    const plan = planRows.find((row) => row.resource_key === resourceKey);
    const system = (input.systemLimitDefaults ?? []).find((row) => row.resource_key === resourceKey);
    const fallback = LIMIT_CATALOG_DEFAULTS[resourceKey];

    let base: Base;
    if (override) {
      base = {
        mode: override.mode,
        limitValue: Number(override.limit_value),
        enforcement: override.enforcement,
        overageUnitPrice: toPrice(override.overage_unit_price),
        source: 'override',
        expiresAt: toIso(override.expires_at),
      };
    } else if (plan) {
      base = {
        mode: plan.mode ?? 'limited',
        limitValue: Number(plan.limit_value),
        enforcement: plan.enforcement,
        overageUnitPrice: toPrice(plan.overage_unit_price),
        source: 'plan',
        expiresAt: null,
      };
    } else if (input.planUnlimitedByDefault) {
      // Gói "không giới hạn mặc định" (vd `full`): không rơi xuống mặc định hệ thống.
      base = { mode: 'unlimited', limitValue: 0, enforcement: 'hard', overageUnitPrice: null, source: 'plan', expiresAt: null };
    } else if (system) {
      base = {
        mode: system.mode,
        limitValue: Number(system.limit_value),
        enforcement: system.enforcement,
        overageUnitPrice: toPrice(system.overage_unit_price),
        source: 'default',
        expiresAt: null,
      };
    } else if (fallback) {
      base = {
        mode: fallback.mode,
        limitValue: fallback.limitValue ?? 0,
        enforcement: fallback.enforcement,
        overageUnitPrice: null,
        source: 'default',
        expiresAt: null,
      };
    } else {
      base = { mode: 'unlimited', limitValue: 0, enforcement: 'hard', overageUnitPrice: null, source: 'default', expiresAt: null };
    }

    const addOnValue =
      base.mode === 'limited'
        ? addons
            .filter((row) => row.resource_key === resourceKey)
            .reduce((sum, row) => sum + Number(row.amount), 0)
        : 0;
    const limitValue = base.mode === 'unlimited' ? null : base.mode === 'blocked' ? 0 : base.limitValue + addOnValue;
    const planKey = plan?.plan_key ?? (base.source === 'plan' ? (input.planKey ?? undefined) : undefined);
    return {
      resourceKey,
      mode: base.mode,
      limitValue,
      enforcement: base.enforcement,
      source: base.source,
      ...(planKey ? { planKey } : {}),
      addOnValue,
      overageUnitPrice: base.mode === 'limited' && base.enforcement === 'soft' ? base.overageUnitPrice : null,
      expiresAt: base.expiresAt,
    };
  });
}

/** Tính năng hiệu lực của mọi tính năng trong danh mục: ghi đè chưa hết hạn > gói > mặc định (bật). */
export function resolveEffectiveFeatures(input: LimitResolutionInput): EffectiveFeature[] {
  const now = input.now ?? new Date();
  const overrides = (input.featureOverrides ?? []).filter((row) => isOverrideActive(row.expires_at, now));
  const planRows = input.planFeatures ?? [];
  return LIMIT_FEATURES.map((feature): EffectiveFeature => {
    const override = overrides.find((row) => row.feature_key === feature.key);
    if (override) {
      return { featureKey: feature.key, enabled: override.enabled, source: 'override', expiresAt: toIso(override.expires_at) };
    }
    const plan = planRows.find((row) => row.feature_key === feature.key);
    if (plan) return { featureKey: feature.key, enabled: plan.enabled, source: 'plan', expiresAt: null };
    // Tính năng mặc định tắt (tích hợp bên ngoài) không tự bật theo gói "không giới hạn mặc định".
    const defaultEnabled = feature.defaultEnabled !== false;
    if (input.planUnlimitedByDefault && defaultEnabled) return { featureKey: feature.key, enabled: true, source: 'plan', expiresAt: null };
    const system = (input.systemFeatureDefaults ?? []).find((row) => row.feature_key === feature.key);
    if (system) return { featureKey: feature.key, enabled: system.enabled, source: 'default', expiresAt: null };
    return { featureKey: feature.key, enabled: defaultEnabled, source: 'default', expiresAt: null };
  });
}

/** Hình dạng trả cho phân hệ: giữ trường cũ của `limits`, thêm trường mới và `features`. */
export function resolveTenantLimits(tenantId: string, input: LimitResolutionInput = {}): TenantLimitsInternalResponse {
  return {
    tenantId,
    limits: resolveEffectiveLimits(input),
    features: resolveEffectiveFeatures(input),
  };
}

/** Hành vi hiệu lực của tenant: ghi đè tenant > mặc định hệ thống > hằng khởi tạo. */
export interface TenantLimitPolicy {
  readonly warnPercent: number;
  readonly onTrialExpired: TrialExpiredPolicy;
  readonly fallbackPlanKey: string | null;
  readonly customLimitMessage: string | null;
  readonly subscriptionState: SubscriptionState;
  /** Hết dùng thử và cấu hình `block_create`: `check` chặn mọi lần tạo mới. */
  readonly trialBlocked: boolean;
  /** Đang áp gói dự phòng vì hết dùng thử (`fallback_plan`, gói dự phòng có thật và đang hoạt động). */
  readonly fallbackApplied: boolean;
}

export interface SettingsRow {
  readonly warn_percent: number | null;
  readonly on_trial_expired: TrialExpiredPolicy | null;
  readonly fallback_plan_key: string | null;
  readonly custom_limit_message?: string | null;
  readonly updated_at?: Date | string;
}

export const INITIAL_TRIAL_POLICY: TrialExpiredPolicy = 'warn';

/**
 * Hành vi hiệu lực. Hết dùng thử chỉ áp khi có `trialEndsAt` đã qua: gói `full` của tenant đang chạy không có ngày này nên
 * không bao giờ bị áp `on_trial_expired`.
 */
export function resolveTenantPolicy(input: {
  readonly now: Date;
  readonly subscription: { readonly planKey: string | null; readonly trialEndsAt: string | null };
  readonly system?: SettingsRow | null;
  readonly tenant?: SettingsRow | null;
  /** Gói dự phòng có thật và đang hoạt động. */
  readonly fallbackPlanExists?: boolean;
}): TenantLimitPolicy {
  const state = subscriptionState(input.subscription, input.now);
  const onTrialExpired = input.tenant?.on_trial_expired ?? input.system?.on_trial_expired ?? INITIAL_TRIAL_POLICY;
  const fallbackPlanKey = input.tenant?.fallback_plan_key ?? input.system?.fallback_plan_key ?? null;
  const expired = state === 'trial_expired';
  return {
    warnPercent: Number(input.tenant?.warn_percent ?? input.system?.warn_percent ?? LIMIT_WARN_PERCENT),
    onTrialExpired,
    fallbackPlanKey,
    customLimitMessage: input.tenant?.custom_limit_message ?? null,
    subscriptionState: state,
    trialBlocked: expired && onTrialExpired === 'block_create',
    fallbackApplied: expired && onTrialExpired === 'fallback_plan' && fallbackPlanKey !== null && input.fallbackPlanExists === true,
  };
}

export interface AddonDetailRow {
  readonly id: string;
  readonly resource_key: string;
  readonly amount: number;
  readonly starts_on: string;
  readonly ends_on: string | null;
  readonly unit_price: number | null;
  readonly price_period: 'monthly' | 'once';
  readonly note: string | null;
  readonly created_at: string;
}

/** Dữ liệu thô của một tenant, đủ để giải quyết hạn mức và dựng màn super admin. Thoả `LimitResolutionInput`. */
export interface TenantLimitsSnapshot extends LimitResolutionInput {
  readonly tenantId: string;
  readonly now: Date;
  readonly subscription: {
    readonly planId: string | null;
    readonly planKey: string | null;
    readonly planName: string | null;
    readonly status: string;
    readonly trialEndsAt: string | null;
  };
  /** Gói đang áp (đã tính gói dự phòng khi hết dùng thử): các dòng này là của gói đó. */
  readonly planLimits: readonly PlanLimitRow[];
  readonly planFeatures: readonly PlanFeatureRow[];
  readonly overrides: readonly LimitOverrideRow[];
  readonly featureOverrides: readonly FeatureOverrideRow[];
  /** Gói mua thêm đang hiệu lực, cộng dồn theo tài nguyên. */
  readonly addons: readonly LimitAddonRow[];
  /** Mọi dòng gói mua thêm (kể cả hết hạn), để hiển thị và tính phí. */
  readonly allAddons: readonly AddonDetailRow[];
  readonly systemLimitDefaults: readonly SystemLimitDefaultRow[];
  readonly systemFeatureDefaults: readonly SystemFeatureDefaultRow[];
  readonly systemSettings: SettingsRow | null;
  readonly tenantSettings: SettingsRow | null;
  readonly policy: TenantLimitPolicy;
}

/** Trạng thái đăng ký mà gói được áp dụng. `trial` là dùng thử: gói vẫn áp. */
const APPLIED_SUBSCRIPTION_STATUSES = ['active', 'trial'];

interface PlanInfoRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: string;
  readonly unlimited_by_default: boolean | null;
}

/**
 * Hạn mức và tính năng của tenant: ghi đè > gói đang dùng > mặc định hệ thống (sửa được) > hằng khởi tạo, cộng gói mua
 * thêm còn hiệu lực. Phân hệ hỏi qua endpoint nội bộ; Platform không tự đo dung lượng (Kho tự đo).
 */
export class TenantLimitsService {
  constructor(
    private readonly pool: Pool,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** `null` khi tenant không tồn tại. */
  async limits(tenantId: string): Promise<TenantLimitsInternalResponse | null> {
    const snapshot = await this.snapshot(tenantId);
    if (!snapshot) return null;
    return resolveTenantLimits(tenantId, snapshot);
  }

  /** Dữ liệu thô của tenant; `null` khi tenant không tồn tại hoặc id sai định dạng. */
  async snapshot(tenantId: string): Promise<TenantLimitsSnapshot | null> {
    if (!isUuid(tenantId)) return null;
    const tenant = await this.pool.query('SELECT 1 FROM tenancy_schema.tenants WHERE id = $1', [tenantId]);
    if (!tenant.rowCount) return null;
    const now = this.clock();

    const [subscription, overrides, featureOverrides, allAddons, systemLimitDefaults, systemFeatureDefaults, systemSettings, tenantSettings] =
      await Promise.all([
        this.optional<{
          plan_id: string | null;
          plan_key: string | null;
          plan_name: string | null;
          plan_status: string | null;
          unlimited_by_default: boolean | null;
          status: string;
          trial_ends_at: Date | string | null;
        }>(
          `SELECT s.plan_id, p.key AS plan_key, p.name AS plan_name, p.status AS plan_status, p.unlimited_by_default,
                  s.status, s.trial_ends_at
             FROM subscription_schema.subscriptions s
             LEFT JOIN subscription_schema.plans p ON p.id = s.plan_id
            WHERE s.tenant_id = $1`,
          [tenantId],
        ),
        this.optional<LimitOverrideRow>(
          `SELECT resource_key, mode, limit_value, enforcement, overage_unit_price, expires_at, note, updated_at
             FROM subscription_schema.tenant_limit_overrides WHERE tenant_id = $1`,
          [tenantId],
        ),
        this.optional<FeatureOverrideRow>(
          `SELECT feature_key, enabled, expires_at, note, updated_at
             FROM subscription_schema.tenant_feature_overrides WHERE tenant_id = $1`,
          [tenantId],
        ),
        this.optional<{
          id: string;
          resource_key: string;
          amount: number;
          starts_on: string;
          ends_on: string | null;
          unit_price: string | null;
          price_period: 'monthly' | 'once' | null;
          note: string | null;
          created_at: Date | string;
        }>(
          `SELECT id, resource_key, amount, to_char(starts_on, 'YYYY-MM-DD') AS starts_on,
                  to_char(ends_on, 'YYYY-MM-DD') AS ends_on, unit_price, price_period, note, created_at
             FROM subscription_schema.tenant_limit_addons WHERE tenant_id = $1 ORDER BY created_at, id`,
          [tenantId],
        ),
        this.optional<SystemLimitDefaultRow>(
          `SELECT resource_key, mode, limit_value, enforcement, overage_unit_price, updated_at
             FROM subscription_schema.platform_limit_defaults`,
          [],
        ),
        this.optional<SystemFeatureDefaultRow>(
          `SELECT feature_key, enabled, updated_at FROM subscription_schema.platform_feature_defaults`,
          [],
        ),
        this.optional<SettingsRow>(
          `SELECT warn_percent, on_trial_expired, fallback_plan_key, updated_at
             FROM subscription_schema.platform_limit_settings WHERE id = 1`,
          [],
        ),
        this.optional<SettingsRow>(
          `SELECT warn_percent, on_trial_expired, fallback_plan_key, custom_limit_message, updated_at
             FROM subscription_schema.tenant_limit_settings WHERE tenant_id = $1`,
          [tenantId],
        ),
      ]);

    const sub = subscription[0];
    const subscriptionInfo = {
      planId: sub?.plan_id ?? null,
      planKey: sub?.plan_key ?? null,
      planName: sub?.plan_name ?? null,
      status: sub?.status ?? 'none',
      trialEndsAt: toIso(sub?.trial_ends_at),
    };
    const planApplies = !!sub && sub.plan_status === 'active' && APPLIED_SUBSCRIPTION_STATUSES.includes(sub.status);

    // Gói áp dụng: gói đang gắn, hoặc gói dự phòng khi hết dùng thử và tenant/hệ thống cấu hình `fallback_plan`.
    let applied: PlanInfoRow | null = planApplies
      ? {
          id: sub.plan_id as string,
          key: sub.plan_key as string,
          name: sub.plan_name as string,
          status: 'active',
          unlimited_by_default: sub.unlimited_by_default,
        }
      : null;
    const settings = { system: systemSettings[0] ?? null, tenant: tenantSettings[0] ?? null };
    const draft = resolveTenantPolicy({ now, subscription: subscriptionInfo, ...settings });
    let fallbackPlanExists = false;
    if (draft.subscriptionState === 'trial_expired' && draft.onTrialExpired === 'fallback_plan' && draft.fallbackPlanKey) {
      const fallback = await this.optional<PlanInfoRow>(
        `SELECT id, key, name, status, unlimited_by_default FROM subscription_schema.plans WHERE key = $1 AND status = 'active'`,
        [draft.fallbackPlanKey],
      );
      if (fallback[0]) {
        fallbackPlanExists = true;
        applied = fallback[0];
      }
    }
    const policy = resolveTenantPolicy({ now, subscription: subscriptionInfo, ...settings, fallbackPlanExists });

    const [planLimits, planFeatures] = applied
      ? await Promise.all([
          this.optional<PlanLimitRow>(
            `SELECT l.resource_key, l.mode, l.limit_value, l.enforcement, l.overage_unit_price, p.key AS plan_key
               FROM subscription_schema.plan_limits l JOIN subscription_schema.plans p ON p.id = l.plan_id
              WHERE l.plan_id = $1`,
            [applied.id],
          ),
          this.optional<PlanFeatureRow>(
            `SELECT f.feature_key, f.enabled, p.key AS plan_key
               FROM subscription_schema.plan_features f JOIN subscription_schema.plans p ON p.id = f.plan_id
              WHERE f.plan_id = $1`,
            [applied.id],
          ),
        ])
      : [[], []];

    const detail: AddonDetailRow[] = allAddons.map((row) => ({
      id: row.id,
      resource_key: row.resource_key,
      amount: Number(row.amount),
      starts_on: row.starts_on,
      ends_on: row.ends_on,
      unit_price: toPrice(row.unit_price),
      price_period: row.price_period ?? 'monthly',
      note: row.note,
      created_at: toIso(row.created_at) ?? '',
    }));
    const today = vietnamDate(now);
    const active = new Map<string, number>();
    for (const addon of detail) {
      if (addon.starts_on <= today && (addon.ends_on === null || addon.ends_on >= today)) {
        active.set(addon.resource_key, (active.get(addon.resource_key) ?? 0) + addon.amount);
      }
    }

    return {
      tenantId,
      now,
      subscription: subscriptionInfo,
      planKey: applied?.key ?? null,
      planUnlimitedByDefault: applied?.unlimited_by_default === true,
      planLimits,
      planFeatures,
      overrides,
      featureOverrides,
      addons: [...active].map(([resource_key, amount]) => ({ resource_key, amount })),
      allAddons: detail,
      systemLimitDefaults,
      systemFeatureDefaults,
      systemSettings: settings.system,
      tenantSettings: settings.tenant,
      policy,
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  /** Bảng hoặc cột chưa có (DB chưa chạy migration 0009 / 0019) thì coi như chưa khai báo. */
  private async optional<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      return (await this.pool.query<T>(sql, values)).rows;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42P01' || code === '42703') return [];
      throw error;
    }
  }
}
