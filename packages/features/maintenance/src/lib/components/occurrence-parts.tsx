'use client';

import type { MaintenanceOccurrence, MaintenanceOccurrenceStatus, MaintenancePriority, OccurrenceAttachment } from '@enterprise-platform/contracts-maintenance';
import { RelatedProjectsList, formatDate, formatDateTime, toast, downloadFromUrl } from '@enterprise-platform/shared-ui';
import { Download, ExternalLink, Paperclip, RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  loadOccurrenceAttachments,
  loadPerformersByInstanceCode,
  occurrenceAttachmentDownloadUrl,
  removeOccurrenceAttachment,
  uploadOccurrenceAttachment,
} from '../maintenance-api';
import type { DemoSimulateAction } from '../maintenance-api';
import { describeDispatchFailure, describeError } from '../maintenance-messages';
import { taskDoneEvents } from '../occurrence-events';
import {
  ATTACHMENT_ACCEPT,
  COMPLETION_MODE_LABEL,
  OCCURRENCE_KIND_LABEL,
  OCCURRENCE_PRIORITY_LABEL,
  OCCURRENCE_STATUS_LABEL,
  canCompleteOccurrence,
  canResubmit as canResubmitOccurrence,
  canRetryDispatch,
  checkAttachment,
  completionBlockReason,
  describeCompletion,
  describeDue,
  describeNextStep,
  describeTimeline,
  formatFileSize,
  procedureHref,
} from '../occurrence-rules';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { FormDialog, FormField } from '../ui/form-dialog';
import { cn } from '../utils';
import { Pill, type PillTone } from './pill';
import { IncidentCustomerPanel } from './incident-customer-panel';
import {
  CompletionBlockedNotice,
  DemoSimulationPanel,
  EventTimeline,
  OverrideCompleteDialog,
  ProcedureSection,
  RejectionNotice,
  ResubmitDialog,
  useDemoSimulation,
  useOccurrenceEvents,
  useOccurrenceProcedure,
} from './occurrence-procedure';
import { AssigneeSelect, canAssignOccurrence, type AssignOccurrenceHandler, type AssigneeMember } from './assignee-picker';

// ---------------------------------------------------------------- Nhãn nhỏ

export { Pill };

const STATUS_TONE: Readonly<Record<MaintenanceOccurrenceStatus, PillTone>> = {
  planned: 'slate',
  dispatch_pending: 'blue',
  generated: 'blue',
  in_progress: 'amber',
  blocked: 'purple',
  failed: 'red',
  completed: 'green',
};

export function StatusPill({ status }: { status: MaintenanceOccurrenceStatus }) {
  return <Pill tone={STATUS_TONE[status]}>{OCCURRENCE_STATUS_LABEL[status]}</Pill>;
}

const PRIORITY_TONE: Readonly<Record<MaintenancePriority, PillTone>> = { Emergency: 'red', High: 'amber', Normal: 'blue', Low: 'slate' };

export function PriorityPill({ priority }: { priority: MaintenancePriority }) {
  return <Pill tone={PRIORITY_TONE[priority] ?? 'slate'}>{OCCURRENCE_PRIORITY_LABEL[priority] ?? priority}</Pill>;
}

export function KindPill({ kind }: { kind: MaintenanceOccurrence['kind'] }) {
  return <Pill tone={kind === 'incident' ? 'red' : 'green'}>{OCCURRENCE_KIND_LABEL[kind]}</Pill>;
}

// ---------------------------------------------------------------- Ô dùng chung của bảng

/** Cột đầu: việc cần làm kèm tên thiết bị. Mã sự cố/mã phiếu Quy trình không hiện ở đây, chỉ tìm được và xem trong chi tiết. */
export function WorkCell({ occurrence, onOpen }: { occurrence: MaintenanceOccurrence; onOpen?: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {onOpen ? (
        // Cả dòng bấm được bằng chuột; nút này cho người dùng bàn phím (Tab rồi Enter) mở chi tiết.
        <button
          type="button"
          className="w-fit max-w-full cursor-pointer break-words border-0 bg-transparent p-0 text-left font-semibold text-slate-900 hover:text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-600"
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
        >
          {occurrence.title}
        </button>
      ) : (
        <span className="break-words font-semibold text-slate-900">{occurrence.title}</span>
      )}
      {occurrence.assetName ? <span className="break-words text-xs text-slate-500">{occurrence.assetName}</span> : null}
    </div>
  );
}

/** Hạn bằng lời ("Quá hạn 3 ngày") kèm ngày cụ thể; phiếu đã đóng thì nói đúng hạn hay trễ. */
export function DueCell({ occurrence }: { occurrence: MaintenanceOccurrence }) {
  const open = canCompleteOccurrence(occurrence);
  const words = open ? describeDue(occurrence) : describeCompletion(occurrence);
  return (
    <div className="flex flex-col gap-0.5">
      {words.text ? <span className={cn('text-sm font-semibold', words.late ? 'text-red-700' : 'text-slate-700')}>{words.text}</span> : null}
      <span className="text-xs tabular-nums text-slate-500">{open ? '' : 'Hạn '}{formatDate(occurrence.dueAt, '—')}</span>
    </div>
  );
}

/** Trạng thái bằng nhãn màu; phiếu lỗi kèm lý do bằng lời dễ hiểu. */
export function StatusCell({ occurrence }: { occurrence: MaintenanceOccurrence }) {
  const reason = occurrence.status === 'failed' || occurrence.status === 'dispatch_pending' ? describeDispatchFailure(occurrence.failureReason) : '';
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusPill status={occurrence.status} />
      {reason ? <span className={cn('break-words text-xs leading-snug', occurrence.status === 'failed' ? 'text-red-700' : 'text-amber-800')}>{reason}</span> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Người thực hiện bên Quy trình

/**
 * Tên người thực hiện theo mã hồ sơ Quy trình. Chỉ tải khi `enabled` (mở chi tiết lần đầu) để không gọi sang Quy trình
 * ở mọi màn. Quy trình không đọc được thì trả bảng rỗng: chi tiết vẫn dùng được, chỉ thiếu dòng người thực hiện.
 */
export function useProcedurePerformers(enabled: boolean): ReadonlyMap<string, string[]> | undefined {
  const [performers, setPerformers] = useState<ReadonlyMap<string, string[]>>();
  const requested = useRef(false);
  useEffect(() => {
    if (!enabled || requested.current) return;
    requested.current = true;
    void loadPerformersByInstanceCode().then(setPerformers);
  }, [enabled]);
  return performers;
}

// ---------------------------------------------------------------- Ghi nhận hoàn thành

/**
 * Nội dung thực hiện (bắt buộc, máy chủ lưu làm kết quả của phiếu) và tệp đính kèm tuỳ chọn. Tệp được tải lên trước khi
 * đóng phiếu; tệp đã lên rồi thì không tải lại khi người dùng bấm thử lại sau một lỗi.
 */
export function useCompletion(occurrenceId: string, onComplete: (id: string, note: string) => Promise<void>) {
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const uploaded = useRef(new Set<File>());

  const addFiles = useCallback((list: FileList | null) => {
    if (!list || list.length === 0) return;
    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(list)) {
      const reason = checkAttachment(file);
      if (reason) rejected.push(reason);
      else accepted.push(file);
    }
    setError(rejected.length > 0 ? `Không đính kèm được: ${rejected.join('; ')}.` : '');
    if (accepted.length > 0) setFiles((current) => [...current, ...accepted]);
  }, []);

  const removeFile = useCallback((file: File) => setFiles((current) => current.filter((entry) => entry !== file)), []);

  const reset = useCallback(() => {
    setNote('');
    setFiles([]);
    setError('');
    uploaded.current = new Set();
  }, []);

  /** `true` khi phiếu đã đóng. Lỗi tải tệp hiện ngay trong biểu mẫu; lỗi đóng phiếu do màn hình chính báo. */
  const submit = useCallback(async (): Promise<boolean> => {
    if (!note.trim() || busy) return false;
    setBusy(true);
    setError('');
    try {
      for (const file of files) {
        if (uploaded.current.has(file)) continue;
        await uploadOccurrenceAttachment(occurrenceId, file, 'Đính kèm khi hoàn thành');
        uploaded.current.add(file);
      }
    } catch (cause) {
      setError(describeError(cause, 'Chưa tải được tệp đính kèm. Hãy thử lại hoặc bỏ tệp đó ra.'));
      setBusy(false);
      return false;
    }
    try {
      await onComplete(occurrenceId, note.trim());
      reset();
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, files, note, occurrenceId, onComplete, reset]);

  return { note, setNote, files, addFiles, removeFile, error, busy, dirty: note.trim() !== '' || files.length > 0, submit };
}

type Completion = ReturnType<typeof useCompletion>;

/** Ô nội dung thực hiện và chọn tệp; dùng chung cho hộp Hoàn thành ở bảng và khối đóng phiếu trong chi tiết. */
export function CompletionFields({ completion, idPrefix }: { completion: Completion; idPrefix: string }) {
  const noteId = `${idPrefix}-note`;
  const fileId = `${idPrefix}-files`;
  return (
    <>
      <FormField label="Nội dung thực hiện" htmlFor={noteId} required hint="Ghi việc đã làm, linh kiện thay thế, kết quả đo kiểm. Nội dung này lưu cùng phiếu và không sửa được sau khi hoàn thành.">
        <textarea
          id={noteId}
          rows={4}
          className="w-full min-w-0 resize-y rounded-md border border-slate-200 bg-white px-2.5 py-2 text-sm outline-none placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100"
          placeholder="Ví dụ: Đã vệ sinh, siết lại đầu cốt, đo cách điện đạt."
          value={completion.note}
          onChange={(event) => completion.setNote(event.target.value)}
        />
      </FormField>
      <FormField label="Tệp đính kèm (không bắt buộc)" htmlFor={fileId} hint="Biên bản nghiệm thu, ảnh hiện trường... Mỗi tệp tối đa 25 MB.">
        <div className="flex flex-col gap-2">
          <div>
            <label htmlFor={fileId} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
              <Paperclip className="size-3.5" aria-hidden="true" />
              Chọn tệp
            </label>
            <input
              id={fileId}
              type="file"
              multiple
              accept={ATTACHMENT_ACCEPT}
              className="sr-only"
              onChange={(event) => {
                completion.addFiles(event.target.files);
                event.target.value = '';
              }}
            />
          </div>
          {completion.files.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {completion.files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-start justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm">
                  <span className="min-w-0 break-words text-slate-800">
                    {file.name} <small className="text-slate-500">({formatFileSize(file.size)})</small>
                  </span>
                  <button type="button" className="shrink-0 cursor-pointer border-0 bg-transparent text-xs font-semibold text-red-600 hover:underline" aria-label={`Bỏ tệp ${file.name}`} onClick={() => completion.removeFile(file)}>
                    Bỏ tệp
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </FormField>
    </>
  );
}

/** Hộp nhỏ mở từ nút Hoàn thành ở dòng của bảng: nhập nội dung thực hiện rồi đóng phiếu. */
export function CompleteOccurrenceDialog(props: {
  occurrence: MaintenanceOccurrence;
  onClose: () => void;
  onComplete: (id: string, note: string) => Promise<void>;
}) {
  const completion = useCompletion(props.occurrence.id, props.onComplete);
  return (
    <FormDialog
      open
      onClose={props.onClose}
      title="Hoàn thành phiếu"
      subtitle={[props.occurrence.title, props.occurrence.assetName ?? props.occurrence.assetCode].filter(Boolean).join(' · ')}
      submitLabel="Hoàn thành phiếu"
      submitDisabled={!completion.note.trim()}
      busy={completion.busy}
      dirty={completion.dirty}
      error={completion.error || undefined}
      onSubmit={() => void completion.submit().then((done) => done && props.onClose())}
    >
      <CompletionFields completion={completion} idPrefix={`complete-${props.occurrence.id}`} />
    </FormDialog>
  );
}

// ---------------------------------------------------------------- Chi tiết phiếu (ngăn kéo bên phải)

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="m-0 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="m-0 text-sm font-bold text-slate-800">{title}</h4>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * Chi tiết một phiếu: tình trạng và việc cần làm tiếp, lý do lỗi, thông tin, người phụ trách và người thực hiện,
 * diễn biến, tệp đính kèm, liên kết sang Quy trình, và khối đóng phiếu (bắt buộc ghi nội dung thực hiện).
 */
export function OccurrenceDetail(props: {
  occurrence: MaintenanceOccurrence;
  /** Có quyền xử lý phiếu (đóng phiếu, thử lại, gỡ tệp). */
  canManage: boolean;
  canDeleteAttachments?: boolean;
  /** Mã hồ sơ Quy trình → người thực hiện. */
  performers?: ReadonlyMap<string, string[]>;
  onClose: () => void;
  onComplete: (id: string, note: string) => Promise<void>;
  onRetryDispatch: (id: string) => Promise<void>;
  /** Nhân sự để giao phiếu; có cùng `onAssign` thì ô "Người phụ trách" đổi được ngay trong chi tiết. */
  members?: readonly AssigneeMember[];
  onAssign?: AssignOccurrenceHandler;
  /** Gửi lại quy trình cho phiếu bị từ chối (ghi nội dung đã sửa); ném lỗi nếu không gửi được. Thiếu thì không hiện nút. */
  onResubmit?: (id: string, note: string) => Promise<void>;
  /** Quản trị có quyền đóng tay phiếu khi hồ sơ Quy trình chưa xong. */
  canOverride?: boolean;
  onOverrideComplete?: (id: string, note: string) => Promise<void>;
  /** Chỉ chế độ dữ liệu mẫu: mô phỏng Quy trình làm việc trên phiếu. */
  onSimulate?: (id: string, input: { action: DemoSimulateAction; reason?: string }) => Promise<void>;
}) {
  const { occurrence, canManage, performers } = props;
  const [attachments, setAttachments] = useState<OccurrenceAttachment[]>([]);
  const [loadingAttachments, setLoadingAttachments] = useState(false);
  const [removing, setRemoving] = useState<OccurrenceAttachment>();
  const [retrying, setRetrying] = useState(false);
  const [resubmitting, setResubmitting] = useState(false);
  const [overriding, setOverriding] = useState(false);
  const completion = useCompletion(occurrence.id, props.onComplete);
  const progress = useOccurrenceProcedure(occurrence);
  const loadedEvents = useOccurrenceEvents(occurrence);
  // Mốc "đầu việc xong" dựng từ tiến độ Quy trình (chỉ đọc, không ghi); chỉ thêm khi đã có nhật ký thật để không thay chỗ của phần dựng từ phiếu.
  const events = useMemo(() => {
    const checklist = progress.data?.checklist;
    if (!checklist?.length || !loadedEvents.data?.length) return loadedEvents;
    const extra = taskDoneEvents(occurrence.id, checklist, loadedEvents.data);
    return extra.length ? { ...loadedEvents, data: [...loadedEvents.data, ...extra] } : loadedEvents;
  }, [loadedEvents, progress.data?.checklist, occurrence.id]);
  const simulate = useDemoSimulation(Boolean(props.onSimulate) && Boolean(occurrence.procedure));

  const refreshAttachments = useCallback(async (id: string) => {
    setLoadingAttachments(true);
    try {
      setAttachments(await loadOccurrenceAttachments(id));
    } catch {
      setAttachments([]);
    } finally {
      setLoadingAttachments(false);
    }
  }, []);

  useEffect(() => {
    void refreshAttachments(occurrence.id);
  }, [occurrence.id, occurrence.status, refreshAttachments]);

  const download = async (attachmentId: string) => {
    try {
      const response = await occurrenceAttachmentDownloadUrl(occurrence.id, attachmentId);
      if (response.url) downloadFromUrl(response.url);
    } catch (cause) {
      toast.error({ title: describeError(cause, 'Không lấy được đường dẫn tải tệp.') });
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      await removeOccurrenceAttachment(occurrence.id, removing.id);
      setRemoving(undefined);
      await refreshAttachments(occurrence.id);
    } catch (cause) {
      toast.error({ title: describeError(cause, 'Không gỡ được tệp đính kèm.') });
      setRemoving(undefined);
    }
  };

  const open = canCompleteOccurrence(occurrence);
  const due = open ? describeDue(occurrence) : describeCompletion(occurrence);
  const failure = occurrence.status === 'failed' || occurrence.status === 'dispatch_pending' ? describeDispatchFailure(occurrence.failureReason) : '';
  const href = procedureHref(occurrence);
  const people = occurrence.procedureInstanceCode ? performers?.get(occurrence.procedureInstanceCode) : undefined;
  const timeline = describeTimeline(occurrence);
  const blockReason = completionBlockReason(occurrence);
  const canClose = open && canManage;
  const canResubmit = canManage && canResubmitOccurrence(occurrence) && Boolean(props.onResubmit);
  const canOverride = canManage && Boolean(props.canOverride) && Boolean(props.onOverrideComplete) && blockReason !== undefined;

  return (
    <FormDialog
      open
      drawer
      onClose={props.onClose}
      title={occurrence.title}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <KindPill kind={occurrence.kind} />
          <span>{occurrence.assetName ? `${occurrence.assetName} (${occurrence.assetCode})` : occurrence.assetCode}</span>
          {occurrence.code ? <span className="font-mono text-xs text-slate-600" title="Mã sự cố">{occurrence.code}</span> : null}
        </span>
      }
      submitLabel={canClose ? 'Hoàn thành phiếu' : undefined}
      submitDisabled={blockReason !== undefined || !completion.note.trim()}
      busy={completion.busy}
      dirty={completion.dirty}
      error={completion.error || undefined}
      onSubmit={() => void completion.submit()}
    >
      <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={occurrence.status} />
          <PriorityPill priority={occurrence.priority} />
          {due.text ? <span className={cn('text-sm font-semibold', due.late ? 'text-red-700' : 'text-slate-700')}>{due.text}</span> : null}
        </div>
        <p className="m-0 text-sm leading-relaxed text-slate-700">{describeNextStep(occurrence)}</p>
      </div>

      <IncidentCustomerPanel occurrence={occurrence} canHandle={canManage} />

      {canResubmitOccurrence(occurrence) ? (
        <RejectionNotice occurrence={occurrence} progress={progress.data} canResubmit={canResubmit} onResubmit={() => setResubmitting(true)} />
      ) : null}

      {failure ? (
        <div
          role="alert"
          className={cn('flex flex-col gap-2 rounded-lg border px-3.5 py-3 text-sm', occurrence.status === 'failed' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900')}
        >
          <strong className="font-semibold">{occurrence.status === 'failed' ? 'Chưa tạo được phiếu bên Quy trình' : 'Đang gửi sang Quy trình, hệ thống tự thử lại'}</strong>
          <span className="break-words">{failure}</span>
          {canManage && canRetryDispatch(occurrence) ? (
            <div>
              <Button
                type="button"
                size="sm"
                disabled={retrying}
                onClick={() => {
                  setRetrying(true);
                  void props.onRetryDispatch(occurrence.id).catch(() => undefined).finally(() => setRetrying(false));
                }}
              >
                <RotateCcw />
                {retrying ? 'Đang gửi lại…' : 'Thử lại tạo phiếu'}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {occurrence.procedure ? <ProcedureSection occurrence={occurrence} progress={progress} /> : null}

      {simulate && props.onSimulate ? <DemoSimulationPanel occurrence={occurrence} onSimulate={props.onSimulate} /> : null}

      <Section title="Thông tin">
        <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <Fact label="Thiết bị">{occurrence.assetName ? `${occurrence.assetName} (${occurrence.assetCode})` : occurrence.assetCode || '—'}</Fact>
          <Fact label="Theo lịch">{occurrence.scheduleTitle ?? 'Bảo trì đột xuất'}</Fact>
          <Fact label="Hạn xử lý">{formatDate(occurrence.dueAt, '—')}</Fact>
          <Fact label="Ngày tạo phiếu">{formatDateTime(occurrence.createdAt, '—')}</Fact>
          <Fact label="Người phụ trách">
            {props.onAssign && canAssignOccurrence(occurrence, canManage, props.onAssign) ? (
              <AssigneeSelect occurrence={occurrence} members={props.members ?? []} onAssign={props.onAssign} />
            ) : (
              occurrence.assigneeName ?? <span className="text-slate-500">Chưa giao người</span>
            )}
          </Fact>
          {occurrence.createdByName ? <Fact label="Người ghi nhận">{occurrence.createdByName}</Fact> : null}
        </dl>
        {occurrence.description ? (
          <div className="flex flex-col gap-0.5 border-t border-slate-100 pt-2.5">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Mô tả công việc</span>
            <p className="m-0 whitespace-pre-wrap break-words text-sm text-slate-800">{occurrence.description}</p>
          </div>
        ) : null}
      </Section>

      {/* Dự án, công việc đã gắn phiếu này từ Không gian làm việc; ẩn khi chưa có. */}
      <RelatedProjectsList kind="maintenance.occurrence" objectId={occurrence.id} className="rounded-lg border border-slate-200 bg-white p-3" />

      {occurrence.procedureInstanceCode && !occurrence.procedure ? (
        <Section
          title="Phiếu bên Quy trình"
          aside={
            href ? (
              <a href={href} className="inline-flex items-center gap-1 text-sm font-semibold text-blue-700 hover:underline">
                Mở phiếu Quy trình
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            ) : null
          }
        >
          <p className="m-0 text-sm text-slate-700">
            Mã phiếu <span className="font-mono text-xs text-slate-700">{occurrence.procedureInstanceCode}</span>
          </p>
          {people?.length ? (
            <p className="m-0 text-sm text-slate-700">
              Người thực hiện: <strong className="font-semibold text-slate-900">{people.join(', ')}</strong>
            </p>
          ) : (
            <p className="m-0 text-sm text-slate-500">Chưa có người nhận việc bên Quy trình.</p>
          )}
        </Section>
      ) : null}

      <EventTimeline
        events={events}
        fallback={
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {timeline.map((entry, index) => (
              <li key={`${index}-${entry.text}`} className="flex items-start gap-2.5 text-sm">
                <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-blue-500" />
                <span className="min-w-0 break-words text-slate-800">
                  {entry.text}
                  {entry.at ? <small className="ml-1.5 text-xs text-slate-500">{formatDateTime(entry.at, '')}</small> : null}
                </span>
              </li>
            ))}
          </ol>
        }
      />

      <Section title={`Tệp đính kèm (${attachments.length})`} aside={loadingAttachments ? <small className="text-xs text-slate-500">Đang tải…</small> : null}>
        {attachments.length === 0 && !loadingAttachments ? <p className="m-0 text-sm text-slate-500">Chưa có tệp đính kèm. Tệp thêm khi hoàn thành phiếu sẽ hiện ở đây.</p> : null}
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {attachments.map((attachment) => (
            <li key={attachment.id} className="flex items-start justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-sm">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="break-words font-semibold text-slate-900">
                  {attachment.fileName}
                  {attachment.sizeBytes != null ? <small className="ml-1.5 font-normal text-slate-500">({formatFileSize(attachment.sizeBytes)})</small> : null}
                </span>
                <small className="break-words text-xs text-slate-500">
                  {formatDate(attachment.createdAt)}
                  {attachment.uploadedBy ? ` · ${attachment.uploadedBy}` : ''}
                  {attachment.note ? ` · ${attachment.note}` : ''}
                </small>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button type="button" variant="outline" size="sm" aria-label={`Mở hoặc tải tệp ${attachment.fileName}`} onClick={() => void download(attachment.id)}>
                  <Download />
                  Mở / Tải
                </Button>
                {props.canDeleteAttachments && open ? (
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Gỡ tệp ${attachment.fileName}`} className="text-red-600" onClick={() => setRemoving(attachment)}>
                    <Trash2 />
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {!open ? (
        <Section title="Kết quả thực hiện" aside={<small className="text-xs text-slate-500">{formatDateTime(occurrence.completedAt, '')}{occurrence.completedByName ? ` · ${occurrence.completedByName}` : ''}</small>}>
          {occurrence.completionMode ? (
            <p className="m-0 text-sm text-slate-700">
              Cách đóng: <strong className="font-semibold text-slate-900">{COMPLETION_MODE_LABEL[occurrence.completionMode]}</strong>
              {occurrence.completionMode === 'procedure' && occurrence.procedure ? ` (hồ sơ ${occurrence.procedure.instanceCode})` : ''}
            </p>
          ) : null}
          <p className="m-0 whitespace-pre-wrap break-words text-sm text-slate-800">{occurrence.completionNote || (occurrence.completionMode === 'procedure' ? 'Phiếu tự hoàn thành khi hồ sơ Quy trình hoàn thành.' : 'Không có ghi chú.')}</p>
        </Section>
      ) : blockReason !== undefined ? (
        canManage ? (
          <CompletionBlockedNotice
            reason={blockReason}
            canResubmit={canResubmit}
            canOverride={canOverride}
            onResubmit={() => setResubmitting(true)}
            onOverride={() => setOverriding(true)}
          />
        ) : (
          <p className="m-0 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-600">{blockReason}</p>
        )
      ) : canManage ? (
        <Section title="Hoàn thành phiếu">
          <CompletionFields completion={completion} idPrefix={`detail-${occurrence.id}`} />
        </Section>
      ) : (
        <p className="m-0 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-600">Bạn chỉ có quyền xem phiếu này. Liên hệ người quản lý để được cấp quyền xử lý phiếu.</p>
      )}

      {resubmitting && props.onResubmit ? <ResubmitDialog occurrence={occurrence} onClose={() => setResubmitting(false)} onResubmit={props.onResubmit} /> : null}
      {overriding && props.onOverrideComplete ? <OverrideCompleteDialog occurrence={occurrence} onClose={() => setOverriding(false)} onOverride={props.onOverrideComplete} /> : null}

      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(next) => !next && setRemoving(undefined)}
        title="Gỡ tệp đính kèm?"
        description={removing ? `Tệp “${removing.fileName}” sẽ bị gỡ khỏi phiếu và không khôi phục được.` : undefined}
        confirmText="Gỡ tệp"
        destructive
        onConfirm={() => void remove()}
      />
    </FormDialog>
  );
}
