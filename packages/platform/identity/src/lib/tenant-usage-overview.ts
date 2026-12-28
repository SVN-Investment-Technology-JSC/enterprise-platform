import type { createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  LIMIT_RESOURCES,
  limitState,
  type TenantBillingEstimate,
  type UsageOverview,
  type UsageOverviewTenant,
} from '@enterprise-platform/contracts-tenancy';
import { BadRequestException } from '@nestjs/common';
import { estimateBilling } from './tenant-limit-check.js';
import { resolveEffectiveLimits, trialDaysLeft, type TenantLimitsService } from './tenant-limits.js';
import { type TenantUsageService, vietnamMonth } from './tenant-usage.js';

type Pool = ReturnType<typeof createPostgresPool>;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface UsageOverviewOptions {
  /** Số tenant đếm cùng lúc (không làm nặng DB tenant). */
  readonly concurrency?: number;
  /** Thời gian tối đa cho một tenant. */
  readonly tenantTimeoutMs?: number;
  /** Giữ nguyên kết quả cả tổng quan. */
  readonly cacheMs?: number;
}

/**
 * Tổng hợp mức dùng và ước tính phí của mọi tenant đang hoạt động cho các trang "Phí dịch vụ" và "Sử dụng & cảnh báo".
 * Đếm tuần tự theo nhóm nhỏ (mặc định 3 tenant cùng lúc), mỗi tenant tối đa 5 giây (lỗi thì trả `resources` rỗng kèm `error`),
 * cache 60 giây. Tháng quá khứ: tài nguyên theo tháng đếm theo tháng đó; tài nguyên tổng vẫn đếm ở hiện tại.
 */
export class UsageOverviewService {
  private readonly cache = new Map<string, { readonly at: number; readonly value: Promise<UsageOverview> }>();
  private readonly concurrency: number;
  private readonly tenantTimeoutMs: number;
  private readonly cacheMs: number;

  constructor(
    private readonly pool: Pool,
    private readonly limits: TenantLimitsService,
    private readonly usage: TenantUsageService,
    private readonly clock: () => Date = () => new Date(),
    options: UsageOverviewOptions = {},
  ) {
    this.concurrency = options.concurrency ?? 3;
    this.tenantTimeoutMs = options.tenantTimeoutMs ?? 5_000;
    this.cacheMs = options.cacheMs ?? 60_000;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  /** `month` dạng YYYY-MM (giờ Việt Nam), mặc định tháng hiện tại; không được ở tương lai. */
  overview(month?: string): Promise<UsageOverview> {
    const now = this.clock();
    const current = vietnamMonth(now);
    let at = now;
    if (month !== undefined && month !== '') {
      const match = MONTH.exec(month);
      if (!match) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Tháng phải có dạng YYYY-MM.' });
      if (month > current.key) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Không xem được tháng ở tương lai.' });
      if (month !== current.key) at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 15));
    }
    const periodKey = vietnamMonth(at).key;
    const cached = this.cache.get(periodKey);
    if (cached && now.getTime() - cached.at < this.cacheMs) return cached.value;
    const value = this.build(periodKey, at, periodKey !== current.key);
    this.cache.set(periodKey, { at: now.getTime(), value });
    value.catch(() => {
      if (this.cache.get(periodKey)?.value === value) this.cache.delete(periodKey);
    });
    return value;
  }

  private async build(periodKey: string, at: Date, past: boolean): Promise<UsageOverview> {
    const tenants = await this.pool.query<{ id: string; slug: string; name: string; status: string }>(
      `SELECT id, slug, name, status FROM tenancy_schema.tenants t WHERE status = 'active' AND coalesce(to_jsonb(t)->>'system_kind', '') = '' ORDER BY name, slug`,
    );
    const results: UsageOverviewTenant[] = new Array(tenants.rows.length);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= tenants.rows.length) return;
        results[index] = await this.tenant(tenants.rows[index], periodKey, at);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(this.concurrency, tenants.rows.length)) }, worker));
    return {
      periodKey,
      note: past
        ? 'Tháng đã qua: tài nguyên theo tháng đếm theo tháng này; tài nguyên tổng (người dùng, quy trình, dự án đang có) đếm ở thời điểm hiện tại.'
        : null,
      generatedAt: this.clock().toISOString(),
      tenants: results,
    };
  }

  private async tenant(
    row: { id: string; slug: string; name: string; status: string },
    periodKey: string,
    at: Date,
  ): Promise<UsageOverviewTenant> {
    const empty = (error: string): UsageOverviewTenant => ({
      tenantId: row.id,
      slug: row.slug,
      name: row.name,
      status: row.status,
      planKey: null,
      planName: null,
      subscriptionState: 'none',
      trialEndsAt: null,
      daysLeft: null,
      resources: [],
      estimate: emptyEstimate(periodKey),
      error,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.measure(row, at),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Quá thời gian đếm mức dùng của công ty này.')), this.tenantTimeoutMs);
        }),
      ]);
    } catch (error) {
      return empty((error as Error).message || 'Không đếm được mức dùng.');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async measure(row: { id: string; slug: string; name: string; status: string }, at: Date): Promise<UsageOverviewTenant> {
    const snapshot = await this.limits.snapshot(row.id);
    if (!snapshot) throw new Error('Không tìm thấy công ty.');
    const effective = resolveEffectiveLimits(snapshot);
    const resources: UsageOverviewTenant['resources'][number][] = [];
    const used = new Map<string, number>();
    for (const definition of LIMIT_RESOURCES) {
      if (!definition.enforced) continue;
      const limit = effective.find((item) => item.resourceKey === definition.key);
      if (!limit) continue;
      const value = (await this.usage.usage(row.id, definition.key, at)).used;
      used.set(definition.key, value);
      resources.push({
        resourceKey: definition.key,
        used: value,
        overage: limit.mode === 'limited' && limit.limitValue !== null ? Math.max(0, value - limit.limitValue) : 0,
        limitValue: limit.limitValue,
        mode: limit.mode,
        state: limitState(value, limit, snapshot.policy.warnPercent),
      });
    }
    return {
      tenantId: row.id,
      slug: row.slug,
      name: row.name,
      status: row.status,
      planKey: snapshot.subscription.planKey,
      planName: snapshot.subscription.planName,
      subscriptionState: snapshot.policy.subscriptionState,
      trialEndsAt: snapshot.subscription.trialEndsAt,
      daysLeft: trialDaysLeft(snapshot.subscription.trialEndsAt, snapshot.now),
      resources,
      estimate: estimateBilling({ now: at, addons: snapshot.allAddons, limits: effective, usedByResource: used }),
    };
  }
}

function emptyEstimate(periodKey: string): TenantBillingEstimate {
  return { periodKey, currency: 'VND', addonTotal: 0, overageTotal: 0, total: 0, lines: [] };
}
