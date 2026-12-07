import {
  alertRows,
  billingCsv,
  billingRows,
  billingTotals,
  filterBillingRows,
  monthOptions,
  summarizeOverview,
  topTenantsBy,
  type UsageOverviewTenant,
} from './usage-overview-model';

function tenant({ id, ...patch }: Partial<UsageOverviewTenant> & { id: string }): UsageOverviewTenant {
  return {
    tenantId: id,
    slug: id,
    status: 'active',
    name: patch.name ?? `Công ty ${id}`,
    planKey: 'a',
    planName: 'Gói A',
    subscriptionState: 'active',
    trialEndsAt: null,
    daysLeft: null,
    resources: [],
    estimate: { periodKey: '2026-12', currency: 'VND', addonTotal: 0, overageTotal: 0, total: 0, lines: [] },
    ...patch,
  };
}

const tenants: UsageOverviewTenant[] = [
  tenant({
    id: 't1',
    name: 'Savina',
    resources: [
      { resourceKey: 'active_users', used: 12, overage: 2, limitValue: 10, mode: 'limited', state: 'exceeded' },
      { resourceKey: 'storage_gb', used: 40, overage: 0, limitValue: 50, mode: 'limited', state: 'warning' },
    ],
    estimate: { periodKey: '2026-12', currency: 'VND', addonTotal: 250000, overageTotal: 100000, total: 350000, lines: [] },
  }),
  tenant({ id: 't2', name: 'An Phát', subscriptionState: 'trial', daysLeft: 5, resources: [{ resourceKey: 'active_users', used: 3, overage: 0, limitValue: 10, mode: 'limited', state: 'ok' }] }),
  tenant({ id: 't3', name: 'Khởi Nghiệp', subscriptionState: 'trial', daysLeft: 30 }),
  tenant({ id: 't4', name: 'Cũ', subscriptionState: 'trial_expired', planName: null }),
];

describe('tổng hợp', () => {
  it('đếm tenant theo tình trạng', () => {
    expect(summarizeOverview(tenants)).toEqual({ tenantCount: 4, trialExpiringSoon: 1, trialExpired: 1, nearOrOverLimit: 1 });
  });

  it('liệt kê tài nguyên sắp hết hoặc vượt, nặng nhất lên đầu', () => {
    const rows = alertRows(tenants);
    expect(rows.map((row) => `${row.tenantName}/${row.resourceKey}/${row.percent}/${row.state}`)).toEqual([
      'Savina/active_users/120/exceeded',
      'Savina/storage_gb/80/warning',
    ]);
  });

  it('top tenant theo mức dùng, bỏ tenant dùng 0', () => {
    expect(topTenantsBy(tenants, 'active_users').map((row) => row.name)).toEqual(['Savina', 'An Phát']);
    expect(topTenantsBy(tenants, 'storage_gb', 5)).toHaveLength(1);
    expect(topTenantsBy(tenants, 'active_users', 1)).toHaveLength(1);
  });
});

describe('phí dịch vụ', () => {
  it('cộng tổng và lọc theo tên, trạng thái', () => {
    const rows = billingRows(tenants);
    expect(billingTotals(rows)).toEqual({ addonTotal: 250000, overageTotal: 100000, total: 350000 });
    expect(filterBillingRows(rows, 'an phat', 'all')).toHaveLength(0);
    expect(filterBillingRows(rows, 'an phát', 'all')).toHaveLength(1);
    expect(filterBillingRows(rows, '', 'trial')).toHaveLength(2);
    expect(filterBillingRows(rows, 'gói a', 'trial_expired')).toHaveLength(0);
  });

  it('CSV có BOM, bọc dấu phẩy và dấu nháy', () => {
    const csv = billingCsv([{ tenantId: 'x', name: 'Công ty "A", B', planName: null, state: 'trial', addonTotal: 1000, overageTotal: 0, total: 1000 }], '2026-12');
    expect(csv.startsWith(`${String.fromCharCode(0xfeff)}Tenant,`)).toBe(true);
    expect(csv).toContain('"Công ty ""A"", B",,Dùng thử,1000,0,1000');
  });
});

describe('chọn tháng', () => {
  it('trả các tháng gần nhất theo giờ Việt Nam, qua năm', () => {
    expect(monthOptions(new Date('2027-01-15T00:00:00Z'), 3)).toEqual(['2027-01', '2026-12', '2026-11']);
    // 31/12 17:30 UTC đã là 01/01 giờ Việt Nam.
    expect(monthOptions(new Date('2026-12-31T17:30:00Z'), 1)).toEqual(['2027-01']);
  });
});
