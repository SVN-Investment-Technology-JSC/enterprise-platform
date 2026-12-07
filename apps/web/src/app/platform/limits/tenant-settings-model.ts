/**
 * Cài đặt gói theo tenant và mặc định hệ thống: ngưỡng cảnh báo, hành vi khi hết dùng thử, lời nhắn khi bị chặn, liên hệ riêng.
 * Hình dạng dưới đây là GIẢ ĐỊNH theo yêu cầu của chủ sản phẩm (nhánh backend chưa chốt trong `tenant-limits-catalog.ts`);
 * khi backend commit thì đổi các kiểu này sang import từ `@enterprise-platform/contracts-tenancy`, chỗ gọi API ở `limits-api.ts`.
 */
import type { LimitEnforcementPolicy, LimitMode, PlanDetail } from '@enterprise-platform/contracts-tenancy';
import { planDraftToRequest, validatePlanDraft, type PlanDraft } from './limits-model';
import type { PlatformSupportContact } from './support-contact-model';

export type TrialExpiredAction = 'warn' | 'block_create' | 'fallback_plan';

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

/** Giá trị của riêng tenant; `null` = dùng của hệ thống. */
export interface TenantPlanSettings {
  readonly warnPercent: number | null;
  readonly onTrialExpired: TrialExpiredAction | null;
  readonly fallbackPlanKey: string | null;
  readonly customLimitMessage: string | null;
}

export interface ResolvedPlanSettings {
  readonly warnPercent: number;
  readonly onTrialExpired: TrialExpiredAction;
  readonly fallbackPlanKey: string | null;
}

export interface TenantPlanSettingsView {
  readonly override: TenantPlanSettings;
  readonly system: ResolvedPlanSettings;
  readonly effective: ResolvedPlanSettings;
}

export interface TenantContactView {
  /** Trường khác `null` là ghi đè riêng của tenant. */
  readonly override: PlatformSupportContact;
  readonly system: PlatformSupportContact;
  readonly effective: PlatformSupportContact;
}

export interface SystemLimitDefaults extends ResolvedPlanSettings {
  readonly limits: PlanDetail['limits'];
  readonly features: PlanDetail['features'];
}

export interface SaveSystemLimitDefaultsRequest {
  readonly limits: readonly {
    readonly resourceKey: string;
    readonly mode: LimitMode;
    readonly limitValue?: number | null;
    readonly enforcement?: LimitEnforcementPolicy;
    readonly overageUnitPrice?: number | null;
  }[];
  readonly features: readonly { readonly featureKey: string; readonly enabled: boolean }[];
  readonly warnPercent: number;
  readonly onTrialExpired: TrialExpiredAction;
  readonly fallbackPlanKey: string | null;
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

export function settingsDraftFrom(override: TenantPlanSettings | null | undefined): TenantSettingsDraft {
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

export function settingsDraftToRequest(draft: TenantSettingsDraft): TenantPlanSettings {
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

export function systemDefaultsDraftFrom(defaults: SystemLimitDefaults): SystemDefaultsDraft {
  const plan: PlanDraft = { key: 'defaults', modules: [], name: 'defaults', description: '', status: 'active', limits: {}, features: {} };
  const limits: Record<string, PlanDraft['limits'][string]> = {};
  for (const limit of defaults.limits) {
    limits[limit.resourceKey] = {
      mode: limit.mode,
      limitValue: limit.mode === 'limited' && limit.limitValue !== null ? String(limit.limitValue) : '',
      enforcement: limit.enforcement,
      overageUnitPrice: limit.overageUnitPrice === null ? '' : String(limit.overageUnitPrice),
    };
  }
  const features: Record<string, PlanDraft['features'][string]> = {};
  for (const feature of defaults.features) features[feature.featureKey] = feature.enabled ? 'on' : 'off';
  return {
    plan: { ...plan, limits, features },
    warnPercent: String(defaults.warnPercent),
    onTrialExpired: defaults.onTrialExpired,
    fallbackPlanKey: defaults.fallbackPlanKey ?? '',
  };
}

export function validateSystemDefaultsDraft(draft: SystemDefaultsDraft): string | null {
  const planError = validatePlanDraft(draft.plan);
  if (planError) return planError;
  if (parseWarnPercent(draft.warnPercent) === null) return 'Ngưỡng cảnh báo phải là số nguyên từ 1 đến 100.';
  if (draft.onTrialExpired === 'fallback_plan' && draft.fallbackPlanKey === '') return 'Chọn gói dự phòng.';
  return null;
}

export function systemDefaultsDraftToRequest(draft: SystemDefaultsDraft): SaveSystemLimitDefaultsRequest {
  const { limits, features } = planDraftToRequest(draft.plan);
  return {
    limits,
    features,
    warnPercent: parseWarnPercent(draft.warnPercent) ?? 80,
    onTrialExpired: draft.onTrialExpired,
    fallbackPlanKey: draft.onTrialExpired === 'fallback_plan' ? draft.fallbackPlanKey || null : null,
  };
}
