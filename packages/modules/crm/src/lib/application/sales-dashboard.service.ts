import {
  DASHBOARD_LIST_LIMIT,
  DASHBOARD_PERIODS,
  type DashboardQuery,
  type DashboardScopeLevel,
  type SalesDashboard,
} from '@enterprise-platform/contracts-crm';
import { buildTrend, metric, rate, resolveDashboardRange } from '../domain/dashboard.js';
import { optionalEnum } from '../domain/fields.js';
import { roundVnd } from '../domain/pricing-engine.js';
import { addDays } from '../domain/receivables.js';
import { percentOf, salesFigures } from '../domain/sales-report.js';
import type { SalesSettingsStore } from './contract-store.port.js';
import { canViewQuoteCost } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import type { CrmDataScope, CrmDataScopeService } from './data-scope.js';
import { vietnamToday } from './pricing.service.js';
import type { DashboardPeriodFigures, SalesDashboardStore } from './sales-dashboard-store.port.js';

/** Mức phạm vi để giao diện ghi rõ con số đang nói về ai. */
export function dashboardScopeLevel(scope: CrmDataScope): DashboardScopeLevel {
  if (scope.kind === 'all') return 'all';
  return scope.userIds.length > 1 ? 'team' : 'mine';
}

/**
 * Mở được Tổng quan không có nghĩa là được xem lợi nhuận (`crm.quote.cost.read`) và công nợ (`crm.receivable.read`): hai nhóm này
 * có quyền riêng. Trường bị che được BỎ khỏi câu trả lời (giao diện bỏ thẻ, cột tương ứng); danh sách công nợ quá hạn trả rỗng.
 */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export function maskDashboard(dashboard: SalesDashboard, allow: { cost: boolean; receivables: boolean }): SalesDashboard {
  if (allow.cost && allow.receivables) return dashboard;
  const kpis: Mutable<SalesDashboard['kpis']> = { ...dashboard.kpis };
  if (!allow.cost) {
    delete kpis.profit;
    delete kpis.marginPercent;
  }
  if (!allow.receivables) delete kpis.receivables;
  const withoutProfit = <T extends { profit?: number }>(rows: readonly T[]): T[] =>
    allow.cost
      ? [...rows]
      : rows.map((row) => {
          const copy: Mutable<T> = { ...row };
          delete copy.profit;
          return copy;
        });
  return {
    ...dashboard,
    kpis,
    topCustomers: withoutProfit(dashboard.topCustomers),
    topProducts: withoutProfit(dashboard.topProducts),
    attention: allow.receivables ? dashboard.attention : { ...dashboard.attention, overdueReceivables: { total: 0, items: [] } },
  };
}

/**
 * Dashboard Tổng quan của Bán hàng. Chỉ cần `crm.read` (guard đã kiểm), nhưng
 * mọi con số đi qua phạm vi dữ liệu của người xem (của tôi, cấp dưới, toàn bộ);
 * không có tham số nào mở rộng phạm vi.
 */
export class SalesDashboardService {
  constructor(
    private readonly store: SalesDashboardStore,
    private readonly scopes: Pick<CrmDataScopeService, 'resolve'>,
    private readonly settings: Pick<SalesSettingsStore, 'contractExpiringDays'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async dashboard(actor: CrmActor, query: DashboardQuery): Promise<SalesDashboard> {
    const today = vietnamToday(this.now());
    const period = optionalEnum(query?.period, DASHBOARD_PERIODS, 'kỳ') ?? 'month';
    const { range, previous } = resolveDashboardRange(period, query?.from, query?.to, today);
    const scope = await this.scopes.resolve(actor);
    const tenantId = actor.tenantId;
    const contractExpiringDays = await this.settings.contractExpiringDays(tenantId);
    const filter = { today, expiringUntil: addDays(today, contractExpiringDays), limit: DASHBOARD_LIST_LIMIT };

    const [figures, daily, stages, topCustomers, topProducts, snapshot, late, quotes, contracts, activities, receivables] =
      await Promise.all([
        this.store.periodFigures(tenantId, scope, range, previous),
        this.store.dailyFigures(tenantId, scope, range),
        this.store.pipeline(tenantId, scope),
        this.store.topCustomers(tenantId, scope, range, DASHBOARD_LIST_LIMIT),
        this.store.topProducts(tenantId, scope, range, DASHBOARD_LIST_LIMIT),
        this.store.snapshot(tenantId, scope, today),
        this.store.lateDeliveries(tenantId, scope, filter),
        this.store.pendingQuotes(tenantId, scope, { userId: actor.userId, canApproveQuote: actor.canApproveQuote }, filter),
        this.store.expiringContracts(tenantId, scope, filter),
        this.store.dueActivities(tenantId, actor.userId, filter),
        this.store.overdueReceivables(tenantId, scope, filter),
      ]);

    const sales = (raw: DashboardPeriodFigures) =>
      salesFigures({ quantity: 0, revenue: raw.revenue, vatAmount: 0, costAmount: raw.costAmount, orderCount: raw.newOrders });
    const current = sales(figures.current);
    const before = sales(figures.previous);
    const winRate = (raw: DashboardPeriodFigures) => percentOf(raw.won, raw.won + raw.lost);
    // Phễu đã đủ dòng theo cấu hình luồng (kể cả giai đoạn 0 cơ hội), store trả đúng thứ tự.
    const pipeline = stages;

    const full: SalesDashboard = {
      period,
      range,
      previous,
      asOf: today,
      scope: dashboardScopeLevel(scope),
      kpis: {
        revenue: metric(current.revenue, before.revenue),
        profit: metric(current.profit, before.profit),
        marginPercent: rate(current.marginPercent, before.marginPercent),
        newOrders: metric(figures.current.newOrders, figures.previous.newOrders),
        winRate: { ...rate(winRate(figures.current), winRate(figures.previous)), won: figures.current.won, lost: figures.current.lost },
        pipeline: {
          count: pipeline.reduce((sum, row) => sum + row.count, 0),
          value: roundVnd(pipeline.reduce((sum, row) => sum + row.value, 0)),
          weightedValue: roundVnd(pipeline.reduce((sum, row) => sum + row.weightedValue, 0)),
        },
        receivables: {
          balance: roundVnd(snapshot.receivableBalance),
          overdue: roundVnd(snapshot.receivableOverdue),
          overdueCustomers: snapshot.overdueCustomers,
        },
        pendingQuotes: { count: snapshot.pendingQuotes, value: roundVnd(snapshot.pendingQuoteValue) },
      },
      trend: buildTrend(range, daily),
      pipeline,
      topCustomers,
      topProducts,
      attention: {
        lateDeliveries: late,
        pendingQuotes: quotes,
        expiringContracts: contracts,
        activities,
        overdueReceivables: receivables,
      },
      contractExpiringDays,
    };
    return maskDashboard(full, { cost: canViewQuoteCost(actor), receivables: actor.canReadReceivable === true || actor.isTenantAdmin });
  }
}
