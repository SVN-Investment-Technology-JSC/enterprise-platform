'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Download, RefreshCw, Search } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fetchUsageOverview } from '../limits/limits-api';
import { Badge, ErrorNote, Spinner } from '../limits/limits-controls';
import { formatMoney, formatNumber, formatPeriodKey } from '../limits/limits-model';
import { ResizableTable, type GridColumn } from '../limits/resizable-table';
import { describeSubscriptionState } from '../limits/support-contact-model';
import {
  billingCsv,
  billingRows,
  billingTotals,
  filterBillingRows,
  monthOptions,
  STATE_FILTER_LABELS,
  type BillingRow,
  type StateFilter,
  type UsageOverview,
} from '../limits/usage-overview-model';

function sortValue(row: BillingRow, key: string): string | number | null {
  switch (key) {
    case 'name':
      return row.name;
    case 'plan':
      return row.planName;
    case 'state':
      return row.state;
    case 'addon':
      return row.addonTotal;
    case 'overage':
      return row.overageTotal;
    case 'total':
      return row.total;
    default:
      return null;
  }
}

export function BillingOverview() {
  const months = useMemo(() => monthOptions(), []);
  const [month, setMonth] = useState(months[0]);
  const [overview, setOverview] = useState<UsageOverview>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [state, setState] = useState<StateFilter>('all');
  // Trạng thái dùng thử cần ngày hết hạn để ghi "còn N ngày": giữ theo tenant.
  const trialEnds = useMemo(
    () => new Map((overview?.tenants ?? []).map((tenant) => [tenant.tenantId, tenant.trialEndsAt])),
    [overview],
  );

  const load = useCallback(async (target: string) => {
    setLoading(true);
    setError(undefined);
    try {
      setOverview(await fetchUsageOverview(target));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được số liệu phí.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(month);
  }, [load, month]);

  const rows = useMemo(() => billingRows(overview?.tenants ?? []), [overview]);
  const filtered = useMemo(() => filterBillingRows(rows, query, state), [rows, query, state]);
  const totals = useMemo(() => billingTotals(filtered), [filtered]);
  const groups = useMemo(() => [{ key: 'all', label: '', items: filtered }], [filtered]);

  const columns = useMemo<GridColumn<BillingRow>[]>(
    () => [
      {
        key: 'name',
        title: 'Tenant',
        width: 280,
        render: (row) => (
          <Link
            className="font-semibold text-blue-700 hover:underline"
            href={`/platform/tenants/${row.tenantId}?tab=limits` as never}
          >
            {row.name}
          </Link>
        ),
      },
      { key: 'plan', title: 'Gói', width: 180, render: (row) => row.planName ?? <span className="text-slate-400">Không gói</span> },
      {
        key: 'state',
        title: 'Trạng thái',
        width: 190,
        render: (row) => {
          const label = describeSubscriptionState(row.state, trialEnds.get(row.tenantId));
          return <Badge tone={label.tone}>{label.label}</Badge>;
        },
      },
      { key: 'addon', title: 'Phí mua thêm (đ)', width: 170, align: 'right', render: (row) => formatNumber(row.addonTotal) },
      { key: 'overage', title: 'Phí vượt hạn mức (đ)', width: 190, align: 'right', render: (row) => formatNumber(row.overageTotal) },
      {
        key: 'total',
        title: 'Tổng ước tính (đ)',
        width: 180,
        align: 'right',
        render: (row) => <span className="font-semibold text-slate-900">{formatNumber(row.total)}</span>,
      },
    ],
    [trialEnds],
  );

  function exportCsv() {
    const blob = new Blob([billingCsv(filtered, month)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `phi-dich-vu-${month}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <Input
            aria-label="Tìm tenant"
            className="h-9 border-slate-300 bg-white pl-9 text-sm"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Tìm theo tên tenant hoặc gói..."
            value={query}
          />
        </div>
        <div className="w-44">
          <SearchableSelect
            height={36}
            hideDropdownSearch
            onChange={(value) => setMonth(value)}
            options={months.map((value) => ({ value, label: `Tháng ${formatPeriodKey(value)}` }))}
            searchInDropdown
            value={month}
          />
        </div>
        <div className="w-52">
          <SearchableSelect
            height={36}
            hideDropdownSearch
            onChange={(value) => setState(value as StateFilter)}
            options={(Object.keys(STATE_FILTER_LABELS) as StateFilter[]).map((value) => ({ value, label: STATE_FILTER_LABELS[value] }))}
            searchInDropdown
            value={state}
          />
        </div>
        <Button className="ml-auto" disabled={filtered.length === 0} onClick={exportCsv} variant="outline">
          <Download />
          Xuất CSV
        </Button>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {loading && !overview ? <Spinner label="Đang tải phí dịch vụ..." /> : null}
        {error ? (
          <div className="space-y-3 p-5">
            <ErrorNote message={error} />
            <Button onClick={() => void load(month)} variant="outline">
              <RefreshCw />
              Thử lại
            </Button>
          </div>
        ) : null}
        {overview && !error ? (
          <>
            <ResizableTable
              aria-label="Phí dịch vụ theo tenant"
              columns={columns}
              emptyText={rows.length === 0 ? 'Chưa có tenant nào.' : 'Không có tenant nào khớp bộ lọc.'}
              groups={groups}
              rowKey={(row) => row.tenantId}
              sortValueOf={sortValue}
              tableId="platform.billing"
            />
            <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 bg-slate-50 px-5 py-4">
              <p className="max-w-lg text-xs text-slate-500">
                Số ước tính cho tháng {formatPeriodKey(overview.periodKey)}, chưa phải hoá đơn. Hệ thống chưa xuất hoá đơn; dùng số liệu
                này (hoặc tệp CSV) để lập hoá đơn bên ngoài.
              </p>
              <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
                <dt className="text-slate-600">Phí mua thêm</dt>
                <dd className="text-right font-medium">{formatMoney(totals.addonTotal)}</dd>
                <dt className="text-slate-600">Phí vượt hạn mức</dt>
                <dd className="text-right font-medium">{formatMoney(totals.overageTotal)}</dd>
                <dt className="font-bold text-slate-900">Tổng ước tính ({filtered.length} tenant)</dt>
                <dd className="text-right text-base font-bold text-slate-900">{formatMoney(totals.total)}</dd>
              </dl>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
