'use client';

import { useEffect, useMemo, useState } from 'react';
import { SearchableSelect, formatDate } from '@enterprise-platform/shared-ui';
import type { HrmMyLeaveBalanceRow, HrmMyLeaveBalances } from '@enterprise-platform/contracts-hrm';
import { myLeaveApi } from '../../hrm-my-leave-api';
import { formatMyLeaveDays, myLeaveYearOptions } from '../../my-leave-model';
import { Notice } from '../comp-off/comp-off-kit';
import { SectionTitle, Stat } from './my-leave-kit';
import { SortableTable, type SortableColumn } from './sortable-table';

const COLUMNS: readonly SortableColumn<HrmMyLeaveBalanceRow>[] = [
  {
    key: 'type',
    label: 'Loại phép',
    width: 220,
    min: 120,
    sortValue: (r) => r.leaveTypeName,
    render: (r) => <span className="font-semibold text-slate-900">{r.leaveTypeName}</span>,
  },
  { key: 'opening', label: 'Tồn đầu năm', width: 110, align: 'right', sortValue: (r) => r.openingBalance, render: (r) => formatMyLeaveDays(r.openingBalance) },
  { key: 'accrued', label: 'Phát sinh', width: 110, align: 'right', sortValue: (r) => r.accrued, render: (r) => formatMyLeaveDays(r.accrued) },
  { key: 'adjusted', label: 'Điều chỉnh', width: 110, align: 'right', sortValue: (r) => r.adjusted, render: (r) => formatMyLeaveDays(r.adjusted, true) },
  { key: 'used', label: 'Đã dùng', width: 100, align: 'right', sortValue: (r) => r.used, render: (r) => formatMyLeaveDays(r.used) },
  { key: 'pending', label: 'Đang chờ duyệt', width: 130, align: 'right', sortValue: (r) => r.pending, render: (r) => formatMyLeaveDays(r.pending) },
  {
    key: 'remaining',
    label: 'Còn lại',
    width: 110,
    align: 'right',
    sortValue: (r) => r.remaining,
    render: (r) => <span className="font-bold text-slate-900">{formatMyLeaveDays(r.remaining)}</span>,
  },
];

/** Phép năm của chính mình theo năm: tóm tắt phép năm và từng loại phép có quỹ. */
export function MyAnnualLeavePanel() {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(String(currentYear));
  const [data, setData] = useState<HrmMyLeaveBalances | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const yearOptions = useMemo(() => myLeaveYearOptions(currentYear), [currentYear]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    myLeaveApi
      .balances(Number(year))
      .then((result) => live && setData(result))
      .catch((e: unknown) => {
        if (!live) return;
        setData(null);
        setError(e instanceof Error ? e.message : 'Không tải được phép năm của bạn.');
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [year]);

  const summary = data?.summary ?? null;
  return (
    <section aria-label="Phép năm" className="space-y-3" data-testid="my-annual-leave">
      <SectionTitle
        title="Phép năm"
        description="Số ngày phép của riêng bạn theo năm: tồn từ năm trước, phát sinh trong năm, đã dùng và còn lại."
        actions={
          <div className="w-40">
            <SearchableSelect
              height={36}
              value={year}
              onChange={(v) => setYear(v || String(currentYear))}
              options={yearOptions}
              clearable={false}
              placeholder="Chọn năm"
            />
          </div>
        }
      />
      {error ? <Notice tone="error">{error}</Notice> : null}
      {summary ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <Stat label="Tồn đầu năm" value={formatMyLeaveDays(summary.openingBalance)} hint="Phép chuyển từ năm trước" testId="leave-stat-opening" />
          <Stat label="Phát sinh trong năm" value={formatMyLeaveDays(summary.accrued)} testId="leave-stat-accrued" />
          <Stat label="Đã dùng" value={formatMyLeaveDays(summary.used)} testId="leave-stat-used" />
          <Stat label="Đang chờ duyệt" value={formatMyLeaveDays(summary.pending)} hint="Đơn nghỉ đã gửi, chưa duyệt" tone={summary.pending > 0 ? 'warn' : 'default'} testId="leave-stat-pending" />
          <Stat
            label="Còn lại"
            value={formatMyLeaveDays(summary.remaining)}
            tone="good"
            hint={summary.available !== summary.remaining ? `Dùng ngay được ${formatMyLeaveDays(summary.available)} ngày` : undefined}
            testId="leave-stat-remaining"
          />
          <Stat
            label="Phép bảo lưu"
            value={formatMyLeaveDays(summary.carryoverRemaining)}
            hint={
              summary.carryoverRemaining > 0 && summary.carryoverExpiryDate
                ? `Dùng trước ngày ${formatDate(summary.carryoverExpiryDate)}`
                : 'Không có phép bảo lưu'
            }
            tone={summary.carryoverRemaining > 0 ? 'warn' : 'default'}
            testId="leave-stat-carryover"
          />
        </div>
      ) : null}
      {!loading && !error && data && !summary ? (
        <Notice>Công ty chưa cấu hình loại phép năm áp dụng cho bạn trong năm {data.year}.</Notice>
      ) : null}
      <SortableTable
        label="Quỹ phép theo loại"
        testId="my-leave-balances"
        columns={COLUMNS}
        rows={data?.balances ?? []}
        rowKey={(r) => r.leaveTypeId}
        loading={loading}
        empty="Chưa có quỹ phép nào trong năm này."
      />
    </section>
  );
}
