'use client';

import type { MaintenanceFrequencyOption, MaintenanceOccurrence, MaintenanceOccurrenceKind, MaintenanceOccurrenceStatus, MaintenanceWorkspace } from '@enterprise-platform/contracts-maintenance';
import { formatDate } from '@enterprise-platform/shared-ui';
import { ArrowRight, CalendarClock, CheckCircle2, ChevronRight, RotateCcw, Send, TriangleAlert, Wrench } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MaintenanceCalendar } from './components/maintenance-calendar';
import { CompleteOccurrenceDialog, Pill, PriorityPill, StatusPill } from './components/occurrence-parts';
import { ProcedureCell, ResubmitDialog } from './components/occurrence-procedure';
import { describeDispatchFailure } from './maintenance-messages';
import { countByTab, filterForTab, groupByUrgency, periodStats, upcomingSchedules, WORK_TABS, type UrgencyKey, type WorkTab } from './overview-model';
import {
  canCompleteOccurrence,
  canResubmit,
  canRetryDispatch,
  completionBlockReason,
  describeDue,
  isAssignedTo,
  isDueWithinSevenDays,
  isOpenOccurrence,
  isOverdueOccurrence,
  isProcedureRejected,
  type OccurrenceQuickFilter,
} from './occurrence-rules';
import { makeFrequencyLookup } from './schedule-rules';
import { Button } from './ui/button';
import { PagerNav } from './ui/pager-nav';
import { TablePagerBar } from './ui/table-pager-bar';
import { useFillViewportHeight } from './ui/use-fill-viewport';
import { cn } from './utils';

/** Việc Tổng quan làm thay người dùng; do màn hình chính cung cấp. */
export interface MaintenanceDashboardActions {
  /** Mở chi tiết một phiếu trong màn Lịch sử. */
  readonly openOccurrence: (id: string) => void;
  /** Mở màn Phiếu phát sinh, lọc sẵn theo loại và bộ lọc nhanh (cùng quy tắc với con số trên Tổng quan). */
  readonly openOccurrences: (options?: { kind?: MaintenanceOccurrenceKind; quick?: OccurrenceQuickFilter }) => void;
  /** Mở Lịch sử đã lọc theo trạng thái. */
  readonly openHistoryByStatus: (status: MaintenanceOccurrenceStatus) => void;
  /** Mở Lịch sử của một thiết bị. */
  readonly openHistoryByAsset: (assetCode: string) => void;
  /** Mở màn Lịch bảo trì. */
  readonly openSchedules: () => void;
  /** Gửi lại phiếu lỗi sang Quy trình; ném lỗi nếu không gửi được. */
  readonly retryDispatch: (id: string) => Promise<void>;
  /** Đóng phiếu kèm ghi chú; ném lỗi nếu không đóng được. */
  readonly completeOccurrence: (id: string, note: string) => Promise<void>;
  /** Gửi lại quy trình cho phiếu bị từ chối (kèm nội dung đã sửa); ném lỗi nếu không gửi được. */
  readonly resubmitOccurrence: (id: string, note: string) => Promise<void>;
}

export interface MaintenanceOverviewData {
  readonly workspace: MaintenanceWorkspace;
  /** Người dùng có quyền xử lý phiếu (đóng phiếu, thử lại). */
  readonly canHandle: boolean;
  readonly frequencies: readonly MaintenanceFrequencyOption[];
  readonly actions: MaintenanceDashboardActions;
}

// ---------------------------------------------------------------- Khung chung

function Panel(props: { title: string; icon?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm', props.className)}>
      <header className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h2 className="m-0 flex items-center gap-2 text-sm font-bold text-slate-800">
          {props.icon}
          {props.title}
        </h2>
        {props.aside}
      </header>
      {props.children}
    </section>
  );
}

function LinkButton(props: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-1 text-[0.8125rem] font-semibold text-blue-700 hover:bg-blue-50"
      onClick={props.onClick}
    >
      {props.children}
      <ArrowRight className="size-3.5" aria-hidden="true" />
    </button>
  );
}

function Empty(props: { children: ReactNode }) {
  return (
    <p className="m-0 flex flex-col items-center gap-1.5 px-4 py-8 text-center text-sm text-slate-500">
      <CheckCircle2 className="size-6 text-emerald-500" aria-hidden="true" />
      {props.children}
    </p>
  );
}

// ---------------------------------------------------------------- Cảnh báo phiếu lỗi tạo bên Quy trình

/**
 * Cảnh báo cố định đầu trang khi có phiếu không tạo được bên Quy trình. Không tắt được: đây là việc làm hỏng luồng.
 * Nói một lần nguyên nhân (gộp các lý do giống nhau) và việc cần làm, thay vì lặp câu lỗi ở từng dòng.
 */
function DispatchFailureBanner({ data }: { data: MaintenanceOverviewData }) {
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const failed = data.workspace.occurrences.filter((item) => item.status === 'failed');
  if (failed.length === 0) return null;
  const reasons = [...new Set(failed.map((item) => describeDispatchFailure(item.failureReason)).filter(Boolean))];
  const retryable = failed.filter(canRetryDispatch);
  const { actions } = data;

  const retryAll = async () => {
    setBusy(true);
    try {
      // Lần lượt từng phiếu: mỗi lần màn hình nạp lại dữ liệu, không bắn dồn yêu cầu sang Quy trình.
      for (const item of retryable) await actions.retryDispatch(item.id).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="alert" className="flex flex-col gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-2">
            <TriangleAlert className="size-5 flex-none text-red-600" aria-hidden="true" />
            <strong className="text-sm font-semibold text-red-900">{failed.length} phiếu chưa tạo được bên Quy trình</strong>
          </span>
          <button type="button" className="w-fit cursor-pointer border-0 bg-transparent p-0 text-[0.8125rem] font-semibold text-red-800 underline hover:text-red-950" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
            {expanded ? 'Thu gọn' : 'Xem nguyên nhân'}
          </button>
        </div>
        <div className="flex flex-none flex-wrap items-center gap-2">
          {data.workspace.permissions.canManageSchedules ? (
            <Button type="button" variant="outline" size="sm" className="rounded-md bg-white" onClick={actions.openSchedules}>
              Mở lịch bảo trì
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" className="rounded-md bg-white" onClick={() => actions.openHistoryByStatus('failed')}>
            Xem danh sách
          </Button>
          {data.canHandle && retryable.length > 0 ? (
            <Button type="button" size="sm" className="rounded-md" disabled={busy} onClick={() => void retryAll()}>
              <RotateCcw />
              {busy ? 'Đang gửi lại…' : retryable.length > 1 ? `Thử lại ${retryable.length} phiếu` : 'Thử lại'}
            </Button>
          ) : null}
        </div>
      </div>
      {expanded ? (
        <div className="flex min-w-0 flex-col gap-1 pl-7">
          {reasons.length ? (
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-sm text-red-800">
              {reasons.map((reason) => (
                <li key={reason} className="break-words">
                  {reason}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="m-0 text-[0.8125rem] text-red-700">Các phiếu này vẫn là việc chưa đóng. Sửa nguyên nhân rồi bấm Thử lại, hoặc đóng phiếu bằng tay.</p>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Dải số liệu

type Tone = 'red' | 'green' | 'blue' | 'slate';
const TONE_TEXT: Readonly<Record<Tone, string>> = { red: 'text-red-700', green: 'text-emerald-700', blue: 'text-blue-700', slate: 'text-slate-900' };
const TONE_BAR: Readonly<Record<Tone, string>> = { red: 'bg-red-500', green: 'bg-emerald-500', blue: 'bg-blue-500', slate: 'bg-slate-300' };

function Stat(props: { label: string; value: number; tone: Tone; sub: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="group relative flex min-w-0 cursor-pointer items-center gap-3 border-0 bg-transparent px-4 py-2.5 text-left transition-colors hover:bg-slate-50 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600"
      aria-label={`${props.label}: ${props.value}. ${props.sub}. Bấm để xem`}
      onClick={props.onClick}
    >
      <span className={cn('absolute inset-y-2 left-0 w-1 rounded-r-full', TONE_BAR[props.tone])} aria-hidden="true" />
      <span className={cn('min-w-8 text-2xl font-bold leading-none tabular-nums', TONE_TEXT[props.tone])}>{props.value}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="break-words text-[0.8125rem] font-semibold text-slate-800">{props.label}</span>
        <span className="break-words text-xs leading-snug text-slate-500">{props.sub}</span>
      </span>
      <ChevronRight className="size-4 flex-none text-slate-300 group-hover:text-blue-600" aria-hidden="true" />
    </button>
  );
}

/** Thanh tình hình gọn một hàng: bốn con số bấm được để xem danh sách, cộng tỷ lệ đúng hạn 30 ngày. */
function StatStrip({ data }: { data: MaintenanceOverviewData }) {
  const { workspace, actions } = data;
  const me = workspace.actor.id;
  const stats = useMemo(() => {
    const open = workspace.occurrences.filter(isOpenOccurrence);
    const late = open.filter((item) => isOverdueOccurrence(item));
    const lateIncidents = late.filter((item) => item.kind === 'incident').length;
    const incidents = open.filter((item) => item.kind === 'incident');
    const mine = open.filter((item) => isAssignedTo(item, me));
    const soonSchedules = upcomingSchedules(workspace.schedules);
    const soonOccurrences = open.filter((item) => isDueWithinSevenDays(item) && !isOverdueOccurrence(item));
    return { late, lateIncidents, incidents, mine, soonSchedules, soonOccurrences, highIncidents: incidents.filter((item) => item.priority === 'High' || item.priority === 'Emergency').length, mineLate: mine.filter((item) => isOverdueOccurrence(item)).length };
  }, [workspace, me]);
  const period = useMemo(() => periodStats(workspace.occurrences, new Date(), 30), [workspace.occurrences]);
  const soonCount = stats.soonSchedules.length + stats.soonOccurrences.length;
  const firstSoon = stats.soonSchedules[0]?.nextDueAt;

  return (
    <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:grid-cols-5 lg:divide-y-0">
      <Stat
        label="Quá hạn"
        value={stats.late.length}
        tone={stats.late.length > 0 ? 'red' : 'green'}
        sub={
          stats.late.length === 0
            ? 'Không có phiếu quá hạn'
            : [stats.late.length - stats.lateIncidents > 0 ? `${stats.late.length - stats.lateIncidents} định kỳ` : '', stats.lateIncidents > 0 ? `${stats.lateIncidents} sự cố` : ''].filter(Boolean).join(' · ')
        }
        onClick={() => actions.openOccurrences({ quick: 'overdue' })}
      />
      <Stat
        label="Sắp đến hạn 7 ngày"
        value={soonCount}
        tone="blue"
        sub={soonCount === 0 ? 'Chưa có lịch sắp đến hạn' : firstSoon ? `Sớm nhất ${formatDate(firstSoon)}` : 'Có phiếu đến hạn trong tuần'}
        onClick={actions.openSchedules}
      />
      <Stat
        label="Sự cố đang mở"
        value={stats.incidents.length}
        tone={stats.incidents.length > 0 ? 'red' : 'green'}
        sub={stats.highIncidents > 0 ? `${stats.highIncidents} ưu tiên cao` : stats.incidents.length === 0 ? 'Không có sự cố đang mở' : 'Không có sự cố ưu tiên cao'}
        onClick={() => actions.openOccurrences({ kind: 'incident', quick: 'open' })}
      />
      <Stat
        label="Việc của tôi"
        value={stats.mine.length}
        tone={stats.mineLate > 0 ? 'red' : stats.mine.length === 0 ? 'green' : 'slate'}
        sub={stats.mine.length === 0 ? 'Bạn không có việc đang chờ' : stats.mineLate > 0 ? `${stats.mineLate} đã quá hạn` : 'Chưa có việc quá hạn'}
        onClick={() => actions.openOccurrences({ quick: 'mine' })}
      />
      <div className="col-span-2 flex min-w-0 items-center gap-3 px-4 py-2.5 lg:col-span-1">
        <span className={cn('min-w-8 text-2xl font-bold leading-none tabular-nums', period.onTimePercent === null ? 'text-slate-400' : period.onTimePercent >= 80 ? 'text-emerald-700' : period.onTimePercent >= 50 ? 'text-amber-700' : 'text-red-700')}>
          {period.onTimePercent === null ? '—' : `${period.onTimePercent}%`}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="break-words text-[0.8125rem] font-semibold text-slate-800">Đúng hạn 30 ngày</span>
          <span className="break-words text-xs leading-snug text-slate-500">{period.onTimeTotal === 0 ? 'Chưa có phiếu hoàn thành' : `${period.completed} phiếu hoàn thành`}</span>
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Việc cần làm

const URGENCY_STYLE: Readonly<Record<UrgencyKey, { bar: string; head: string }>> = {
  attention: { bar: 'bg-red-600', head: 'text-red-800' },
  overdue: { bar: 'bg-red-500', head: 'text-red-700' },
  today: { bar: 'bg-amber-500', head: 'text-amber-700' },
  week: { bar: 'bg-blue-400', head: 'text-blue-700' },
  later: { bar: 'bg-slate-300', head: 'text-slate-600' },
};

/** Trạng thái đáng chú ý trên dòng: chỉ hiện khi khác bình thường (đã tạo phiếu / đã lên lịch là mặc định, không cần nhắc). */
const NOTABLE_STATUS: ReadonlySet<MaintenanceOccurrenceStatus> = new Set(['failed', 'dispatch_pending', 'in_progress', 'blocked']);

function WorkRow(props: {
  item: MaintenanceOccurrence;
  urgency: UrgencyKey;
  cycle?: string;
  canHandle: boolean;
  busy: boolean;
  onOpen: () => void;
  onComplete: () => void;
  onRetry: () => void;
  onResubmit: () => void;
}) {
  const { item } = props;
  const due = describeDue(item);
  const blocked = completionBlockReason(item);
  const meta = [item.assetName ? `${item.assetName} (${item.assetCode})` : item.assetCode, props.cycle, item.assigneeName ? `Giao cho ${item.assigneeName}` : 'Chưa giao người'].filter(Boolean);
  return (
    <li className="flex items-stretch gap-3 border-b border-slate-100 px-4 py-3 last:border-b-0 hover:bg-slate-50/70">
      <span className={cn('w-1 flex-none rounded-full', URGENCY_STYLE[props.urgency].bar)} aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <button type="button" className="flex min-w-0 cursor-pointer flex-col gap-1 border-0 bg-transparent p-0 text-left" onClick={props.onOpen}>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="break-words text-sm font-semibold text-slate-900">{item.title}</span>
            {item.kind === 'incident' ? <Pill tone="red">Sự cố</Pill> : null}
            {item.priority === 'High' || item.priority === 'Emergency' ? <PriorityPill priority={item.priority} /> : null}
            {NOTABLE_STATUS.has(item.status) ? <StatusPill status={item.status} /> : null}
          </span>
          <span className="break-words text-xs leading-snug text-slate-500">{meta.join(' · ')}</span>
        </button>
        {item.procedure ? <ProcedureCell occurrence={item} compact /> : null}
      </div>
      <div className="flex flex-none flex-col items-end gap-2 sm:flex-row sm:items-start">
        <span className="flex flex-col items-end text-right">
          {due.text ? <span className={cn('text-[0.8125rem] font-semibold', due.late ? 'text-red-700' : 'text-slate-700')}>{due.text}</span> : null}
          <small className="text-xs tabular-nums text-slate-500">{formatDate(item.dueAt)}</small>
        </span>
        {props.canHandle ? (
          <span className="flex flex-wrap justify-end gap-1.5">
            {canRetryDispatch(item) ? (
              <Button type="button" variant="outline" size="sm" className="rounded-md" disabled={props.busy} aria-label={`Thử lại tạo phiếu: ${item.title}`} onClick={props.onRetry}>
                <RotateCcw />
                Thử lại
              </Button>
            ) : null}
            {canResubmit(item) ? (
              <Button type="button" size="sm" className="rounded-md" aria-label={`Gửi lại quy trình: ${item.title}`} onClick={props.onResubmit}>
                <Send />
                Gửi lại
              </Button>
            ) : null}
            {canCompleteOccurrence(item) ? (
              blocked ? (
                <Button type="button" variant="outline" size="sm" className="rounded-md" disabled title={blocked} aria-label={`Hoàn thành: ${item.title}. Chưa hoàn thành được: ${blocked}`}>
                  <CheckCircle2 />
                  Hoàn thành
                </Button>
              ) : (
                <Button type="button" variant="outline" size="sm" className="rounded-md" aria-label={`Hoàn thành: ${item.title}`} onClick={props.onComplete}>
                  <CheckCircle2 />
                  Hoàn thành
                </Button>
              )
            ) : null}
          </span>
        ) : null}
      </div>
    </li>
  );
}

const PAGE_SIZES = [10, 20, 50] as const;
const PAGE_SIZE_KEY = 'maintenance.overview.pageSize';

function readPageSize(): number {
  try {
    const saved = Number(window.localStorage.getItem(PAGE_SIZE_KEY));
    return (PAGE_SIZES as readonly number[]).includes(saved) ? saved : 10;
  } catch {
    return 10;
  }
}

/**
 * Danh sách việc cần làm: khung cao cố định (do bố cục trang quyết định) nên 3 hay 300 phiếu thì trang vẫn gọn một màn
 * hình. Phiếu xếp theo mức khẩn cấp rồi chia trang (10/20/50 phiếu một trang, nhớ lựa chọn); trong một trang danh sách
 * cuộn trong khung. Tiêu đề nhóm (Quá hạn, Hôm nay...) hiện số phiếu của cả nhóm, không chỉ phần của trang.
 */
function WorkQueue({ data }: { data: MaintenanceOverviewData }) {
  const { workspace, actions } = data;
  const me = workspace.actor.id;
  const [tab, setTab] = useState<WorkTab>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(10);
  useEffect(() => setPageSize(readPageSize()), []);
  const [completing, setCompleting] = useState<MaintenanceOccurrence>();
  const [resubmitting, setResubmitting] = useState<MaintenanceOccurrence>();
  const [retrying, setRetrying] = useState<string>();
  const rejectedCount = useMemo(() => workspace.occurrences.filter(isProcedureRejected).length, [workspace.occurrences]);
  const lookup = useMemo(() => makeFrequencyLookup(data.frequencies), [data.frequencies]);
  const scheduleById = useMemo(() => new Map(workspace.schedules.map((schedule) => [schedule.id, schedule])), [workspace.schedules]);
  const counts = useMemo(() => countByTab(workspace.occurrences, me), [workspace.occurrences, me]);
  const groups = useMemo(() => groupByUrgency(filterForTab(workspace.occurrences, tab, me)), [workspace.occurrences, tab, me]);
  const total = counts[tab];
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, pageCount);

  // Chia trang theo thứ tự đã xếp (nhóm khẩn cấp trước), rồi gom lại theo nhóm trong trang đó.
  const shownGroups = useMemo(() => {
    const flat = groups.flatMap((group) => group.items.map((item) => ({ key: group.key, item })));
    const slice = flat.slice((current - 1) * pageSize, current * pageSize);
    return groups
      .map((group) => ({ key: group.key, label: group.label, total: group.items.length, items: slice.filter((entry) => entry.key === group.key).map((entry) => entry.item) }))
      .filter((group) => group.items.length > 0);
  }, [groups, current, pageSize]);

  const openAll = () => {
    if (tab === 'mine') actions.openOccurrences({ quick: 'mine' });
    else actions.openOccurrences({ kind: tab === 'all' ? undefined : tab, quick: 'open' });
  };
  const changePageSize = (next: number) => {
    setPageSize(next);
    setPage(1);
    try {
      window.localStorage.setItem(PAGE_SIZE_KEY, String(next));
    } catch {
      // Không nhớ được lựa chọn: vẫn dùng bình thường.
    }
  };

  return (
    <Panel
      title="Việc cần làm"
      icon={<Wrench className="size-4 text-slate-400" aria-hidden="true" />}
      aside={
        <div role="tablist" aria-label="Nhóm việc" className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
          {WORK_TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 rounded-md border-0 px-2.5 py-1 text-[0.8125rem] font-semibold transition-colors',
                tab === entry.id ? 'bg-white text-slate-900 shadow-sm' : 'bg-transparent text-slate-600 hover:text-slate-900',
              )}
              onClick={() => {
                setTab(entry.id);
                setPage(1);
              }}
            >
              {entry.label}
              <span className={cn('rounded-full px-1.5 text-xs tabular-nums', tab === entry.id ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-700')}>{counts[entry.id]}</span>
            </button>
          ))}
        </div>
      }
      className="h-full"
    >
      {rejectedCount > 0 ? (
        <div role="alert" className="flex flex-none flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-red-200 bg-red-50 px-4 py-2 text-[0.8125rem] text-red-900">
          <span className="flex min-w-0 items-center gap-2">
            <TriangleAlert className="size-4 flex-none text-red-600" aria-hidden="true" />
            <span className="break-words">
              <strong className="font-semibold">{rejectedCount} phiếu bị Quy trình từ chối</strong>, cần xem lý do, sửa rồi gửi lại.
            </span>
          </span>
          <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-[0.8125rem] font-semibold text-red-800 underline hover:text-red-950" onClick={() => actions.openOccurrences({ quick: 'rejected' })}>
            Xem các phiếu này
          </button>
        </div>
      ) : null}
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto">
        {shownGroups.length === 0 ? (
          <Empty>{tab === 'mine' ? 'Bạn chưa có việc nào đang chờ.' : tab === 'incident' ? 'Không có sự cố nào đang mở.' : 'Không có việc nào đang chờ. Mọi thứ đã xử lý xong.'}</Empty>
        ) : (
          shownGroups.map((group) => (
            <div key={group.key}>
              <h3 className={cn('sticky top-0 z-10 m-0 flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-1.5 text-xs font-bold uppercase tracking-wide', URGENCY_STYLE[group.key].head)}>
                {group.label}
                <span className="rounded-full bg-white px-1.5 text-xs font-semibold tabular-nums text-slate-600 ring-1 ring-slate-200">{group.total}</span>
              </h3>
              <ul className="m-0 list-none p-0">
                {group.items.map((item) => {
                  const schedule = item.scheduleId ? scheduleById.get(item.scheduleId) : undefined;
                  return (
                    <WorkRow
                      key={item.id}
                      item={item}
                      urgency={group.key}
                      cycle={schedule ? `Chu kỳ ${lookup(schedule.frequency).label.toLowerCase()}` : undefined}
                      canHandle={data.canHandle}
                      busy={retrying === item.id}
                      onOpen={() => actions.openOccurrence(item.id)}
                      onComplete={() => setCompleting(item)}
                      onResubmit={() => setResubmitting(item)}
                      onRetry={() => {
                        setRetrying(item.id);
                        void actions.retryDispatch(item.id).catch(() => undefined).finally(() => setRetrying(undefined));
                      }}
                    />
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>
      <div className="flex-none">
        <TablePagerBar
          summary={total === 0 ? 'Không có phiếu' : <>Hiển thị <strong>{(current - 1) * pageSize + 1}–{Math.min(current * pageSize, total)}</strong> / <strong>{total}</strong> phiếu</>}
          pageSize={pageSize}
          pageSizeOptions={PAGE_SIZES}
          onPageSizeChange={changePageSize}
        >
          {total > 0 ? <LinkButton onClick={openAll}>Mở danh sách đầy đủ</LinkButton> : null}
          <PagerNav page={current} pageCount={pageCount} onPage={(next) => setPage(Math.min(Math.max(1, next), pageCount))} />
        </TablePagerBar>
      </div>
      {completing ? <CompleteOccurrenceDialog occurrence={completing} onClose={() => setCompleting(undefined)} onComplete={actions.completeOccurrence} /> : null}
      {resubmitting ? <ResubmitDialog key={resubmitting.id} occurrence={resubmitting} onClose={() => setResubmitting(undefined)} onResubmit={actions.resubmitOccurrence} /> : null}
    </Panel>
  );
}

// ---------------------------------------------------------------- Lịch bảo trì (dạng lịch)

function SchedulePanel({ data }: { data: MaintenanceOverviewData }) {
  const { workspace, actions } = data;
  const lookup = useMemo(() => makeFrequencyLookup(data.frequencies), [data.frequencies]);
  return (
    <Panel title="Lịch bảo trì" icon={<CalendarClock className="size-4 text-slate-400" aria-hidden="true" />} aside={<LinkButton onClick={actions.openSchedules}>Xem kế hoạch</LinkButton>} className="h-full">
      <div className="min-h-0 flex-1 px-3 py-3">
        <MaintenanceCalendar
          variant="summary"
          schedules={workspace.schedules}
          occurrences={workspace.occurrences}
          frequency={lookup}
          onOpenEntry={(entry) => (entry.occurrenceId ? actions.openOccurrence(entry.occurrenceId) : actions.openSchedules())}
        />
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- Trang Tổng quan

export function MaintenanceOverview({ data }: { data: MaintenanceOverviewData }) {
  // Hai khung chính (việc cần làm, lịch) cao bằng nhau và chiếm đúng phần màn hình còn lại, nên cả trang gọn một khung
  // hình. Màn hẹp (xếp một cột) thì để từng khung theo chiều cao riêng và trang cuộn như thường.
  const gridRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    // Môi trường không có matchMedia (jsdom khi kiểm thử, trình duyệt rất cũ): coi như màn hẹp.
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(min-width: 1280px)');
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!wide && gridRef.current) {
      gridRef.current.style.height = '';
      gridRef.current.style.marginBottom = '';
    }
  }, [wide]);
  useFillViewportHeight(wide ? gridRef : { current: null }, 420, wide, 16);

  return (
    <div className="flex flex-col gap-4">
      <DispatchFailureBanner data={data} />
      <StatStrip data={data} />
      <div ref={gridRef} className="grid min-h-0 gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <div className="min-h-[28rem] xl:min-h-0">
          <WorkQueue data={data} />
        </div>
        <div className="min-h-[34rem] xl:min-h-0">
          <SchedulePanel data={data} />
        </div>
      </div>
    </div>
  );
}
