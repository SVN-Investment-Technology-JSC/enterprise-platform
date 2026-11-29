'use client';

import type {
  CreateMaintenanceIncidentRequest,
  MaintenanceMatrixAsset,
  MaintenancePriority,
  MaintenanceProcedureCatalogEntry,
} from '@enterprise-platform/contracts-maintenance';
import { useAssistantEmbed } from '@enterprise-platform/feature-module-shell';
import {
  EMPTY_TRANSPORT,
  SearchableSelect,
  TransportField,
  toTransportPayload,
  transportError,
  type TransportFieldValue,
  type TransportRange,
} from '@enterprise-platform/shared-ui';
import { Paperclip, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { IncidentFormValues } from '../assistant-incident-draft';
import { loadFleetAvailability } from '../maintenance-api';
import { selectableProcedures } from '../procedure-options';
import { Button } from '../ui/button';
import { FormDialog, FormField } from '../ui/form-dialog';
import { Input } from '../ui/input';
import { SELECT_CLASS } from '../ui/select-class';
import { Tip } from '../ui/tooltip';
import { cn } from '../utils';
import {
  defaultOccurredAt,
  occurredAtToDate,
  sameOccurredAt,
  validateOccurredAt,
  type OccurredAtValue,
} from './incident-occurred-at';
import { OccurredAtField } from './incident-occurred-at-field';

/** Chờ người dùng gõ xong giờ rồi mới hỏi xe trống, tránh gọi API sau mỗi phím. */
const DEBOUNCE_MS = 300;

/** Chiều cao chuẩn của mọi ô chọn trong form: 36px, chữ 14px. */
const CONTROL_HEIGHT = 36;

const FORM_TITLE = 'Ghi nhận sự cố';
const SUBMIT_LABEL = 'Ghi nhận sự cố';

/** Mức mặc định khi không chọn: trùng mức máy chủ tự gán cho sự cố không nêu mức ưu tiên. */
const DEFAULT_PRIORITY: MaintenancePriority = 'High';

const PRIORITY_CHOICES: readonly {
  readonly value: MaintenancePriority;
  readonly label: string;
  readonly hint: string;
  readonly selected: string;
}[] = [
  { value: 'High', label: 'Cao', hint: 'Cần xử lý ngay', selected: 'border-red-500 bg-red-50 text-red-800 ring-1 ring-red-500' },
  { value: 'Normal', label: 'Thường', hint: 'Xử lý theo kế hoạch', selected: 'border-blue-600 bg-blue-50 text-blue-800 ring-1 ring-blue-600' },
  { value: 'Low', label: 'Thấp', hint: 'Xử lý khi thuận tiện', selected: 'border-slate-500 bg-slate-100 text-slate-800 ring-1 ring-slate-500' },
];

const ALLOWED_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'jpg', 'jpeg', 'png', 'webp', 'mp4', 'mov']);
const MAX_BYTES = 25 * 1024 * 1024;

const TEXTAREA_CLASS =
  'min-h-24 w-full resize-y rounded-md border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100';

interface Attachment {
  readonly file: File;
  readonly name: string;
  readonly size: string;
}

interface FieldErrors {
  asset?: string;
  title?: string;
  occurredAt?: string;
  transport?: string;
}

function sizeLabel(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Chọn nhanh mức ưu tiên: ba nút một hàng, mũi tên đổi lựa chọn. */
function PriorityChoice({
  value,
  onChange,
  disabled,
}: {
  value: MaintenancePriority;
  onChange: (next: MaintenancePriority) => void;
  disabled?: boolean;
}) {
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const target = (index + step + PRIORITY_CHOICES.length) % PRIORITY_CHOICES.length;
    onChange(PRIORITY_CHOICES[target].value);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button[role="radio"]')[target]?.focus();
  };

  return (
    <div role="radiogroup" aria-label="Mức ưu tiên" className="grid grid-cols-3 gap-2">
      {PRIORITY_CHOICES.map((choice, index) => {
        const checked = choice.value === value;
        return (
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(choice.value)}
            onKeyDown={(event) => move(event, index)}
            className={cn(
              'flex min-w-0 cursor-pointer flex-col items-start gap-0.5 rounded-md border bg-white px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-300 disabled:cursor-not-allowed disabled:opacity-60',
              checked ? choice.selected : 'border-slate-200 text-slate-700 hover:bg-slate-50',
            )}
          >
            <span className="text-sm font-semibold">{choice.label}</span>
            <span className="break-words text-xs font-normal opacity-80">{choice.hint}</span>
          </button>
        );
      })}
    </div>
  );
}

export function IncidentForm({
  assets,
  assetDirectoryAvailable = true,
  catalog,
  members,
  unitNames,
  busy,
  onCancel,
  onSubmit,
  initialValues,
  initialValuesRevision = 0,
  error,
}: {
  /** Thiết bị có thể báo sự cố (xem `incidentAssets`): cả thiết bị chưa có lịch bảo trì. */
  assets: readonly MaintenanceMatrixAsset[];
  /** Sai khi chưa nối được Kho: danh sách chỉ gồm thiết bị đã có lịch, form báo rõ để người dùng không tưởng thiếu máy. */
  assetDirectoryAvailable?: boolean;
  catalog: readonly MaintenanceProcedureCatalogEntry[];
  members: readonly { userId: string; displayName: string }[];
  /** Tên đơn vị theo id, để hiện tên thay vì mã nội bộ ở ô chọn thiết bị. */
  unitNames?: ReadonlyMap<string, string>;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: CreateMaintenanceIncidentRequest, files?: File[]) => Promise<void> | void;
  /** Bản nháp điền sẵn (Trợ lý); chỉ ô có mặt mới được điền. */
  initialValues?: IncidentFormValues;
  /** Tăng khi có bản nháp mới cho form đang mở: các ô có trong `initialValues` được ghi đè, ô khác giữ nguyên. */
  initialValuesRevision?: number;
  /** Lỗi khi lưu (máy chủ từ chối), hiện ngay trên hàng nút để sửa rồi gửi lại. */
  error?: string;
}) {
  // Trong card Trợ lý: hiện ngay tại chỗ, không hộp thoại, cùng các ô như trên màn Bảo trì.
  const embedded = useAssistantEmbed();
  /** Giờ máy lúc mở form: là mặc định của "Thời điểm xảy ra"; người dùng không đổi thì không gửi `occurredAt`. */
  const [defaultOccurred, setDefaultOccurred] = useState<OccurredAtValue>(() => defaultOccurredAt());
  const [occurred, setOccurred] = useState<OccurredAtValue>(defaultOccurred);
  const occurredChanged = !sameOccurredAt(occurred, defaultOccurred);
  const [assetCode, setAssetCode] = useState(initialValues?.assetCode ?? '');
  const [title, setTitle] = useState(initialValues?.title ?? '');
  const [description, setDescription] = useState(initialValues?.description ?? '');
  const [priority, setPriority] = useState<MaintenancePriority>(initialValues?.priority ?? DEFAULT_PRIORITY);
  const [procedureDefinitionId, setProcedureDefinitionId] = useState(initialValues?.procedureDefinitionId ?? '');
  const [assigneeId, setAssigneeId] = useState(initialValues?.assigneeId ?? '');
  const appliedRevision = useRef(initialValuesRevision);
  useEffect(() => {
    if (!initialValues || appliedRevision.current === initialValuesRevision) return;
    appliedRevision.current = initialValuesRevision;
    if (initialValues.assetCode !== undefined) setAssetCode(initialValues.assetCode);
    if (initialValues.title !== undefined) setTitle(initialValues.title);
    if (initialValues.description !== undefined) setDescription(initialValues.description);
    if (initialValues.priority !== undefined) setPriority(initialValues.priority);
    if (initialValues.procedureDefinitionId !== undefined) setProcedureDefinitionId(initialValues.procedureDefinitionId);
    if (initialValues.assigneeId !== undefined) setAssigneeId(initialValues.assigneeId);
  }, [initialValues, initialValuesRevision]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachmentProblems, setAttachmentProblems] = useState<string[]>([]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const clearError = (key: keyof FieldErrors) =>
    setErrors((current) => (current[key] ? { ...current, [key]: undefined } : current));

  // Phương tiện đi hiện trường: xe công ty được giữ trên Lịch xe của HRM, tài xế và xe chọn trong danh sách còn trống.
  const [transport, setTransport] = useState<TransportFieldValue>(EMPTY_TRANSPORT);
  const [transportRange, setTransportRange] = useState<TransportRange>({ startAt: '', endAt: '' });
  const [transportDestination, setTransportDestination] = useState('');
  const [transportOpen, setTransportOpen] = useState(false);
  const [availability, setAvailability] = useState<Awaited<ReturnType<typeof loadFleetAvailability>> | null>(null);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const rangeReady =
    Boolean(transportRange.startAt && transportRange.endAt) &&
    Date.parse(transportRange.endAt) > Date.parse(transportRange.startAt);
  const needsAvailability = transport.mode === 'COMPANY_VEHICLE' && rangeReady;
  useEffect(() => {
    if (!needsAvailability) return;
    let cancelled = false;
    setAvailabilityLoading(true);
    const timer = setTimeout(() => {
      loadFleetAvailability(transportRange.startAt, transportRange.endAt)
        .then((data) => {
          if (cancelled) return;
          setAvailability(data);
          setAvailabilityError(null);
        })
        .catch((cause: unknown) => {
          if (!cancelled) setAvailabilityError(cause instanceof Error ? cause.message : 'Không tải được danh sách xe.');
        })
        .finally(() => {
          if (!cancelled) setAvailabilityLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [needsAvailability, transportRange.startAt, transportRange.endAt]);

  const asset = useMemo(
    () => assets.find((item) => item.code.toLowerCase() === assetCode.trim().toLowerCase()),
    [assets, assetCode],
  );

  // Tên thiết bị đứng đầu, mã thiết bị trong ngoặc và làm nhãn nhỏ: gõ tên hay mã đều tìm ra.
  const assetOptions = useMemo(
    () =>
      assets.map((item) => ({
        value: item.code,
        label: `${item.name} (${item.code})`,
        // Không bao giờ hiện id nội bộ (uuid): có tên đơn vị thì hiện tên, chưa tra được thì bỏ dòng mô tả.
        description: item.orgUnitId
          ? unitNames?.get(item.orgUnitId)
            ? `Đơn vị: ${unitNames.get(item.orgUnitId)}`
            : undefined
          : 'Kho thiết bị',
        badge: item.code,
      })),
    [assets, unitNames],
  );

  const memberOptions = useMemo(
    () => members.map((member) => ({ value: member.userId, label: member.displayName })),
    [members],
  );

  const publishedProcedures = useMemo(() => selectableProcedures(catalog), [catalog]);
  const procedureOptions = useMemo(
    () =>
      publishedProcedures.map((entry) => ({
        value: entry.definitionId,
        label: entry.name,
        description: `Mã quy trình ${entry.code}`,
        badge: entry.code,
      })),
    [publishedProcedures],
  );
  const procedure = publishedProcedures.find((entry) => entry.definitionId === procedureDefinitionId);

  const dirty =
    Boolean(assetCode || title.trim() || description.trim() || assigneeId || procedureDefinitionId || transport.mode) ||
    priority !== DEFAULT_PRIORITY ||
    occurredChanged ||
    attachments.length > 0;

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const accepted: Attachment[] = [];
    const problems: string[] = [];
    Array.from(files).forEach((file) => {
      const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (!ALLOWED_EXTENSIONS.has(extension)) {
        problems.push(`${file.name}: định dạng không được hỗ trợ.`);
        return;
      }
      if (file.size > MAX_BYTES) {
        problems.push(`${file.name}: vượt quá 25 MB.`);
        return;
      }
      accepted.push({ file, name: file.name, size: sizeLabel(file.size) });
    });
    setAttachmentProblems(problems);
    if (accepted.length > 0) setAttachments((current) => [...current, ...accepted]);
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    const next: FieldErrors = {};
    if (!assetCode.trim()) next.asset = 'Vui lòng chọn thiết bị phát sinh sự cố';
    if (!title.trim()) next.title = 'Vui lòng nhập tiêu đề sự cố';
    // Chỉ kiểm khi người dùng đã đổi: giờ mặc định là lúc mở form, luôn hợp lệ.
    if (occurredChanged) next.occurredAt = validateOccurredAt(occurred);
    const transportProblem = transport.mode ? transportError(transport, transportRange) : null;
    if (transportProblem) {
      next.transport = transportProblem;
      setTransportOpen(true);
    }
    setErrors(next);
    if (next.asset || next.title || next.occurredAt || next.transport) return;

    const member = members.find((item) => item.userId === assigneeId);
    void onSubmit(
      {
        assetCode: assetCode.trim(),
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        procedureDefinitionId: procedureDefinitionId || undefined,
        assigneeId: member?.userId,
        assigneeName: member?.displayName,
        // Không đổi giờ thì để máy chủ ghi đúng lúc nhận (không gửi giờ mở form, đã cũ vài phút).
        occurredAt: occurredChanged ? occurredAtToDate(occurred)?.toISOString() : undefined,
        transport: toTransportPayload(transport, transportRange, transportDestination.trim() || null) ?? undefined,
      },
      attachments.map((item) => item.file),
    );
  };

  const fields = (
    <>
      <FormField
        label="Thiết bị gặp sự cố"
        required
        error={errors.asset}
        hint={
          asset
            ? undefined
            : assetDirectoryAvailable
              ? 'Gõ tên hoặc mã thiết bị để tìm.'
              : 'Chưa nối được Kho nên chỉ có thiết bị đã có lịch bảo trì.'
        }
      >
        <SearchableSelect
          className={SELECT_CLASS}
          height={CONTROL_HEIGHT}
          options={assetOptions}
          value={assetCode}
          placeholder="Tìm tên hoặc mã thiết bị…"
          emptyText="Không tìm thấy thiết bị phù hợp"
          disabled={busy}
          clearable
          onChange={(value) => {
            setAssetCode(value);
            clearError('asset');
          }}
        />
        {asset ? (
          <p className="m-0 break-words rounded-md bg-emerald-50 px-2.5 py-1.5 text-sm text-emerald-900">
            <span className="font-semibold">{asset.name}</span>
            <span className="text-emerald-800"> · Mã thiết bị {asset.code}</span>
            {asset.orgUnitId && unitNames?.get(asset.orgUnitId) ? (
              <span className="text-emerald-800"> · {unitNames.get(asset.orgUnitId)}</span>
            ) : null}
          </p>
        ) : null}
      </FormField>

      <FormField label="Mức ưu tiên" required hint="Mặc định là Cao; hạ xuống nếu sự cố chưa gấp.">
        <PriorityChoice value={priority} onChange={setPriority} disabled={busy} />
      </FormField>

      <FormField
        label="Tiêu đề sự cố"
        htmlFor="incident-title"
        required
        error={errors.title}
        hint="Một câu ngắn nói máy gặp chuyện gì."
      >
        <Input
          id="incident-title"
          className="h-9 rounded-md"
          placeholder="VD: Van AP-003 rò rỉ khí nén, động cơ quá nhiệt"
          value={title}
          disabled={busy}
          aria-invalid={errors.title ? true : undefined}
          onChange={(event) => {
            setTitle(event.target.value);
            clearError('title');
          }}
        />
      </FormField>

      <FormField
        label="Mô tả chi tiết"
        htmlFor="incident-desc"
        hint="Hiện tượng, thông số đo được, vị trí cụm máy, giờ phát hiện."
      >
        <textarea
          id="incident-desc"
          className={TEXTAREA_CLASS}
          rows={4}
          value={description}
          disabled={busy}
          onChange={(event) => setDescription(event.target.value)}
        />
      </FormField>

      <OccurredAtField
        value={occurred}
        onChange={(next) => {
          setOccurred(next);
          clearError('occurredAt');
        }}
        error={errors.occurredAt}
        disabled={busy}
        changed={occurredChanged}
        onReset={() => {
          const fresh = defaultOccurredAt();
          setDefaultOccurred(fresh);
          setOccurred(fresh);
          clearError('occurredAt');
        }}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField label="Người xử lý" hint="Người được giao sẽ nhận thông báo ngay khi sự cố được ghi nhận.">
          <SearchableSelect
            className={SELECT_CLASS}
            height={CONTROL_HEIGHT}
            options={memberOptions}
            value={assigneeId}
            placeholder="Tìm và giao người xử lý…"
            emptyText="Không tìm thấy nhân sự phù hợp"
            disabled={busy}
            clearable
            onChange={setAssigneeId}
          />
        </FormField>

        <FormField
          label="Quy trình xử lý"
          hint={
            publishedProcedures.length === 0
              ? 'Chưa có quy trình nào được công bố, sự cố sẽ chỉ được ghi nhận.'
              : procedure
                ? 'Quy trình sẽ tự mở phiếu xử lý ngay sau khi ghi nhận.'
                : 'Bỏ trống thì chỉ ghi nhận sự cố, không mở phiếu bên Quy trình.'
          }
        >
          <SearchableSelect
            className={SELECT_CLASS}
            height={CONTROL_HEIGHT}
            options={procedureOptions}
            value={procedureDefinitionId}
            placeholder="Chọn quy trình xử lý (không bắt buộc)…"
            emptyText="Không có quy trình phù hợp"
            disabled={busy}
            clearable
            onChange={setProcedureDefinitionId}
          />
        </FormField>
      </div>

      <FormField label="Tệp đính kèm hiện trường" hint="Ảnh, video ngắn, tài liệu; mỗi tệp tối đa 25 MB.">
        <div className="flex flex-col gap-2 rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5">
          <div>
            <label
              htmlFor="incident-file-upload"
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 shadow-xs transition-colors hover:bg-slate-100"
            >
              <Upload size={14} />
              <span>Tải tệp lên</span>
            </label>
            <input
              id="incident-file-upload"
              type="file"
              multiple
              disabled={busy}
              accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.webp,.mp4,.mov"
              className="hidden"
              onChange={(event) => {
                addFiles(event.target.files);
                event.target.value = '';
              }}
            />
          </div>

          {attachmentProblems.length > 0 ? (
            <ul role="alert" className="m-0 list-disc pl-5 text-xs text-red-700">
              {attachmentProblems.map((problem) => (
                <li key={problem} className="break-words">
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}

          {attachments.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {attachments.map((item, index) => (
                <li
                  key={`${item.name}-${index}`}
                  className="flex items-start justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1 text-[13px]"
                >
                  <span className="flex min-w-0 items-start gap-1.5">
                    <Paperclip size={13} className="mt-0.5 shrink-0 text-blue-600" />
                    <span className="min-w-0 break-words font-medium text-blue-700">
                      {item.name} <small className="font-normal text-slate-500">({item.size})</small>
                    </span>
                  </span>
                  <Tip content="Gỡ tệp">
                    <button
                      type="button"
                      disabled={busy}
                      className="flex shrink-0 cursor-pointer items-center border-0 bg-transparent px-1 py-0.5 text-red-500 hover:text-red-700"
                      onClick={() => setAttachments((current) => current.filter((_, position) => position !== index))}
                      aria-label={`Gỡ tệp ${item.name}`}
                    >
                      <X size={13} />
                    </button>
                  </Tip>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </FormField>

      <details
        className="rounded-md border border-slate-200 bg-white"
        open={transportOpen}
        onToggle={(event) => setTransportOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer select-none px-3 py-2 text-sm font-semibold text-slate-700">
          Phương tiện đi hiện trường <span className="font-normal text-slate-500">(không bắt buộc)</span>
        </summary>
        <div className="flex flex-col gap-3 border-t border-slate-200 px-3 py-3">
          {/* TransportField của shared-ui có CSS riêng (13.5px): ép về cùng 14px với các ô còn lại. */}
          <div className="[&_input]:text-sm! [&_select]:text-sm!">
            <TransportField
              idPrefix="incident-transport"
              value={transport}
              onChange={(next) => {
                setTransport(next);
                clearError('transport');
              }}
              range={transportRange}
              onRangeChange={(next) => {
                setTransportRange(next);
                clearError('transport');
              }}
              availability={availability}
              loading={availabilityLoading}
              error={needsAvailability ? availabilityError : null}
              disabled={busy}
              note="Xe được giữ trên Lịch xe của HRM ngay khi ghi nhận sự cố; nếu xe vừa có người đặt trước, phiếu sự cố sẽ báo lại để chọn xe khác."
            />
          </div>
          {transport.mode === 'COMPANY_VEHICLE' ? (
            <FormField label="Điểm đến" htmlFor="incident-destination">
              <Input
                id="incident-destination"
                className="h-9 rounded-md"
                maxLength={255}
                placeholder="VD: Trạm biến áp 500kV Phố Nối"
                value={transportDestination}
                disabled={busy}
                onChange={(event) => setTransportDestination(event.target.value)}
              />
            </FormField>
          ) : null}
          {errors.transport ? (
            <small role="alert" className="break-words text-xs text-red-700">
              {errors.transport}
            </small>
          ) : null}
        </div>
      </details>
    </>
  );

  if (embedded) {
    return (
      <section className="flex w-full min-w-0 flex-col gap-3" aria-labelledby="incident-form-title">
        <h2 id="incident-form-title" className="m-0 text-base font-bold leading-snug text-zinc-900">
          {FORM_TITLE}
        </h2>
        <form className="flex min-w-0 flex-col gap-4" onSubmit={submit} noValidate>
          {fields}
          {error ? (
            <p
              role="alert"
              className="m-0 break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800"
            >
              {error}
            </p>
          ) : null}
          <div className="flex flex-col-reverse items-stretch gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:items-center sm:justify-end sm:gap-3">
            <Button type="button" variant="outline" size="lg" className="rounded-md px-4" onClick={onCancel} disabled={busy}>
              Huỷ
            </Button>
            <Button type="submit" size="lg" className="rounded-md px-4 font-semibold" disabled={busy}>
              {busy ? 'Đang ghi nhận…' : SUBMIT_LABEL}
            </Button>
          </div>
        </form>
      </section>
    );
  }

  return (
    <FormDialog
      open
      drawer
      title={FORM_TITLE}
      subtitle="Báo thiết bị hỏng hoặc gặp sự cố ngoài kế hoạch để người xử lý biết và theo dõi."
      submitLabel={SUBMIT_LABEL}
      onSubmit={submit}
      onClose={onCancel}
      busy={busy}
      dirty={dirty}
      error={error}
    >
      {fields}
    </FormDialog>
  );
}
