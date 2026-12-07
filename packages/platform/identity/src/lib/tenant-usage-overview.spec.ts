import { BadRequestException } from '@nestjs/common';
import { resolveTenantPolicy, type TenantLimitsService, type TenantLimitsSnapshot } from './tenant-limits';
import { type TenantUsageService } from './tenant-usage';
import { UsageOverviewService } from './tenant-usage-overview';

const NOW = new Date('2026-12-07T03:00:00.000Z');

function snapshot(tenantId: string, patch: Partial<TenantLimitsSnapshot> = {}): TenantLimitsSnapshot {
  const subscription = { planId: null, planKey: 'startup', planName: 'Startup', status: 'active', trialEndsAt: null };
  return {
    tenantId,
    now: NOW,
    subscription,
    planKey: 'startup',
    planLimits: [{ resource_key: 'active_users', mode: 'limited', limit_value: 5, enforcement: 'soft', overage_unit_price: 1000, plan_key: 'startup' }],
    planFeatures: [],
    overrides: [],
    featureOverrides: [],
    addons: [],
    allAddons: [],
    systemLimitDefaults: [],
    systemFeatureDefaults: [],
    systemSettings: null,
    tenantSettings: null,
    policy: resolveTenantPolicy({ now: NOW, subscription }),
    ...patch,
  };
}

function build(tenants: { id: string; slug: string; name: string; status: string }[], options = {}) {
  const pool = { query: jest.fn(async () => ({ rows: tenants, rowCount: tenants.length })) };
  const snapshots = jest.fn(async (id: string) => snapshot(id));
  const usage = jest.fn(async (_id: string, key: string) => ({ used: key === 'active_users' ? 8 : 0, periodKey: null }));
  const service = new UsageOverviewService(
    pool as never,
    { snapshot: snapshots } as unknown as TenantLimitsService,
    { usage } as unknown as TenantUsageService,
    () => NOW,
    options,
  );
  return { service, pool, snapshots, usage };
}

const T = (n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, slug: `t${n}`, name: `Công ty ${n}`, status: 'active' });

describe('UsageOverviewService', () => {
  it('trả mức dùng, trạng thái và ước tính phí của từng tenant đang hoạt động', async () => {
    const { service, pool } = build([T(1), T(2)]);
    const overview = await service.overview();
    expect(String((pool.query.mock.calls[0] as unknown[])[0])).toContain("status = 'active'");
    expect(overview.periodKey).toBe('2026-12');
    expect(overview.note).toBeNull();
    expect(overview.tenants.map((tenant) => tenant.slug)).toEqual(['t1', 't2']);
    const users = overview.tenants[0].resources.find((item) => item.resourceKey === 'active_users');
    expect(users).toMatchObject({ used: 8, limitValue: 5, overage: 3, mode: 'limited', state: 'exceeded' });
    expect(overview.tenants[0]).toMatchObject({ planKey: 'startup', subscriptionState: 'active', daysLeft: null });
    expect(overview.tenants[0].estimate).toMatchObject({ periodKey: '2026-12', overageTotal: 3000, total: 3000 });
  });

  it('cache 60 giây toàn bộ kết quả', async () => {
    const { service, pool } = build([T(1)]);
    const first = await service.overview();
    expect(await service.overview('2026-12')).toBe(first);
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  it('tháng quá khứ: đếm theo tháng đó, kèm ghi chú; tháng sai hoặc tương lai bị từ chối', async () => {
    const { service, usage } = build([T(1)]);
    const past = await service.overview('2026-10');
    expect(past.periodKey).toBe('2026-10');
    expect(past.note).toContain('tài nguyên tổng');
    expect(usage.mock.calls.every((call) => { const at = (call as unknown[])[2]; return at instanceof Date && vietnamMonthKey(at) === '2026-10'; })).toBe(true);
    expect(() => service.overview('2027-01')).toThrow(BadRequestException);
    expect(() => service.overview('12-2026')).toThrow(BadRequestException);
  });

  it('tenant lỗi hoặc quá thời gian: resources rỗng kèm error, tenant khác vẫn có số liệu', async () => {
    const { service, snapshots } = build([T(1), T(2), T(3)], { tenantTimeoutMs: 20 });
    snapshots.mockImplementation(async (id: string) => {
      if (id.endsWith('1')) throw new Error('DB tenant hỏng');
      if (id.endsWith('2')) return new Promise<never>(() => undefined);
      return snapshot(id);
    });
    const overview = await service.overview();
    expect(overview.tenants[0]).toMatchObject({ resources: [], error: 'DB tenant hỏng' });
    expect(overview.tenants[1]).toMatchObject({ resources: [], error: expect.stringContaining('Quá thời gian') });
    expect(overview.tenants[2].resources.length).toBeGreaterThan(0);
    expect(overview.tenants[2].error).toBeUndefined();
  });

  it('đếm tối đa 3 tenant cùng lúc', async () => {
    const tenants = [1, 2, 3, 4, 5, 6, 7].map(T);
    const { service, snapshots } = build(tenants);
    let running = 0;
    let peak = 0;
    snapshots.mockImplementation(async (id: string) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return snapshot(id);
    });
    await service.overview();
    expect(peak).toBe(3);
  });
});

function vietnamMonthKey(date: Date): string {
  const local = new Date(date.getTime() + 7 * 3_600_000);
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
}
