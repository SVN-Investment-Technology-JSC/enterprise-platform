'use client';

import type { TenantEntitlementOverview } from '@enterprise-platform/contracts-tenancy';
import { useCallback, useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { TenantLimitsPanel } from '../../limits/tenant-limits-panel';
import { TenantEntitlements } from './tenant-entitlements';

export type TenantDetailTab = 'modules' | 'limits';

const TABS: readonly { readonly key: TenantDetailTab; readonly label: string }[] = [
  { key: 'modules', label: 'Modules' },
  { key: 'limits', label: 'Hạn mức & tính năng' },
];

/** Trang tenant có hai tab: quản lý module (có sẵn) và hạn mức, tính năng, gói mua thêm, ước tính phí. */
export function TenantDetailTabs({
  initialOverview,
  initialTab,
}: {
  initialOverview: TenantEntitlementOverview;
  initialTab: TenantDetailTab;
}) {
  const [tab, setTab] = useState<TenantDetailTab>(initialTab);
  // Tab hạn mức chỉ dựng khi mở lần đầu, sau đó giữ nguyên để không tải lại khi chuyển qua lại.
  const [limitsOpened, setLimitsOpened] = useState(initialTab === 'limits');
  const [overview, setOverview] = useState(initialOverview);
  const modules = useMemo(
    () =>
      overview.modules.map((module) => ({
        key: module.key,
        name: module.name,
        enabled: module.entitlementStatus === 'active' || module.entitlementStatus === 'provisioning',
      })),
    [overview.modules],
  );
  const handleOverview = useCallback((next: TenantEntitlementOverview) => setOverview(next), []);

  function select(next: TenantDetailTab) {
    setTab(next);
    if (next === 'limits') setLimitsOpened(true);
    const url = new URL(window.location.href);
    if (next === 'limits') url.searchParams.set('tab', 'limits');
    else url.searchParams.delete('tab');
    window.history.replaceState(null, '', url);
  }

  return (
    <div className="space-y-6">
      <div aria-label="Mục của tenant" className="flex gap-1 border-b border-slate-200" role="tablist">
        {TABS.map((item) => {
          const active = item.key === tab;
          return (
            <button
              aria-controls={`tenant-tab-${item.key}`}
              aria-selected={active}
              className={cn(
                '-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-blue-600/40 focus-visible:outline-none',
                active
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900',
              )}
              id={`tenant-tab-button-${item.key}`}
              key={item.key}
              onClick={() => select(item.key)}
              role="tab"
              type="button"
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div
        aria-labelledby="tenant-tab-button-modules"
        hidden={tab !== 'modules'}
        id="tenant-tab-modules"
        role="tabpanel"
      >
        <TenantEntitlements initialOverview={initialOverview} onOverviewChange={handleOverview} />
      </div>
      {limitsOpened ? (
        <div
          aria-labelledby="tenant-tab-button-limits"
          hidden={tab !== 'limits'}
          id="tenant-tab-limits"
          role="tabpanel"
        >
          <TenantLimitsPanel modules={modules} tenantId={overview.tenant.id} />
        </div>
      ) : null}
    </div>
  );
}
