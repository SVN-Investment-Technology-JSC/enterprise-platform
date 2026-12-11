'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import { hrmFetch } from '../hrm-api';
import { absenceSuggestionHref, correctionPresetHref } from '../absence-model';
import { formatDateVn, formatMonthVn } from '../hrm-timesheet-format';
import { StatusPill } from './settings-kit';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { SortableTable, type SortableColumn } from './my-leave/sortable-table';

export type AbsentDayStatus = 'PENDING' | 'CONFIRMED' | 'RESOLVED';

export interface AbsentDayRow {
  readonly id: string;
  readonly employeeId: string;
  readonly employeeCode: string;
  readonly employeeName: string;
  readonly departmentName: string | null;
  readonly date: string;
  readonly shiftName: string | null;
  readonly shiftStart: string | null;
  readonly shiftEnd: string | null;
  readonly absentMinutes: number;
  readonly status: AbsentDayStatus;
  readonly confirmedAt: string | null;
}

export interface AbsentDayList {
  readonly rows: readonly AbsentDayRow[];
  readonly counts: Record<AbsentDayStatus, number>;
}

const STATUS_LABEL: Record<AbsentDayStatus, string> = {
  PENDING: 'Chờ xác nhận',
  CONFIRMED: 'Đã xác nhận',
  RESOLVED: 'Đã có đơn',
};
const FILTERS: readonly { value: AbsentDayStatus | 'ALL'; label: string }[] = [
  { value: 'PENDING', label: 'Chờ xác nhận' },
  { value: 'CONFIRMED', label: 'Đã xác nhận' },
  { value: 'RESOLVED', label: 'Đã có đơn' },
  { value: 'ALL', label: 'Tất cả' },
];

/** "còn N ngày vắng cả ca chờ xác nhận" (cùng câu với thông báo chặn chốt công của máy chủ). */
export function pendingAbsentDaysText(count: number): string {
  return `còn ${count} ngày vắng cả ca chờ xác nhận`;
}

/** Số ngày vắng cả ca chờ xác nhận của tháng (0 khi chưa tải được hoặc không có quyền). */
export function useAbsentDayCounts(month: string, enabled: boolean, reloadKey: number): { pending: number; total: number } {
  const [counts, setCounts] = useState({ pending: 0, total: 0 });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    hrmFetch<{ data: AbsentDayList }>(`/timesheet-months/${month}/absent-days?status=ALL`)
      .then((res) => {
        const c = res?.data?.counts;
        if (live && c) setCounts({ pending: c.PENDING ?? 0, total: (c.PENDING ?? 0) + (c.CONFIRMED ?? 0) + (c.RESOLVED ?? 0) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [month, enabled, reloadKey]);
  return counts;
}

/**
 * Ngày vắng cả ca (có ca, không chấm công, không đơn nào phủ) của tháng để nhân sự xác nhận là vắng thật (không lương, không phép)
 * hoặc xử lý bằng đơn vắng mặt / giải trình công. Còn ngày chờ xác nhận thì chưa chốt công được.
 */
export function AbsentDaysDialog({
  month,
  locked,
  onClose,
  onChanged,
}: {
  month: string;
  locked: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [data, setData] = useState<AbsentDayList | null>(null);
  const [filter, setFilter] = useState<AbsentDayStatus | 'ALL'>('PENDING');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    hrmFetch<{ data: AbsentDayList }>(`/timesheet-months/${month}/absent-days?status=ALL`)
      .then((res) => {
        if (live) setData(res.data);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : 'Không tải được danh sách ngày vắng.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [month, reloadKey]);

  const rows = useMemo(() => (data?.rows ?? []).filter((r) => filter === 'ALL' || r.status === filter), [data, filter]);
  const pendingRows = useMemo(() => (data?.rows ?? []).filter((r) => r.status === 'PENDING'), [data]);

  const change = useCallback(
    async (action: 'confirm' | 'reopen', body: { ids?: string[]; all?: boolean }) => {
      setBusy(true);
      setError('');
      try {
        await hrmFetch(`/timesheet-months/${month}/absent-days/${action}`, { method: 'POST', body: JSON.stringify(body) });
        setSelected(new Set());
        setReloadKey((k) => k + 1);
        onChanged();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Không thực hiện được.');
      } finally {
        setBusy(false);
      }
    },
    [month, onChanged],
  );

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selectedPending = pendingRows.filter((r) => selected.has(r.id));

  const columns: SortableColumn<AbsentDayRow>[] = [
    {
      key: 'pick',
      label: 'Chọn',
      width: 60,
      min: 56,
      sortValue: (r) => (selected.has(r.id) ? 1 : 0),
      render: (r) =>
        r.status === 'PENDING' ? (
          <input
            type="checkbox"
            aria-label={`Chọn ${r.employeeName} ngày ${formatDateVn(r.date)}`}
            checked={selected.has(r.id)}
            disabled={locked || busy}
            onChange={() => toggle(r.id)}
          />
        ) : null,
    },
    { key: 'date', label: 'Ngày', width: 100, sortValue: (r) => r.date, render: (r) => formatDateVn(r.date) },
    {
      key: 'name',
      label: 'Nhân viên',
      width: 260,
      sortValue: (r) => r.employeeName,
      render: (r) => (
        <span>
          <span className="font-semibold">{r.employeeName}</span>
          {r.departmentName ? <span className="ml-1.5 text-slate-400">{r.departmentName}</span> : null}
        </span>
      ),
    },
    { key: 'shift', label: 'Ca', width: 110, sortValue: (r) => r.shiftName ?? '', render: (r) => r.shiftName ?? '' },
    { key: 'minutes', label: 'Phút', width: 70, align: 'right', sortValue: (r) => r.absentMinutes, render: (r) => r.absentMinutes },
    {
      key: 'status',
      label: 'Trạng thái',
      width: 120,
      sortValue: (r) => STATUS_LABEL[r.status],
      render: (r) => <StatusPill tone={r.status === 'PENDING' ? 'amber' : r.status === 'CONFIRMED' ? 'red' : 'green'}>{STATUS_LABEL[r.status]}</StatusPill>,
    },
    {
      key: 'actions',
      label: 'Xử lý',
      width: 280,
      sortValue: () => 0,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {r.status === 'PENDING' && !locked ? (
            <button type="button" className="font-semibold text-blue-700 hover:underline disabled:opacity-50" disabled={busy} onClick={() => void change('confirm', { ids: [r.id] })}>
              Xác nhận
            </button>
          ) : null}
          {r.status === 'CONFIRMED' && !locked ? (
            <button type="button" className="font-semibold text-amber-700 hover:underline disabled:opacity-50" disabled={busy} onClick={() => void change('reopen', { ids: [r.id] })}>
              Mở lại
            </button>
          ) : null}
          {r.status !== 'RESOLVED' && r.shiftStart && r.shiftEnd ? (
            <Link
              className="font-semibold text-blue-700 hover:underline"
              href={absenceSuggestionHref(r.date, { kind: 'ABSENT', from: r.shiftStart, to: r.shiftEnd }, r.employeeId)}
            >
              Tạo đơn vắng mặt
            </Link>
          ) : null}
          {r.status !== 'RESOLVED' ? (
            <Link className="font-semibold text-blue-700 hover:underline" href={correctionPresetHref(r.date, r.employeeId)}>
              Giải trình công
            </Link>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-6xl gap-0">
        <DialogHeader className="border-b border-slate-200 p-5">
          <DialogTitle>Ngày vắng cả ca tháng {formatMonthVn(month)}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 p-5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map((f) => {
              const count = f.value === 'ALL' ? (data ? data.counts.PENDING + data.counts.CONFIRMED + data.counts.RESOLVED : 0) : (data?.counts[f.value] ?? 0);
              return (
                <Button key={f.value} size="sm" variant={filter === f.value ? 'default' : 'outline'} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
                  {f.label} ({count})
                </Button>
              );
            })}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" disabled={locked || busy || selectedPending.length === 0} onClick={() => void change('confirm', { ids: selectedPending.map((r) => r.id) })}>
                Xác nhận đã chọn ({selectedPending.length})
              </Button>
              <Button size="sm" disabled={locked || busy || pendingRows.length === 0} onClick={() => void change('confirm', { all: true })}>
                Xác nhận tất cả ({pendingRows.length})
              </Button>
            </span>
          </div>
          {error ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 font-semibold text-red-700">
              {error}
            </p>
          ) : null}
          {loading && !data ? (
            <div role="status" className="flex items-center gap-2 p-4 text-slate-500">
              <Loader2 className="size-4 animate-spin" />
              <span>Đang tải...</span>
            </div>
          ) : (
            <div className="max-h-[60vh] overflow-y-auto">
              <SortableTable label="Ngày vắng cả ca" testId="absent-days-table" columns={columns} rows={rows} rowKey={(r) => r.id} empty="Không có ngày nào." />
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 p-4">
          <Button variant="outline" onClick={onClose}>
            Đóng
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
