import {
  limitFeature,
  limitResource,
  limitState,
  LIMIT_WARN_PERCENT,
  type TenantLimitUsage,
  type TenantOwnLimitsView,
} from '@enterprise-platform/contracts-tenancy';

type OwnResource = TenantOwnLimitsView['resources'][number];
type OwnFeature = TenantOwnLimitsView['features'][number];

export type LimitTone = TenantLimitUsage['state'];

export interface PlanResourceRow {
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  readonly monthly: boolean;
  readonly mode: OwnResource['mode'];
  readonly used: number;
  readonly limitValue: number | null;
  readonly tone: LimitTone;
  /** 0 đến 100; `null` khi không giới hạn (không vẽ thanh tiến độ theo tỷ lệ). */
  readonly percent: number | null;
  readonly usedText: string;
  readonly limitText: string;
}

export type PlanSortKey = 'label' | 'percent' | 'used';
export type SortDirection = 'asc' | 'desc';

/** Số kiểu Việt Nam, tối đa 2 chữ số thập phân (dung lượng GB có thể lẻ). */
export function formatAmount(value: number): string {
  return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(value);
}

/**
 * Hiện dòng này cho tenant không? Ẩn tài nguyên chưa áp dụng (khai báo trước, chưa có chỗ chặn thật) trừ khi super admin
 * đã đặt hạn mức cho nó. Khoá lạ (ngoài danh mục) thì cứ hiện.
 */
export function isResourceVisible(resource: Pick<OwnResource, 'resourceKey' | 'mode'>): boolean {
  const definition = limitResource(resource.resourceKey);
  if (!definition) return true;
  return definition.enforced || resource.mode !== 'unlimited';
}

export function isFeatureVisible(feature: Pick<OwnFeature, 'featureKey'>): boolean {
  const definition = limitFeature(feature.featureKey);
  return definition ? definition.enforced : true;
}

/** Trạng thái tính lại từ số liệu (nguồn: hàm của hợp đồng); chế độ chặn luôn là "hết". */
export function resourceTone(resource: Pick<OwnResource, 'mode' | 'limitValue' | 'used'>): LimitTone {
  if (resource.mode === 'blocked') return 'exceeded';
  return limitState(resource.used, { mode: resource.mode, limitValue: resource.limitValue });
}

export function usagePercent(resource: Pick<OwnResource, 'mode' | 'limitValue' | 'used'>): number | null {
  if (resource.mode === 'unlimited' || resource.limitValue === null) return null;
  if (resource.mode === 'blocked' || resource.limitValue <= 0) return 100;
  return Math.min(100, Math.max(0, Math.round((resource.used / resource.limitValue) * 100)));
}

export function toResourceRow(resource: OwnResource): PlanResourceRow {
  const tone = resourceTone(resource);
  const unlimited = tone === 'unlimited';
  return {
    key: resource.resourceKey,
    label: resource.label,
    unit: resource.unit,
    monthly: resource.period === 'monthly',
    mode: resource.mode,
    used: resource.used,
    limitValue: unlimited ? null : resource.limitValue,
    tone,
    percent: usagePercent(resource),
    usedText: formatAmount(resource.used),
    limitText: unlimited ? 'Không giới hạn' : resource.mode === 'blocked' ? 'Không được dùng' : formatAmount(resource.limitValue ?? 0),
  };
}

export function toResourceRows(view: Pick<TenantOwnLimitsView, 'resources'>): PlanResourceRow[] {
  return view.resources.filter(isResourceVisible).map(toResourceRow);
}

export function visibleFeatures(view: Pick<TenantOwnLimitsView, 'features'>): readonly OwnFeature[] {
  return view.features.filter(isFeatureVisible);
}

/** Tài nguyên từ 80% trở lên hoặc đã hết (chỉ những dòng tenant nhìn thấy). */
export function planAlerts(view: Pick<TenantOwnLimitsView, 'resources'>): PlanResourceRow[] {
  return toResourceRows(view).filter((row) => row.tone === 'warning' || row.tone === 'exceeded');
}

/** Câu tóm tắt cho dải cảnh báo; `null` khi không có gì cần cảnh báo. */
export function alertSummary(alerts: readonly PlanResourceRow[]): { readonly text: string; readonly severe: boolean } | null {
  if (alerts.length === 0) return null;
  const severe = alerts.some((row) => row.tone === 'exceeded');
  const parts = alerts.slice(0, 3).map((row) => {
    if (row.mode === 'blocked') return `${row.label}: không được dùng`;
    return `${row.label}: ${row.usedText}/${row.limitText}${row.monthly ? ' (tháng này)' : ''}`;
  });
  const more = alerts.length > 3 ? `; còn ${alerts.length - 3} mục khác` : '';
  const lead = severe ? 'Đã hết hạn mức' : `Sắp hết hạn mức (từ ${LIMIT_WARN_PERCENT}%)`;
  return { text: `${lead} - ${parts.join('; ')}${more}.`, severe };
}

/** Số ngày dùng thử còn lại (làm tròn lên); `null` nếu không có hạn dùng thử; `0` nếu đã hết. */
export function trialDaysLeft(trialEndsAt: string | null, now: Date = new Date()): number | null {
  if (!trialEndsAt) return null;
  const end = new Date(trialEndsAt).getTime();
  if (Number.isNaN(end)) return null;
  const diff = end - now.getTime();
  if (diff <= 0) return 0;
  return Math.ceil(diff / 86_400_000);
}

export function trialText(trialEndsAt: string | null, now: Date = new Date(), daysLeft?: number | null): string | null {
  // Ưu tiên số ngày do máy chủ tính (cùng một đồng hồ cho mọi nơi hiển thị).
  const days = daysLeft !== undefined && daysLeft !== null ? daysLeft : trialDaysLeft(trialEndsAt, now);
  if (days === null) return null;
  if (days === 0) return 'Đã hết hạn dùng thử';
  return `Dùng thử còn ${days} ngày`;
}

export function sortRows(rows: readonly PlanResourceRow[], key: PlanSortKey, direction: SortDirection): PlanResourceRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  const value = (row: PlanResourceRow): number | string => {
    // Không giới hạn xếp cuối khi tăng dần, đầu khi giảm dần (coi như vô cực).
    if (key === 'percent') return row.percent ?? Number.POSITIVE_INFINITY;
    if (key === 'used') return row.used;
    return row.label;
  };
  return [...rows].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (typeof left === 'string' && typeof right === 'string') return left.localeCompare(right, 'vi') * factor;
    return ((left as number) - (right as number)) * factor || a.label.localeCompare(b.label, 'vi');
  });
}

export const TRIAL_EXPIRED_NOTICE =
  'Thời gian dùng thử của công ty đã kết thúc. Hệ thống vẫn dùng được bình thường; hãy liên hệ quản trị để chuyển sang gói chính thức.';

export interface PlanBannerItem {
  readonly id: 'trial_expired' | 'limits';
  readonly text: string;
  readonly severe: boolean;
}

/** Các dải cảnh báo ở Trang chủ quản trị: hết dùng thử và/hoặc tài nguyên từ 80% hoặc đã hết. Rỗng thì không hiện gì. */
export function planBannerItems(
  view: Pick<TenantOwnLimitsView, 'resources'> & Partial<Pick<TenantOwnLimitsView, 'subscriptionState'>>,
): PlanBannerItem[] {
  const items: PlanBannerItem[] = [];
  if (view.subscriptionState === 'trial_expired') items.push({ id: 'trial_expired', text: TRIAL_EXPIRED_NOTICE, severe: true });
  const summary = alertSummary(planAlerts(view));
  if (summary) items.push({ id: 'limits', text: summary.text, severe: summary.severe });
  return items;
}
