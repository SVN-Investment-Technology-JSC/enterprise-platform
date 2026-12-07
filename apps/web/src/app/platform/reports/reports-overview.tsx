'use client';

import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { fetchUsageOverview } from '../limits/limits-api';
import { Badge, ErrorNote, Spinner } from '../limits/limits-controls';
import { formatNumber } from '../limits/limits-model';
import { ResizableTable, type GridColumn } from '../limits/resizable-table';
import {
  alertRows,
  monthOptions,
  overviewResourceLabel,
  summarizeOverview,
  topTenantsBy,
  type AlertRow,
  type TopRow,
  type UsageOverview,
} from '../limits/usage-overview-model';

function TenantLink({ id, name }: { id: string; name: string }) {
  return (
    <Link className="font-semibold text-blue-700 hover:underline" href={`/platform/tenants/${id}?tab=limits` as never}>
      {name}
    </Link>
  );
}

function SummaryCard({ label, value, tone }: { label: string; value: number; tone?: 'amber' | 'red' }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-sm text-slate-500">{label}</p>
      <p className={cn('mt-1 text-3xl font-bold', tone === 'red' && value > 0 ? 'text-red-700' : tone === 'amber' && value > 0 ? 'text-amber-700' : 'text-slate-900')}>
        {formatNumber(value)}
      </p>
    </div>
  );
}

function alertSort(row: AlertRow, key: string): string | number | null {
  switch (key) {
    case 'tenant':
      return row.tenantName;
    case 'resource':
      return overviewResourceLabel(row.resourceKey);
    case 'used':
      return row.percent;
    case 'state':
      return row.state;
    default:
      return null;
  }
}

function topSort(row: TopRow, key: string): string | number | null {
  return key === 'tenant' ? row.name : row.used;
}

function TopTable({ title, rows, unit, tableId }: { title: string; rows: TopRow[]; unit: string; tableId: string }) {
  const groups = useMemo(() => [{ key: 'all', label: '', items: rows }], [rows]);
  const columns = useMemo<GridColumn<TopRow>[]>(
    () => [
      { key: 'tenant', title: 'Tenant', width: 240, render: (row) => <TenantLink id={row.tenantId} name={row.name} /> },
      {
        key: 'used',
        title: `Đang dùng (${unit})`,
        width: 200,
        align: 'right',
        render: (row) => (
          <span>
            <strong className="text-slate-900">{formatNumber(row.used)}</strong>
            {row.limitValue !== null ? <span className="text-slate-500"> / {formatNumber(row.limitValue)}</span> : null}
          </span>
        ),
      },
    ],
    [unit],
  );
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <h2 className="border-b border-slate-200 px-5 py-3 text-base font-bold text-slate-900">{title}</h2>
      <ResizableTable
        aria-label={title}
        columns={columns}
        emptyText="Chưa có số liệu."
        groups={groups}
        rowKey={(row) => row.tenantId}
        sortValueOf={topSort}
        tableId={tableId}
      />
    </section>
  );
}

export function ReportsOverview() {
  const [overview, setOverview] = useState<UsageOverview>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      setOverview(await fetchUsageOverview(monthOptions()[0]));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được số liệu tổng hợp.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const tenants = overview?.tenants;
  const summary = useMemo(() => summarizeOverview(tenants ?? []), [tenants]);
  const alerts = useMemo(() => alertRows(tenants ?? []), [tenants]);
  const alertGroups = useMemo(() => [{ key: 'all', label: '', items: alerts }], [alerts]);
  const topStorage = useMemo(() => topTenantsBy(tenants ?? [], 'storage_gb'), [tenants]);
  const topUsers = useMemo(() => topTenantsBy(tenants ?? [], 'active_users'), [tenants]);

  const alertColumns = useMemo<GridColumn<AlertRow>[]>(
    () => [
      { key: 'tenant', title: 'Tenant', width: 260, render: (row) => <TenantLink id={row.tenantId} name={row.tenantName} /> },
      { key: 'resource', title: 'Tài nguyên', width: 260, render: (row) => overviewResourceLabel(row.resourceKey) },
      {
        key: 'used',
        title: 'Mức dùng',
        width: 240,
        render: (row) => (
          <div className="space-y-1">
            <div className="h-2 w-full max-w-48 overflow-hidden rounded-full bg-slate-100" role="presentation">
              <div className={cn('h-full rounded-full', row.state === 'exceeded' ? 'bg-red-500' : 'bg-amber-500')} style={{ width: `${Math.min(100, row.percent)}%` }} />
            </div>
            <p className="text-xs text-slate-600">
              {formatNumber(row.used)} / {formatNumber(row.limitValue ?? 0)} ({row.percent}%)
            </p>
          </div>
        ),
      },
      {
        key: 'state',
        title: 'Tình trạng',
        width: 140,
        render: (row) => (row.state === 'exceeded' ? <Badge tone="red">Đã vượt</Badge> : <Badge tone="amber">Sắp hết</Badge>),
      },
    ],
    [],
  );

  if (error && !overview) {
    return (
      <div className="space-y-3">
        <ErrorNote message={error} />
        <Button onClick={() => void load()} variant="outline">
          <RefreshCw />
          Thử lại
        </Button>
      </div>
    );
  }
  if (!overview) return <Spinner label="Đang tải số liệu sử dụng..." />;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard label="Số tenant" value={summary.tenantCount} />
        <SummaryCard label="Sắp hết dùng thử (trong 14 ngày)" tone="amber" value={summary.trialExpiringSoon} />
        <SummaryCard label="Đã hết hạn dùng thử" tone="red" value={summary.trialExpired} />
        <SummaryCard label="Vượt hoặc từ 80% hạn mức" tone="amber" value={summary.nearOrOverLimit} />
      </div>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <h2 className="border-b border-slate-200 px-5 py-3 text-base font-bold text-slate-900">Tenant đang vượt hoặc sắp vượt hạn mức</h2>
        <ResizableTable
          aria-label="Tenant đang vượt hoặc sắp vượt hạn mức"
          columns={alertColumns}
          emptyText="Không có tenant nào vượt hoặc sắp vượt hạn mức."
          groups={alertGroups}
          rowKey={(row) => row.id}
          sortValueOf={alertSort}
          tableId="platform.report-alerts"
        />
      </section>

      <div className="grid gap-6 xl:grid-cols-2">
        <TopTable rows={topStorage} tableId="platform.report-top-storage" title="Top tenant theo dung lượng" unit="GB" />
        <TopTable rows={topUsers} tableId="platform.report-top-users" title="Top tenant theo người dùng" unit="người dùng" />
      </div>
    </div>
  );
}
