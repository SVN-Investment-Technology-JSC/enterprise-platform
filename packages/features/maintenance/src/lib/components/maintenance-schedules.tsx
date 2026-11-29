'use client';

import type {
  MaintenanceFrequencyOption,
  MaintenanceOccurrence,
  MaintenanceProcedureCatalogEntry,
  MaintenanceSchedule,
} from '@enterprise-platform/contracts-maintenance';
import { formatDate, SearchableSelect } from '@enterprise-platform/shared-ui';
import { AlertTriangle, CalendarDays, List, MoreHorizontal, Pause, Play, Plus, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CalendarEntry } from '../calendar-model';
import {
  PRIORITY_RANK,
  describeProcedureAdvice,
  describeProcedureProblem,
  describeScheduleDue,
  describeStatus,
  dueAfterSkip,
  dueSortValue,
  hasProcedureProblem,
  makeFrequencyLookup,
  needsProcedureRepick,
  procedureHealth,
  scheduleSearchText,
  type ProcedureHealth,
} from '../schedule-rules';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Input } from '../ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { SELECT_CLASS } from '../ui/select-class';
import { Tip } from '../ui/tooltip';
import { useFillViewportHeight } from '../ui/use-fill-viewport';
import { useMediaQuery } from '../ui/use-media-query';
import { cn } from '../utils';
import { MaintenanceCalendar } from './maintenance-calendar';
import { Pill, PriorityPill } from './occurrence-parts';
import {
  ScheduleEditDialog,
  ScheduleProcedureDialog,
  type ApplySchedulePatch,
  type ScheduleMember,
} from './schedule-dialogs';

const STATUS_TONE = { running: 'green', paused: 'amber', draft: 'slate' } as const;
const STATUS_RANK = { running: 0, paused: 1, draft: 2 } as const;

const DUE_CLASS = {
  late: 'text-red-700',
  soon: 'text-amber-700',
  normal: 'text-slate-800',
  muted: 'text-slate-500',
} as const;

type ScheduleViewMode = 'list' | 'calendar';
const VIEW_MODE_KEY = 'maintenance.schedules.view';
const VIEW_MODES: readonly { id: ScheduleViewMode; label: string; icon: ReactNode }[] = [
  { id: 'list', label: 'Danh sách', icon: <List className="size-4" aria-hidden="true" /> },
  { id: 'calendar', label: 'Lịch', icon: <CalendarDays className="size-4" aria-hidden="true" /> },
];

type StatusFilter = 'all' | 'active' | 'paused' | 'draft' | 'attention';

const PRIORITY_OPTIONS = [
  { value: 'all', label: 'Mọi mức ưu tiên' },
  { value: 'High', label: 'Cao' },
  { value: 'Normal', label: 'Thường' },
  { value: 'Low', label: 'Thấp' },
];

export interface MaintenanceSchedulesTableProps {
  readonly schedules: readonly MaintenanceSchedule[];
  readonly canManage: boolean;
  readonly busy: boolean;
  /** Tên thiết bị theo mã (lấy từ Kho); thiếu thì hiện mã. */
  readonly assetNames: ReadonlyMap<string, string>;
  /** Cả danh mục tần suất (kể cả tần suất đã tắt mà lịch cũ còn dùng). */
  readonly frequencies: readonly MaintenanceFrequencyOption[];
  readonly procedureCatalog: readonly MaintenanceProcedureCatalogEntry[];
  readonly members: readonly ScheduleMember[];
  /** Đổi trạng thái cả lô lịch trong MỘT lần gọi (màn hình cha nạp lại đúng một lần). */
  readonly onToggle: (schedules: readonly MaintenanceSchedule[], nextStatus: 'active' | 'paused') => void | Promise<void>;
  readonly onSkipOnce: (schedules: readonly MaintenanceSchedule[]) => void | Promise<void>;
  /** Xoá hẳn một lịch chưa sinh phiếu nào (máy chủ từ chối với lịch đã có phiếu). Thiếu thì không có mục "Xoá lịch". */
  readonly onDelete?: (schedule: MaintenanceSchedule) => void | Promise<void>;
  /** Sửa người phụ trách, ưu tiên, quy trình (và chạy lại) của một hay nhiều lịch; `true` khi tất cả thành công. */
  readonly onUpdate: ApplySchedulePatch;
  readonly onCreateSchedule: () => void;
  /** Các phiếu đã sinh, để chế độ Lịch vẽ cả việc quá hạn, đang mở và đã xong; bỏ trống thì lịch chỉ có việc sắp tới. */
  readonly occurrences?: readonly MaintenanceOccurrence[];
  /** Mở chi tiết phiếu (từ hộp ngày của chế độ Lịch). */
  readonly onOpenOccurrence?: (id: string) => void;
}

type Pending = { readonly kind: 'pause' | 'resume' | 'skip' | 'delete'; readonly targets: readonly MaintenanceSchedule[] };

interface Row {
  readonly schedule: MaintenanceSchedule;
  readonly assetName: string;
  readonly health: ProcedureHealth;
}

export function MaintenanceSchedulesTable({
  schedules,
  canManage,
  busy,
  assetNames,
  frequencies,
  procedureCatalog,
  members,
  onToggle,
  onSkipOnce,
  onDelete,
  onUpdate,
  onCreateSchedule,
  occurrences = [],
  onOpenOccurrence,
}: MaintenanceSchedulesTableProps) {
  const [filterText, setFilterText] = useState('');
  const [filterStatus, setFilterStatus] = useState<StatusFilter>('all');
  const [filterPriority, setFilterPriority] = useState('all');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<Pending>();
  const lastPending = useRef<Pending | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [editing, setEditing] = useState<MaintenanceSchedule>();
  const [repicking, setRepicking] = useState<readonly MaintenanceSchedule[]>([]);
  const [mode, setMode] = useState<ScheduleViewMode>('list');

  // Nhớ kiểu xem theo từng máy; đọc sau khi hiện lần đầu để không lệch với trang dựng sẵn.
  useEffect(() => {
    try {
      if (window.localStorage.getItem(VIEW_MODE_KEY) === 'calendar') setMode('calendar');
    } catch {
      /* trình duyệt chặn lưu trữ: dùng mặc định */
    }
  }, []);
  const changeMode = (next: ScheduleViewMode) => {
    setMode(next);
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      /* không lưu được thì thôi */
    }
  };

  const lookup = useMemo(() => makeFrequencyLookup(frequencies), [frequencies]);
  /** Lịch đã sinh ít nhất một phiếu thì không xoá được (phải tạm dừng để giữ lịch sử); máy chủ cũng chặn như vậy. */
  const scheduleIdsWithOccurrences = useMemo(() => new Set(occurrences.flatMap((item) => (item.scheduleId ? [item.scheduleId] : []))), [occurrences]);
  const rows = useMemo<Row[]>(
    () =>
      schedules.map((schedule) => ({
        schedule,
        assetName: assetNames.get(schedule.assetCode) ?? schedule.assetCode,
        health: procedureHealth(schedule, procedureCatalog),
      })),
    [schedules, assetNames, procedureCatalog],
  );

  const counts = useMemo(() => {
    const result = { all: rows.length, active: 0, paused: 0, draft: 0, attention: 0 };
    for (const row of rows) {
      result[row.schedule.status] += 1;
      if (hasProcedureProblem(row.health)) result.attention += 1;
    }
    return result;
  }, [rows]);
  /** Lịch cần chọn lại quy trình (quy trình đã ngừng dùng hoặc không còn): sửa được ngay tại đây. */
  const repickable = useMemo(() => rows.filter((row) => needsProcedureRepick(row.health)).map((row) => row.schedule), [rows]);
  const moduleOff = rows.filter((row) => row.health === 'module_off').length;

  const visible = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    return rows.filter((row) => {
      const { schedule } = row;
      if (filterStatus === 'attention' ? !hasProcedureProblem(row.health) : filterStatus !== 'all' && schedule.status !== filterStatus) {
        return false;
      }
      if (filterPriority !== 'all' && schedule.priority !== filterPriority) return false;
      return !query || scheduleSearchText(schedule, row.assetName).includes(query);
    });
  }, [rows, filterText, filterStatus, filterPriority]);

  // Chế độ Lịch dùng đúng bộ lọc của danh sách: lịch nào bị lọc thì phiếu của nó cũng ẩn (sự cố không thuộc lịch nào nên chỉ hiện khi chưa lọc).
  const calendarSchedules = useMemo(() => visible.map((row) => row.schedule), [visible]);
  const calendarOccurrences = useMemo(() => {
    const ids = new Set(calendarSchedules.map((item) => item.id));
    const filtered = filterText.trim() !== '' || filterStatus !== 'all' || filterPriority !== 'all';
    return occurrences.filter((item) => (item.scheduleId ? ids.has(item.scheduleId) : !filtered));
  }, [calendarSchedules, occurrences, filterText, filterStatus, filterPriority]);
  const openCalendarEntry = (entry: CalendarEntry) => {
    if (entry.occurrenceId) {
      onOpenOccurrence?.(entry.occurrenceId);
      return;
    }
    const target = schedules.find((item) => item.id === entry.scheduleId);
    if (target) setEditing(target);
  };
  const canOpenCalendarEntry = (entry: CalendarEntry) => (entry.occurrenceId ? onOpenOccurrence !== undefined : canManage && entry.scheduleId !== undefined);

  const hasFilter = filterText.trim() !== '' || filterStatus !== 'all' || filterPriority !== 'all';
  const resetFilters = () => {
    setFilterText('');
    setFilterStatus('all');
    setFilterPriority('all');
  };

  // ---- chọn nhiều lịch
  const healthById = new Map(rows.map((row) => [row.schedule.id, row.health]));
  const blocked = (schedule: MaintenanceSchedule) => needsProcedureRepick(healthById.get(schedule.id) ?? 'none');
  const selected = schedules.filter((schedule) => selectedIds.has(schedule.id));
  const selectedRunning = selected.filter((schedule) => schedule.status === 'active');
  const selectedStopped = selected.filter((schedule) => schedule.status !== 'active');
  const selectedResumable = selectedStopped.filter((schedule) => !blocked(schedule));
  const selectedBlocked = selectedStopped.filter(blocked);
  const allVisibleSelected = visible.length > 0 && visible.every((row) => selectedIds.has(row.schedule.id));
  const someVisibleSelected = !allVisibleSelected && visible.some((row) => selectedIds.has(row.schedule.id));
  const toggleId = (id: string) =>
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // ---- thao tác
  const resumeOne = (schedule: MaintenanceSchedule) => {
    // Quy trình hỏng mà bật lại thì lịch sinh phiếu ra là lỗi: bắt chọn lại quy trình trước (máy chủ không chặn chỗ này).
    if (blocked(schedule)) setRepicking([schedule]);
    else void onToggle([schedule], 'active');
  };

  const confirmAction = async () => {
    if (!pending) return;
    setRunning(true);
    try {
      if (pending.kind === 'delete') await onDelete?.(pending.targets[0]);
      else if (pending.kind === 'skip') await onSkipOnce(pending.targets);
      else await onToggle(pending.targets, pending.kind === 'pause' ? 'paused' : 'active');
      setSelectedIds((current) => {
        const next = new Set(current);
        for (const target of pending.targets) next.delete(target.id);
        return next;
      });
    } finally {
      setRunning(false);
      setPending(undefined);
    }
  };

  const columns: DataColumn<Row>[] = [];
  if (canManage) {
    columns.push({
      key: 'select',
      label: 'Chọn',
      width: 48,
      minWidth: 48,
      align: 'center',
      sortValue: false,
      header: (
        <Checkbox
          aria-label="Chọn tất cả lịch đang hiện"
          checked={allVisibleSelected}
          indeterminate={someVisibleSelected}
          disabled={busy || visible.length === 0}
          onCheckedChange={(checked) =>
            setSelectedIds((current) => {
              const next = new Set(current);
              for (const row of visible) {
                if (checked) next.add(row.schedule.id);
                else next.delete(row.schedule.id);
              }
              return next;
            })
          }
        />
      ),
      render: (row) => (
        <Checkbox
          aria-label={`Chọn lịch của ${row.assetName}, ${lookup(row.schedule.frequency).label}`}
          checked={selectedIds.has(row.schedule.id)}
          disabled={busy}
          onCheckedChange={() => toggleId(row.schedule.id)}
        />
      ),
    });
  }
  columns.push(
    {
      key: 'asset',
      header: 'Thiết bị',
      width: 230,
      sortValue: (row) => row.assetName,
      render: (row) => (
        <div className="flex flex-col gap-0.5">
          <span className="break-words font-semibold">{row.assetName}</span>
          {row.assetName !== row.schedule.assetCode ? (
            <span className="break-words font-mono text-xs text-slate-500">{row.schedule.assetCode}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'frequency',
      header: 'Tần suất',
      width: 150,
      sortValue: (row) => lookup(row.schedule.frequency).cycleDays,
      render: (row) => {
        const info = lookup(row.schedule.frequency);
        return (
          <div className="flex flex-col gap-0.5">
            <span className="break-words font-medium">{info.label}</span>
            {info.cycle ? <span className="text-xs text-slate-500">{info.cycle}</span> : null}
            {info.known && !info.active ? <span className="text-xs text-amber-700">Tần suất đã tắt trong Cài đặt</span> : null}
            {!info.known ? <span className="text-xs text-amber-700">Không còn trong danh mục tần suất</span> : null}
          </div>
        );
      },
    },
    {
      key: 'due',
      header: 'Đến hạn tiếp theo',
      width: 170,
      sortValue: (row) => dueSortValue(row.schedule),
      render: (row) => {
        const due = describeScheduleDue(row.schedule);
        return (
          <div className="flex flex-col gap-0.5">
            <span className={cn('break-words font-medium', DUE_CLASS[due.tone])}>{due.text}</span>
            {due.detail ? <span className="text-xs text-slate-500">{due.detail}</span> : null}
          </div>
        );
      },
    },
    {
      key: 'procedure',
      header: 'Quy trình',
      width: 260,
      sortValue: (row) => row.schedule.procedureDefinitionName ?? row.schedule.procedureDefinitionCode,
      render: (row) => (
        <ProcedureCell row={row} canManage={canManage} busy={busy} onRepick={() => setRepicking([row.schedule])} />
      ),
    },
    {
      key: 'status',
      header: 'Trạng thái',
      width: 190,
      sortValue: (row) => STATUS_RANK[describeStatus(row.schedule, row.health).tone],
      render: (row) => {
        const status = describeStatus(row.schedule, row.health);
        return (
          <div className="flex flex-col items-start gap-1">
            <Pill tone={STATUS_TONE[status.tone]}>{status.label}</Pill>
            {status.note ? <span className="break-words text-xs text-slate-500">{status.note}</span> : null}
          </div>
        );
      },
    },
    {
      key: 'assignee',
      header: 'Người phụ trách',
      width: 160,
      sortValue: (row) => row.schedule.assigneeName,
      render: (row) =>
        row.schedule.assigneeName ? (
          <span className="break-words">{row.schedule.assigneeName}</span>
        ) : (
          <span className="text-slate-500">Chưa giao</span>
        ),
    },
    {
      key: 'priority',
      header: 'Ưu tiên',
      width: 100,
      sortValue: (row) => PRIORITY_RANK[row.schedule.priority],
      render: (row) => <PriorityPill priority={row.schedule.priority} />,
    },
  );
  if (canManage) {
    columns.push({
      key: 'actions',
      header: 'Thao tác',
      width: 190,
      minWidth: 150,
      sortValue: false,
      render: (row) => (
        <RowActions
          row={row}
          busy={busy}
          onPause={() => void onToggle([row.schedule], 'paused')}
          onResume={() => resumeOne(row.schedule)}
          onEdit={() => setEditing(row.schedule)}
          onSkip={() => setPending({ kind: 'skip', targets: [row.schedule] })}
          onRepick={() => setRepicking([row.schedule])}
          onDelete={onDelete ? () => setPending({ kind: 'delete', targets: [row.schedule] }) : undefined}
          hasOccurrences={scheduleIdsWithOccurrences.has(row.schedule.id)}
        />
      ),
    });
  }

  // Khung bảng chiếm đúng phần cao còn lại của màn hình; quá dài thì chỉ cuộn trong bảng.
  // Kiểu danh sách và kiểu Lịch (từ cỡ md) đều chiếm đúng phần cao còn lại nên trang không cuộn dọc. Màn hẹp (dưới md)
  // xếp lịch tuần thành danh sách từng ngày, đó là chỗ duy nhất trang phải cuộn.
  const cardRef = useRef<HTMLDivElement>(null);
  const wideScreen = useMediaQuery('(min-width: 768px)');
  const fillCard = mode === 'list' || wideScreen;
  useEffect(() => {
    if (!fillCard && cardRef.current) {
      cardRef.current.style.height = '';
      cardRef.current.style.marginBottom = '';
    }
  }, [fillCard]);
  useFillViewportHeight(fillCard ? cardRef : { current: null }, mode === 'list' ? 360 : 300, `${mode}-${fillCard}`, 16);

  const chips: readonly { id: StatusFilter; label: string; count: number }[] = [
    { id: 'all', label: 'Tất cả', count: counts.all },
    { id: 'active', label: 'Đang chạy', count: counts.active },
    { id: 'paused', label: 'Tạm dừng', count: counts.paused },
    { id: 'draft', label: 'Bản nháp', count: counts.draft },
    ...(counts.attention > 0 ? [{ id: 'attention' as const, label: 'Cần chú ý', count: counts.attention }] : []),
  ];

  const empty: ReactNode =
    schedules.length === 0 ? (
      <span className="flex flex-col items-center gap-3">
        <span>Chưa có lịch bảo trì nào. Tạo lịch để hệ thống tự sinh phiếu bảo trì cho thiết bị theo tần suất.</span>
        {canManage ? (
          <Button type="button" size="lg" className="rounded-md px-3" onClick={onCreateSchedule} disabled={busy}>
            <Plus />
            Tạo lịch bảo trì
          </Button>
        ) : null}
      </span>
    ) : (
      <span className="flex flex-col items-center gap-3">
        <span>Không có lịch nào khớp bộ lọc.</span>
        <Button type="button" variant="outline" size="lg" className="rounded-md px-3" onClick={resetFilters}>
          Xoá bộ lọc
        </Button>
      </span>
    );

  // Giữ nội dung của lần xác nhận vừa đóng: hộp thoại còn mờ dần một lúc, không được đổi chữ sang lời mặc định.
  if (pending) lastPending.current = pending;
  const shown = pending ?? lastPending.current;
  const confirmTargets = shown?.targets ?? [];
  const confirmTitle =
    shown?.kind === 'delete'
      ? `Xoá lịch của ${assetNames.get(confirmTargets[0]?.assetCode ?? '') ?? confirmTargets[0]?.assetCode ?? ''}?`
      : shown?.kind === 'skip'
      ? `Bỏ qua kỳ tới của ${confirmTargets.length} lịch?`
      : shown?.kind === 'resume'
        ? `Chạy lại ${confirmTargets.length} lịch?`
        : `Tạm dừng ${confirmTargets.length} lịch?`;

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 text-xl font-bold tracking-tight text-foreground">Lịch bảo trì</h2>
          <p className="m-0 mt-0.5 text-sm text-slate-500">
            {schedules.length === 0
              ? 'Mỗi lịch tự sinh phiếu bảo trì cho một thiết bị theo tần suất.'
              : `${counts.active} đang chạy · ${counts.paused} tạm dừng · ${counts.draft} bản nháp`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Kiểu xem lịch bảo trì" className="inline-flex rounded-lg bg-slate-100 p-1">
            {VIEW_MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={mode === item.id}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border-0 px-3 text-sm font-semibold',
                  mode === item.id ? 'bg-white text-slate-900 shadow-sm' : 'bg-transparent text-slate-600 hover:text-slate-900',
                )}
                onClick={() => changeMode(item.id)}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>
          {canManage ? (
            <Button size="lg" className="rounded-md px-3" onClick={onCreateSchedule} disabled={busy}>
              <Plus />
              Tạo lịch bảo trì
            </Button>
          ) : null}
        </div>
      </header>

      {repickable.length > 0 || moduleOff > 0 ? (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          {repickable.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex min-w-0 items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 flex-none" aria-hidden="true" />
                <span className="break-words">
                  <strong>{repickable.length} lịch</strong> đang gắn quy trình đã ngừng dùng hoặc không còn trong danh mục, nên không tạo được phiếu bên Quy
                  trình.
                </span>
              </span>
              <span className="flex flex-none flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" className="rounded-md bg-white" onClick={() => setFilterStatus('attention')}>
                  Chỉ xem các lịch này
                </Button>
                {canManage ? (
                  <Button type="button" size="sm" className="rounded-md" disabled={busy} onClick={() => setRepicking(repickable)}>
                    Chọn lại quy trình cho {repickable.length} lịch
                  </Button>
                ) : null}
              </span>
            </div>
          ) : null}
          {moduleOff > 0 ? (
            <span className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 flex-none" aria-hidden="true" />
              <span className="break-words">
                <strong>{moduleOff} lịch</strong> đang tự tạm dừng vì module Quy trình đang tắt. Khi module được bật lại, các lịch này tự chạy lại. Nhờ quản trị viên
                bật module Quy trình.
              </span>
            </span>
          ) : null}
        </div>
      ) : null}

      <div key={mode} ref={cardRef} className="flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-border bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2.5 border-b border-border bg-muted/40 px-4 py-3">
          <div className="relative min-w-[200px] max-w-[340px] flex-1 basis-60">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <Input
              type="search"
              className="h-9 rounded-md pl-8 text-sm"
              placeholder="Tìm theo thiết bị, quy trình, người phụ trách…"
              value={filterText}
              aria-label="Tìm lịch bảo trì"
              onChange={(event) => setFilterText(event.target.value)}
            />
          </div>

          <div role="group" aria-label="Lọc theo trạng thái" className="flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                aria-pressed={filterStatus === chip.id}
                className={cn(
                  'inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm transition-colors',
                  filterStatus === chip.id
                    ? 'border-blue-600 bg-blue-50 font-semibold text-blue-800'
                    : 'border-border bg-white text-slate-700 hover:bg-slate-50',
                  chip.id === 'attention' && filterStatus !== chip.id && 'border-red-200 text-red-700',
                )}
                onClick={() => setFilterStatus(chip.id)}
              >
                {chip.label}
                <span className="text-xs tabular-nums text-slate-500">{chip.count}</span>
              </button>
            ))}
          </div>

          <div className="w-[170px] shrink-0">
            <SearchableSelect
              className={SELECT_CLASS}
              height={36}
              searchInDropdown
              hideDropdownSearch
              clearable={false}
              value={filterPriority}
              options={PRIORITY_OPTIONS}
              onChange={(value) => setFilterPriority(value || 'all')}
            />
          </div>

          {hasFilter ? (
            <Button variant="outline" size="lg" className="rounded-md px-3" onClick={resetFilters}>
              Xoá bộ lọc
            </Button>
          ) : null}
        </div>

        {canManage && mode === 'list' && selected.length > 0 ? (
          <div
            role="region"
            aria-label="Thao tác với các lịch đã chọn"
            className="flex flex-wrap items-center gap-2.5 border-b border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-900"
          >
            <strong>Đã chọn {selected.length} lịch</strong>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="rounded-md bg-white px-3"
              disabled={busy || selectedRunning.length === 0}
              onClick={() => setPending({ kind: 'pause', targets: selectedRunning })}
            >
              <Pause />
              Tạm dừng{selectedRunning.length > 0 ? ` (${selectedRunning.length})` : ''}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="rounded-md bg-white px-3"
              disabled={busy || selectedResumable.length === 0}
              onClick={() => setPending({ kind: 'resume', targets: selectedResumable })}
            >
              <Play />
              Chạy lại{selectedResumable.length > 0 ? ` (${selectedResumable.length})` : ''}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="rounded-md bg-white px-3"
              disabled={busy || selectedRunning.length === 0}
              onClick={() => setPending({ kind: 'skip', targets: selectedRunning })}
            >
              Bỏ qua kỳ tới{selectedRunning.length > 0 ? ` (${selectedRunning.length})` : ''}
            </Button>
            {selectedBlocked.length > 0 ? (
              <Button type="button" size="lg" className="rounded-md px-3" disabled={busy} onClick={() => setRepicking(selectedBlocked)}>
                Chọn lại quy trình ({selectedBlocked.length})
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="lg" className="ml-auto rounded-md px-3" onClick={() => setSelectedIds(new Set())}>
              Bỏ chọn
            </Button>
          </div>
        ) : null}

        {mode === 'list' ? (
          <>
            <DataTable<Row>
              tableId="maintenance.schedules.table"
              aria-label="Danh sách lịch bảo trì"
              className="flex-1"
              columns={columns}
              rows={visible}
              rowKey={(row) => row.schedule.id}
              defaultSort={{ key: 'due', direction: 'asc' }}
              empty={empty}
            />

            <p className="m-0 border-t border-border bg-muted/40 px-4 py-2.5 text-sm text-slate-600">
              Hiển thị <strong>{visible.length}</strong> / <strong>{schedules.length}</strong> lịch. Bấm tiêu đề cột để sắp xếp, kéo mép tiêu đề để đổi độ rộng cột.
            </p>
          </>
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col p-3 md:p-4">
              <MaintenanceCalendar
                fill
                schedules={calendarSchedules}
                occurrences={calendarOccurrences}
                frequency={lookup}
                assetNames={assetNames}
                onOpenEntry={openCalendarEntry}
                canOpenEntry={canOpenCalendarEntry}
              />
            </div>
            <p className="m-0 flex-none border-t border-border bg-muted/40 px-4 py-2 text-sm text-slate-600">
              Lịch của <strong>{visible.length}</strong> / <strong>{schedules.length}</strong> lịch theo bộ lọc phía trên. Bấm một ngày để xem đủ các máy của ngày đó. Lịch tạm dừng và bản nháp chưa có hạn nên chưa hiện.
            </p>
          </>
        )}
      </div>

      <ConfirmDialog
        open={pending !== undefined}
        onOpenChange={(open) => {
          if (!open) setPending(undefined);
        }}
        title={confirmTitle}
        description={
          shown?.kind === 'delete'
            ? 'Lịch bị xoá hẳn và không khôi phục được; hệ thống không còn sinh phiếu từ lịch này. Lịch chưa sinh phiếu nào nên không mất lịch sử bảo trì. Nếu chỉ muốn ngừng tạm thời, hãy chọn Tạm dừng thay vì xoá.'
            : shown?.kind === 'skip'
            ? 'Hệ thống không sinh phiếu cho kỳ tới. Hạn dời sang kỳ kế tiếp, các kỳ sau vẫn chạy bình thường.'
            : shown?.kind === 'resume'
              ? 'Các lịch này chạy lại từ hôm nay và tiếp tục sinh phiếu khi đến hạn, không sinh dồn phiếu cho thời gian đã dừng.'
              : 'Hệ thống ngừng sinh phiếu mới từ các lịch này. Phiếu đã sinh không bị ảnh hưởng. Bạn chạy lại được bất cứ lúc nào.'
        }
        confirmText={shown?.kind === 'delete' ? 'Xoá lịch' : shown?.kind === 'skip' ? 'Bỏ qua kỳ tới' : shown?.kind === 'resume' ? 'Chạy lại' : 'Tạm dừng'}
        destructive={shown?.kind === 'pause' || shown?.kind === 'delete'}
        busy={running}
        onConfirm={() => void confirmAction()}
      >
        <ul className="m-0 max-h-48 list-none divide-y divide-slate-100 overflow-y-auto rounded-md border border-border bg-slate-50 p-0">
          {confirmTargets.map((schedule) => {
            const info = lookup(schedule.frequency);
            const next = shown?.kind === 'skip' && info.unit && info.count ? dueAfterSkip(schedule, info.unit, info.count) : undefined;
            return (
              <li key={schedule.id} className="flex flex-col gap-0.5 px-3 py-2 text-sm">
                <span className="break-words font-medium text-slate-800">
                  {assetNames.get(schedule.assetCode) ?? schedule.assetCode}
                  <span className="font-normal text-slate-500"> · {info.label}</span>
                </span>
                {next ? (
                  <span className="text-xs text-slate-500">
                    Hạn dời từ {formatDate(schedule.nextDueAt)} sang {formatDate(next)}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
        {shown?.kind === 'resume' && selectedBlocked.length > 0 ? (
          <p className="m-0 text-sm text-amber-800">
            {selectedBlocked.length} lịch đã chọn có quy trình không dùng được nên chưa được chạy lại. Hãy chọn lại quy trình cho các lịch đó.
          </p>
        ) : null}
      </ConfirmDialog>

      <ScheduleEditDialog
        schedule={editing}
        onClose={() => setEditing(undefined)}
        busy={busy}
        assetName={editing ? assetNames.get(editing.assetCode) : undefined}
        frequencies={frequencies}
        procedureCatalog={procedureCatalog}
        members={members}
        onApply={onUpdate}
      />

      <ScheduleProcedureDialog
        schedules={repicking}
        onClose={() => setRepicking([])}
        busy={busy}
        assetNames={assetNames}
        frequencies={frequencies}
        procedureCatalog={procedureCatalog}
        onApply={onUpdate}
      />
    </section>
  );
}

// ------------------------------------------------------------------------------------------------------------------ Ô

function ProcedureCell({
  row,
  canManage,
  busy,
  onRepick,
}: {
  readonly row: Row;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onRepick: () => void;
}) {
  const { schedule, health } = row;
  if (health === 'none') {
    return (
      <div className="flex flex-col gap-0.5">
        <span className="text-slate-500">Không gắn quy trình</span>
        <span className="text-xs text-slate-500">Chỉ nhắc việc, không mở hồ sơ bên Quy trình.</span>
      </div>
    );
  }
  const problem = hasProcedureProblem(health);
  return (
    <div className="flex flex-col items-start gap-1">
      <span className={cn('break-words font-medium', problem && 'text-slate-600')}>
        {schedule.procedureDefinitionName ?? schedule.procedureDefinitionCode ?? 'Quy trình không còn trong danh mục'}
      </span>
      {schedule.procedureDefinitionCode ? (
        <span className="break-words font-mono text-xs text-slate-500">{schedule.procedureDefinitionCode}</span>
      ) : null}
      {problem ? (
        <>
          <span className="inline-flex items-start gap-1 break-words rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-xs font-semibold text-red-700">
            <AlertTriangle className="mt-px size-3 flex-none" aria-hidden="true" />
            {describeProcedureProblem(health)}
          </span>
          <span className="break-words text-xs text-slate-500">{describeProcedureAdvice(health)}</span>
          {canManage && needsProcedureRepick(health) ? (
            <Button type="button" size="sm" variant="outline" className="rounded-md" disabled={busy} onClick={onRepick}>
              Chọn lại quy trình
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function RowActions({
  row,
  busy,
  onPause,
  onResume,
  onEdit,
  onSkip,
  onRepick,
  onDelete,
  hasOccurrences,
}: {
  readonly row: Row;
  readonly busy: boolean;
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly onEdit: () => void;
  readonly onSkip: () => void;
  readonly onRepick: () => void;
  /** Có thì menu có mục "Xoá lịch" (chỉ bấm được khi lịch chưa sinh phiếu nào). */
  readonly onDelete?: () => void;
  readonly hasOccurrences: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { schedule, health } = row;
  const running = schedule.status === 'active';
  const name = row.assetName;
  const pick = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  const itemClass =
    'flex w-full cursor-pointer items-center rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50';
  const resumeLabel = schedule.status === 'draft' ? 'Kích hoạt' : 'Chạy lại';

  return (
    <div className="flex items-center gap-1.5">
      {running ? (
        <Button type="button" variant="outline" size="sm" className="rounded-md" disabled={busy} aria-label={`Tạm dừng lịch của ${name}`} onClick={onPause}>
          <Pause />
          Tạm dừng
        </Button>
      ) : (
        <Button type="button" variant="outline" size="sm" className="rounded-md" disabled={busy} aria-label={`${resumeLabel} lịch của ${name}`} onClick={onResume}>
          <Play />
          {resumeLabel}
        </Button>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <Tip content="Thêm thao tác">
          <PopoverTrigger
            render={<Button type="button" variant="ghost" size="icon-sm" className="rounded-md" aria-label={`Thêm thao tác cho lịch của ${name}`} disabled={busy} />}
          >
            <MoreHorizontal />
          </PopoverTrigger>
        </Tip>
        <PopoverContent align="end" className="w-56 p-1.5">
          <button type="button" className={itemClass} onClick={pick(onEdit)}>
            Sửa lịch
          </button>
          {needsProcedureRepick(health) ? (
            <button type="button" className={itemClass} onClick={pick(onRepick)}>
              Chọn lại quy trình
            </button>
          ) : null}
          {running ? (
            <button type="button" className={itemClass} onClick={pick(onSkip)}>
              Bỏ qua kỳ tới
            </button>
          ) : null}
          {onDelete ? (
            <>
              <div role="separator" className="my-1 border-t border-slate-100" />
              <button
                type="button"
                className={cn(itemClass, 'flex-col items-start gap-0.5 font-medium text-red-700 hover:bg-red-50 disabled:text-slate-400 disabled:opacity-100 disabled:hover:bg-transparent')}
                disabled={hasOccurrences}
                aria-label={`Xoá lịch của ${name}`}
                onClick={pick(onDelete)}
              >
                Xoá lịch
                {hasOccurrences ? <span className="text-xs font-normal text-slate-500">Đã sinh phiếu, hãy tạm dừng để giữ lịch sử</span> : null}
              </button>
            </>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  );
}
