import {
  type EffectiveLimit,
  type LimitCheckResponse,
  type TenantBillingEstimate,
  limitBlockedMessage,
  limitExceededMessage,
  limitResource,
  trialExpiredMessage,
} from '@enterprise-platform/contracts-tenancy';
import type { AddonDetailRow } from './tenant-limits.js';
import { vietnamDate } from './tenant-limits.js';
import { vietnamMonth } from './tenant-usage.js';

/**
 * Trả lời "được thêm `adding` đơn vị không" từ hạn mức hiệu lực và mức đang dùng.
 *  - `unlimited`: luôn cho.
 *  - `blocked`: chặn mọi lần thêm (adding > 0) bất kể chế độ hard / soft.
 *  - `limited` + `hard`: chặn khi `used + adding` vượt hạn mức.
 *  - `limited` + `soft`: luôn cho, ghi nhận `overageAfter` (phần vượt sau khi thêm) để tính phí.
 */
export function evaluateLimitCheck(
  limit: EffectiveLimit,
  used: number,
  adding: number,
  options: { readonly trialBlocked?: boolean; readonly customMessage?: string | null } = {},
): LimitCheckResponse {
  const definition = limitResource(limit.resourceKey);
  const label = { label: definition?.label ?? limit.resourceKey, unit: definition?.unit ?? '', period: definition?.period ?? 'total' } as const;
  const base = { resourceKey: limit.resourceKey, limit, used, adding } as const;
  const refuse = (code: 'TENANT_LIMIT_EXCEEDED' | 'TENANT_TRIAL_EXPIRED', message: string, overageAfter = 0): LimitCheckResponse => ({
    ...base,
    allowed: false,
    overageAfter,
    code,
    message: withCustomMessage(message, options.customMessage),
  });

  // Hết dùng thử và tenant cấu hình `block_create`: chặn mọi lần tạo mới, kể cả tài nguyên không giới hạn.
  if (options.trialBlocked && adding > 0) return refuse('TENANT_TRIAL_EXPIRED', trialExpiredMessage());

  if (limit.mode === 'unlimited' || limit.limitValue === null) return { ...base, allowed: true, overageAfter: 0 };

  if (limit.mode === 'blocked') {
    if (adding <= 0) return { ...base, allowed: true, overageAfter: 0 };
    return refuse('TENANT_LIMIT_EXCEEDED', limitBlockedMessage(label));
  }

  const after = used + adding;
  const overageAfter = Math.max(0, after - limit.limitValue);
  if (overageAfter === 0 || limit.enforcement === 'soft') return { ...base, allowed: true, overageAfter };
  return refuse('TENANT_LIMIT_EXCEEDED', limitExceededMessage(label, limit.limitValue, used), overageAfter);
}

/** Nối văn bản super admin đặt riêng cho tenant vào thông báo chặn. */
export function withCustomMessage(message: string, custom: string | null | undefined): string {
  const extra = custom?.trim();
  return extra ? `${message} ${extra}` : message;
}

export interface BillingEstimateInput {
  readonly now: Date;
  readonly addons: readonly AddonDetailRow[];
  readonly limits: readonly EffectiveLimit[];
  /** Mức dùng đã đếm theo tài nguyên (chỉ cần với tài nguyên chế độ soft có đơn giá phần vượt). */
  readonly usedByResource: ReadonlyMap<string, number>;
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Ước tính phí tháng này (giờ Việt Nam):
 *  - gói mua thêm có đơn giá: `monthly` tính nếu còn hiệu lực ở bất kỳ ngày nào trong tháng; `once` tính ở tháng bắt đầu;
 *  - phần vượt ở chế độ `soft` có `overageUnitPrice`: (đang dùng - hạn mức đã gồm gói mua thêm) x đơn giá.
 */
export function estimateBilling(input: BillingEstimateInput): TenantBillingEstimate {
  const month = vietnamMonth(input.now);
  const firstDay = vietnamDate(month.start);
  const lastDay = vietnamDate(new Date(month.end.getTime() - 1));
  const lines: TenantBillingEstimate['lines'][number][] = [];

  for (const addon of input.addons) {
    if (addon.unit_price === null || addon.unit_price <= 0) continue;
    const startsInMonth = addon.starts_on >= firstDay && addon.starts_on <= lastDay;
    const activeInMonth = addon.starts_on <= lastDay && (addon.ends_on === null || addon.ends_on >= firstDay);
    if (addon.price_period === 'once' ? !startsInMonth : !activeInMonth) continue;
    lines.push({
      kind: 'addon',
      resourceKey: addon.resource_key,
      quantity: addon.amount,
      unitPrice: addon.unit_price,
      amount: money(addon.amount * addon.unit_price),
      note: addon.note,
    });
  }

  for (const limit of input.limits) {
    if (limit.mode !== 'limited' || limit.enforcement !== 'soft' || limit.limitValue === null) continue;
    if (limit.overageUnitPrice === null || limit.overageUnitPrice <= 0) continue;
    const overage = Math.max(0, (input.usedByResource.get(limit.resourceKey) ?? 0) - limit.limitValue);
    if (overage <= 0) continue;
    lines.push({
      kind: 'overage',
      resourceKey: limit.resourceKey,
      quantity: overage,
      unitPrice: limit.overageUnitPrice,
      amount: money(overage * limit.overageUnitPrice),
      note: null,
    });
  }

  const addonTotal = money(lines.filter((line) => line.kind === 'addon').reduce((sum, line) => sum + line.amount, 0));
  const overageTotal = money(lines.filter((line) => line.kind === 'overage').reduce((sum, line) => sum + line.amount, 0));
  return { periodKey: month.key, currency: 'VND', addonTotal, overageTotal, total: money(addonTotal + overageTotal), lines };
}
