'use client';

import type { MaintenanceHistoryPage, MaintenanceMatrixRow, MaintenanceOccurrence } from '@enterprise-platform/contracts-maintenance';
import { formatDate } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadMaintenanceHistory } from '../maintenance-api';
import { describeError } from '../maintenance-messages';
import { OCCURRENCE_STATUS_LABEL } from '../occurrence-rules';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FormDialog } from '../ui/form-dialog';
import { cn } from '../utils';
import { AssetTaskPanel } from './asset-task-panel';
import { localToday, type FrequencyOption } from './matrix-draft';
import { cycleOf, describeRepeat, weekdayName } from './matrix-start-date';
import { KindPill, StatusPill } from './occurrence-parts';

const HISTORY_COLUMNS: readonly DataColumn<MaintenanceOccurrence>[] = [
  {
    key: 'title',
    header: 'Phiếu',
    width: 260,
    sortValue: (row) => row.title,
    render: (row) => (
      <div className="flex flex-col gap-0.5">
        <span className="font-medium text-slate-800">{row.title}</span>
        {/* Mã phiếu chỉ là nhãn nhỏ, không phải cột riêng. */}
        {row.code ? <small className="font-mono text-xs text-slate-500">{row.code}</small> : null}
      </div>
    ),
  },
  { key: 'kind', header: 'Loại', width: 100, sortValue: (row) => (row.kind === 'preventive' ? 'Định kỳ' : 'Sự cố'), render: (row) => <KindPill kind={row.kind} /> },
  {
    key: 'status',
    header: 'Trạng thái',
    width: 130,
    sortValue: (row) => OCCURRENCE_STATUS_LABEL[row.status] ?? row.status,
    render: (row) => <StatusPill status={row.status} />,
  },
  {
    key: 'when',
    header: 'Hoàn tất / hạn',
    width: 170,
    sortValue: (row) => row.completedAt ?? row.dueAt,
    render: (row) =>
      row.completedAt ? <span>Hoàn tất {formatDate(row.completedAt)}</span> : <span>Hạn {formatDate(row.dueAt)}</span>,
  },
];

type DrawerTab = 'tasks' | 'history';

/**
 * Ngăn chi tiết của một thiết bị trên ma trận: lịch đang chạy, đầu việc (đọc từ Kho) và các phiếu gần đây.
 * Chỉ xem; sửa lịch làm ngay trên ma trận, sửa đầu việc làm bên Kho.
 */
export function MatrixAssetDrawer({
  row,
  unitName,
  frequencies,
  onClose,
  onOpenHistory,
}: {
  readonly row: MaintenanceMatrixRow;
  readonly unitName?: string;
  readonly frequencies: readonly FrequencyOption[];
  readonly onClose: () => void;
  readonly onOpenHistory?: (assetCode: string) => void;
}) {
  const assetCode = row.asset.code;
  const [tab, setTab] = useState<DrawerTab>('tasks');
  const [taskCount, setTaskCount] = useState<number>();
  const [history, setHistory] = useState<{ loading: boolean; page?: MaintenanceHistoryPage; error?: string }>({ loading: false });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (tab !== 'history') return undefined;
    let cancelled = false;
    setHistory({ loading: true });
    loadMaintenanceHistory({ assetCode, limit: 30 })
      .then((page) => {
        if (!cancelled) setHistory({ loading: false, page });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setHistory({ loading: false, error: describeError(cause, 'Không đọc được lịch sử bảo trì của thiết bị.') });
      });
    return () => {
      cancelled = true;
    };
  }, [assetCode, tab, attempt]);

  const active = useMemo(
    () =>
      frequencies
        .filter((entry) => row.cells[entry.id])
        .map((entry) => {
          const due = row.cells[entry.id]?.nextDueAt;
          const dueDay = due && !Number.isNaN(new Date(due).getTime()) ? localToday(new Date(due)) : undefined;
          return {
            label: entry.label,
            due,
            weekday: dueDay ? weekdayName(dueDay) : '',
            repeat: dueDay ? describeRepeat(dueDay, cycleOf(entry), localToday())?.brief : undefined,
          };
        }),
    [frequencies, row.cells],
  );
  const onLoaded = useCallback((count: number) => setTaskCount(count), []);

  const tabButton = (id: DrawerTab, label: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      aria-selected={tab === id}
      className={cn(
        'cursor-pointer border-0 border-b-2 bg-transparent px-3 py-2 text-sm font-semibold transition-colors',
        tab === id ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900',
      )}
      onClick={() => setTab(id)}
    >
      {label}
    </button>
  );

  return (
    <FormDialog
      open
      drawer
      title={row.asset.name}
      subtitle={
        <>
          Mã thiết bị <span className="font-mono">{assetCode}</span>
          {unitName ? <> · {unitName}</> : null}
        </>
      }
      onClose={onClose}
      footerStart={
        onOpenHistory ? (
          <Button type="button" variant="outline" size="lg" className="rounded-md px-3" onClick={() => onOpenHistory(assetCode)}>
            Xem toàn bộ lịch sử
          </Button>
        ) : undefined
      }
    >
      <section aria-label="Chu kỳ đang bật" className="flex flex-col gap-1.5">
        <h3 className="m-0 text-sm font-semibold text-slate-700">Chu kỳ đang bật</h3>
        <p className="m-0 text-xs text-slate-500">
          Phiếu sinh khi tới ngày đến hạn, rồi ngày đến hạn cộng đúng một chu kỳ kể từ chính ngày đó (tuần không theo thứ Hai).
        </p>
        {active.length === 0 ? (
          <p className="m-0 text-sm text-slate-500">Chưa bật chu kỳ nào. Tick chu kỳ trên ma trận rồi lưu để bắt đầu sinh phiếu định kỳ.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {active.map((entry) => (
              <li key={entry.label} className="flex flex-col gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800">
                <strong className="font-semibold">{entry.label}</strong>
                {entry.due ? (
                  <span>
                    Đến hạn kế tiếp: {entry.weekday} {formatDate(entry.due)}
                  </span>
                ) : null}
                {entry.repeat ? <span className="text-xs text-slate-500">Lặp lại: {entry.repeat}</span> : null}
              </li>
            ))}
          </ul>
        )}
        {row.assigneeName ? <p className="m-0 text-sm text-slate-600">Người phụ trách: {row.assigneeName}</p> : null}
      </section>

      <div role="tablist" aria-label="Thông tin thiết bị" className="-mb-1 flex gap-1 border-b border-slate-200">
        {tabButton('tasks', `Đầu việc (Kho)${taskCount === undefined ? '' : ` · ${taskCount}`}`)}
        {tabButton('history', `Phiếu gần đây${history.page ? ` · ${history.page.items.length}` : ''}`)}
      </div>

      {tab === 'tasks' ? (
        <AssetTaskPanel assetCode={assetCode} onLoaded={onLoaded} />
      ) : history.error ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <span className="break-words">{history.error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>
            Thử lại
          </Button>
        </div>
      ) : (
        <DataTable
          tableId="maintenance.matrix.asset-history"
          aria-label={`Phiếu gần đây của ${row.asset.name}`}
          columns={HISTORY_COLUMNS}
          rows={history.page?.items ?? []}
          rowKey={(occurrence) => occurrence.id}
          loading={history.loading}
          defaultSort={{ key: 'when', direction: 'desc' }}
          empty="Thiết bị này chưa có phiếu bảo trì nào. Phiếu xuất hiện khi lịch đến hạn hoặc khi ghi nhận sự cố."
          className="rounded-md border border-slate-200"
        />
      )}
      {tab === 'history' && history.page?.nextCursor ? (
        <p className="m-0 text-xs text-slate-500">Đang hiện 30 phiếu gần nhất. Bấm "Xem toàn bộ lịch sử" để xem hết.</p>
      ) : null}
    </FormDialog>
  );
}
