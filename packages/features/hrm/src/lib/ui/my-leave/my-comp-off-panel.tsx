'use client';

import { useEffect, useState } from 'react';
import { formatDate } from '@enterprise-platform/shared-ui';
import type { HrmMyCompOff, HrmMyCompOffEntry, HrmMyCompOffLot } from '@enterprise-platform/contracts-hrm';
import { myLeaveApi } from '../../hrm-my-leave-api';
import { formatMyLeaveDays, myCompOffKindLabel, myCompOffLotStatus, myCompOffNote } from '../../my-leave-model';
import { Button } from '../button';
import { Notice } from '../comp-off/comp-off-kit';
import { SectionTitle, Stat } from './my-leave-kit';
import { SortableTable, type SortableColumn } from './sortable-table';

const PAGE_SIZE = 10;

const date = (iso: string | null) => (iso ? formatDate(iso) : 'Không thời hạn');

/** Quỹ nghỉ bù của chính mình: số dư, các lô theo hạn dùng và sổ giao dịch phân trang. */
export function MyCompOffPanel() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<HrmMyCompOff | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    myLeaveApi
      .compOff(page, PAGE_SIZE)
      .then((result) => live && setData(result))
      .catch((e: unknown) => {
        if (!live) return;
        setData(null);
        setError(e instanceof Error ? e.message : 'Không tải được quỹ nghỉ bù của bạn.');
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [page]);

  const asOf = data?.asOf ?? '';
  const lotColumns: readonly SortableColumn<HrmMyCompOffLot>[] = [
    { key: 'opened', label: 'Ngày nhận', width: 130, sortValue: (l) => l.openedOn, render: (l) => formatDate(l.openedOn) },
    { key: 'expires', label: 'Hạn dùng', width: 140, sortValue: (l) => l.expiresOn, render: (l) => date(l.expiresOn) },
    { key: 'granted', label: 'Đã nhận (ngày)', width: 130, align: 'right', sortValue: (l) => l.granted, render: (l) => formatMyLeaveDays(l.granted) },
    {
      key: 'remaining',
      label: 'Còn lại (ngày)',
      width: 130,
      align: 'right',
      sortValue: (l) => l.remaining,
      render: (l) => <span className="font-bold text-slate-900">{formatMyLeaveDays(l.remaining)}</span>,
    },
    { key: 'status', label: 'Tình trạng', width: 200, sortValue: (l) => myCompOffLotStatus(l, asOf), render: (l) => myCompOffLotStatus(l, asOf) },
  ];
  const entryColumns: readonly SortableColumn<HrmMyCompOffEntry>[] = [
    { key: 'date', label: 'Ngày', width: 120, sortValue: (e) => e.occurredOn, render: (e) => formatDate(e.occurredOn) },
    { key: 'kind', label: 'Giao dịch', width: 190, sortValue: (e) => myCompOffKindLabel(e), render: (e) => <span className="font-semibold text-slate-900">{myCompOffKindLabel(e)}</span> },
    {
      key: 'days',
      label: 'Số ngày',
      width: 100,
      align: 'right',
      sortValue: (e) => e.days,
      render: (e) => <span className={e.days < 0 ? 'font-bold text-red-700' : 'font-bold text-emerald-700'}>{formatMyLeaveDays(e.days, true)}</span>,
    },
    { key: 'expires', label: 'Hạn dùng của lô', width: 150, sortValue: (e) => e.expiresOn, render: (e) => (e.expiresOn ? formatDate(e.expiresOn) : '—') },
    { key: 'note', label: 'Ghi chú', width: 320, min: 140, sortValue: (e) => myCompOffNote(e), render: (e) => myCompOffNote(e) || '—' },
  ];

  const pagination = data?.pagination;
  const pageCount = pagination ? Math.max(1, Math.ceil(pagination.total / pagination.pageSize)) : 1;
  const enabled = data?.enabled === true;
  return (
    <section aria-label="Quỹ nghỉ bù" className="space-y-3" data-testid="my-comp-off">
      <SectionTitle
        title="Quỹ nghỉ bù"
        description="Số ngày nghỉ bù bạn đang có, hạn dùng từng lô và lịch sử cộng, dùng quỹ của riêng bạn."
      />
      {error ? <Notice tone="error">{error}</Notice> : null}
      {!loading && !error && data && !enabled ? (
        <Notice>
          <span data-testid="my-comp-off-disabled">Công ty chưa bật quỹ nghỉ bù nên bạn chưa có số dư nghỉ bù.</span>
        </Notice>
      ) : null}
      {enabled && data ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Stat label="Còn dùng được" value={formatMyLeaveDays(data.available)} tone="good" hint="Ngày nghỉ bù có thể xin nghỉ ngay" testId="comp-stat-available" />
            <Stat label="Đang giữ chỗ" value={formatMyLeaveDays(data.reserved)} hint="Đơn nghỉ bù chờ duyệt" tone={data.reserved > 0 ? 'warn' : 'default'} testId="comp-stat-reserved" />
            <Stat
              label="Sắp hết hạn"
              value={data.nextExpiry ? `${formatMyLeaveDays(data.nextExpiry.days)} ngày` : '—'}
              hint={data.nextExpiry ? `Dùng trước ngày ${formatDate(data.nextExpiry.on)}` : 'Không có lô nào có hạn'}
              tone={data.nextExpiry ? 'warn' : 'default'}
              testId="comp-stat-expiry"
            />
          </div>
          <h3 className="text-sm font-bold text-slate-800">Các lô nghỉ bù còn số dư</h3>
          <SortableTable
            label="Các lô nghỉ bù"
            testId="my-comp-off-lots"
            columns={lotColumns}
            rows={data.lots}
            rowKey={(l) => l.lotId}
            loading={loading}
            empty="Bạn chưa có lô nghỉ bù nào còn số dư."
          />
          <h3 className="text-sm font-bold text-slate-800">Lịch sử giao dịch</h3>
          <SortableTable
            label="Lịch sử giao dịch nghỉ bù"
            testId="my-comp-off-entries"
            columns={entryColumns}
            rows={data.entries}
            rowKey={(e) => e.id}
            loading={loading}
            empty="Chưa có giao dịch nghỉ bù nào."
          />
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{pagination?.total ?? 0} giao dịch</span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={loading || page <= 1} onClick={() => setPage(page - 1)}>
                Trước
              </Button>
              <span>
                Trang {page}/{pageCount}
              </span>
              <Button variant="outline" size="sm" disabled={loading || page >= pageCount} onClick={() => setPage(page + 1)}>
                Sau
              </Button>
            </div>
          </div>
        </>
      ) : null}
      {loading && !data ? <p className="text-xs text-slate-400">Đang tải quỹ nghỉ bù...</p> : null}
    </section>
  );
}
