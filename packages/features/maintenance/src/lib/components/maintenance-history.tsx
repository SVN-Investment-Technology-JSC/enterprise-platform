'use client';

import type {
  MaintenanceHistoryFilter,
  MaintenanceHistoryPage,
  MaintenanceOccurrence,
  MaintenanceOccurrenceKind,
  MaintenanceOccurrenceStatus,
} from '@enterprise-platform/contracts-maintenance';
import { formatDate } from '@enterprise-platform/shared-ui';
import { RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  OCCURRENCE_KIND_LABEL,
  OCCURRENCE_STATUS_LABEL,
  OCCURRENCE_STATUS_ORDER,
  dueTime,
  procedureSortValue,
} from '../occurrence-rules';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FilterBar, FilterDateRange, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { useFillViewportHeight } from '../ui/use-fill-viewport';
import type { AssignOccurrenceHandler, AssigneeMember } from './assignee-picker';
import type { DemoSimulateAction } from '../maintenance-api';
import { DueCell, KindPill, OccurrenceDetail, StatusCell, WorkCell } from './occurrence-parts';
import { ProcedureCell } from './occurrence-procedure';

/** Ngừng gõ chừng này thì gửi ô tìm lên máy chủ (Enter gửi ngay). */
export const SEARCH_DEBOUNCE_MS = 400;

const KIND_OPTIONS = [
  { value: '', label: 'Mọi loại' },
  ...(['preventive', 'incident'] as const).map((value) => ({ value, label: OCCURRENCE_KIND_LABEL[value] })),
];

const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  ...OCCURRENCE_STATUS_ORDER.map((value) => ({ value, label: OCCURRENCE_STATUS_LABEL[value] })),
];

/** Người làm việc: người phụ trách được giao, kèm người thực hiện bên Quy trình nếu khác. */
function peopleOf(occurrence: MaintenanceOccurrence, performers?: ReadonlyMap<string, string[]>): string[] {
  const names = new Set<string>();
  if (occurrence.assigneeName) names.add(occurrence.assigneeName);
  const fromProcedure = occurrence.procedureInstanceCode ? performers?.get(occurrence.procedureInstanceCode) : undefined;
  for (const name of fromProcedure ?? []) names.add(name);
  return [...names];
}

/**
 * Nhật ký mọi phiếu bảo trì (đã xong và chưa xong), mới nhất trước. Máy chủ lọc và phân trang theo con trỏ nên
 * "Tải thêm" nối tiếp danh sách; sắp xếp theo cột chỉ làm trên các dòng đã tải. Bấm một dòng để mở chi tiết.
 */
export function MaintenanceHistory({
  page,
  filter,
  busy,
  canManage,
  selected,
  onFilter,
  onLoadMore,
  onSelect,
  onComplete,
  onRetryDispatch,
  performers,
  members,
  onAssign,
  onResubmit,
  canOverride,
  canDeleteAttachments,
  onOverrideComplete,
  onSimulate,
}: {
  page?: MaintenanceHistoryPage;
  filter: MaintenanceHistoryFilter;
  busy: boolean;
  canManage: boolean;
  selected?: MaintenanceOccurrence;
  onFilter: (next: MaintenanceHistoryFilter) => void;
  onLoadMore: () => void;
  onSelect: (occurrence?: MaintenanceOccurrence) => void;
  /** Đóng phiếu; ném lỗi nếu không đóng được (màn hình chính đã báo lỗi). */
  onComplete: (id: string, note: string) => Promise<void>;
  /** Gửi lại phiếu báo lỗi sang Quy trình; ném lỗi nếu không gửi được. */
  onRetryDispatch: (id: string) => Promise<void>;
  /** Mã hồ sơ Quy trình → tên người thực hiện. */
  performers?: ReadonlyMap<string, string[]>;
  /** Nhân sự và hàm giao người: có thì chi tiết phiếu chưa đóng đổi được người phụ trách. */
  members?: readonly AssigneeMember[];
  onAssign?: AssignOccurrenceHandler;
  /** Gửi lại quy trình cho phiếu bị từ chối; ném lỗi nếu không gửi được. */
  onResubmit?: (id: string, note: string) => Promise<void>;
  canOverride?: boolean;
  readonly canDeleteAttachments?: boolean;
  onOverrideComplete?: (id: string, note: string) => Promise<void>;
  onSimulate?: (id: string, input: { action: DemoSimulateAction; reason?: string }) => Promise<void>;
}) {
  // Ô tìm gửi `q` lên máy chủ (tìm trên toàn bộ lịch sử, không chỉ các dòng đã tải): sau khi ngừng gõ hoặc bấm Enter.
  const [searchText, setSearchText] = useState(filter.q ?? '');
  const sentSearch = useRef((filter.q ?? '').trim());
  const latest = useRef({ filter, onFilter });
  latest.current = { filter, onFilter };
  const commitSearch = useCallback((value: string) => {
    const next = value.trim();
    // Chỉ nạp lại khi giá trị thật sự đổi: Enter lặp hoặc ngừng gõ không đổi gì thì không gọi máy chủ.
    if (next === sentSearch.current) return;
    sentSearch.current = next;
    latest.current.onFilter({ ...latest.current.filter, q: next || undefined, cursor: undefined });
  }, []);
  // Bộ lọc đổi từ ngoài (Xoá bộ lọc, mở từ Tổng quan): ô tìm theo bộ lọc, trừ khi chính ô này vừa gửi.
  useEffect(() => {
    const external = (filter.q ?? '').trim();
    if (external === sentSearch.current) return;
    sentSearch.current = external;
    setSearchText(filter.q ?? '');
  }, [filter.q]);
  useEffect(() => {
    if (searchText.trim() === sentSearch.current) return undefined;
    const timer = setTimeout(() => commitSearch(searchText), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchText, commitSearch]);

  const cardRef = useRef<HTMLDivElement>(null);
  useFillViewportHeight(cardRef, 420, undefined, 16);

  const items = useMemo(() => page?.items ?? [], [page]);
  const loaded = items;

  const total = page?.stats.total ?? loaded.length;
  const filtering = Boolean(filter.assetCode?.trim() || filter.q?.trim() || filter.kind || filter.status || filter.from || filter.to);

  const apply = (next: Partial<MaintenanceHistoryFilter>) => onFilter({ ...filter, ...next, cursor: undefined });

  const columns: readonly DataColumn<MaintenanceOccurrence>[] = [
    { key: 'work', header: 'Công việc', width: 280, minWidth: 160, sortValue: (o) => o.title, render: (o) => <WorkCell occurrence={o} onOpen={() => onSelect(o)} /> },
    { key: 'kind', header: 'Loại', width: 90, sortValue: (o) => OCCURRENCE_KIND_LABEL[o.kind], render: (o) => <KindPill kind={o.kind} /> },
    {
      key: 'asset',
      header: 'Mã thiết bị',
      width: 130,
      sortValue: (o) => o.assetCode,
      render: (o) => <span className="break-words font-mono text-xs text-slate-700">{o.assetCode || '—'}</span>,
    },
    {
      key: 'due',
      header: 'Hạn',
      width: 140,
      sortValue: (o) => {
        const due = dueTime(o);
        return Number.isFinite(due) ? due : undefined;
      },
      render: (o) => <DueCell occurrence={o} />,
    },
    { key: 'status', header: 'Trạng thái', width: 190, sortValue: (o) => OCCURRENCE_STATUS_ORDER.indexOf(o.status), render: (o) => <StatusCell occurrence={o} /> },
    { key: 'procedure', header: 'Quy trình', width: 240, minWidth: 160, sortValue: procedureSortValue, render: (o) => <ProcedureCell occurrence={o} /> },
    {
      key: 'people',
      header: 'Người phụ trách / thực hiện',
      label: 'Người phụ trách và thực hiện',
      width: 200,
      sortValue: (o) => peopleOf(o, performers).join(', '),
      render: (o) => {
        const people = peopleOf(o, performers);
        return people.length > 0 ? <span className="break-words text-slate-800">{people.join(', ')}</span> : <span className="text-slate-400">Chưa giao người</span>;
      },
    },
    {
      key: 'completedAt',
      header: 'Hoàn thành',
      width: 120,
      sortValue: (o) => (o.completedAt ? Date.parse(o.completedAt) : undefined),
      render: (o) => <span className="tabular-nums text-slate-700">{o.completedAt ? formatDate(o.completedAt) : '—'}</span>,
    },
  ];

  return (
    <section className="flex min-h-0 flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 text-xl font-bold tracking-tight text-foreground">Lịch sử bảo trì</h2>
          <p className="m-0 mt-1 text-sm leading-snug text-muted-foreground">
            Nhật ký bảo trì định kỳ và xử lý sự cố của thiết bị, mới nhất trước.
            {page ? (
              <>
                {' '}
                Theo bộ lọc hiện tại: <strong className="font-semibold text-foreground">{page.stats.total}</strong> phiếu, đã hoàn thành{' '}
                <strong className="font-semibold text-foreground">{page.stats.completed}</strong>
                {page.stats.completed > 0 ? <>, đúng hạn <strong className="font-semibold text-foreground">{page.stats.onTimeRate}%</strong></> : null}.
              </>
            ) : null}
          </p>
        </div>
        <Button type="button" variant="outline" size="lg" className="gap-1.5 rounded-md px-3" disabled={busy} onClick={() => onFilter({ ...filter, cursor: undefined })}>
          <RefreshCw />
          Làm mới
        </Button>
      </header>

      <div ref={cardRef} className="flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-border bg-white shadow-sm">
        <FilterBar>
          <FilterSearch
            className="max-w-[420px] basis-72"
            placeholder="Tìm công việc, mã thiết bị, người phụ trách…"
            aria-label="Tìm trong lịch sử bảo trì"
            value={searchText}
            onChange={setSearchText}
            onCommit={commitSearch}
          />
          {filter.assetCode?.trim() ? (
            <span className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-white pl-2.5 pr-1 text-sm text-slate-700">
              Thiết bị <span className="font-mono text-xs text-slate-800">{filter.assetCode.trim()}</span>
              <button
                type="button"
                aria-label={`Bỏ lọc thiết bị ${filter.assetCode.trim()}`}
                className="flex size-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                onClick={() => apply({ assetCode: undefined })}
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </span>
          ) : null}
          <FilterSelect aria-label="Lọc theo loại" value={filter.kind ?? ''} options={KIND_OPTIONS} onChange={(value) => apply({ kind: (value || undefined) as MaintenanceOccurrenceKind | undefined })} />
          <FilterSelect aria-label="Lọc theo trạng thái" value={filter.status ?? ''} options={STATUS_OPTIONS} onChange={(value) => apply({ status: (value || undefined) as MaintenanceOccurrenceStatus | undefined })} />
          <FilterDateRange
            fromLabel="Hạn từ ngày"
            toLabel="Hạn đến ngày"
            from={filter.from?.slice(0, 10) ?? ''}
            to={filter.to?.slice(0, 10) ?? ''}
            onFromChange={(from) => apply({ from: from || undefined })}
            onToChange={(to) => apply({ to: to || undefined })}
          />
          {filtering ? (
            <FilterReset
              onClick={() => {
                onFilter({ limit: filter.limit });
              }}
            />
          ) : null}
        </FilterBar>

        <DataTable
          className="flex-1"
          tableId="maintenance.history.list"
          aria-label="Lịch sử bảo trì"
          columns={columns}
          rows={items}
          summaryExtra={
            <>
              Đã tải <strong>{loaded.length}</strong> / <strong>{total}</strong> phiếu khớp. Ô tìm và bộ lọc chạy trên toàn bộ lịch sử; sắp xếp chỉ trong các dòng đã tải.
            </>
          }
          footerExtra={
            <Button type="button" variant="outline" size="lg" className="rounded-md px-3" disabled={busy || !page?.nextCursor} onClick={onLoadMore}>
              {busy ? 'Đang tải…' : page?.nextCursor ? `Tải thêm (còn ${Math.max(0, total - loaded.length)})` : 'Đã tải hết'}
            </Button>
          }
          rowKey={(o) => o.id}
          selectedKey={selected?.id ?? null}
          onRowClick={(o) => onSelect(o)}
          loading={busy}
          empty={
            filtering
              ? 'Không có phiếu nào khớp bộ lọc. Hãy nới khoảng ngày hoặc bấm Xoá bộ lọc.'
              : 'Chưa có lần bảo trì nào. Phiếu xuất hiện ở đây khi lịch bảo trì đến hạn hoặc khi có người ghi nhận sự cố.'
          }
        />
      </div>

      {selected ? (
        <OccurrenceDetail
          key={selected.id}
          occurrence={selected}
          canManage={canManage}
          performers={performers}
          onClose={() => onSelect(undefined)}
          onComplete={onComplete}
          onRetryDispatch={onRetryDispatch}
          members={members}
          onAssign={onAssign}
          onResubmit={onResubmit}
          canOverride={canOverride}
          canDeleteAttachments={canDeleteAttachments}
          onOverrideComplete={onOverrideComplete}
          onSimulate={onSimulate}
        />
      ) : null}
    </section>
  );
}
