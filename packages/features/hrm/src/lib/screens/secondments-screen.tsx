'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, ExternalLink, History, Plus, RefreshCw, Search, Settings2 } from 'lucide-react';
import {
  HRM_SECONDMENT_STATUS_LABELS,
  type HrmSecondmentContext,
  type HrmSecondmentDisplayStatus,
  type HrmSecondmentOrder,
} from '@enterprise-platform/contracts-hrm';
import { Popconfirm, SearchableSelect, type SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { hrmEmployeeOptions, type EmployeeOption } from '../hrm-api';
import { procedureInstanceHref } from '../hrm-approval-kinds';
import { useHrmPermissions } from '../hrm-permissions';
import {
  loadOpenProjects,
  secondmentActions,
  secondmentsApi,
  SECONDMENT_STATUS_TONES,
  vnDate,
} from '../hrm-secondments-api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { DatePickerInput } from '../ui/date-picker-input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { SortableTable, type SortableColumn } from '../ui/my-leave/sortable-table';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';
import { toast } from '../ui/toast';

const STATUS_FILTERS: SearchableSelectOption[] = (
  ['DRAFT', 'PENDING', 'EFFECTIVE', 'EXPIRED', 'REJECTED', 'CANCELLED'] as const
).map((status) => ({ value: status, label: HRM_SECONDMENT_STATUS_LABELS[status] }));

const HISTORY_LABELS: Record<string, string> = {
  CREATED: 'Lập lệnh',
  SUBMITTED: 'Gửi duyệt',
  EFFECTIVE: 'Có hiệu lực',
  REJECTED: 'Không duyệt',
  REOPENED: 'Quay về chờ duyệt / nháp',
  DATES_CHANGED: 'Sửa ngày',
  ENDED_EARLY: 'Kết thúc sớm',
  CANCELLED: 'Huỷ lệnh',
};

function StatusBadge({ status }: { status: HrmSecondmentDisplayStatus }) {
  return <Badge className={`border text-[12px] font-bold ${SECONDMENT_STATUS_TONES[status]}`}>{HRM_SECONDMENT_STATUS_LABELS[status]}</Badge>;
}

function todayVn(): string {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

const label = 'mb-1 block text-xs font-semibold text-slate-600';
const textarea =
  'min-h-[72px] w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100';

/** Lệnh điều động: HCNS lập lệnh, gửi duyệt qua Quy trình, theo dõi hiệu lực và quản lý trực tiếp tạm thời (QLTT). */
export default function SecondmentsScreen() {
  const { can } = useHrmPermissions();
  const canManage = can('hrm.secondment.manage');
  const [rows, setRows] = useState<HrmSecondmentOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<HrmSecondmentDisplayStatus | ''>('');
  const [search, setSearch] = useState('');
  const [context, setContext] = useState<HrmSecondmentContext | null>(null);
  const [creating, setCreating] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detail, setDetail] = useState<HrmSecondmentOrder | null>(null);
  const [dates, setDates] = useState<{ order: HrmSecondmentOrder; mode: 'dates' | 'end' } | null>(null);
  const [cancelling, setCancelling] = useState<HrmSecondmentOrder | null>(null);
  const [busy, setBusy] = useState('');

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await secondmentsApi.list({ status }));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được lệnh điều động.');
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (canManage) void secondmentsApi.context().then(setContext).catch(() => setContext(null));
  }, [canManage]);

  // Mở thẳng một lệnh từ thông báo (`?order=<id>`).
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('order');
    if (id) void secondmentsApi.get(id).then(setDetail).catch(() => undefined);
  }, []);

  const visible = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('vi');
    if (!q) return rows;
    return rows.filter((row) =>
      `${row.code} ${row.employeeName ?? ''} ${row.employeeCode ?? ''} ${row.destination} ${row.projectLabel ?? ''} ${row.actingManagerName ?? ''}`
        .toLocaleLowerCase('vi')
        .includes(q),
    );
  }, [rows, search]);

  const replace = (order: HrmSecondmentOrder) => {
    setRows((current) => current.map((row) => (row.id === order.id ? order : row)));
    setDetail((current) => (current?.id === order.id ? order : current));
  };

  const run = async (order: HrmSecondmentOrder, work: () => Promise<HrmSecondmentOrder>, ok: string) => {
    setBusy(order.id);
    try {
      replace(await work());
      toast.success(ok);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Thao tác thất bại');
      void reload();
    } finally {
      setBusy('');
    }
  };

  const openDetail = async (order: HrmSecondmentOrder) => {
    setDetail(order);
    try {
      setDetail(await secondmentsApi.get(order.id));
    } catch {
      // giữ bản tóm tắt
    }
  };

  const columns: SortableColumn<HrmSecondmentOrder>[] = [
    {
      key: 'employee',
      label: 'Nhân viên',
      width: 200,
      sortValue: (row) => row.employeeName ?? '',
      render: (row) => (
        <button type="button" className="text-left" onClick={() => void openDetail(row)}>
          <span className="block font-semibold text-slate-900">{row.employeeName ?? '—'}</span>
          <span className="text-[12px] text-slate-500">{row.code}</span>
        </button>
      ),
    },
    {
      key: 'destination',
      label: 'Nơi đến',
      width: 220,
      sortValue: (row) => row.destination,
      render: (row) => (
        <div>
          <span className="block">{row.destination}</span>
          {row.projectLabel ? <span className="text-[12px] text-blue-700">Dự án: {row.projectLabel}</span> : null}
        </div>
      ),
    },
    {
      key: 'range',
      label: 'Thời gian',
      width: 170,
      sortValue: (row) => row.fromDate,
      render: (row) => `${vnDate(row.fromDate)} → ${vnDate(row.toDate)}`,
    },
    {
      key: 'manager',
      label: 'Quản lý tạm thời (QLTT)',
      width: 180,
      sortValue: (row) => row.actingManagerName ?? '',
      render: (row) => row.actingManagerName ?? '—',
    },
    {
      key: 'status',
      label: 'Trạng thái',
      width: 150,
      sortValue: (row) => row.displayStatus,
      render: (row) => (
        <div className="space-y-1">
          <StatusBadge status={row.displayStatus} />
          {row.procedureError ? <p className="text-[12px] text-rose-600">Lỗi gửi duyệt: {row.procedureError}</p> : null}
          {row.coreSyncError ? <p className="text-[12px] text-rose-600">Chưa áp QLTT: {row.coreSyncError}</p> : null}
        </div>
      ),
    },
    {
      key: 'actions',
      label: 'Thao tác',
      width: 300,
      sortValue: () => '',
      render: (row) => <RowActions order={row} />,
    },
  ];

  function RowActions({ order }: { order: HrmSecondmentOrder }) {
    const a = secondmentActions(order);
    const disabled = busy === order.id;
    return (
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void openDetail(order)}>
          Chi tiết
        </Button>
        {order.procedureInstanceId ? (
          <a
            className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 px-2 text-xs text-blue-700 hover:bg-blue-50"
            href={procedureInstanceHref(order.procedureInstanceId)}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink className="size-3.5" /> Hồ sơ {order.procedureInstanceCode ?? ''}
          </a>
        ) : null}
        {canManage && a.submit ? (
          <Button size="sm" className="h-7 text-xs" disabled={disabled} onClick={() => void run(order, () => secondmentsApi.submit(order.id), 'Đã gửi duyệt')}>
            Gửi duyệt
          </Button>
        ) : null}
        {canManage && a.changeDates ? (
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={disabled} onClick={() => setDates({ order, mode: 'dates' })}>
            Sửa ngày
          </Button>
        ) : null}
        {canManage && a.endEarly ? (
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={disabled} onClick={() => setDates({ order, mode: 'end' })}>
            Kết thúc sớm
          </Button>
        ) : null}
        {canManage && a.sync ? (
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={disabled} onClick={() => void run(order, () => secondmentsApi.sync(order.id), 'Đã đồng bộ')}>
            <RefreshCw className="size-3.5" /> Đồng bộ
          </Button>
        ) : null}
        {canManage && a.cancel ? (
          <Button size="sm" variant="destructive" className="h-7 text-xs" disabled={disabled} onClick={() => setCancelling(order)}>
            Huỷ
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">Điều động nhân viên</h1>
          <p className="text-xs text-slate-500">
            Lệnh có hiệu lực sau khi quy trình duyệt xong. Trong thời gian điều động, quản lý trực tiếp của nhân viên là người quản lý tạm
            thời (QLTT): đơn từ duyệt theo ngày của đơn, quản lý cũ vẫn xem được nhưng không duyệt.
          </p>
        </div>
        {canManage ? (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="h-9 gap-1.5 text-xs" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="size-4" /> Quy trình duyệt
            </Button>
            <Button size="sm" className="h-9 gap-1.5 text-xs font-semibold" onClick={() => setCreating(true)}>
              <Plus className="size-4" /> Lập lệnh điều động
            </Button>
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white p-3 md:grid-cols-3">
        <div className="relative md:col-span-2">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input
            className="h-9 pl-9 text-xs"
            aria-label="Tìm lệnh điều động"
            placeholder="Tìm nhân viên, nơi đến, dự án, QLTT"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <SearchableSelect
          height={36}
          options={STATUS_FILTERS}
          value={status}
          placeholder="Tất cả trạng thái"
          clearable
          onChange={(value) => setStatus(value as HrmSecondmentDisplayStatus | '')}
        />
      </div>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs font-semibold text-red-700">
          {error}
        </div>
      ) : null}

      <SortableTable
        label="Lệnh điều động"
        columns={columns}
        rows={visible}
        rowKey={(row) => row.id}
        loading={loading}
        empty="Chưa có lệnh điều động."
        testId="secondments-table"
      />

      {creating ? (
        <CreateDialog
          context={context}
          onClose={() => setCreating(false)}
          onCreated={(order) => {
            setCreating(false);
            setRows((current) => [order, ...current]);
          }}
        />
      ) : null}
      {settingsOpen && context ? (
        <SettingsDialog
          context={context}
          onClose={() => setSettingsOpen(false)}
          onSaved={(next) => {
            setContext(next);
            setSettingsOpen(false);
          }}
        />
      ) : null}
      {dates ? (
        <DatesDialog
          order={dates.order}
          mode={dates.mode}
          onClose={() => setDates(null)}
          onSaved={(order) => {
            replace(order);
            setDates(null);
          }}
        />
      ) : null}
      {cancelling ? (
        <CancelDialog
          order={cancelling}
          onClose={() => setCancelling(null)}
          onSaved={(order) => {
            replace(order);
            setCancelling(null);
          }}
        />
      ) : null}

      <Sheet open={detail !== null} onOpenChange={(open) => (!open ? setDetail(null) : undefined)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {detail ? (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <ArrowRightLeft className="size-4 text-blue-600" /> Lệnh điều động {detail.code}
                </SheetTitle>
                <SheetDescription>
                  {detail.employeeName} → {detail.destination}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-3 p-4 text-sm">
                <StatusBadge status={detail.displayStatus} />
                <dl className="grid grid-cols-[150px_1fr] gap-x-3 gap-y-2">
                  <dt className="text-slate-500">Nhân viên</dt>
                  <dd className="font-semibold">{detail.employeeName}</dd>
                  <dt className="text-slate-500">Nơi đến</dt>
                  <dd>{detail.destination}</dd>
                  {detail.projectLabel ? (
                    <>
                      <dt className="text-slate-500">Dự án liên quan</dt>
                      <dd>{detail.projectLabel}</dd>
                    </>
                  ) : null}
                  <dt className="text-slate-500">Thời gian</dt>
                  <dd>
                    {vnDate(detail.fromDate)} → {vnDate(detail.toDate)}
                  </dd>
                  <dt className="text-slate-500">QLTT</dt>
                  <dd>{detail.actingManagerName}</dd>
                  {detail.reason ? (
                    <>
                      <dt className="text-slate-500">Lý do</dt>
                      <dd className="whitespace-pre-wrap">{detail.reason}</dd>
                    </>
                  ) : null}
                  <dt className="text-slate-500">Người lập</dt>
                  <dd>{detail.createdByName}</dd>
                  {detail.procedureInstanceId ? (
                    <>
                      <dt className="text-slate-500">Hồ sơ duyệt</dt>
                      <dd>
                        <a className="text-blue-700 underline" href={procedureInstanceHref(detail.procedureInstanceId)} target="_blank" rel="noreferrer">
                          {detail.procedureInstanceCode || 'Mở hồ sơ'}
                        </a>
                      </dd>
                    </>
                  ) : null}
                  {detail.cancelReason ? (
                    <>
                      <dt className="text-slate-500">Lý do huỷ</dt>
                      <dd>{detail.cancelReason}</dd>
                    </>
                  ) : null}
                </dl>
                <div>
                  <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase text-slate-500">
                    <History className="size-3.5" /> Lịch sử
                  </h3>
                  <ol className="space-y-2">
                    {(detail.history ?? []).map((entry) => (
                      <li key={entry.id} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold text-slate-800">{HISTORY_LABELS[entry.action] ?? entry.action}</span>
                          <span className="text-slate-500">{new Date(entry.createdAt).toLocaleString('vi-VN')}</span>
                        </div>
                        {entry.oldFromDate || entry.newFromDate ? (
                          <p className="text-slate-600">
                            {entry.oldFromDate ? `${vnDate(entry.oldFromDate)} → ${vnDate(entry.oldToDate)}  ⟶  ` : ''}
                            {vnDate(entry.newFromDate)} → {vnDate(entry.newToDate)}
                          </p>
                        ) : null}
                        {entry.note ? <p className="text-slate-600">{entry.note}</p> : null}
                        {entry.actorName ? <p className="text-slate-400">{entry.actorName}</p> : null}
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function CreateDialog({
  context,
  onClose,
  onCreated,
}: {
  context: HrmSecondmentContext | null;
  onClose: () => void;
  onCreated: (order: HrmSecondmentOrder) => void;
}) {
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [managerUserId, setManagerUserId] = useState('');
  const [destination, setDestination] = useState('');
  const [projectId, setProjectId] = useState('');
  const [fromDate, setFromDate] = useState(todayVn());
  const [toDate, setToDate] = useState('');
  const [reason, setReason] = useState('');
  const [definitionId, setDefinitionId] = useState(context?.settings.defaultDefinitionId ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void hrmEmployeeOptions().then(setEmployees).catch(() => setEmployees([]));
    void loadOpenProjects().then(setProjects);
  }, []);

  const employeeOptions = employees.map((e) => ({ value: e.value, label: e.label, description: e.department ?? undefined }));
  const employeeUserId = employees.find((e) => e.value === employeeId)?.userId ?? '';
  // QLTT là một người có tài khoản (không phải chính nhân viên).
  const managerOptions = employees
    .filter((e) => e.userId && e.userId !== employeeUserId)
    .map((e) => ({ value: e.userId as string, label: e.label, description: e.department ?? undefined }));
  const projectOptions = projects.map((p) => ({ value: p.id, label: `${p.code} - ${p.name}` }));
  const procedureOptions = (context?.procedures ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.code})` }));

  const submit = async (send: boolean) => {
    setSaving(true);
    setError('');
    try {
      const project = projects.find((p) => p.id === projectId);
      const order = await secondmentsApi.create({
        employeeId,
        destination,
        projectId: projectId || null,
        projectLabel: project ? `${project.code} - ${project.name}` : null,
        fromDate,
        toDate,
        actingManagerUserId: managerUserId,
        reason: reason || null,
        definitionId: definitionId || null,
        submit: send,
      });
      toast.success(send ? 'Đã lập lệnh và gửi duyệt' : 'Đã lưu nháp');
      onCreated(order);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lập được lệnh điều động.');
    } finally {
      setSaving(false);
    }
  };

  const ready = employeeId && managerUserId && destination.trim() && fromDate && toDate;
  return (
    <Dialog open onOpenChange={(open) => (!open && !saving ? onClose() : undefined)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Lập lệnh điều động</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <span className={label}>Nhân viên được điều động *</span>
            <SearchableSelect height={38} options={employeeOptions} value={employeeId} placeholder="Chọn nhân viên" onChange={setEmployeeId} />
          </div>
          <div className="md:col-span-2">
            <label className={label} htmlFor="secondment-destination">
              Nơi điều động đến (dự án / phòng ban) *
            </label>
            <Input id="secondment-destination" value={destination} onChange={(event) => setDestination(event.target.value)} />
          </div>
          <div className="md:col-span-2">
            <span className={label}>Dự án liên quan (không bắt buộc)</span>
            <SearchableSelect height={38} options={projectOptions} value={projectId} placeholder="Chọn dự án" clearable onChange={setProjectId} />
          </div>
          <div>
            <span className={label}>Từ ngày *</span>
            <DatePickerInput height={38} value={fromDate} onChange={setFromDate} aria-label="Từ ngày" />
          </div>
          <div>
            <span className={label}>Đến ngày *</span>
            <DatePickerInput height={38} value={toDate} min={fromDate} onChange={setToDate} aria-label="Đến ngày" />
          </div>
          <div className="md:col-span-2">
            <span className={label}>Người quản lý trực tiếp tạm thời (QLTT) *</span>
            <SearchableSelect height={38} options={managerOptions} value={managerUserId} placeholder="Chọn người" onChange={setManagerUserId} />
          </div>
          <div className="md:col-span-2">
            <span className={label}>Quy trình duyệt</span>
            <SearchableSelect
              height={38}
              options={procedureOptions}
              value={definitionId}
              placeholder={procedureOptions.length ? 'Chọn quy trình' : 'Chưa có quy trình nào được chọn trong cài đặt'}
              onChange={setDefinitionId}
            />
          </div>
          <div className="md:col-span-2">
            <label className={label} htmlFor="secondment-reason">
              Lý do
            </label>
            <textarea id="secondment-reason" className={textarea} value={reason} onChange={(event) => setReason(event.target.value)} />
          </div>
          <p className="text-[12px] text-slate-500 md:col-span-2">
            Hồ sơ duyệt được mở thay nhân viên được điều động (họ là người khởi tạo, bạn là người tạo thay). Ngày bắt đầu có thể ở quá khứ.
          </p>
          {error ? (
            <p role="alert" className="text-xs font-semibold text-rose-600 md:col-span-2">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 p-3">
          <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
            Huỷ
          </Button>
          <Button variant="outline" size="sm" disabled={!ready || saving} onClick={() => void submit(false)}>
            Lưu nháp
          </Button>
          <Button size="sm" disabled={!ready || !definitionId || saving} onClick={() => void submit(true)}>
            {saving ? 'Đang gửi…' : 'Lập lệnh và gửi duyệt'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DatesDialog({
  order,
  mode,
  onClose,
  onSaved,
}: {
  order: HrmSecondmentOrder;
  mode: 'dates' | 'end';
  onClose: () => void;
  onSaved: (order: HrmSecondmentOrder) => void;
}) {
  const [fromDate, setFromDate] = useState(order.fromDate);
  const [toDate, setToDate] = useState(mode === 'end' ? todayVn() : order.toDate);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const next =
        mode === 'end'
          ? await secondmentsApi.endEarly(order.id, { endDate: toDate, reason: reason || undefined })
          : await secondmentsApi.changeDates(order.id, { fromDate, toDate, reason: reason || undefined });
      toast.success(mode === 'end' ? 'Đã kết thúc sớm lệnh điều động' : 'Đã sửa ngày điều động');
      onSaved(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (!open && !saving ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === 'end' ? `Kết thúc sớm ${order.code}` : `Sửa ngày ${order.code}`}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 p-4">
          {order.status === 'EFFECTIVE' ? (
            <p className="rounded-lg bg-blue-50 p-2 text-[12px] text-blue-800">
              Lệnh đã duyệt: đổi ngày không cần duyệt lại. Quản lý trực tiếp tạm thời và người duyệt các đơn đang chờ đổi theo ngày mới; nhân
              viên, QLTT và quản lý cũ được báo.
            </p>
          ) : null}
          {mode === 'dates' ? (
            <div>
              <span className={label}>Từ ngày</span>
              <DatePickerInput height={38} value={fromDate} onChange={setFromDate} aria-label="Từ ngày" allowClear={false} />
            </div>
          ) : null}
          <div>
            <span className={label}>{mode === 'end' ? 'Ngày cuối cùng còn điều động' : 'Đến ngày'}</span>
            <DatePickerInput height={38} value={toDate} min={fromDate} onChange={setToDate} aria-label="Đến ngày" allowClear={false} />
          </div>
          <div>
            <label className={label} htmlFor="secondment-date-reason">
              Lý do
            </label>
            <textarea id="secondment-date-reason" className={textarea} value={reason} onChange={(event) => setReason(event.target.value)} />
          </div>
          {error ? (
            <p role="alert" className="text-xs font-semibold text-rose-600">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 p-3">
          <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
            Đóng
          </Button>
          <Button size="sm" disabled={saving || !toDate || !fromDate} onClick={() => void save()}>
            {saving ? 'Đang lưu…' : 'Lưu'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CancelDialog({ order, onClose, onSaved }: { order: HrmSecondmentOrder; onClose: () => void; onSaved: (order: HrmSecondmentOrder) => void }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      onSaved(await secondmentsApi.cancel(order.id, reason));
      toast.success('Đã huỷ lệnh điều động');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không huỷ được.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (!open && !saving ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Huỷ lệnh {order.code}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 p-4">
          <p className="text-[12px] text-slate-600">
            {order.status === 'PENDING'
              ? 'Hồ sơ duyệt đang chạy sẽ bị huỷ theo.'
              : order.status === 'EFFECTIVE'
                ? 'Quản lý trực tiếp tạm thời bị gỡ ngay; các đơn đang chờ quay về quản lý cũ.'
                : 'Lệnh nháp sẽ bị huỷ.'}
          </p>
          <label className={label} htmlFor="secondment-cancel-reason">
            Lý do huỷ *
          </label>
          <textarea id="secondment-cancel-reason" className={textarea} value={reason} onChange={(event) => setReason(event.target.value)} />
          {error ? (
            <p role="alert" className="text-xs font-semibold text-rose-600">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 p-3">
          <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
            Đóng
          </Button>
          <Popconfirm title="Huỷ lệnh điều động này?" okText="Huỷ lệnh" cancelText="Giữ lại" onConfirm={() => void save()}>
            <Button variant="destructive" size="sm" disabled={saving || !reason.trim()}>
              Huỷ lệnh
            </Button>
          </Popconfirm>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SettingsDialog({
  context,
  onClose,
  onSaved,
}: {
  context: HrmSecondmentContext;
  onClose: () => void;
  onSaved: (context: HrmSecondmentContext) => void;
}) {
  const [all, setAll] = useState<{ id: string; code: string; name: string }[]>([]);
  const [selected, setSelected] = useState<string[]>([...context.settings.definitionIds]);
  const [def, setDef] = useState(context.settings.defaultDefinitionId ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void secondmentsApi
      .procedureOptions()
      .then(setAll)
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'Không tải được danh sách quy trình.'));
  }, []);
  const toggle = (id: string) =>
    setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await secondmentsApi.saveSettings({ definitionIds: selected, defaultDefinitionId: def && selected.includes(def) ? def : null });
      onSaved(await secondmentsApi.context());
      toast.success('Đã lưu quy trình duyệt cho lệnh điều động');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (!open && !saving ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Quy trình duyệt lệnh điều động</DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-2 overflow-y-auto p-4">
          <p className="text-[12px] text-slate-500">
            Chọn các quy trình được dùng cho lệnh điều động và quy trình mặc định. Chưa chọn gì thì mọi quy trình đã công bố đều chọn được.
          </p>
          {all.map((item) => (
            <label key={item.id} className="flex items-center gap-2 rounded-lg border border-slate-100 px-3 py-2 text-sm">
              <input type="checkbox" checked={selected.includes(item.id)} onChange={() => toggle(item.id)} />
              <span className="flex-1">
                {item.name} <span className="text-[12px] text-slate-400">({item.code})</span>
              </span>
              <input
                type="radio"
                name="secondment-default-definition"
                aria-label={`Mặc định: ${item.name}`}
                disabled={!selected.includes(item.id)}
                checked={def === item.id}
                onChange={() => setDef(item.id)}
              />
              <span className="text-[12px] text-slate-500">Mặc định</span>
            </label>
          ))}
          {error ? (
            <p role="alert" className="text-xs font-semibold text-rose-600">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 p-3">
          <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
            Đóng
          </Button>
          <Button size="sm" disabled={saving} onClick={() => void save()}>
            Lưu
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
