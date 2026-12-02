'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CreateHolidayRequest,
  HrmHolidayKind,
  HrmOrgUnitOption,
  HrmShiftDefinition,
} from '@enterprise-platform/contracts-hrm';
import {
  Popconfirm,
  SearchableSelect,
  type SearchableSelectOption,
} from '@enterprise-platform/shared-ui';
import {
  HOLIDAY_KIND_LABELS,
  buildScope,
  classifyScheduleError,
  emptyScopeDraft,
  formatVnDate,
  todayIso,
  validateDateRange,
  validateScopeDraft,
  type ScopeDraft,
} from '../../hrm-work-schedule-model';
import {
  cancelHoliday,
  createHoliday,
  fetchHolidays,
  stopHolidaySeries,
  updateHoliday,
  type HrmHolidayRow,
} from '../../hrm-work-schedule-api';
import { cn } from '../../utils';
import { Button } from '../button';
import { DatePickerInput } from '../date-picker-input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../dialog';
import { useCloseGuard } from '../use-close-guard';
import { Input } from '../input';
import { toast } from '../toast';
import { Checkbox, EmptyState, Field, Notice, Spinner, textareaClass } from './common';
import { ScopePicker } from './scope-picker';
import { useShiftOptions } from './weekly-pattern-editor';
import { useSubFormGuard, type SubFormState } from './use-form-guard';

const KIND_OPTIONS: SearchableSelectOption[] = (
  Object.keys(HOLIDAY_KIND_LABELS) as HrmHolidayKind[]
).map((k) => ({ value: k, label: HOLIDAY_KIND_LABELS[k] }));

/** Chỉ ngày lễ thường và ngày đặc biệt lặp được; Tết và ngày bù đổi ngày theo từng năm. */
const REPEATABLE_KINDS: readonly HrmHolidayKind[] = ['HOLIDAY', 'SPECIAL'];

const STATUS_OPTIONS: SearchableSelectOption[] = [
  { value: 'ALL', label: 'Tất cả trạng thái' },
  { value: 'ACTIVE', label: 'Đang áp dụng' },
  { value: 'CANCELLED', label: 'Đã hủy' },
];

const SCOPE_TEXT: Record<string, string> = {
  COMPANY: 'Toàn công ty',
  UNIT: 'Theo đơn vị',
  EMPLOYEES: 'Nhân viên chỉ định',
};

/** Phạm vi đã lưu của ngày lễ -> bản nháp trong form. */
function scopeDraftOf(row: HrmHolidayRow): ScopeDraft {
  const stored = row.scope;
  const draft = emptyScopeDraft(row.scopeType);
  if (!stored) return draft;
  return {
    ...draft,
    employeeIds: [...(stored.employeeIds ?? [])],
    unitIds: [...(stored.unitIds ?? [])],
    includeChildUnits: stored.includeChildUnits !== false,
    excludeEmployeeIds: [...(stored.excludeEmployeeIds ?? [])],
  };
}

function HolidayForm({
  editing,
  shifts,
  units,
  employeeOptions,
  employeesLoading,
  employeesError,
  onSaved,
  onCancel,
  onState,
}: {
  /** Có giá trị thì là sửa ngày lễ đã tạo (điền sẵn dữ liệu, gọi API sửa). */
  editing?: HrmHolidayRow | null;
  shifts: readonly HrmShiftDefinition[];
  units: readonly HrmOrgUnitOption[];
  employeeOptions: readonly SearchableSelectOption[];
  employeesLoading: boolean;
  employeesError: string;
  onSaved: () => void;
  onCancel: () => void;
  onState: (state: SubFormState) => void;
}) {
  const [name, setName] = useState(editing?.name ?? '');
  const [kind, setKind] = useState<HrmHolidayKind>(editing?.kind ?? 'HOLIDAY');
  const [fromDate, setFromDate] = useState(editing?.fromDate ?? todayIso());
  const [toDate, setToDate] = useState(editing?.toDate ?? todayIso());
  const [scope, setScope] = useState<ScopeDraft>(editing ? scopeDraftOf(editing) : emptyScopeDraft('COMPANY'));
  const [treatment, setTreatment] = useState<'OFF' | 'SHIFT'>(editing?.treatment ?? 'OFF');
  const [shiftId, setShiftId] = useState(editing?.shiftId ?? '');
  const [paid, setPaid] = useState(editing?.paid !== false);
  const [note, setNote] = useState(editing?.note ?? '');
  const [repeatYearly, setRepeatYearly] = useState(false);
  const [followingYears, setFollowingYears] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shiftOptions = useShiftOptions(shifts);
  const guard = useSubFormGuard({
    snapshot: JSON.stringify([name, kind, fromDate, toDate, scope, treatment, shiftId, paid, note, repeatYearly, followingYears]),
    busy,
    onBack: onCancel,
    onState,
  });

  const canRepeat = REPEATABLE_KINDS.includes(kind);
  // Chỉ dòng của ngày lễ đang lặp mới có "các năm sau" để áp dụng cùng.
  const canApplyFollowing = !!editing?.repeatYearly && canRepeat;

  async function save() {
    const invalid =
      (name.trim() ? null : 'Nhập tên ngày lễ.') ??
      validateDateRange(fromDate, toDate) ??
      validateScopeDraft(scope) ??
      (treatment === 'SHIFT' && !shiftId ? 'Chọn ca sẽ bố trí trong ngày lễ.' : null);
    if (invalid) {
      setError(invalid);
      return;
    }
    const body: CreateHolidayRequest = {
      name: name.trim(),
      kind,
      fromDate,
      toDate,
      scope: buildScope(scope),
      treatment,
      shiftId: treatment === 'SHIFT' ? shiftId : null,
      paid,
      note: note.trim() || null,
      ...(!editing && repeatYearly && canRepeat ? { repeatYearly: true } : {}),
    };
    setBusy(true);
    setError('');
    try {
      if (editing) {
        const { repeatYearly: _ignored, ...fields } = body;
        const res = await updateHoliday(editing.id, {
          ...fields,
          expectedUpdatedAt: editing.updatedAt ?? null,
          ...(followingYears && canApplyFollowing ? { applyToFollowingYears: true } : {}),
          ...(repeatYearly && canRepeat && !editing.seriesId ? { repeatYearly: true } : {}),
        });
        const skippedYears = [...(res.data?.followingSkipped ?? []), ...(res.data?.repeatSkipped ?? [])];
        toast.success(
          res.data?.changed === false
            ? 'Ngày lễ không có thay đổi nào.'
            : 'Đã lưu ngày lễ và cập nhật lịch của nhân viên liên quan.',
        );
        if (skippedYears.length)
          toast.warning(
            `Chưa cập nhật được năm ${skippedYears.map((s) => s.year).join(', ')}: ${skippedYears[0].reason}`,
          );
        onSaved();
        return;
      }
      const res = await createHoliday(body);
      const skipped = res.data?.repeatSkipped ?? [];
      toast.success(
        repeatYearly && canRepeat
          ? 'Đã tạo ngày lễ lặp hằng năm và cập nhật lịch của nhân viên liên quan.'
          : 'Đã tạo ngày lễ và cập nhật lịch của nhân viên liên quan.',
      );
      if (skipped.length)
        toast.warning(
          `Chưa tạo được năm ${skipped.map((s) => s.year).join(', ')} (đang có đơn nghỉ hoặc công tác đã duyệt trùng ngày). Hệ thống sẽ thử lại mỗi ngày.`,
        );
      onSaved();
    } catch (e) {
      setError(classifyScheduleError(e).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
        <div className="grid max-w-3xl grid-cols-1 gap-4 @md:grid-cols-2">
          <Field label="Tên ngày lễ">
            <Input aria-label="Tên ngày lễ" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Loại">
            <SearchableSelect
              height={32}
              options={KIND_OPTIONS}
              value={kind}
              clearable={false}
              onChange={(v) => {
                if (!v) return;
                setKind(v as HrmHolidayKind);
                if (!REPEATABLE_KINDS.includes(v as HrmHolidayKind)) setRepeatYearly(false);
              }}
            />
          </Field>
          <Field label="Từ ngày">
            <DatePickerInput height={32} aria-label="Từ ngày" value={fromDate} onChange={setFromDate} />
          </Field>
          <Field label="Đến ngày">
            <DatePickerInput height={32} aria-label="Đến ngày" value={toDate} onChange={setToDate} />
          </Field>
        </div>
        <div className="flex flex-col gap-2">
          <div className="text-xs font-semibold text-slate-700">Phạm vi áp dụng</div>
          <ScopePicker
            value={scope}
            onChange={setScope}
            allowedTypes={['COMPANY', 'UNIT', 'EMPLOYEES']}
            employeeOptions={employeeOptions}
            employeesLoading={employeesLoading}
            employeesError={employeesError}
            units={units}
          />
        </div>
        <div className="flex max-w-3xl flex-col gap-2">
          <div className="text-xs font-semibold text-slate-700">Cách xử lý trong ngày lễ</div>
          <div role="radiogroup" aria-label="Cách xử lý ngày lễ" className="flex gap-2">
            {(
              [
                ['OFF', 'Nghỉ lễ'],
                ['SHIFT', 'Vẫn bố trí ca'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={treatment === value}
                onClick={() => setTreatment(value)}
                className={cn(
                  'cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold',
                  treatment === value
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-blue-400',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {treatment === 'SHIFT' ? (
            <Field label="Ca bố trí trong ngày lễ">
              <SearchableSelect
                height={32}
                options={shiftOptions}
                value={shiftId}
                placeholder="Chọn ca từ danh mục ca…"
                emptyText="Không tìm thấy ca phù hợp"
                onChange={setShiftId}
              />
            </Field>
          ) : null}
          <Checkbox checked={paid} onChange={setPaid} label="Hưởng lương ngày lễ" />
          {editing ? (
            canApplyFollowing ? (
              <div className="flex flex-col gap-1">
                <Checkbox checked={followingYears} onChange={setFollowingYears} label="Áp dụng cho các năm sau" />
                <div className="text-[13px] text-slate-500">
                  Cập nhật luôn khuôn lặp hằng năm và các năm sau đang áp dụng; năm nào vướng kỳ công đã khoá hoặc đơn đã
                  duyệt sẽ được bỏ qua. Không tích thì chỉ sửa năm này và năm này không bị sinh lại.
                </div>
              </div>
            ) : editing.seriesId ? (
              <div className="text-[13px] text-slate-500">
                Dòng này thuộc ngày lễ lặp hằng năm: chỉ sửa năm này, và chỉ đổi ngày trong cùng năm.
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <Checkbox
                  checked={repeatYearly && canRepeat}
                  onChange={setRepeatYearly}
                  disabled={!canRepeat}
                  label="Lặp lại hằng năm"
                />
                <div className="text-[13px] text-slate-500">
                  {canRepeat
                    ? 'Bật thì ngày lễ này lặp theo ngày dương lịch và hệ thống tự tạo các năm sau; ngày lễ tính theo âm lịch như Tết, Giỗ Tổ cần tạo lại mỗi năm.'
                    : 'Loại Tết và Bù đổi ngày theo từng năm nên không lặp tự động; hãy tạo riêng mỗi năm.'}
                </div>
              </div>
            )
          ) : (
            <div className="flex flex-col gap-1">
              <Checkbox
                checked={repeatYearly && canRepeat}
                onChange={setRepeatYearly}
                disabled={!canRepeat}
                label="Lặp lại hằng năm"
              />
              <div className="text-[13px] text-slate-500">
                {canRepeat
                  ? 'Lặp theo ngày dương lịch; ngày lễ tính theo âm lịch như Tết, Giỗ Tổ cần tạo lại mỗi năm.'
                  : 'Loại Tết và Bù đổi ngày theo từng năm nên không lặp tự động; hãy tạo riêng mỗi năm.'}
              </div>
            </div>
          )}
          <Field label="Ghi chú (tuỳ chọn)">
            <textarea className={textareaClass} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        <Notice tone="info">
          Ngày lễ trên lịch không đồng nghĩa nhân viên đã đi làm; công thực tế dựa trên chấm công.
        </Notice>
        {error ? <Notice tone="error">{error}</Notice> : null}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white px-6 py-3">
        <Button variant="outline" onClick={guard.requestClose}>
          Quay lại danh sách
        </Button>
        <Button disabled={busy} onClick={() => void save()}>
          {busy ? 'Đang lưu…' : editing ? 'Lưu thay đổi' : 'Lưu ngày lễ'}
        </Button>
      </div>
      {guard.confirm}
    </div>
  );
}

export function HolidaysManager({
  open,
  onOpenChange,
  shifts,
  units,
  employeeOptions,
  employeesLoading,
  employeesError,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shifts: readonly HrmShiftDefinition[];
  units: readonly HrmOrgUnitOption[];
  employeeOptions: readonly SearchableSelectOption[];
  employeesLoading: boolean;
  employeesError: string;
  onChanged: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<HrmHolidayRow | null>(null);
  const [year, setYear] = useState(() => Number(todayIso().slice(0, 4)));
  const [status, setStatus] = useState('ALL');
  const [rows, setRows] = useState<HrmHolidayRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [formState, setFormState] = useState<SubFormState>({ dirty: false, busy: false });
  const guard = useCloseGuard({
    dirty: open && formState.dirty,
    busy: formState.busy,
    onClose: () => onOpenChange(false),
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchHolidays(year, status === 'ALL' ? undefined : (status as 'ACTIVE' | 'CANCELLED'));
      setRows(res.data);
    } catch (e) {
      setRows(null);
      setError(classifyScheduleError(e).message);
    } finally {
      setLoading(false);
    }
  }, [year, status]);

  useEffect(() => {
    if (open) {
      setCreating(false);
      setEditing(null);
    }
  }, [open]);
  const formOpen = creating || editing !== null;
  useEffect(() => {
    if (open && !formOpen) void load();
  }, [open, formOpen, load]);

  const shiftCodeOf = useMemo(() => new Map(shifts.map((s) => [s.id, s.code])), [shifts]);

  async function stopRepeat(row: HrmHolidayRow) {
    try {
      const res = await stopHolidaySeries(row.seriesId ?? '');
      toast.success(
        `Đã dừng lặp ${row.name}; huỷ ${res.data.cancelledCount} năm sau. Các năm đã qua và năm đang diễn ra được giữ lại.`,
      );
      onChanged();
      await load();
    } catch (e) {
      setError(classifyScheduleError(e).message);
    }
  }

  async function cancel(row: HrmHolidayRow, reason?: string) {
    try {
      await cancelHoliday(row.id, reason ?? '');
      toast.success(`Đã hủy ngày lễ ${row.name}.`);
      onChanged();
      await load();
    } catch (e) {
      setError(classifyScheduleError(e).message);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : guard.requestClose())}
      disablePointerDismissal
    >
      <DialogContent className="@container h-[min(88dvh,760px)] max-w-5xl" aria-label="Lịch lễ và Tết">
        <DialogHeader className="shrink-0 border-b border-slate-200 bg-slate-50 px-6 py-4">
          <DialogTitle className="text-lg">{editing ? 'Sửa ngày lễ' : creating ? 'Tạo ngày lễ, Tết' : 'Lịch lễ và Tết'}</DialogTitle>
        </DialogHeader>
        {formOpen ? (
          <HolidayForm
            key={editing?.id ?? 'new'}
            editing={editing}
            shifts={shifts}
            units={units}
            employeeOptions={employeeOptions}
            employeesLoading={employeesLoading}
            employeesError={employeesError}
            onCancel={() => {
              setCreating(false);
              setEditing(null);
            }}
            onState={setFormState}
            onSaved={() => {
              onChanged();
              setCreating(false);
              setEditing(null);
            }}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 pt-4">
              <div className="flex items-center gap-1.5">
                <Button variant="outline" size="sm" aria-label="Năm trước" onClick={() => setYear((y) => y - 1)}>
                  Năm trước
                </Button>
                <span className="min-w-14 text-center text-sm font-bold text-slate-900">{year}</span>
                <Button variant="outline" size="sm" aria-label="Năm sau" onClick={() => setYear((y) => y + 1)}>
                  Năm sau
                </Button>
              </div>
              <div className="w-52">
                <SearchableSelect
                  height={32}
                  options={STATUS_OPTIONS}
                  value={status}
                  clearable={false}
                  onChange={(v) => setStatus(v || 'ALL')}
                />
              </div>
              <Notice tone="info" className="min-w-0 flex-1">
                Ngày lễ trên lịch không đồng nghĩa nhân viên đã đi làm; công thực tế dựa trên chấm công.
              </Notice>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-6 py-3">
              {error ? <Notice tone="error">{error}</Notice> : null}
              {loading && !rows ? (
                <EmptyState>
                  <Spinner label="Đang tải lịch lễ…" />
                </EmptyState>
              ) : rows && rows.length === 0 ? (
                <EmptyState>Chưa có ngày lễ nào trong năm {year}.</EmptyState>
              ) : rows ? (
                <table className={cn('w-full border-separate border-spacing-0 text-xs', loading && 'opacity-60')}>
                  <thead>
                    <tr className="text-left text-[12px] font-bold tracking-wide text-slate-600 uppercase">
                      {['Ngày lễ', 'Loại', 'Thời gian', 'Phạm vi', 'Xử lý', 'Trạng thái', 'Thao tác'].map((h) => (
                        <th key={h} scope="col" className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((h) => (
                      <tr key={h.id} className="hover:bg-slate-50">
                        <td className="border-b border-slate-100 px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-900">{h.name}</span>
                            {h.repeatYearly ? (
                              <span className="inline-flex rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[12px] font-medium text-blue-700">
                                Lặp hằng năm
                              </span>
                            ) : h.seriesId ? (
                              <span className="inline-flex rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[12px] font-medium text-slate-500">
                                Đã dừng lặp
                              </span>
                            ) : null}
                          </div>
                          {h.note ? <div className="text-[12px] text-slate-500">{h.note}</div> : null}
                        </td>
                        <td className="border-b border-slate-100 px-3 py-2">{HOLIDAY_KIND_LABELS[h.kind]}</td>
                        <td className="border-b border-slate-100 px-3 py-2 whitespace-nowrap">
                          {formatVnDate(h.fromDate)}
                          {h.toDate !== h.fromDate ? ` - ${formatVnDate(h.toDate)}` : ''}
                        </td>
                        <td className="border-b border-slate-100 px-3 py-2">{SCOPE_TEXT[h.scopeType] ?? h.scopeType}</td>
                        <td className="border-b border-slate-100 px-3 py-2">
                          {h.treatment === 'OFF'
                            ? 'Nghỉ lễ'
                            : `Vẫn bố trí ca ${h.shiftCode ?? (h.shiftId ? shiftCodeOf.get(h.shiftId) : '') ?? ''}`.trim()}
                          <span className="ml-1 text-slate-400">{h.paid === false ? '(không lương)' : '(hưởng lương)'}</span>
                        </td>
                        <td className="border-b border-slate-100 px-3 py-2">
                          <span
                            className={cn(
                              'inline-flex rounded-full border px-2 py-0.5 text-[12px] font-medium',
                              h.status === 'CANCELLED'
                                ? 'border-slate-200 bg-slate-100 text-slate-500'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-700',
                            )}
                          >
                            {h.status === 'CANCELLED' ? 'Đã hủy' : 'Đang áp dụng'}
                          </span>
                        </td>
                        <td className="border-b border-slate-100 px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {h.status !== 'CANCELLED' ? (
                              <Button size="sm" variant="outline" onClick={() => setEditing(h)}>
                                Sửa
                              </Button>
                            ) : null}
                            {h.status !== 'CANCELLED' ? (
                              <Popconfirm
                                title={h.repeatYearly ? `Huỷ riêng năm này của ${h.name}?` : `Hủy ngày lễ ${h.name}?`}
                                description={
                                  h.repeatYearly
                                    ? 'Chỉ huỷ ngày lễ của năm này; các năm khác vẫn giữ và năm này sẽ không được sinh lại. Nhập lý do hủy.'
                                    : 'Lịch ngày lễ của nhân viên liên quan sẽ được gỡ. Nhập lý do hủy.'
                                }
                                okText={h.repeatYearly ? 'Huỷ riêng năm này' : 'Hủy ngày lễ'}
                                cancelText="Không"
                                okType="danger"
                                placement="left"
                                reasonRequired
                                reasonLabel="Lý do hủy"
                                onConfirm={(reason) => cancel(h, reason)}
                              >
                                <Button size="sm" variant="destructive">
                                  {h.repeatYearly ? 'Huỷ riêng năm này' : 'Hủy'}
                                </Button>
                              </Popconfirm>
                            ) : null}
                            {h.repeatYearly && h.seriesId ? (
                              <Popconfirm
                                title={`Dừng lặp ${h.name} từ năm sau?`}
                                description="Các năm sau hôm nay sẽ bị huỷ và không sinh thêm. Các năm đã qua và năm đang diễn ra được giữ lại."
                                okText="Dừng lặp"
                                cancelText="Không"
                                okType="danger"
                                placement="left"
                                onConfirm={() => stopRepeat(h)}
                              >
                                <Button size="sm" variant="outline">
                                  Dừng lặp từ năm sau
                                </Button>
                              </Popconfirm>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white px-6 py-3">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Đóng
              </Button>
              <Button onClick={() => setCreating(true)}>Thêm ngày lễ</Button>
            </div>
          </div>
        )}
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
