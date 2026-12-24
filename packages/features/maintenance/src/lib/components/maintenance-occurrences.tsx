'use client';

import type {
  MaintenanceOccurrence,
  MaintenanceOccurrenceKind,
  MaintenanceOccurrenceStatus,
  MaintenancePriority,
} from '@enterprise-platform/contracts-maintenance';
import { Check, Plus, RefreshCw, RotateCcw, Send } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_OCCURRENCE_FILTER,
  OCCURRENCE_KIND_LABEL,
  OCCURRENCE_PRIORITY_LABEL,
  OCCURRENCE_PRIORITY_RANK,
  OCCURRENCE_STATUS_LABEL,
  OCCURRENCE_STATUS_ORDER,
  QUICK_FILTER_LABEL,
  QUICK_FILTER_ORDER,
  canCompleteOccurrence,
  canResubmit,
  canRetryDispatch,
  completionBlockReason,
  dueTime,
  filterOccurrences,
  isOccurrenceFilterActive,
  matchesQuickFilter,
  procedureSortValue,
  type OccurrenceFilter,
  type OccurrenceQuickFilter,
} from '../occurrence-rules';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FilterBar, FilterChips, FilterDateRange, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { sortRows, type SortState } from '../ui/sort';
import { useFillViewportHeight } from '../ui/use-fill-viewport';
import { usePersistedPageSize } from '../ui/use-page-size';
import { AssigneeCell, canAssignOccurrence, type AssignOccurrenceHandler, type AssigneeMember } from './assignee-picker';
import {
  CompleteOccurrenceDialog,
  DueCell,
  KindPill,
  OccurrenceDetail,
  PriorityPill,
  StatusCell,
  WorkCell,
  useProcedurePerformers,
} from './occurrence-parts';
import { ProcedureCell, ResubmitDialog } from './occurrence-procedure';
import type { DemoSimulateAction } from '../maintenance-api';

/** Bộ lọc đặt sẵn khi mở màn từ thẻ Tổng quan; chỉ dùng một lần lúc màn mở ra. */
export interface OccurrencePreset {
  readonly kind?: MaintenanceOccurrenceKind;
  readonly quick?: OccurrenceQuickFilter;
}

/** Vào màn từ thanh bên: đang mở việc trước, vì phiếu đã đóng đã có ở Lịch sử. Từ thẻ Tổng quan thì đúng theo thẻ. */
const DEFAULT_FILTER: OccurrenceFilter = { ...EMPTY_OCCURRENCE_FILTER, quick: 'open' };

const KIND_OPTIONS = [
  { value: '', label: 'Mọi loại' },
  ...(['preventive', 'incident'] as const).map((value) => ({ value, label: OCCURRENCE_KIND_LABEL[value] })),
];
const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  ...OCCURRENCE_STATUS_ORDER.map((value) => ({ value, label: OCCURRENCE_STATUS_LABEL[value] })),
];
const PRIORITY_OPTIONS = [
  { value: '', label: 'Mọi mức ưu tiên' },
  ...(['Emergency', 'High', 'Normal', 'Low'] as const).map((value) => ({ value, label: OCCURRENCE_PRIORITY_LABEL[value] })),
];

/** Giá trị sắp xếp của từng cột (sắp trên TOÀN BỘ danh sách đã lọc, rồi mới chia trang). */
const SORT_VALUE: Readonly<Record<string, (occurrence: MaintenanceOccurrence) => unknown>> = {
  work: (o) => o.title,
  kind: (o) => OCCURRENCE_KIND_LABEL[o.kind],
  asset: (o) => o.assetCode,
  due: (o) => {
    const due = dueTime(o);
    return Number.isFinite(due) ? due : undefined;
  },
  status: (o) => OCCURRENCE_STATUS_ORDER.indexOf(o.status),
  priority: (o) => OCCURRENCE_PRIORITY_RANK[o.priority],
  assignee: (o) => o.assigneeName,
  procedure: procedureSortValue,
};

export interface MaintenanceOccurrencesProps {
  readonly occurrences: readonly MaintenanceOccurrence[];
  /** Người đang xem, cho bộ lọc "Giao cho tôi". */
  readonly actorId: string;
  /** Có quyền xử lý phiếu: hiện nút Hoàn thành, Thử lại và khối đóng phiếu trong chi tiết. */
  readonly canHandle: boolean;
  readonly busy: boolean;
  /** Bộ lọc từ thẻ Tổng quan. Màn đọc xong thì gọi `onPresetApplied` để lần sau vào từ thanh bên không dùng lại. */
  readonly preset?: OccurrencePreset;
  readonly onPresetApplied: () => void;
  readonly onCreateIncident: () => void;
  readonly onRefresh: () => void;
  readonly onComplete: (id: string, note: string) => Promise<void>;
  readonly onRetryDispatch: (id: string) => Promise<void>;
  /** Nhân sự để giao phiếu (đã loại trùng). Thiếu `onAssign` thì ô người phụ trách chỉ để xem. */
  readonly members?: readonly AssigneeMember[];
  readonly onAssign?: AssignOccurrenceHandler;
  /** Gửi lại quy trình cho phiếu bị từ chối; ném lỗi nếu không gửi được. */
  readonly onResubmit?: (id: string, note: string) => Promise<void>;
  /** Quản trị: đóng tay phiếu khi hồ sơ Quy trình chưa xong (kèm lý do). */
  readonly canOverride?: boolean;
  readonly canDeleteAttachments?: boolean;
  readonly onOverrideComplete?: (id: string, note: string) => Promise<void>;
  /** Chỉ chế độ dữ liệu mẫu: mô phỏng Quy trình. */
  readonly onSimulate?: (id: string, input: { action: DemoSimulateAction; reason?: string }) => Promise<void>;
}

/**
 * Hàng việc của bảo trì: mọi phiếu định kỳ và sự cố, lọc theo hạn, loại, trạng thái, thiết bị, người phụ trách.
 * Mỗi dòng làm được ngay việc cần làm (Hoàn thành kèm nội dung thực hiện, Thử lại khi lỗi tạo phiếu bên Quy trình);
 * bấm dòng để mở chi tiết ở ngăn bên phải.
 */
export function MaintenanceOccurrences(props: MaintenanceOccurrencesProps) {
  const { occurrences, actorId, canHandle } = props;
  const [filter, setFilter] = useState<OccurrenceFilter>(() =>
    props.preset ? { ...EMPTY_OCCURRENCE_FILTER, kind: props.preset.kind ?? '', quick: props.preset.quick ?? 'all' } : DEFAULT_FILTER,
  );
  const [sort, setSort] = useState<SortState>({ key: 'due', direction: 'asc' });
  const [pageSize, setPageSize] = usePersistedPageSize('maintenance.occurrences.list');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string>();
  const [completing, setCompleting] = useState<MaintenanceOccurrence>();
  const [retryingId, setRetryingId] = useState<string>();
  const [resubmitting, setResubmitting] = useState<MaintenanceOccurrence>();

  const { preset, onPresetApplied } = props;
  useEffect(() => {
    if (preset) onPresetApplied();
  }, [preset, onPresetApplied]);

  const cardRef = useRef<HTMLDivElement>(null);
  useFillViewportHeight(cardRef, 420, undefined, 16);

  const patch = (next: Partial<OccurrenceFilter>) => {
    setFilter((current) => ({ ...current, ...next }));
    setPage(1);
  };
  const clearFilters = () => {
    setFilter(EMPTY_OCCURRENCE_FILTER);
    setPage(1);
  };

  const assetOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const occurrence of occurrences) {
      if (occurrence.assetCode && !names.has(occurrence.assetCode)) {
        names.set(occurrence.assetCode, occurrence.assetName ? `${occurrence.assetCode} - ${occurrence.assetName}` : occurrence.assetCode);
      }
    }
    return [{ value: '', label: 'Mọi thiết bị' }, ...[...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.value.localeCompare(b.value, 'vi', { numeric: true }))];
  }, [occurrences]);

  const quickCounts = useMemo(() => {
    const now = new Date();
    return Object.fromEntries(QUICK_FILTER_ORDER.map((key) => [key, occurrences.filter((o) => matchesQuickFilter(o, key, actorId, now)).length])) as Record<OccurrenceQuickFilter, number>;
  }, [occurrences, actorId]);

  const filtered = useMemo(() => filterOccurrences(occurrences, filter, actorId), [occurrences, filter, actorId]);
  const sorted = useMemo(() => {
    const valueOf = sort ? SORT_VALUE[sort.key] : undefined;
    return sort && valueOf ? sortRows(filtered, sort, valueOf) : filtered;
  }, [filtered, sort]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(() => sorted.slice((safePage - 1) * pageSize, safePage * pageSize), [sorted, safePage, pageSize]);
  const filtering = isOccurrenceFilterActive(filter, { ...EMPTY_OCCURRENCE_FILTER, quick: 'all' });

  const selected = selectedId ? occurrences.find((o) => o.id === selectedId) : undefined;
  const performers = useProcedurePerformers(selected?.procedureInstanceCode !== undefined);

  const retry = (occurrence: MaintenanceOccurrence) => {
    setRetryingId(occurrence.id);
    void props.onRetryDispatch(occurrence.id).catch(() => undefined).finally(() => setRetryingId(undefined));
  };

  const columns: readonly DataColumn<MaintenanceOccurrence>[] = [
    { key: 'work', header: 'Công việc', width: 260, minWidth: 160, sortValue: SORT_VALUE.work, render: (o) => <WorkCell occurrence={o} onOpen={() => setSelectedId(o.id)} /> },
    { key: 'kind', header: 'Loại', width: 90, sortValue: SORT_VALUE.kind, render: (o) => <KindPill kind={o.kind} /> },
    {
      key: 'asset',
      header: 'Mã thiết bị',
      width: 130,
      sortValue: SORT_VALUE.asset,
      render: (o) => <span className="break-words font-mono text-xs text-slate-700">{o.assetCode || '—'}</span>,
    },
    { key: 'due', header: 'Hạn', width: 140, sortValue: SORT_VALUE.due, render: (o) => <DueCell occurrence={o} /> },
    { key: 'status', header: 'Trạng thái', width: 170, sortValue: SORT_VALUE.status, render: (o) => <StatusCell occurrence={o} /> },
    { key: 'procedure', header: 'Quy trình', width: 250, minWidth: 160, sortValue: SORT_VALUE.procedure, render: (o) => <ProcedureCell occurrence={o} /> },
    { key: 'priority', header: 'Ưu tiên', width: 100, sortValue: SORT_VALUE.priority, render: (o) => <PriorityPill priority={o.priority as MaintenancePriority} /> },
    { key: 'assignee', header: 'Người phụ trách', width: 160, sortValue: SORT_VALUE.assignee, render: (o) => <AssigneeCell occurrence={o} members={props.members ?? []} editable={canAssignOccurrence(o, canHandle, props.onAssign)} onAssign={props.onAssign} /> },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 210,
      sortValue: false,
      render: (o) =>
        canHandle ? (
          <div className="flex flex-wrap items-center gap-1.5" onClick={(event) => event.stopPropagation()}>
            {canResubmit(o) && props.onResubmit ? (
              <Button type="button" size="sm" aria-label={`Gửi lại quy trình: ${o.title}`} onClick={() => setResubmitting(o)}>
                <Send />
                Gửi lại
              </Button>
            ) : null}
            {canRetryDispatch(o) ? (
              <Button type="button" variant="outline" size="sm" disabled={retryingId === o.id} aria-label={`Thử lại tạo phiếu: ${o.title}`} onClick={() => retry(o)}>
                <RotateCcw />
                {retryingId === o.id ? 'Đang gửi…' : 'Thử lại'}
              </Button>
            ) : null}
            {canCompleteOccurrence(o) ? (
              completionBlockReason(o) ? (
                <Button type="button" variant="outline" size="sm" disabled title={completionBlockReason(o)} aria-label={`Hoàn thành phiếu: ${o.title}. Chưa hoàn thành được: ${completionBlockReason(o)}`}>
                  <Check />
                  Hoàn thành
                </Button>
              ) : (
                <Button type="button" size="sm" aria-label={`Hoàn thành phiếu: ${o.title}`} onClick={() => setCompleting(o)}>
                  <Check />
                  Hoàn thành
                </Button>
              )
            ) : null}
          </div>
        ) : null,
    },
  ];

  const emptyMessage = filtering || filter.quick !== 'all' ? (
    <div className="flex flex-col items-center gap-2">
      <span>
        {occurrences.length === 0
          ? 'Chưa có phiếu nào.'
          : filter.quick === 'open' && !filtering
            ? 'Không có phiếu nào đang mở.'
            : 'Không có phiếu nào khớp bộ lọc hiện tại.'}
      </span>
      {occurrences.length > 0 ? (
        <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
          Xem tất cả phiếu
        </Button>
      ) : null}
    </div>
  ) : (
    'Chưa có phiếu nào. Phiếu định kỳ xuất hiện khi lịch bảo trì đến hạn; sự cố xuất hiện sau khi có người ghi nhận.'
  );

  return (
    <section className="flex min-h-0 flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 text-xl font-bold tracking-tight text-foreground">Phiếu phát sinh</h2>
          <p className="m-0 mt-1 text-sm leading-snug text-muted-foreground">
            Việc bảo trì định kỳ do lịch sinh ra và sự cố do người dùng ghi nhận. Bấm một dòng để xem chi tiết.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="lg" className="gap-1.5 rounded-md px-3" disabled={props.busy} onClick={props.onRefresh}>
            <RefreshCw />
            Làm mới
          </Button>
          {canHandle ? (
            <Button type="button" size="lg" className="gap-1.5 rounded-md px-3" disabled={props.busy} onClick={props.onCreateIncident}>
              <Plus />
              Ghi nhận sự cố
            </Button>
          ) : null}
        </div>
      </header>

      <div ref={cardRef} className="flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-border bg-white shadow-sm">
        <FilterBar>
          <FilterSearch
            placeholder="Tìm việc, thiết bị, mã sự cố, mã phiếu Quy trình…"
            aria-label="Tìm phiếu"
            value={filter.search}
            onChange={(search) => patch({ search })}
          />
          {/* Lọc nhanh: cùng định nghĩa với các thẻ số trên Tổng quan, nên bấm từ thẻ sang là khớp con số */}
          <FilterChips
            aria-label="Lọc nhanh"
            value={filter.quick}
            onChange={(quick) => patch({ quick })}
            options={QUICK_FILTER_ORDER.map((key) => ({ id: key, label: QUICK_FILTER_LABEL[key], count: quickCounts[key], alert: key === 'overdue' && quickCounts[key] > 0 }))}
          />
          <FilterSelect aria-label="Lọc theo loại" value={filter.kind} options={KIND_OPTIONS} onChange={(value) => patch({ kind: value as OccurrenceFilter['kind'] })} />
          <FilterSelect aria-label="Lọc theo trạng thái" value={filter.status} options={STATUS_OPTIONS} onChange={(value) => patch({ status: value as MaintenanceOccurrenceStatus | '' })} />
          <FilterSelect aria-label="Lọc theo mức ưu tiên" value={filter.priority} options={PRIORITY_OPTIONS} onChange={(value) => patch({ priority: value as MaintenancePriority | '' })} />
          <FilterSelect aria-label="Lọc theo thiết bị" value={filter.assetCode} options={assetOptions} searchable className="w-[220px]" onChange={(value) => patch({ assetCode: value })} />
          <FilterDateRange fromLabel="Hạn từ ngày" toLabel="Hạn đến ngày" from={filter.from} to={filter.to} onFromChange={(from) => patch({ from })} onToChange={(to) => patch({ to })} />
          {filtering || filter.quick !== 'all' ? <FilterReset onClick={clearFilters} /> : null}
        </FilterBar>

        <DataTable
          className="flex-1"
          tableId="maintenance.occurrences.list"
          aria-label="Danh sách phiếu phát sinh"
          columns={columns}
          rows={pageRows}
          pagination={{
            controlled: { page: safePage, pageSize, total: sorted.length, onPageChange: setPage, onPageSizeChange: (size) => { setPageSize(size); setPage(1); } },
          }}
          rowKey={(o) => o.id}
          selectedKey={selectedId ?? null}
          onRowClick={(o) => setSelectedId(o.id)}
          sort={sort}
          onSortChange={(next) => {
            setSort(next);
            setPage(1);
          }}
          loading={props.busy}
          empty={emptyMessage}
        />
      </div>

      {completing ? <CompleteOccurrenceDialog key={completing.id} occurrence={completing} onClose={() => setCompleting(undefined)} onComplete={props.onComplete} /> : null}

      {resubmitting && props.onResubmit ? <ResubmitDialog key={resubmitting.id} occurrence={resubmitting} onClose={() => setResubmitting(undefined)} onResubmit={props.onResubmit} /> : null}

      {selected ? (
        <OccurrenceDetail
          key={selected.id}
          occurrence={selected}
          canManage={canHandle}
          performers={performers}
          onClose={() => setSelectedId(undefined)}
          onComplete={props.onComplete}
          onRetryDispatch={props.onRetryDispatch}
          members={props.members}
          onAssign={props.onAssign}
          onResubmit={props.onResubmit}
          canOverride={props.canOverride}
          canDeleteAttachments={props.canDeleteAttachments}
          onOverrideComplete={props.onOverrideComplete}
          onSimulate={props.onSimulate}
        />
      ) : null}
    </section>
  );
}
