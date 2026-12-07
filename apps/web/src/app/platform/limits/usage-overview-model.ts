/**
 * Dữ liệu tổng hợp cho trang "Phí dịch vụ" và "Sử dụng & cảnh báo" của super admin, từ
 * `GET /api/platform/v1/usage-overview?month=YYYY-MM`. Hình dạng là GIẢ ĐỊNH theo yêu cầu chủ sản phẩm; khi backend chốt trong
 * `tenant-limits-catalog.ts` thì đổi các kiểu dưới đây sang import từ `@enterprise-platform/contracts-tenancy`.
 */
import type { LimitMode, TenantBillingEstimate, TenantLimitUsage } from '@enterprise-platform/contracts-tenancy';
import { limitResource } from '@enterprise-platform/contracts-tenancy';
import type { SubscriptionState } from './support-contact-model';

export interface UsageOverviewResource {
  readonly resourceKey: string;
  readonly used: number;
  readonly limitValue: number | null;
  readonly mode: LimitMode;
  readonly state: TenantLimitUsage['state'];
}

export interface UsageOverviewTenant {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly planKey: string | null;
  readonly planName: string | null;
  readonly subscriptionState: SubscriptionState;
  readonly trialEndsAt: string | null;
  readonly daysLeft: number | null;
  readonly resources: readonly UsageOverviewResource[];
  readonly estimate: TenantBillingEstimate;
}

export interface UsageOverview {
  readonly periodKey: string;
  readonly tenants: readonly UsageOverviewTenant[];
}

/* ------------------------------------------------------------------ tháng */

/** Danh sách `count` tháng gần nhất (mới nhất trước), dạng `YYYY-MM`, theo giờ Việt Nam. */
export function monthOptions(now: Date = new Date(), count = 12): string[] {
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  let year = vn.getUTCFullYear();
  let month = vn.getUTCMonth() + 1;
  const result: string[] = [];
  for (let index = 0; index < count; index += 1) {
    result.push(`${year}-${String(month).padStart(2, '0')}`);
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return result;
}

/* -------------------------------------------------------------------- phí */

export interface BillingRow {
  readonly tenantId: string;
  readonly name: string;
  readonly planName: string | null;
  readonly state: SubscriptionState;
  readonly addonTotal: number;
  readonly overageTotal: number;
  readonly total: number;
}

export function billingRows(tenants: readonly UsageOverviewTenant[]): BillingRow[] {
  return tenants.map((tenant) => ({
    tenantId: tenant.tenantId,
    name: tenant.name,
    planName: tenant.planName,
    state: tenant.subscriptionState,
    addonTotal: tenant.estimate.addonTotal,
    overageTotal: tenant.estimate.overageTotal,
    total: tenant.estimate.total,
  }));
}

export function billingTotals(rows: readonly BillingRow[]): { addonTotal: number; overageTotal: number; total: number } {
  return rows.reduce(
    (sum, row) => ({
      addonTotal: sum.addonTotal + row.addonTotal,
      overageTotal: sum.overageTotal + row.overageTotal,
      total: sum.total + row.total,
    }),
    { addonTotal: 0, overageTotal: 0, total: 0 },
  );
}

export type StateFilter = 'all' | SubscriptionState;

export function filterBillingRows(rows: readonly BillingRow[], query: string, state: StateFilter): BillingRow[] {
  const needle = query.trim().toLocaleLowerCase('vi');
  return rows.filter(
    (row) =>
      (state === 'all' || row.state === state) &&
      (needle === '' || `${row.name} ${row.planName ?? ''}`.toLocaleLowerCase('vi').includes(needle)),
  );
}

export const STATE_FILTER_LABELS: Readonly<Record<StateFilter, string>> = {
  all: 'Tất cả trạng thái',
  active: 'Đang hoạt động',
  trial: 'Đang dùng thử',
  trial_expired: 'Hết hạn dùng thử',
  none: 'Chưa gắn gói',
};

export const STATE_TEXT: Readonly<Record<SubscriptionState, string>> = {
  active: 'Đang hoạt động',
  trial: 'Dùng thử',
  trial_expired: 'Hết hạn dùng thử',
  none: 'Chưa gắn gói',
};

const BOM = String.fromCharCode(0xfeff);

function csvCell(value: string | number | null): string {
  const text = value === null ? '' : String(value);
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Nội dung CSV (UTF-8, có BOM để Excel đọc đúng tiếng Việt), dấu phẩy ngăn cột. */
export function billingCsv(rows: readonly BillingRow[], periodKey: string): string {
  const header = ['Tenant', 'Gói', 'Trạng thái', `Phí mua thêm ${periodKey} (VND)`, `Phí vượt hạn mức ${periodKey} (VND)`, 'Tổng ước tính (VND)'];
  const lines = [header, ...rows.map((row) => [row.name, row.planName, STATE_TEXT[row.state], row.addonTotal, row.overageTotal, row.total])];
  return `${BOM}${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/* ------------------------------------------------------------ báo cáo */

export interface OverviewSummary {
  readonly tenantCount: number;
  /** Đang dùng thử và còn tối đa `windowDays` ngày. */
  readonly trialExpiringSoon: number;
  readonly trialExpired: number;
  /** Số tenant có ít nhất một tài nguyên từ ngưỡng cảnh báo trở lên (sắp hết hoặc đã vượt). */
  readonly nearOrOverLimit: number;
}

export function summarizeOverview(tenants: readonly UsageOverviewTenant[], windowDays = 14): OverviewSummary {
  return {
    tenantCount: tenants.length,
    trialExpiringSoon: tenants.filter(
      (tenant) => tenant.subscriptionState === 'trial' && tenant.daysLeft !== null && tenant.daysLeft <= windowDays,
    ).length,
    trialExpired: tenants.filter((tenant) => tenant.subscriptionState === 'trial_expired').length,
    nearOrOverLimit: tenants.filter((tenant) =>
      tenant.resources.some((resource) => resource.state === 'warning' || resource.state === 'exceeded'),
    ).length,
  };
}

export interface AlertRow {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly resourceKey: string;
  readonly used: number;
  readonly limitValue: number | null;
  readonly percent: number;
  readonly state: 'warning' | 'exceeded';
}

/** Mỗi dòng là một cặp (tenant, tài nguyên) đang sắp hết hoặc đã vượt; nặng nhất lên đầu. */
export function alertRows(tenants: readonly UsageOverviewTenant[]): AlertRow[] {
  const rows: AlertRow[] = [];
  for (const tenant of tenants) {
    for (const resource of tenant.resources) {
      if (resource.state !== 'warning' && resource.state !== 'exceeded') continue;
      const limit = resource.limitValue ?? 0;
      rows.push({
        id: `${tenant.tenantId}:${resource.resourceKey}`,
        tenantId: tenant.tenantId,
        tenantName: tenant.name,
        resourceKey: resource.resourceKey,
        used: resource.used,
        limitValue: resource.limitValue,
        percent: limit > 0 ? Math.round((resource.used / limit) * 100) : resource.used > 0 ? 100 : 100,
        state: resource.state,
      });
    }
  }
  return rows.sort((a, b) => b.percent - a.percent || a.tenantName.localeCompare(b.tenantName, 'vi'));
}

export interface TopRow {
  readonly tenantId: string;
  readonly name: string;
  readonly used: number;
  readonly limitValue: number | null;
}

/** Top tenant theo mức dùng một tài nguyên (bỏ tenant dùng 0). */
export function topTenantsBy(tenants: readonly UsageOverviewTenant[], resourceKey: string, count = 5): TopRow[] {
  const rows: TopRow[] = [];
  for (const tenant of tenants) {
    const resource = tenant.resources.find((item) => item.resourceKey === resourceKey);
    if (resource && resource.used > 0) {
      rows.push({ tenantId: tenant.tenantId, name: tenant.name, used: resource.used, limitValue: resource.limitValue });
    }
  }
  return rows.sort((a, b) => b.used - a.used).slice(0, count);
}

export function overviewResourceLabel(resourceKey: string): string {
  return limitResource(resourceKey)?.label ?? resourceKey;
}
