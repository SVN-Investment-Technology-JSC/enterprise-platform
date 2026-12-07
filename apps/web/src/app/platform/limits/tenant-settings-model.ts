/**
 * Cài đặt gói theo tenant và mặc định hệ thống: ngưỡng cảnh báo, hành vi khi hết dùng thử, lời nhắn khi bị chặn.
 * Kiểu dữ liệu lấy từ hợp đồng `@enterprise-platform/contracts-tenancy` (`tenant-limits-catalog.ts`).
 */
import type {
  PlatformLimitDefaults,
  PlatformLimitSettings,
  SetPlatformLimitDefaultsRequest,
  SetTenantLimitSettingsRequest,
  TenantLimitsAdminView,
  TenantLimitSettingsOverride,
  TrialExpiredPolicy,
} from '@enterprise-platform/contracts-tenancy';
import { planDraftToRequest, validatePlanDraft, type PlanDraft } from './limits-model';

export type TrialExpiredAction = TrialExpiredPolicy;

export const TRIAL_EXPIRED_LABELS: Readonly<Record<TrialExpiredAction, string>> = {
  warn: 'Chỉ cảnh báo',
  block_create: 'Chặn tạo mới',
  fallback_plan: 'Chuyển sang gói dự phòng',
};

export const TRIAL_EXPIRED_HINTS: Readonly<Record<TrialExpiredAction, string>> = {
  warn: 'Tenant vẫn làm việc bình thường, chỉ hiện cảnh báo hết hạn dùng thử.',
  block_create: 'Tenant vẫn xem được dữ liệu nhưng không tạo mới được cho tới khi nâng gói.',
  fallback_plan: 'Tự chuyển tenant sang gói dự phòng khi hết hạn dùng thử.',
};

/** Giá trị hiệu lực của cài đặt gói (đã gộp ghi đè của tenant lên mặc định hệ thống). */
export interface ResolvedPlanSettings {
  readonly warnPercent: number;
  readonly onTrialExpired: TrialExpiredPolicy;
  readonly fallbackPlanKey: string | null;
}

/** Cài đặt gói của một tenant để hiển thị: ghi đè riêng, mặc định hệ thống, và giá trị hiệu lực (suy từ `TenantLimitsAdminView`). */
export interface TenantPlanSettingsView {
  readonly override: TenantLimitSettingsOverride;
  readonly system: ResolvedPlanSettings;
  readonly effective: ResolvedPlanSettings;
}

export function tenantSettingsViewFrom(view: TenantLimitsAdminView, system: PlatformLimitSettings): TenantPlanSettingsView {
  return {
    override: view.settingsOverride,
    system: { warnPercent: system.warnPercent, onTrialExpired: system.onTrialExpired, fallbackPlanKey: system.fallbackPlanKey },
    effective: { warnPercent: view.warnPercent, onTrialExpired: view.onTrialExpired, fallbackPlanKey: view.fallbackPlanKey },
  };
}

/* ------------------------------------------------------------- nháp tenant */

export type TrialExpiredDraft = 'inherit' | TrialExpiredAction;

export interface TenantSettingsDraft {
  /** Số nguyên dạng chuẩn, rỗng = theo hệ thống. */
  readonly warnPercent: string;
  readonly onTrialExpired: TrialExpiredDraft;
  readonly fallbackPlanKey: string;
  readonly customLimitMessage: string;
}

export const MESSAGE_MAX_LENGTH = 500;

export function settingsDraftFrom(override: TenantLimitSettingsOverride | null | undefined): TenantSettingsDraft {
  return {
    warnPercent: override?.warnPercent === null || override?.warnPercent === undefined ? '' : String(override.warnPercent),
    onTrialExpired: override?.onTrialExpired ?? 'inherit',
    fallbackPlanKey: override?.fallbackPlanKey ?? '',
    customLimitMessage: override?.customLimitMessage ?? '',
  };
}

export function sameSettingsDraft(a: TenantSettingsDraft, b: TenantSettingsDraft): boolean {
  return (
    a.warnPercent === b.warnPercent &&
    a.onTrialExpired === b.onTrialExpired &&
    (a.onTrialExpired !== 'fallback_plan' || a.fallbackPlanKey === b.fallbackPlanKey) &&
    a.customLimitMessage.trim() === b.customLimitMessage.trim()
  );
}

/** Ngưỡng cảnh báo hợp lệ: số nguyên từ 1 đến 100. */
export function parseWarnPercent(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return value >= 1 && value <= 100 ? value : null;
}

export function validateSettingsDraft(draft: TenantSettingsDraft): string | null {
  if (draft.warnPercent.trim() !== '' && parseWarnPercent(draft.warnPercent) === null) {
    return 'Ngưỡng cảnh báo phải là số nguyên từ 1 đến 100.';
  }
  if (draft.onTrialExpired === 'fallback_plan' && draft.fallbackPlanKey === '') {
    return 'Chọn gói dự phòng cho trường hợp hết hạn dùng thử.';
  }
  if (draft.customLimitMessage.trim().length > MESSAGE_MAX_LENGTH) {
    return `Lời nhắn tối đa ${MESSAGE_MAX_LENGTH} ký tự.`;
  }
  return null;
}

export function settingsDraftToRequest(draft: TenantSettingsDraft): SetTenantLimitSettingsRequest {
  return {
    warnPercent: draft.warnPercent.trim() === '' ? null : parseWarnPercent(draft.warnPercent),
    onTrialExpired: draft.onTrialExpired === 'inherit' ? null : draft.onTrialExpired,
    fallbackPlanKey: draft.onTrialExpired === 'fallback_plan' ? draft.fallbackPlanKey || null : null,
    customLimitMessage: draft.customLimitMessage.trim() === '' ? null : draft.customLimitMessage.trim(),
  };
}

/** Nguồn của một giá trị cài đặt: có ghi đè của tenant hay lấy mặc định hệ thống. */
export function settingSource(overrideValue: unknown): 'override' | 'system' {
  return overrideValue === null || overrideValue === undefined || overrideValue === '' ? 'system' : 'override';
}

export const SETTING_SOURCE_LABELS = { override: 'Ghi đè của tenant', system: 'Mặc định hệ thống' } as const;

/** Mô tả hành vi hết dùng thử, kèm tên gói dự phòng. */
export function describeTrialExpired(
  action: TrialExpiredAction,
  fallbackPlanKey: string | null,
  planName: (key: string) => string,
): string {
  if (action === 'fallback_plan') {
    return fallbackPlanKey ? `${TRIAL_EXPIRED_LABELS[action]}: ${planName(fallbackPlanKey)}` : `${TRIAL_EXPIRED_LABELS[action]} (chưa chọn gói)`;
  }
  return TRIAL_EXPIRED_LABELS[action];
}

/* -------------------------------------------------------- mặc định hệ thống */

export interface SystemDefaultsDraft {
  readonly plan: PlanDraft;
  readonly warnPercent: string;
  readonly onTrialExpired: TrialExpiredAction;
  readonly fallbackPlanKey: string;
}

/** Dòng nào đang tuỳ chỉnh (`isCustom`) thì vào nháp; dòng theo danh mục để `unset`. */
export function systemDefaultsDraftFrom(defaults: PlatformLimitDefaults): SystemDefaultsDraft {
  const limits: Record<string, PlanDraft['limits'][string]> = {};
  for (const limit of defaults.resources) {
    if (!limit.isCustom) continue;
    limits[limit.resourceKey] = {
      mode: limit.mode,
      limitValue: limit.mode === 'limited' && limit.limitValue !== null ? String(limit.limitValue) : '',
      enforcement: limit.enforcement,
      overageUnitPrice: limit.overageUnitPrice === null ? '' : String(limit.overageUnitPrice),
    };
  }
  const features: Record<string, PlanDraft['features'][string]> = {};
  for (const feature of defaults.features) {
    if (feature.isCustom) features[feature.featureKey] = feature.enabled ? 'on' : 'off';
  }
  return {
    plan: { key: 'defaults', modules: [], name: 'defaults', description: '', status: 'active', limits, features },
    warnPercent: String(defaults.settings.warnPercent),
    onTrialExpired: defaults.settings.onTrialExpired,
    fallbackPlanKey: defaults.settings.fallbackPlanKey ?? '',
  };
}

export function validateSystemDefaultsDraft(draft: SystemDefaultsDraft): string | null {
  const planError = validatePlanDraft(draft.plan);
  if (planError) return planError;
  if (parseWarnPercent(draft.warnPercent) === null) return 'Ngưỡng cảnh báo phải là số nguyên từ 1 đến 100.';
  if (draft.onTrialExpired === 'fallback_plan' && draft.fallbackPlanKey === '') return 'Chọn gói dự phòng.';
  return null;
}

/**
 * Thân `PUT /limits/defaults`: dòng có trong nháp thì ghi, dòng đang tuỳ chỉnh mà nháp bỏ trống thì `reset: true`
 * (về hằng khởi tạo của danh mục). Dòng chưa từng tuỳ chỉnh và vẫn để trống thì không gửi.
 */
export function systemDefaultsDraftToRequest(draft: SystemDefaultsDraft, saved: PlatformLimitDefaults): SetPlatformLimitDefaultsRequest {
  const { limits, features } = planDraftToRequest(draft.plan);
  const resources: NonNullable<SetPlatformLimitDefaultsRequest['resources']>[number][] = [...limits];
  for (const row of saved.resources) {
    if (row.isCustom && !limits.some((limit) => limit.resourceKey === row.resourceKey)) {
      resources.push({ resourceKey: row.resourceKey, reset: true });
    }
  }
  const featureRows: NonNullable<SetPlatformLimitDefaultsRequest['features']>[number][] = [...features];
  for (const row of saved.features) {
    if (row.isCustom && !features.some((feature) => feature.featureKey === row.featureKey)) {
      featureRows.push({ featureKey: row.featureKey, reset: true });
    }
  }
  return {
    resources,
    features: featureRows,
    settings: {
      warnPercent: parseWarnPercent(draft.warnPercent) ?? 80,
      onTrialExpired: draft.onTrialExpired,
      fallbackPlanKey: draft.onTrialExpired === 'fallback_plan' ? draft.fallbackPlanKey || null : null,
    },
  };
}
