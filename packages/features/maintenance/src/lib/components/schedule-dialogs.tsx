'use client';

import type {
  CreateMaintenanceScheduleRequest,
  MaintenanceFrequencyOption,
  MaintenancePriority,
  MaintenanceProcedureCatalogEntry,
  MaintenanceSchedule,
  UpdateMaintenanceScheduleRequest,
} from '@enterprise-platform/contracts-maintenance';
import { MAINTENANCE_SCHEDULE_PRIORITIES } from '@enterprise-platform/contracts-maintenance';
import { formatDate, SearchableSelect } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import {
  DEFAULT_FREQUENCY_OPTIONS,
  PRIORITY_LABEL,
  buildSchedulePatch,
  describeCycle,
  describeProcedureChoice,
  formatScheduleStart,
  hasErrors,
  makeFrequencyLookup,
  type FrequencyInfo,
  needsProcedureRepick,
  procedureHealth,
  todayLocalISO,
  upcomingDueDates,
  firstDueOnOrAfter,
  anchorDayOf,
  validateScheduleDraft,
  type ScheduleErrors,
} from '../schedule-rules';
import { isProcedureUsable, procedureChoices } from '../procedure-options';
import { Checkbox } from '../ui/checkbox';
import { FormDialog, FormField } from '../ui/form-dialog';
import { SELECT_CLASS } from '../ui/select-class';

// Lịch định kỳ không có mức Khẩn cấp (chỉ dành cho sự cố).
const PRIORITY_OPTIONS = MAINTENANCE_SCHEDULE_PRIORITIES.map((value) => ({
  value,
  label: PRIORITY_LABEL[value],
}));

export interface ScheduleMember {
  readonly userId: string;
  readonly displayName: string;
}

export interface ScheduleAssetOption {
  readonly code: string;
  readonly name: string;
}

/** Cập nhật cùng một thay đổi cho nhiều lịch; trả về `true` khi tất cả thành công (khi đó hộp thoại tự đóng). */
export type ApplySchedulePatch = (
  schedules: readonly MaintenanceSchedule[],
  patch: UpdateMaintenanceScheduleRequest,
) => Promise<boolean>;

const HINT_WARN = 'text-amber-700';

const memberOptions = (members: readonly ScheduleMember[]) =>
  members.map((member) => ({ value: member.userId, label: member.displayName }));

/** Tần suất chọn được cho lịch mới: đang bật, theo thứ tự trong Cài đặt; chưa đọc được danh mục thì dùng 5 mặc định. */
function selectableFrequencies(catalog: readonly MaintenanceFrequencyOption[]): MaintenanceFrequencyOption[] {
  const active = catalog.filter((option) => option.isActive);
  return [...(active.length > 0 ? active : DEFAULT_FREQUENCY_OPTIONS)].sort((a, b) => a.sortOrder - b.sortOrder);
}

// ------------------------------------------------------------------------------------------------------------- Tạo lịch

export interface ScheduleCreateDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly busy: boolean;
  readonly assets: readonly ScheduleAssetOption[];
  /** Sai khi chưa nối được Kho: chỉ chọn được thiết bị đã có lịch. */
  readonly assetDirectoryAvailable: boolean;
  readonly frequencies: readonly MaintenanceFrequencyOption[];
  readonly schedules: readonly MaintenanceSchedule[];
  readonly procedureCatalog: readonly MaintenanceProcedureCatalogEntry[];
  readonly members: readonly ScheduleMember[];
  /** Gửi yêu cầu tạo lịch; `true` là thành công (hộp thoại đóng), `false` giữ hộp thoại để người dùng sửa. */
  readonly onSubmit: (request: CreateMaintenanceScheduleRequest) => Promise<boolean>;
}

export function ScheduleCreateDialog({
  open,
  onClose,
  busy,
  assets,
  assetDirectoryAvailable,
  frequencies,
  schedules,
  procedureCatalog,
  members,
  onSubmit,
}: ScheduleCreateDialogProps) {
  const ids = useId();
  const choices = useMemo(() => selectableFrequencies(frequencies), [frequencies]);
  const lookup = useMemo(() => makeFrequencyLookup(frequencies), [frequencies]);
  const [assetCode, setAssetCode] = useState('');
  const [frequencyChoice, setFrequencyChoice] = useState('');
  const [startDate, setStartDate] = useState(() => todayLocalISO());
  const [procedureId, setProcedureId] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [priority, setPriority] = useState<MaintenancePriority>('Normal');
  const [activate, setActivate] = useState(true);
  const [submitted, setSubmitted] = useState(false);

  // Mỗi lần mở là một lịch mới: mọi ô về mặc định, ngày bắt đầu là hôm nay của lúc mở.
  useEffect(() => {
    if (!open) return;
    setAssetCode('');
    setFrequencyChoice('');
    setStartDate(todayLocalISO());
    setProcedureId('');
    setAssigneeId('');
    setPriority('Normal');
    setActivate(true);
    setSubmitted(false);
  }, [open]);

  const frequency = choices.some((option) => option.code === frequencyChoice) ? frequencyChoice : (choices[0]?.code ?? '');
  const today = todayLocalISO();
  const dirty =
    assetCode !== '' ||
    frequency !== (choices[0]?.code ?? '') ||
    startDate !== today ||
    procedureId !== '' ||
    assigneeId !== '' ||
    priority !== 'Normal' ||
    !activate;

  const assetOptions = useMemo(
    () => [...assets].sort((a, b) => a.name.localeCompare(b.name, 'vi')).map((asset) => ({ value: asset.code, label: `${asset.name} (${asset.code})` })),
    [assets],
  );
  const procedureOptions = useMemo(
    () => procedureChoices(procedureCatalog.filter((entry) => entry.status === 'published')),
    [procedureCatalog],
  );

  const errors = useMemo(
    () =>
      validateScheduleDraft(
        { assetCode, frequency, startDate, procedureDefinitionId: procedureId },
        {
          assetCodes: new Set(assets.map((asset) => asset.code)),
          activeFrequencies: new Set(choices.map((option) => option.code)),
          frequencyLabel: (code) => lookup(code).label,
          schedules,
          procedureCatalog,
        },
      ),
    [assetCode, frequency, startDate, procedureId, assets, choices, lookup, schedules, procedureCatalog],
  );
  // Trùng lịch hiện ngay khi chọn đủ thiết bị và tần suất; các lỗi còn lại đợi tới lần bấm lưu đầu tiên.
  const shown: ScheduleErrors = {
    asset: submitted ? errors.asset : undefined,
    frequency: submitted || assetCode ? errors.frequency : undefined,
    startDate: submitted ? errors.startDate : undefined,
    procedure: errors.procedure,
  };

  const own = useMemo(() => schedules.filter((schedule) => schedule.assetCode === assetCode), [schedules, assetCode]);
  const assetName = assets.find((asset) => asset.code === assetCode)?.name;
  const picked = choices.find((option) => option.code === frequency);

  const submit = async () => {
    setSubmitted(true);
    if (hasErrors(errors)) return;
    const member = members.find((item) => item.userId === assigneeId);
    const ok = await onSubmit({
      assetCode,
      frequency,
      startDate,
      priority,
      activate,
      ...(procedureId ? { procedureDefinitionId: procedureId } : {}),
      ...(member ? { assigneeId: member.userId, assigneeName: member.displayName } : {}),
    });
    if (ok) onClose();
  };

  let startHint: ReactNode = 'Ngày sinh phiếu đầu tiên.';
  if (!activate) {
    startHint = 'Lịch lưu ở dạng bản nháp, chưa sinh phiếu cho tới khi bạn kích hoạt.';
  } else if (picked && startDate) {
    // Ngày đã qua: máy chủ bỏ các kỳ đã qua, phiếu đầu tiên vào mốc chu kỳ đầu tiên không sớm hơn hôm nay.
    const first = firstDueOnOrAfter(startDate, picked.intervalUnit, picked.intervalCount, today) ?? startDate;
    const dates = upcomingDueDates(first, picked.intervalUnit, picked.intervalCount, 3, anchorDayOf(startDate));
    if (dates.length === 3) {
      startHint = (
        <>
          Phiếu đầu tiên ngày {formatDate(dates[0])}, sau đó {formatDate(dates[1])}, {formatDate(dates[2])}…
          {startDate < today ? (
            <span className={HINT_WARN}>
              {' '}
              Ngày bắt đầu đã qua nên các kỳ đã qua sẽ được bỏ qua (không tạo phiếu bù), phiếu đầu tiên vào {formatDate(first)}.
            </span>
          ) : null}
        </>
      );
    }
  }

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Tạo lịch bảo trì"
      subtitle="Lịch tự sinh phiếu bảo trì cho thiết bị theo tần suất đã chọn."
      size="lg"
      busy={busy}
      dirty={dirty}
      submitLabel="Tạo lịch"
      onSubmit={() => void submit()}
    >
      <FormField
        label="Thiết bị"
        required
        error={shown.asset}
        hint={
          assetName ? (
            <>
              {assetName}
              {own.length > 0
                ? ` đang có ${own.length} lịch: ${own.map((item) => `${lookup(item.frequency).label} (${item.status === 'active' ? 'đang chạy' : item.status === 'paused' ? 'tạm dừng' : 'nháp'})`).join(', ')}.`
                : ' chưa có lịch nào.'}
            </>
          ) : assetDirectoryAvailable ? (
            'Gõ tên hoặc mã thiết bị để tìm trong danh mục Kho.'
          ) : (
            'Chưa nối được Kho nên chỉ chọn được thiết bị đã có lịch.'
          )
        }
      >
        <div role="group" aria-label="Thiết bị">
          <SearchableSelect
            className={SELECT_CLASS}
            height={36}
            options={assetOptions}
            value={assetCode}
            placeholder="Chọn thiết bị…"
            emptyText="Không tìm thấy thiết bị phù hợp"
            disabled={busy}
            clearable
            onChange={(value) => setAssetCode(value)}
          />
        </div>
      </FormField>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField
          label="Tần suất"
          required
          error={shown.frequency}
          hint={picked ? `${describeCycle(picked.intervalUnit, picked.intervalCount)}.` : undefined}
        >
          <div role="group" aria-label="Tần suất">
            <SearchableSelect
              className={SELECT_CLASS}
              height={36}
              searchInDropdown
              hideDropdownSearch
              clearable={false}
              options={choices.map((option) => ({ value: option.code, label: option.label }))}
              value={frequency}
              disabled={busy}
              onChange={(value) => value && setFrequencyChoice(value)}
            />
          </div>
        </FormField>
        <FormField label="Mức ưu tiên">
          <div role="group" aria-label="Mức ưu tiên">
            <SearchableSelect
              className={SELECT_CLASS}
              height={36}
              searchInDropdown
              hideDropdownSearch
              clearable={false}
              options={PRIORITY_OPTIONS}
              value={priority}
              disabled={busy}
              onChange={(value) => value && setPriority(value as MaintenancePriority)}
            />
          </div>
        </FormField>
      </div>

      <FormField label="Ngày bắt đầu" htmlFor={`${ids}-start`} required error={shown.startDate} hint={startHint}>
        <DatePickerInput id={`${ids}-start`} value={startDate} onChange={setStartDate} height={36} disabled={busy} />
      </FormField>

      <FormField
        label="Quy trình áp dụng"
        error={shown.procedure}
        hint={
          procedureOptions.length === 0
            ? 'Chưa có quy trình nào được công bố. Bạn vẫn tạo được lịch nhắc việc, gắn quy trình sau khi có.'
            : procedureId
              ? 'Mỗi lần đến hạn, hệ thống mở một hồ sơ bên Quy trình theo quy trình này.'
              : 'Không chọn thì lịch chỉ nhắc việc, không mở hồ sơ bên Quy trình.'
        }
      >
        <div role="group" aria-label="Quy trình áp dụng">
          <SearchableSelect
            className={SELECT_CLASS}
            height={36}
            options={procedureOptions}
            value={procedureId}
            placeholder={procedureOptions.length === 0 ? 'Chưa có quy trình đang công bố' : 'Chọn quy trình (không bắt buộc)…'}
            emptyText="Không tìm thấy quy trình phù hợp"
            disabled={busy || procedureOptions.length === 0}
            clearable
            onChange={(value) => setProcedureId(value)}
          />
        </div>
      </FormField>

      <FormField label="Người phụ trách" hint="Phiếu sinh ra từ lịch này được giao cho người này. Có thể để trống.">
        <div role="group" aria-label="Người phụ trách">
          <SearchableSelect
            className={SELECT_CLASS}
            height={36}
            options={memberOptions(members)}
            value={assigneeId}
            placeholder="Chọn người phụ trách (không bắt buộc)…"
            emptyText="Không tìm thấy người phù hợp"
            disabled={busy || members.length === 0}
            clearable
            onChange={(value) => setAssigneeId(value)}
          />
        </div>
      </FormField>

      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-800">
        <Checkbox checked={activate} disabled={busy} onCheckedChange={(checked) => setActivate(Boolean(checked))} className="mt-0.5" />
        <span>
          <span className="font-medium">Chạy lịch ngay sau khi tạo</span>
          <span className="block text-xs text-slate-500">Bỏ chọn để lưu bản nháp, kích hoạt sau.</span>
        </span>
      </label>
    </FormDialog>
  );
}

// -------------------------------------------------------------------------------------------------------------- Sửa lịch

export interface ScheduleEditDialogProps {
  /** Lịch đang sửa; `undefined` là đóng. */
  readonly schedule?: MaintenanceSchedule;
  readonly onClose: () => void;
  readonly busy: boolean;
  readonly assetName?: string;
  readonly frequencies: readonly MaintenanceFrequencyOption[];
  readonly procedureCatalog: readonly MaintenanceProcedureCatalogEntry[];
  readonly members: readonly ScheduleMember[];
  readonly onApply: ApplySchedulePatch;
}

export function ScheduleEditDialog({ schedule, frequencies, ...rest }: ScheduleEditDialogProps) {
  const lookup = useMemo(() => makeFrequencyLookup(frequencies), [frequencies]);
  if (!schedule) return null;
  // Gắn theo mã lịch: mở lịch khác là một biểu mẫu mới, không mang theo chữ đang nhập dở của lịch trước.
  return <ScheduleEditForm key={schedule.id} schedule={schedule} info={lookup(schedule.frequency)} {...rest} />;
}

function ScheduleEditForm({
  schedule,
  onClose,
  busy,
  assetName,
  info,
  procedureCatalog,
  members,
  onApply,
}: Omit<ScheduleEditDialogProps, 'schedule' | 'frequencies'> & {
  readonly schedule: MaintenanceSchedule;
  readonly info: FrequencyInfo;
}) {
  const [priority, setPriority] = useState<MaintenancePriority>(schedule.priority);
  const [procedureId, setProcedureId] = useState(schedule.procedureDefinitionId ?? '');
  const [assigneeId, setAssigneeId] = useState(schedule.assigneeId ?? '');
  const [resume, setResume] = useState(false);
  const health = procedureHealth(schedule, procedureCatalog);
  const notRunning = schedule.status !== 'active';

  const patch = buildSchedulePatch(
    schedule,
    { priority, procedureDefinitionId: procedureId, assigneeId, resume },
    (userId) => members.find((member) => member.userId === userId)?.displayName,
  );
  const dirty = Object.keys(patch).length > 0;

  // Quy trình đang chọn không dùng được: chỉ chặn khi người dùng đổi sang nó hoặc muốn chạy lại với nó (lịch đang giữ
  // quy trình cũ mà chỉ sửa ưu tiên hay người phụ trách thì máy chủ không đòi quy trình phải còn dùng).
  const choiceProblem =
    procedureId && (procedureId !== (schedule.procedureDefinitionId ?? '') || resume)
      ? describeProcedureChoice(procedureId, procedureCatalog)
      : undefined;
  const options = procedureChoices(procedureCatalog);
  // Quy trình đang gắn đã ngừng dùng thì không hiện trong ô chọn: ô để trống, lịch buộc phải chọn lại.
  const selectedProcedure = isProcedureUsable(procedureId, procedureCatalog) ? procedureId : '';

  const submit = async () => {
    if (!dirty || choiceProblem) return;
    const ok = await onApply([schedule], patch);
    if (ok) onClose();
  };

  return (
    <FormDialog
      open
      onClose={onClose}
      title="Sửa lịch bảo trì"
      subtitle={
        <>
          {assetName ? `${assetName} · ` : ''}
          {schedule.assetCode} · <span className="font-mono">{schedule.code}</span>
        </>
      }
      size="lg"
      busy={busy}
      dirty={dirty}
      submitLabel="Lưu thay đổi"
      submitDisabled={!dirty}
      onSubmit={() => void submit()}
    >
      <dl className="m-0 grid grid-cols-1 gap-x-6 gap-y-2 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold text-slate-500">Tần suất</dt>
          <dd className="m-0 break-words text-slate-900">
            {info.label}
            {info.cycle ? ` · ${info.cycle.toLowerCase()}` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-slate-500">Ngày bắt đầu</dt>
          <dd className="m-0 text-slate-900">{formatScheduleStart(schedule)}</dd>
        </div>
        <p className="col-span-full m-0 text-xs text-slate-500">
          Tần suất và ngày bắt đầu không đổi được sau khi tạo. Muốn đổi tần suất, hãy tạo lịch mới với tần suất khác rồi tạm dừng lịch
          này.
        </p>
      </dl>

      {health === 'archived' || health === 'missing' ? (
        <p role="status" className="m-0 break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {health === 'archived'
            ? 'Quy trình đang gắn đã ngừng dùng, lịch này không tạo được phiếu bên Quy trình. Hãy chọn lại quy trình bên dưới.'
            : 'Quy trình đang gắn không còn trong danh mục (đã xoá hoặc chưa công bố). Hãy chọn lại quy trình bên dưới.'}
        </p>
      ) : null}

      <FormField
        label="Quy trình áp dụng"
        error={choiceProblem}
        hint={
          procedureId
            ? 'Mỗi lần đến hạn, hệ thống mở một hồ sơ bên Quy trình theo quy trình này.'
            : 'Không gắn quy trình thì lịch chỉ nhắc việc, không mở hồ sơ bên Quy trình.'
        }
      >
        <div role="group" aria-label="Quy trình áp dụng">
          <SearchableSelect
            className={SELECT_CLASS}
            height={36}
            options={options}
            value={selectedProcedure}
            placeholder={procedureId && !selectedProcedure ? 'Chọn quy trình đang công bố…' : 'Không gắn quy trình'}
            emptyText="Không tìm thấy quy trình phù hợp"
            disabled={busy}
            clearable
            onChange={(value) => setProcedureId(value)}
          />
        </div>
      </FormField>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField label="Người phụ trách" hint="Chỉ áp cho phiếu sinh từ lần sau.">
          <div role="group" aria-label="Người phụ trách">
            <SearchableSelect
              className={SELECT_CLASS}
              height={36}
              options={memberOptions(members)}
              value={assigneeId}
              placeholder="Chưa giao"
              emptyText="Không tìm thấy người phù hợp"
              disabled={busy || members.length === 0}
              clearable
              onChange={(value) => setAssigneeId(value)}
            />
          </div>
        </FormField>
        <FormField label="Mức ưu tiên">
          <div role="group" aria-label="Mức ưu tiên">
            <SearchableSelect
              className={SELECT_CLASS}
              height={36}
              searchInDropdown
              hideDropdownSearch
              clearable={false}
              options={PRIORITY_OPTIONS}
              value={priority}
              disabled={busy}
              onChange={(value) => value && setPriority(value as MaintenancePriority)}
            />
          </div>
        </FormField>
      </div>

      {notRunning ? (
        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-800">
          <Checkbox checked={resume} disabled={busy} onCheckedChange={(checked) => setResume(Boolean(checked))} className="mt-0.5" />
          <span>
            <span className="font-medium">{schedule.status === 'draft' ? 'Kích hoạt lịch sau khi lưu' : 'Chạy lại lịch sau khi lưu'}</span>
            <span className="block text-xs text-slate-500">
              Hạn đến hạn tiếp theo được tính lại từ hôm nay, hệ thống không sinh dồn phiếu cho thời gian đã dừng.
            </span>
          </span>
        </label>
      ) : null}
    </FormDialog>
  );
}

// --------------------------------------------------------------------------------------------- Chọn lại quy trình nhanh

export interface ScheduleProcedureDialogProps {
  /** Các lịch cần chọn lại quy trình (một hoặc nhiều); rỗng là đóng. */
  readonly schedules: readonly MaintenanceSchedule[];
  readonly onClose: () => void;
  readonly busy: boolean;
  readonly assetNames: ReadonlyMap<string, string>;
  readonly frequencies: readonly MaintenanceFrequencyOption[];
  readonly procedureCatalog: readonly MaintenanceProcedureCatalogEntry[];
  readonly onApply: ApplySchedulePatch;
}

/**
 * Chọn lại quy trình nhanh cho một hay nhiều lịch có quy trình đã ngừng dùng hoặc không còn trong danh mục. Chọn quy
 * trình mới và (tuỳ chọn) chạy lại lịch trong cùng một yêu cầu, để lịch không có lúc chạy với quy trình hỏng.
 */
export function ScheduleProcedureDialog({
  schedules,
  onClose,
  busy,
  assetNames,
  frequencies,
  procedureCatalog,
  onApply,
}: ScheduleProcedureDialogProps) {
  const lookup = useMemo(() => makeFrequencyLookup(frequencies), [frequencies]);
  const options = useMemo(() => procedureChoices(procedureCatalog.filter((entry) => entry.status === 'published')), [procedureCatalog]);
  const [procedureId, setProcedureId] = useState('');
  const [resume, setResume] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const open = schedules.length > 0;

  useEffect(() => {
    if (!open) return;
    setProcedureId('');
    setResume(true);
    setSubmitted(false);
  }, [open, schedules]);

  const stopped = schedules.filter((schedule) => schedule.status !== 'active');
  const error = submitted && !procedureId ? 'Chọn quy trình thay thế.' : undefined;

  const submit = async () => {
    setSubmitted(true);
    if (!procedureId) return;
    const ok = await onApply(schedules, { procedureDefinitionId: procedureId, ...(resume ? { status: 'active' as const } : {}) });
    if (ok) onClose();
  };

  const single = schedules.length === 1 ? schedules[0] : undefined;
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={single ? 'Chọn lại quy trình cho lịch' : `Chọn lại quy trình cho ${schedules.length} lịch`}
      subtitle="Các lịch dưới đây đang gắn quy trình đã ngừng dùng hoặc không còn trong danh mục nên không tạo được phiếu bên Quy trình."
      size="lg"
      busy={busy}
      dirty={procedureId !== '' || !resume}
      submitLabel="Áp dụng quy trình"
      onSubmit={() => void submit()}
    >
      <ul className="m-0 max-h-48 list-none divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-0">
        {schedules.map((schedule) => {
          const health = procedureHealth(schedule, procedureCatalog);
          return (
            <li key={schedule.id} className="flex flex-col gap-0.5 px-3 py-2 text-sm">
              <span className="break-words font-medium text-slate-900">
                {assetNames.get(schedule.assetCode) ?? schedule.assetCode}
                <span className="font-normal text-slate-500"> · {lookup(schedule.frequency).label}</span>
              </span>
              <span className="break-words text-xs text-red-700">
                {needsProcedureRepick(health) ? (health === 'archived' ? 'Quy trình đã ngừng dùng' : 'Quy trình không còn trong danh mục') : 'Quy trình dùng được'}
                {schedule.procedureDefinitionCode
                  ? `: ${schedule.procedureDefinitionName ? `${schedule.procedureDefinitionName} ` : ''}(${schedule.procedureDefinitionCode})`
                  : ''}
              </span>
            </li>
          );
        })}
      </ul>

      <FormField
        label="Quy trình thay thế"
        required
        error={error}
        hint={options.length === 0 ? 'Chưa có quy trình nào đang công bố. Hãy công bố quy trình bên module Quy trình trước.' : undefined}
      >
        <div role="group" aria-label="Quy trình thay thế">
          <SearchableSelect
            className={SELECT_CLASS}
            height={36}
            options={options}
            value={procedureId}
            placeholder="Chọn quy trình đang công bố…"
            emptyText="Không tìm thấy quy trình phù hợp"
            disabled={busy || options.length === 0}
            clearable
            onChange={(value) => setProcedureId(value)}
          />
        </div>
      </FormField>

      {stopped.length > 0 ? (
        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-800">
          <Checkbox checked={resume} disabled={busy} onCheckedChange={(checked) => setResume(Boolean(checked))} className="mt-0.5" />
          <span>
            <span className="font-medium">
              Chạy lại {stopped.length === schedules.length ? 'các lịch này' : `${stopped.length} lịch đang tạm dừng hoặc nháp`} sau khi đổi quy trình
            </span>
            <span className="block text-xs text-slate-500">
              Hạn tiếp theo được tính lại từ hôm nay, hệ thống không sinh dồn phiếu cho thời gian đã dừng.
            </span>
          </span>
        </label>
      ) : null}
    </FormDialog>
  );
}
