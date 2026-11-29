'use client';

import type {
  MaintenanceOccurrence,
  OccurrenceEvent,
  OccurrenceProcedureProgress,
  OccurrenceProcedureStep,
  OccurrenceProcedureSummary,
  OccurrenceChecklistItem,
  OccurrenceChecklistStatus,
} from '@enterprise-platform/contracts-maintenance';
import { formatDate, formatDateTime, toast } from '@enterprise-platform/shared-ui';
import {
  ArrowDownUp,
  BadgeCheck,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleX,
  ExternalLink,
  FilePlus2,
  FlaskConical,
  ListChecks,
  Lock,
  MessageSquare,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Trash2,
  TriangleAlert,
  Undo2,
  UserCheck,
  X,
  ArrowRightCircle,
  Repeat2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isDemoActive } from '../demo-flag';
import { loadOccurrenceEvents, loadOccurrenceProcedure, type DemoSimulateAction } from '../maintenance-api';
import { describeError } from '../maintenance-messages';
import {
  describeEventDetail,
  eventActor,
  eventTypeInfo,
  formatDateTimeSeconds,
  orderEvents,
  type EventTone,
} from '../occurrence-events';
import {
  PROCEDURE_STEP_STATUS_LABEL,
  TASK_STATUS_LABEL,
  TASK_STATUS_RANK,
  describeProcedureChips,
  describeSla,
  procedureHref,
  rejectionReasonOf,
  summarizeChecklist,
  taskStatusOf,
} from '../occurrence-rules';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Button } from '../ui/button';
import { FormDialog, FormField } from '../ui/form-dialog';
import { cn } from '../utils';
import { Pill } from './pill';

// ---------------------------------------------------------------- Chip tiến độ trên dòng danh sách

/**
 * Tiến độ quy trình gọn cho một dòng: chip "Bước 2/3 · Quản lý xác nhận · chờ ..." (xanh), "Đầu việc 1/3", "Bị từ chối"
 * (đỏ) kèm lý do ngắn xuống dòng đủ chữ, "Gửi lại lần 2". Phiếu không gắn quy trình thì nói rõ là không có.
 */
export function ProcedureCell({ occurrence, compact = false }: { occurrence: MaintenanceOccurrence; compact?: boolean }) {
  const chips = describeProcedureChips(occurrence);
  if (chips.length === 0) {
    return occurrence.procedureInstanceCode ? (
      <span className="text-xs text-slate-500">Đã gắn quy trình</span>
    ) : compact ? null : (
      <span className="text-xs text-slate-400">Không gắn quy trình</span>
    );
  }
  const reason = rejectionReasonOf(occurrence);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <div className="flex flex-wrap items-start gap-1">
        {chips.map((chip) => (
          <Pill key={chip.text} tone={chip.tone} className="max-w-full rounded-lg text-left leading-snug">
            {chip.text}
          </Pill>
        ))}
      </div>
      {reason ? <span className="break-words text-xs leading-snug text-red-700">Lý do: {reason}</span> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Tải dữ liệu của chi tiết phiếu

/** Khoá đổi khi phiếu đổi tiến độ quy trình, để chi tiết tự tải lại phần của mình. */
export function occurrenceRefreshKey(occurrence: MaintenanceOccurrence): string {
  const procedure = occurrence.procedure;
  return [
    occurrence.id,
    occurrence.status,
    occurrence.completedAt ?? '',
    occurrence.assigneeId ?? '',
    procedure?.attempt ?? '',
    procedure?.status ?? '',
    procedure?.stepsDone ?? '',
    procedure?.checklistDone ?? '',
    procedure?.updatedAt ?? '',
  ].join('|');
}

interface Loaded<T> {
  readonly status: 'loading' | 'ready' | 'error';
  readonly data?: T;
  readonly error?: string;
  readonly reload: () => void;
}

function useLoaded<T>(load: () => Promise<T>, key: string, enabled: boolean, failure: string): Loaded<T> {
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; data?: T; error?: string }>({ status: 'loading' });
  const [nonce, setNonce] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    setState((current) => ({ ...current, status: 'loading', error: undefined }));
    Promise.resolve()
      .then(() => loader.current())
      .then((data) => {
        if (active) setState({ status: 'ready', data });
      })
      .catch((cause: unknown) => {
        if (active) setState((current) => ({ status: 'error', data: current.data, error: describeError(cause, failure) }));
      });
    return () => {
      active = false;
    };
  }, [key, nonce, enabled, failure]);
  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { ...state, reload };
}

/** Tiến độ đầy đủ của hồ sơ Quy trình (các bước, đầu việc, lý do từ chối); chỉ tải khi phiếu có quy trình. */
export function useOccurrenceProcedure(occurrence: MaintenanceOccurrence): Loaded<OccurrenceProcedureProgress> {
  return useLoaded(() => loadOccurrenceProcedure(occurrence.id), occurrenceRefreshKey(occurrence), Boolean(occurrence.procedure), 'Chưa tải được tiến độ quy trình.');
}

/** Lịch sử thao tác của phiếu, cũ trước (thứ tự máy chủ trả). */
export function useOccurrenceEvents(occurrence: MaintenanceOccurrence): Loaded<OccurrenceEvent[]> {
  return useLoaded(() => loadOccurrenceEvents(occurrence.id), occurrenceRefreshKey(occurrence), true, 'Chưa tải được lịch sử thao tác.');
}

// ---------------------------------------------------------------- Khung nhỏ dùng chung

function Section({ title, children, aside, icon }: { title: string; children: ReactNode; aside?: ReactNode; icon?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 rounded-lg border border-slate-200 bg-white p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="m-0 flex items-center gap-1.5 text-sm font-bold text-slate-800">
          {icon}
          {title}
        </h4>
        {aside}
      </div>
      {children}
    </section>
  );
}

function RetryLine({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      <span className="break-words">{message}</span>
      <Button type="button" variant="outline" size="sm" className="bg-white" onClick={onRetry}>
        <RefreshCw />
        Thử lại
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- Các bước của quy trình

const STEP_BAR: Readonly<Record<OccurrenceProcedureStep['status'], string>> = {
  completed: 'bg-emerald-500',
  ready: 'bg-blue-500',
  in_progress: 'bg-blue-500',
  pending: 'bg-slate-200',
  rejected: 'bg-red-500',
  cancelled: 'bg-red-300',
  skipped: 'bg-slate-300',
};

function StepMarker({ status }: { status: OccurrenceProcedureStep['status'] }) {
  const base = 'flex size-6 shrink-0 items-center justify-center rounded-full text-white';
  switch (status) {
    case 'completed':
      return (
        <span className={cn(base, 'bg-emerald-500')} aria-hidden="true">
          <Check className="size-3.5" />
        </span>
      );
    case 'ready':
    case 'in_progress':
      return (
        <span className={cn(base, 'bg-blue-600 ring-4 ring-blue-100')} aria-hidden="true">
          <span className="size-2 rounded-full bg-white" />
        </span>
      );
    case 'rejected':
    case 'cancelled':
      return (
        <span className={cn(base, status === 'rejected' ? 'bg-red-600' : 'bg-red-400')} aria-hidden="true">
          <X className="size-3.5" />
        </span>
      );
    case 'skipped':
      return <span className={cn(base, 'bg-slate-300')} aria-hidden="true" />;
    default:
      return <span className={cn(base, 'border-2 border-slate-300 bg-white')} aria-hidden="true" />;
  }
}

const STEP_TONE: Readonly<Record<OccurrenceProcedureStep['status'], 'green' | 'blue' | 'slate' | 'red'>> = {
  completed: 'green',
  ready: 'blue',
  in_progress: 'blue',
  pending: 'slate',
  rejected: 'red',
  cancelled: 'red',
  skipped: 'slate',
};

/** Một bước: trạng thái, tên, vai, người đã làm và lúc nào, hoặc đang chờ ai và còn bao lâu. */
function StepRow({ step, last, now }: { step: OccurrenceProcedureStep; last: boolean; now: Date }) {
  const waiting = step.status === 'ready' || step.status === 'in_progress';
  const sla = waiting ? describeSla(step.slaDueAt, now) : undefined;
  const who = step.completedByName ?? undefined;
  const role = [step.roleTitle, !waiting && step.status !== 'completed' ? step.assigneeLabel : ''].filter(Boolean).join(' · ');
  return (
    <li className="flex gap-3" aria-current={waiting ? 'step' : undefined}>
      <div className="flex flex-col items-center">
        <StepMarker status={step.status} />
        {!last ? <span className={cn('mt-1 w-0.5 flex-1', step.status === 'completed' ? 'bg-emerald-300' : 'bg-slate-200')} aria-hidden="true" /> : null}
      </div>
      <div className={cn('flex min-w-0 flex-1 flex-col gap-0.5', last ? 'pb-0' : 'pb-3.5')}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn('break-words text-sm font-semibold', step.status === 'pending' ? 'text-slate-500' : 'text-slate-900')}>
            {step.order}. {step.name}
          </span>
          <Pill tone={STEP_TONE[step.status]}>{PROCEDURE_STEP_STATUS_LABEL[step.status]}</Pill>
        </div>
        {role ? <span className="break-words text-xs text-slate-500">Vai: {role}</span> : null}
        {step.status === 'completed' ? (
          <span className="break-words text-xs text-slate-600">
            {who ? `${who} · ` : ''}
            <span className="tabular-nums">{formatDateTime(step.completedAt, '—')}</span>
          </span>
        ) : null}
        {waiting ? (
          <span className="break-words text-xs font-medium text-blue-800">
            Chờ {step.assigneeLabel ?? step.roleTitle ?? 'người phụ trách'}
            {sla ? <span className={cn('ml-1.5 font-semibold', sla.late ? 'text-red-700' : 'text-slate-600')}>· {sla.text}</span> : null}
          </span>
        ) : null}
        {step.status === 'rejected' && step.completedAt ? (
          <span className="break-words text-xs text-red-700">
            {step.completedByName ? `${step.completedByName} · ` : ''}
            <span className="tabular-nums">{formatDateTime(step.completedAt, '')}</span>
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** Thanh phân đoạn: nhìn một cái biết hồ sơ có mấy bước và đang ở đâu. */
function StepBar({ steps }: { steps: readonly OccurrenceProcedureStep[] }) {
  return (
    <div className="flex gap-1" aria-hidden="true">
      {steps.map((step) => (
        <span key={step.id} className={cn('h-1.5 flex-1 rounded-full', STEP_BAR[step.status])} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Đầu việc (checklist) của thiết bị

const TASK_TONE: Readonly<Record<OccurrenceChecklistStatus, 'slate' | 'blue' | 'green' | 'red'>> = {
  open: 'slate',
  in_progress: 'blue',
  completed: 'green',
  cancelled: 'red',
};

interface TaskRow {
  readonly item: OccurrenceChecklistItem;
  /** Thứ tự nhận từ Quy trình, từ 1. */
  readonly order: number;
  readonly status: OccurrenceChecklistStatus;
}

const timeOf = (value: string | undefined): number | undefined => {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
};

const EMPTY = <span className="text-slate-400">—</span>;

/** Hạn đã qua (hết ngày hạn) mà việc còn chưa xong. */
function isLate(row: TaskRow, nowMs: number): boolean {
  const due = timeOf(row.item.dueAt);
  if (due === undefined || (row.status !== 'open' && row.status !== 'in_progress')) return false;
  const end = new Date(due);
  end.setHours(23, 59, 59, 999);
  return end.getTime() < nowMs;
}

/** Ngày giờ xuống dòng đúng chỗ giữa ngày và giờ, không bao giờ ngắt giữa "29/11/20" và "26". */
function DateParts({ value }: { value: string | undefined }) {
  const text = formatDateTime(value, '—');
  const [date, time] = text.split(' ');
  return (
    <span>
      <span className="whitespace-nowrap">{date}</span>
      {time ? ' ' : null}
      {time ? <span className="whitespace-nowrap">{time}</span> : null}
    </span>
  );
}

/** Bảng đầu việc: ai làm gì, ra sao, lúc nào. Cột nào cũng sắp xếp được; việc đã huỷ gạch chữ và không tính tiến độ. */
function taskColumns(nowMs: number, showStep: boolean, showDue: boolean, showEvidence: boolean): DataColumn<TaskRow>[] {
  const muted = (row: TaskRow) => (row.status === 'cancelled' ? 'text-slate-400 line-through decoration-slate-300' : '');
  const all: DataColumn<TaskRow>[] = [
    {
      key: 'title',
      header: 'Đầu việc',
      width: 240,
      minWidth: 140,
      sortValue: (row) => row.item.title,
      render: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className={cn('break-words text-sm font-medium', row.status === 'cancelled' ? muted(row) : 'text-slate-900')}>{row.item.title}</span>
          {showStep && row.item.stepName ? <span className="break-words text-xs text-slate-500">Bước: {row.item.stepName}</span> : null}
        </div>
      ),
    },
    {
      key: 'assignee',
      header: 'Người thực hiện',
      width: 150,
      minWidth: 110,
      sortValue: (row) => row.item.assigneeName ?? '',
      render: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5" title={row.item.assignedByName ? `Giao bởi ${row.item.assignedByName}` : undefined}>
          {row.item.assigneeName ? <span className={cn('break-words text-sm', muted(row))}>{row.item.assigneeName}</span> : <span className="text-xs text-slate-500">Chưa giao</span>}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Trạng thái',
      width: 104,
      minWidth: 92,
      sortValue: (row) => TASK_STATUS_RANK[row.status],
      render: (row) => <Pill tone={TASK_TONE[row.status]}>{TASK_STATUS_LABEL[row.status]}</Pill>,
    },
    {
      key: 'dueAt',
      header: 'Hạn',
      width: 84,
      minWidth: 82,
      sortValue: (row) => timeOf(row.item.dueAt),
      render: (row) =>
        row.item.dueAt ? (
          <span className={cn('whitespace-nowrap text-xs', isLate(row, nowMs) ? 'font-semibold text-red-700' : 'text-slate-700', muted(row))}>{formatDate(row.item.dueAt, '—')}</span>
        ) : (
          EMPTY
        ),
    },
    {
      key: 'doneAt',
      header: 'Hoàn thành lúc',
      width: 150,
      minWidth: 120,
      sortValue: (row) => (row.status === 'completed' ? timeOf(row.item.doneAt) : undefined),
      render: (row) =>
        row.status === 'completed' ? (
          <div className="flex min-w-0 flex-col gap-0.5 text-xs text-slate-800">
            <DateParts value={row.item.doneAt} />
            {row.item.doneByName ? <span className="break-words text-slate-500">{row.item.doneByName}</span> : null}
          </div>
        ) : (
          EMPTY
        ),
    },
    {
      key: 'evidence',
      header: 'Minh chứng',
      width: 84,
      minWidth: 78,
      align: 'right',
      sortValue: (row) => row.item.evidenceCount ?? 0,
      render: (row) =>
        row.item.evidenceCount ? (
          <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap text-xs tabular-nums text-slate-700">
            <Paperclip className="size-3.5 text-slate-400" aria-hidden="true" />
            {row.item.evidenceCount} tệp
          </span>
        ) : (
          EMPTY
        ),
    },
  ];
  // Chỉ hiện cột Hạn / Minh chứng khi có việc nào dùng đến, cho bảng gọn trong ngăn kéo hẹp.
  return all.filter((column) => (column.key !== 'dueAt' || showDue) && (column.key !== 'evidence' || showEvidence));
}

function TaskProgressBar({ done, total }: { done: number; total: number }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label="Tiến độ đầu việc" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <div className={cn('h-full rounded-full transition-all', total > 0 && done === total ? 'bg-emerald-500' : 'bg-blue-500')} style={{ width: `${total > 0 ? (done / total) * 100 : 0}%` }} />
    </div>
  );
}

function ChecklistBlock({
  data,
  summary,
  href,
  now,
}: {
  data: OccurrenceProcedureProgress;
  summary: OccurrenceProcedureSummary;
  href?: string;
  now: Date;
}) {
  const checklist = data.checklist;
  const stats = summarizeChecklist(checklist);
  const rows = useMemo<TaskRow[]>(() => checklist.map((item, index) => ({ item, order: index + 1, status: taskStatusOf(item) })), [checklist]);
  const nowMinute = Math.floor(now.getTime() / 60_000);
  // Tên bước chỉ cần hiện trên từng dòng khi các việc thuộc nhiều bước khác nhau; còn lại đã nói ở khu các bước.
  const showStep = new Set(checklist.map((item) => item.stepName).filter(Boolean)).size > 1;
  const showDue = checklist.some((item) => Boolean(item.dueAt));
  const showEvidence = checklist.some((item) => (item.evidenceCount ?? 0) > 0);
  const columns = useMemo(() => taskColumns(nowMinute * 60_000, showStep, showDue, showEvidence), [nowMinute, showStep, showDue, showEvidence]);
  const openLink = href ? (
    <a href={href} className="inline-flex items-center gap-1 text-sm font-semibold text-blue-700 hover:underline">
      Mở hồ sơ Quy trình
      <ExternalLink className="size-3.5" aria-hidden="true" />
    </a>
  ) : null;
  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
        <ListChecks className="size-4 text-slate-500" aria-hidden="true" />
        Đầu việc
      </span>
      {openLink}
    </div>
  );

  if (checklist.length === 0) {
    const counted = data.source === 'projection' ? (summary.checklistTotal ?? 0) : 0;
    return (
      <div className="flex flex-col gap-2">
        {header}
        {data.plannedTasks ? (
          <p role="status" className="m-0 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              Thiết bị có {data.plannedTasks.count} đầu việc mẫu nhưng người phụ trách bước “{data.plannedTasks.stepName}” chưa phân rã và giao việc. Cần vào hồ sơ Quy trình để Lưu phân rã.
            </span>
          </p>
        ) : counted > 0 ? (
          <>
            <span className="text-sm text-slate-700">
              <strong className="font-semibold tabular-nums text-slate-900">
                {summary.checklistDone ?? 0}/{counted}
              </strong>{' '}
              xong
            </span>
            <TaskProgressBar done={summary.checklistDone ?? 0} total={counted} />
            <p className="m-0 text-xs text-slate-500">Quy trình chưa trả lời nên chưa xem được từng đầu việc, ai làm và lúc nào; đây là số đếm lần cuối.</p>
          </>
        ) : (
          <p className="m-0 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
            Hồ sơ này không có đầu việc thực hiện: quy trình chưa có bước “Thực hiện” (vai E) lấy đầu việc theo thiết bị, nên phiếu chỉ gồm các bước duyệt.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {header}
      <p className="m-0 text-sm text-slate-700">
        <strong className="font-semibold tabular-nums text-slate-900">
          {stats.done}/{stats.total}
        </strong>{' '}
        xong · {stats.people > 0 ? `${stats.people} người tham gia` : 'chưa giao người nào'}
        {stats.cancelled > 0 ? ` · ${stats.cancelled} đầu việc đã huỷ (không tính tiến độ)` : ''}
      </p>
      <TaskProgressBar done={stats.done} total={stats.total} />
      <DataTable
        tableId="maintenance.occurrence.tasks.v2"
        aria-label="Đầu việc của hồ sơ"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.item.id}
        pagination={rows.length > 10 ? { defaultPageSize: 10, pageSizeOptions: [10, 20, 50] } : false}
        className="rounded-md border border-slate-200"
        dense
      />
      <small className="text-xs text-slate-500">Đầu việc được giao và tích xong ở bên Quy trình; Bảo trì chỉ hiện lại để theo dõi. Phiếu tự hoàn thành khi cả hồ sơ hoàn thành.</small>
    </div>
  );
}

// ---------------------------------------------------------------- Khu "Quy trình" trong chi tiết phiếu

export function ProcedureSection({ occurrence, progress, now }: { occurrence: MaintenanceOccurrence; progress: Loaded<OccurrenceProcedureProgress>; now?: Date }) {
  const summary = occurrence.procedure;
  if (!summary) return null;
  const href = procedureHref(occurrence);
  const data = progress.data;
  const steps = data?.steps ?? [];
  const clock = now ?? new Date();
  const total = steps.length || summary.stepsTotal || 0;
  const done = steps.length ? steps.filter((step) => step.status === 'completed').length : summary.stepsDone ?? 0;
  const estimated = data?.stepsEstimated === true;
  return (
    <Section
      title="Quy trình"
      icon={<ArrowRightCircle className="size-4 text-slate-500" aria-hidden="true" />}
      aside={
        href ? (
          <a href={href} className="inline-flex items-center gap-1 text-sm font-semibold text-blue-700 hover:underline">
            Mở hồ sơ {summary.instanceCode}
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        ) : (
          <span className="font-mono text-xs text-slate-600">{summary.instanceCode}</span>
        )
      }
    >
      <p className="m-0 text-sm text-slate-700">
        Lần gửi thứ <strong className="font-semibold text-slate-900">{summary.attempt}</strong>
        {total ? (
          <>
            {' · '}
            <strong className="font-semibold text-slate-900">
              {done}/{total}
            </strong>{' '}
            bước đã xong{estimated ? ' (số bước ước lượng vì quy trình có rẽ nhánh)' : ''}
          </>
        ) : null}
        .
      </p>

      {data?.source === 'projection' ? (
        <p role="status" className="m-0 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>Quy trình chưa trả lời, đang hiện dữ liệu lần cuối lúc {formatDateTime(data.fetchedAt, '—')}.</span>
        </p>
      ) : null}

      {progress.status === 'loading' && !data ? <p className="m-0 text-sm text-slate-500">Đang tải các bước của quy trình…</p> : null}
      {progress.status === 'error' ? <RetryLine message={progress.error ?? 'Chưa tải được tiến độ quy trình.'} onRetry={progress.reload} /> : null}

      {steps.length > 0 ? (
        <>
          <StepBar steps={steps} />
          <ol className="m-0 flex list-none flex-col p-0" aria-label="Các bước của quy trình">
            {steps.map((step, index) => (
              <StepRow key={step.id} step={step} last={index === steps.length - 1} now={clock} />
            ))}
          </ol>
        </>
      ) : null}

      {data ? <ChecklistBlock data={data} summary={summary} href={href} now={clock} /> : null}
    </Section>
  );
}

// ---------------------------------------------------------------- Cảnh báo hồ sơ bị từ chối

/** Khối đỏ nói hồ sơ bị từ chối hoặc huỷ: lý do, ai, lúc nào, ở bước nào; nút chính là Gửi lại quy trình. */
export function RejectionNotice({
  occurrence,
  progress,
  canResubmit,
  onResubmit,
}: {
  occurrence: MaintenanceOccurrence;
  progress?: OccurrenceProcedureProgress;
  canResubmit: boolean;
  onResubmit: () => void;
}) {
  const summary = occurrence.procedure;
  if (!summary) return null;
  const rejection = progress?.rejection;
  const reason = rejection?.reason?.trim() || summary.rejectionReason?.trim() || '';
  const cancelled = summary.status === 'cancelled';
  const facts = [
    rejection?.byName ? `Người ${cancelled ? 'huỷ' : 'từ chối'}: ${rejection.byName}` : '',
    rejection?.at ? `Lúc ${formatDateTime(rejection.at, '')}` : '',
    rejection?.stepName ? `Tại bước “${rejection.stepName}”` : '',
  ].filter(Boolean);
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-lg border border-red-300 bg-red-50 px-3.5 py-3 text-sm text-red-900">
      <strong className="flex items-center gap-2 text-sm font-bold">
        <CircleX className="size-5 shrink-0 text-red-600" aria-hidden="true" />
        Hồ sơ {summary.instanceCode} {cancelled ? 'đã bị huỷ' : 'bị từ chối'}
      </strong>
      <div className="flex flex-col gap-0.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-red-700">Lý do</span>
        <p className="m-0 whitespace-pre-wrap break-words text-sm font-medium">{reason || 'Quy trình không ghi lý do.'}</p>
      </div>
      {facts.length > 0 ? <p className="m-0 break-words text-xs text-red-800">{facts.join(' · ')}</p> : null}
      <p className="m-0 text-xs text-red-800">Phiếu đã mở lại. Sửa hoặc bổ sung theo lý do trên rồi gửi lại để duyệt lần {summary.attempt + 1}.</p>
      {canResubmit ? (
        <div>
          <Button type="button" size="sm" onClick={onResubmit}>
            <Send />
            Gửi lại quy trình
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Hộp: gửi lại quy trình

const TEXTAREA =
  'w-full min-w-0 resize-y rounded-md border border-slate-200 bg-white px-2.5 py-2 text-sm outline-none placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100';

/** Hộp gửi lại quy trình cho phiếu bị từ chối: ghi việc đã sửa/bổ sung (bắt buộc), hiện lần gửi kế tiếp. */
export function ResubmitDialog({
  occurrence,
  onClose,
  onResubmit,
}: {
  occurrence: MaintenanceOccurrence;
  onClose: () => void;
  onResubmit: (id: string, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const summary = occurrence.procedure;
  const reason = summary?.rejectionReason?.trim();
  const submit = async () => {
    if (!note.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await onResubmit(occurrence.id, note.trim());
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Chưa gửi lại được quy trình.'));
    } finally {
      setBusy(false);
    }
  };
  const inputId = `resubmit-${occurrence.id}-note`;
  return (
    // Hộp này nằm trong khung chi tiết (một biểu mẫu khác): chặn sự kiện gửi nổi lên để không gửi nhầm khung ngoài.
    <div onSubmit={(event) => event.stopPropagation()}>
      <FormDialog
        open
        onClose={onClose}
        title="Gửi lại quy trình"
        subtitle={[occurrence.title, occurrence.assetName ?? occurrence.assetCode].filter(Boolean).join(' · ')}
        submitLabel="Gửi lại quy trình"
        submitDisabled={!note.trim()}
        busy={busy}
        dirty={note.trim() !== ''}
        error={error || undefined}
        onSubmit={() => void submit()}
      >
        <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-slate-700">
          <Pill tone="purple">Lần gửi thứ {(summary?.attempt ?? 1) + 1}</Pill>
          Hồ sơ mới sẽ được mở và duyệt lại từ bước đầu.
        </p>
        {reason ? (
          <div className="flex flex-col gap-0.5 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
            <span className="text-xs font-semibold uppercase tracking-wide text-red-700">Lý do lần trước bị từ chối{summary ? ` (${summary.instanceCode})` : ''}</span>
            <span className="whitespace-pre-wrap break-words">{reason}</span>
          </div>
        ) : null}
        <FormField label="Nội dung đã sửa hoặc bổ sung" htmlFor={inputId} required hint="Người duyệt đọc nội dung này đầu tiên. Nêu rõ đã làm gì theo lý do từ chối.">
          <textarea id={inputId} rows={4} className={TEXTAREA} placeholder="Ví dụ: Đã đo lại cách điện, bổ sung biên bản đo và ảnh hiện trường." value={note} onChange={(event) => setNote(event.target.value)} />
        </FormField>
      </FormDialog>
    </div>
  );
}

// ---------------------------------------------------------------- Hộp: đóng tay (quản trị)

/** Quản trị đóng tay phiếu khi hồ sơ Quy trình chưa xong: bắt buộc lý do, nói rõ hậu quả. */
export function OverrideCompleteDialog({
  occurrence,
  onClose,
  onOverride,
}: {
  occurrence: MaintenanceOccurrence;
  onClose: () => void;
  onOverride: (id: string, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const summary = occurrence.procedure;
  const submit = async () => {
    if (!note.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await onOverride(occurrence.id, note.trim());
      onClose();
    } catch (cause) {
      setError(describeError(cause, 'Chưa đóng tay được phiếu.'));
    } finally {
      setBusy(false);
    }
  };
  const inputId = `override-${occurrence.id}-note`;
  return (
    <div onSubmit={(event) => event.stopPropagation()}>
      <FormDialog
        open
        onClose={onClose}
        title="Đóng tay phiếu (quản trị)"
        subtitle={[occurrence.title, occurrence.assetName ?? occurrence.assetCode].filter(Boolean).join(' · ')}
        submitLabel="Đóng tay phiếu"
        submitDisabled={!note.trim()}
        busy={busy}
        dirty={note.trim() !== ''}
        error={error || undefined}
        onSubmit={() => void submit()}
      >
        <div role="alert" className="flex flex-col gap-1 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-900">
          <strong className="flex items-center gap-1.5 font-semibold">
            <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
            Phiếu sẽ đóng dù hồ sơ Quy trình chưa xong
          </strong>
          <span>
            {summary ? `Hồ sơ ${summary.instanceCode} ${summary.status === 'running' ? 'vẫn đang chạy' : 'chưa hoàn thành'}${summary.currentStepName ? ` ở bước “${summary.currentStepName}”` : ''}. ` : ''}
            Chỉ đóng tay khi Quy trình hỏng hoặc hồ sơ kẹt. Phiếu bị khoá, không mở lại được; tên bạn và lý do ghi vào lịch sử phiếu và đánh dấu là đóng tay.
          </span>
        </div>
        <FormField label="Lý do đóng tay" htmlFor={inputId} required hint="Lý do lưu cùng phiếu và hiện trong lịch sử thao tác.">
          <textarea id={inputId} rows={4} className={TEXTAREA} placeholder="Ví dụ: Hồ sơ kẹt do lỗi hệ thống Quy trình, việc đã làm xong ngày 28/11 có biên bản." value={note} onChange={(event) => setNote(event.target.value)} />
        </FormField>
      </FormDialog>
    </div>
  );
}

// ---------------------------------------------------------------- Khối "Hoàn thành phiếu" khi bị hồ sơ chặn

/** Thay cho ô ghi nội dung khi hồ sơ Quy trình chưa xong: nói vì sao chưa hoàn thành được và việc cần làm tiếp. */
export function CompletionBlockedNotice({
  reason,
  canResubmit,
  canOverride,
  onResubmit,
  onOverride,
}: {
  reason: string;
  canResubmit: boolean;
  canOverride: boolean;
  onResubmit: () => void;
  onOverride: () => void;
}) {
  return (
    <Section title="Hoàn thành phiếu" icon={<Lock className="size-4 text-slate-500" aria-hidden="true" />}>
      <p className="m-0 break-words rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800">{reason}</p>
      <p className="m-0 text-xs text-slate-500">Không ghi tay được: khi hồ sơ Quy trình hoàn thành, phiếu tự hoàn thành và ghi vào lịch sử.</p>
      {canResubmit || canOverride ? (
        <div className="flex flex-wrap items-center gap-2">
          {canResubmit ? (
            <Button type="button" size="sm" onClick={onResubmit}>
              <Send />
              Gửi lại quy trình
            </Button>
          ) : null}
          {canOverride ? (
            <Button type="button" variant="outline" size="sm" className="border-red-200 text-red-700 hover:bg-red-50" onClick={onOverride}>
              <ShieldAlert />
              Đóng tay (quản trị)
            </Button>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------- Lịch sử thao tác

const EVENT_ICON: Readonly<Record<string, ReactNode>> = {
  created: <FilePlus2 className="size-3.5" />,
  assigned: <UserCheck className="size-3.5" />,
  dispatched: <Send className="size-3.5" />,
  dispatch_failed: <TriangleAlert className="size-3.5" />,
  procedure_step_changed: <ArrowRightCircle className="size-3.5" />,
  procedure_completed: <BadgeCheck className="size-3.5" />,
  procedure_rejected: <CircleX className="size-3.5" />,
  procedure_cancelled: <Ban className="size-3.5" />,
  procedure_reversed: <Undo2 className="size-3.5" />,
  resubmitted: <Repeat2 className="size-3.5" />,
  reopened: <RotateCcw className="size-3.5" />,
  completed: <CircleCheck className="size-3.5" />,
  completion_blocked: <ShieldAlert className="size-3.5" />,
  attachment_added: <Paperclip className="size-3.5" />,
  attachment_removed: <Trash2 className="size-3.5" />,
  note: <MessageSquare className="size-3.5" />,
};

const EVENT_DOT: Readonly<Record<EventTone, string>> = {
  blue: 'bg-blue-100 text-blue-700',
  green: 'bg-emerald-100 text-emerald-700',
  red: 'bg-red-100 text-red-700',
  amber: 'bg-amber-100 text-amber-800',
  slate: 'bg-slate-100 text-slate-600',
  purple: 'bg-purple-100 text-purple-700',
};

/** Các loại mở sẵn phần chi tiết (lý do, nội dung): đó là điều người đọc cần thấy ngay. */
const OPEN_BY_DEFAULT: ReadonlySet<string> = new Set(['procedure_rejected', 'procedure_cancelled', 'resubmitted', 'completion_blocked']);

function EventRow({ event, last }: { event: OccurrenceEvent; last: boolean }) {
  const info = eventTypeInfo(event.type);
  const rows = describeEventDetail(event);
  const [open, setOpen] = useState(OPEN_BY_DEFAULT.has(event.type) || (event.type === 'completed' && rows.some((row) => row.label === 'Lý do' || row.label === 'Nội dung')));
  return (
    <li className="flex gap-3">
      <div className="flex flex-col items-center">
        <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full', EVENT_DOT[info.tone])} aria-hidden="true">
          {EVENT_ICON[event.type] ?? <MessageSquare className="size-3.5" />}
        </span>
        {!last ? <span className="mt-1 w-0.5 flex-1 bg-slate-200" aria-hidden="true" /> : null}
      </div>
      <div className={cn('flex min-w-0 flex-1 flex-col gap-1', last ? '' : 'pb-3.5')}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
          <time dateTime={event.at} className="font-semibold tabular-nums text-slate-700">
            {formatDateTimeSeconds(event.at) || '—'}
          </time>
          <Pill tone={info.tone}>{info.label}</Pill>
          <span className="break-words">{eventActor(event)}</span>
        </div>
        <p className="m-0 break-words text-sm text-slate-900">{event.summary}</p>
        {rows.length > 0 ? (
          <div className="flex flex-col gap-1">
            <button
              type="button"
              aria-expanded={open}
              className="inline-flex w-fit cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-xs font-semibold text-blue-700 hover:underline"
              onClick={() => setOpen((value) => !value)}
            >
              {open ? <ChevronDown className="size-3.5" aria-hidden="true" /> : <ChevronRight className="size-3.5" aria-hidden="true" />}
              {open ? 'Ẩn chi tiết' : 'Xem chi tiết'}
            </button>
            {open ? (
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                {rows.map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-xs font-semibold text-slate-500">{row.label}</dt>
                    <dd className="m-0 whitespace-pre-wrap break-words text-slate-800">{row.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** Timeline dọc của mọi thao tác trên phiếu, có công tắc mới trước / cũ trước. `fallback` hiện khi chưa có nhật ký. */
export function EventTimeline({ events, fallback }: { events: Loaded<OccurrenceEvent[]>; fallback: ReactNode }) {
  const [direction, setDirection] = useState<'newest' | 'oldest'>('newest');
  const list = events.data ?? [];
  const ordered = orderEvents(list, direction);
  return (
    <Section
      title={list.length > 0 ? `Lịch sử thao tác (${list.length})` : 'Lịch sử thao tác'}
      icon={<ListChecks className="size-4 text-slate-500" aria-hidden="true" />}
      aside={
        list.length > 1 ? (
          <Button type="button" variant="outline" size="sm" aria-label={direction === 'newest' ? 'Đang xếp mới trước, bấm để xếp cũ trước' : 'Đang xếp cũ trước, bấm để xếp mới trước'} onClick={() => setDirection((value) => (value === 'newest' ? 'oldest' : 'newest'))}>
            <ArrowDownUp />
            {direction === 'newest' ? 'Mới trước' : 'Cũ trước'}
          </Button>
        ) : null
      }
    >
      {events.status === 'loading' && !events.data ? <p className="m-0 text-sm text-slate-500">Đang tải lịch sử thao tác…</p> : null}
      {events.status === 'error' ? <RetryLine message={events.error ?? 'Chưa tải được lịch sử thao tác.'} onRetry={events.reload} /> : null}
      {list.length > 0 ? (
        <ol className="m-0 flex list-none flex-col p-0" aria-label="Lịch sử thao tác">
          {ordered.map((event, index) => (
            <EventRow key={event.id} event={event} last={index === ordered.length - 1} />
          ))}
        </ol>
      ) : events.status === 'ready' || events.status === 'error' ? (
        fallback
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------- Mô phỏng Quy trình (chỉ chế độ dữ liệu mẫu)

/** Việc nào mô phỏng được ở trạng thái hiện tại (đúng như hồ sơ thật: xong đầu việc rồi mới đến bước duyệt). */
export function simulationState(occurrence: MaintenanceOccurrence): { canChecklist: boolean; canDecide: boolean; running: boolean } {
  const procedure = occurrence.procedure;
  const running = Boolean(procedure) && procedure?.status === 'running' && occurrence.status !== 'completed';
  const checklistOpen = (procedure?.checklistTotal ?? 0) > (procedure?.checklistDone ?? 0);
  return { running, canChecklist: running && checklistOpen, canDecide: running && !checklistOpen };
}

/**
 * Khung thử luồng Quy trình ở chế độ dữ liệu mẫu: các nút làm thay người thực hiện/quản lý để xem phiếu đổi theo,
 * không ghi gì vào hệ thống thật.
 */
export function DemoSimulationPanel({
  occurrence,
  onSimulate,
}: {
  occurrence: MaintenanceOccurrence;
  onSimulate: (id: string, input: { action: DemoSimulateAction; reason?: string }) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const state = simulationState(occurrence);
  const run = async (action: DemoSimulateAction) => {
    setBusy(true);
    setError('');
    try {
      await onSimulate(occurrence.id, { action, ...(action === 'reject' && { reason: reason.trim() }) });
      if (action === 'reject') setReason('');
    } catch (cause) {
      const message = describeError(cause, 'Mô phỏng không chạy được.');
      setError(message);
      toast.error({ title: message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col gap-2.5 rounded-lg border border-dashed border-violet-300 bg-violet-50/60 p-3.5" aria-label="Mô phỏng Quy trình (chỉ chế độ mẫu)">
      <h4 className="m-0 flex items-center gap-1.5 text-sm font-bold text-violet-900">
        <FlaskConical className="size-4" aria-hidden="true" />
        Mô phỏng Quy trình (chỉ chế độ mẫu)
      </h4>
      <p className="m-0 text-xs text-violet-900/80">Các nút này làm thay người thực hiện và người duyệt bên Quy trình, để xem phiếu đổi theo từng bước. Không ghi gì vào hệ thống thật.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" className="bg-white" disabled={busy || !state.canChecklist} onClick={() => void run('checklist')}>
          <ListChecks />
          Làm xong đầu việc kế tiếp
        </Button>
        <Button type="button" size="sm" variant="outline" className="bg-white" disabled={busy || !state.canDecide} onClick={() => void run('approve')}>
          <Check />
          Quản lý duyệt bước hiện tại
        </Button>
        <Button type="button" size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => void run('undo')}>
          <Undo2 />
          Hoàn tác thao tác trước
        </Button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-xs font-semibold text-violet-900">
          Lý do từ chối
          <input
            type="text"
            className="h-8 w-full min-w-0 rounded-md border border-violet-200 bg-white px-2.5 text-sm font-normal text-slate-900 outline-none placeholder:text-slate-400 focus-visible:border-violet-500"
            placeholder="Ví dụ: Thiếu biên bản đo cách điện"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <Button type="button" size="sm" variant="outline" className="border-red-200 bg-white text-red-700 hover:bg-red-50" disabled={busy || !state.canDecide || !reason.trim()} onClick={() => void run('reject')}>
          <CircleX />
          Quản lý từ chối
        </Button>
      </div>
      {!state.running && occurrence.status !== 'completed' ? <small className="text-xs text-violet-900/80">Hồ sơ không còn chạy: nếu bị từ chối, bấm Gửi lại quy trình ở trên để mở hồ sơ mới.</small> : null}
      {error ? (
        <p role="alert" className="m-0 break-words text-xs text-red-700">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** Có hiện khung mô phỏng không: chỉ chế độ dữ liệu mẫu, và màn hình chính có truyền hàm mô phỏng. */
export function useDemoSimulation(enabled: boolean): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => setActive(enabled && isDemoActive()), [enabled]);
  return active;
}
