'use client';

import { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Layers,
  Paperclip,
  Workflow,
  X,
} from 'lucide-react';
import { formatTime, downloadFromUrl } from '@enterprise-platform/shared-ui';
import { formatDateTimeVn } from '../../request-time-format';
import { hrmFetch } from '../../hrm-api';
import { procedureInstanceHref } from '../../hrm-approval-kinds';
import {
  isTerminalProcedureStatus,
  procedureFieldsOf,
  type ProcedureProgressData,
} from '../../procedure-progress-view';
import { Badge } from '../badge';
import { Button } from '../button';
import { ProcedureProgressPanel } from '../procedure-progress-panel';
import {
  detailFieldsOf,
  flowSteps,
  initialsOf,
  isUnpaidOt,
  kindChip,
  leaveQuantityLabel,
  rowKindLabel,
  states,
  statusTone,
  type Row,
} from './approvals-model';
import { RequestThread } from './request-thread';
import { PostApprovalHistory } from './post-approval-history';
import { rowContent } from './approval-list-model';
import { ApprovalActionBar } from './approval-action-bar';
import { RequestRevisionDialog } from '../request-revision-dialog';
import { revisionKindOf } from '../../request-revision-model';
import { ApproverList } from './approver-list';
import { waitingNotice } from './approval-progress';
import type { ApprovalSummaryView } from '../../approver-status-view';
import { OnBehalfName } from '../on-behalf-name';
import { requestProjectName } from '../request-project-info';
import { OT_NEXT_DAY_REST_UNKNOWN, OT_NEXT_DAY_REST_LABELS, otRequestView } from '../../ot-request-view';
import { OtRangesTable } from '../ot-ranges-table';
import { approvalFactFields, useApprovalFacts } from './use-approval-facts';

/** "26/11/2026 17:00 -> 27/11/2026 03:00" đọc thành "... đến ...". */
const readable = (text: string) => text.replace(/ -> /g, ' đến ');

/** Một mục của lưới "Thông tin chính": nhãn nhỏ phía trên, giá trị chữ to phía dưới; `wide` chiếm cả hai cột. */
function Field({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? 'sm:col-span-2' : ''}`}>
      <dt className="text-[13px] text-slate-500">{label}</dt>
      <dd className="mt-0.5 min-w-0 whitespace-pre-line break-words text-[15px] font-medium tabular-nums text-slate-900">{children}</dd>
    </div>
  );
}

/** Thời gian của đơn làm thêm: một khoảng hiện dòng chữ + sáng hôm sau; nhiều khoảng hiện bảng gọn từng khoảng và tổng giờ. */
function OtTimeFields({ view }: { view: ReturnType<typeof otRequestView> }) {
  if (!view.multi) {
    const only = view.ranges[0];
    return (
      <>
        <Field label="Thời gian" wide>
          <span data-testid="ot-period">{readable(only?.periodText || '—')}</span>
        </Field>
        <Field label="Tổng thời gian làm thêm">
          <span data-testid="ot-total">{view.totalLabel}</span>
        </Field>
        {only && only.nextDayRestLabel !== '—' ? (
          <Field label="Ngày hôm sau">
            <span data-testid="ot-next-day-rest">{only.nextDayRest ? OT_NEXT_DAY_REST_LABELS[only.nextDayRest] : OT_NEXT_DAY_REST_UNKNOWN}</span>
          </Field>
        ) : null}
      </>
    );
  }
  return (
    <>
      <Field label="Số khoảng làm thêm">{view.count}</Field>
      <Field label="Tổng thời gian làm thêm">
        <span data-testid="ot-total">{view.totalLabel}</span>
      </Field>
      <div className="min-w-0 sm:col-span-2">
        <dt className="mb-1 text-[13px] text-slate-500">Các khoảng làm thêm</dt>
        <dd className="min-w-0">
          <OtRangesTable view={view} />
        </dd>
      </div>
    </>
  );
}

const STEP_STYLE: Record<'done' | 'current' | 'todo' | 'rejected', string> = {
  done: 'bg-emerald-500 text-white',
  current: 'bg-blue-600 text-white',
  todo: 'bg-slate-200 text-slate-500',
  rejected: 'bg-rose-500 text-white',
};
const STEP_TEXT: Record<'done' | 'current' | 'todo' | 'rejected', string> = {
  done: 'text-emerald-700',
  current: 'font-semibold text-blue-700',
  todo: 'text-slate-500',
  rejected: 'font-semibold text-rose-600',
};

function formatClockTime(val: unknown): string {
  if (!val) return '—';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(trimmed)) {
      return trimmed.slice(0, 5);
    }
  }
  const time = formatTime(val as string);
  return time || String(val);
}

/**
 * Các bước phê duyệt xếp dọc ngắn gọn: người gửi, rồi từng bước duyệt. Mỗi bước có tên bước, TÊN người duyệt (không kèm
 * chức danh) và trạng thái; bước nhiều người liệt kê từng người kèm dòng cách duyệt.
 */
export function FlowStepper({
  row,
  progress,
  direct,
}: {
  row: Row;
  progress: ProcedureProgressData | null;
  /** Đơn duyệt trực tiếp "tất cả phải duyệt": ai đã duyệt / ai chờ. */
  direct?: ApprovalSummaryView | null;
}) {
  const steps = flowSteps(row, progress, direct);
  return (
    <ol aria-label="Quy trình phê duyệt" data-testid="flow-stepper">
      {steps.map((s, i) => (
        <li key={s.key} className="relative flex gap-3 pb-4 last:pb-0" data-state={s.state}>
          {i < steps.length - 1 ? (
            <span aria-hidden="true" className={`absolute bottom-0 left-[13px] top-7 w-0.5 ${s.state === 'done' ? 'bg-emerald-300' : 'bg-slate-200'}`} />
          ) : null}
          <span className={`relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold ${STEP_STYLE[s.state]}`}>
            {s.state === 'done' ? <Check className="size-4" /> : s.state === 'rejected' ? <X className="size-4" /> : i + 1}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="break-words text-[14px] font-semibold text-slate-900">{s.label}</p>
            {s.person ? <p className="break-words text-[14px] text-slate-800">{s.person}</p> : null}
            <p className={`break-words text-[13px] ${STEP_TEXT[s.state]}`}>
              {s.sub}
              {s.time ? <span className="font-normal text-slate-500"> · {s.time}</span> : null}
            </p>
            {s.approvers ? (
              <div className="pt-1">
                <ApproverList approvers={s.approvers} modeLabel={s.modeLabel} />
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

export interface ApprovalDetailPanelProps {
  row: Row | null;
  progress: ProcedureProgressData | null;
  progressLoading: boolean;
  onRefreshProgress: (silent: boolean) => void;
  busy: boolean;
  error: string;
  /** Duyệt trực tiếp đơn này (người dùng có quyền, đơn không đi qua quy trình). */
  canDecide: boolean;
  /** Thao tác qua Procedure Engine. */
  canProcedure: boolean;
  /** Hoàn duyệt đơn đã duyệt (hoàn tác kết quả, đơn về chờ duyệt). */
  canReverse: boolean;
  /** Tôi đã duyệt phần của mình, đơn còn chờ người khác: thay Duyệt / Từ chối bằng dòng "đang chờ" và nút rút lại duyệt. */
  myPartDone?: boolean;
  /** Nhãn những người còn thiếu (đi kèm `myPartDone`). */
  waitingFor?: readonly string[];
  onWithdraw?: () => void;
  /** Duyệt đơn (trực tiếp hoặc qua quy trình: màn hình cha chọn đường đi), kèm ý kiến. Ném lỗi thì giữ ý kiến đang gõ. */
  onApprove: (note: string) => Promise<void>;
  /** Mở hộp thoại từ chối (hỏi lý do bắt buộc), điền sẵn ý kiến đang gõ. */
  onReject: (note: string) => void;
  onReverse: () => void;
  /** Đơn đã duyệt và người dùng có thể mở "Chỉnh sửa sau duyệt" (máy chủ kiểm quyền thật khi mở / lưu). */
  canEditApproved?: boolean;
  onEditApproved?: () => void;
  onError: (message: string) => void;
  /** Chuyển sang đơn trước / sau trong danh sách đang hiện (không truyền thì ẩn nút). */
  onPrev?: () => void;
  onNext?: () => void;
  /** Vị trí trong danh sách, ví dụ "3 / 10". */
  position?: string;
  /** Có ý kiến đang gõ dở (để hộp thoại chi tiết hỏi lại trước khi đóng). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Mở sẵn hộp chỉnh sửa đơn (chọn "Chỉnh sửa" ở menu của dòng). */
  autoRevise?: boolean;
  /** Tăng lên sau mỗi quyết định để luồng trao đổi tải lại ý kiến vừa ghi. */
  threadRefresh: number;
  /** Tin nhắn cần làm nổi khi mở từ thông báo (?comment=). */
  highlightCommentId?: string;
  /** Ai đã duyệt / ai chờ của đơn (duyệt trực tiếp "tất cả phải duyệt" hoặc theo quy trình). */
  directApprovals?: ApprovalSummaryView | null;
  /** Người duyệt chỉnh sửa đơn; `approve` = "Lưu và phê duyệt". Ném lỗi để hộp thoại hiện lỗi. */
  onRevise?: (fields: Record<string, unknown>, options: { approve: boolean; note: string }) => Promise<void>;
}

const SECTION_TITLE = 'mb-3 text-[15px] font-bold text-slate-900';

/**
 * Nội dung hộp thoại chi tiết đơn (xem `ApprovalDetailModal`). Đầu: chuyển đơn trước / sau, tên người gửi, loại đơn, trạng
 * thái. Giữa (cuộn): "Nội dung", "Thông tin chính" lưới 2 cột, "Người duyệt", tiến trình quy trình, trao đổi. Đáy (dính,
 * luôn thấy): Từ chối, Chỉnh sửa, Duyệt cho đơn chờ người dùng duyệt; "Bạn đã duyệt, đang chờ ..." kèm Rút lại duyệt của tôi khi đã duyệt phần của mình; Hoàn duyệt cho đơn đã duyệt.
 */
export function ApprovalDetailPanel(props: ApprovalDetailPanelProps) {
  const { row, progress, onRevise } = props;
  const [revising, setRevising] = useState(false);
  useEffect(() => setRevising(Boolean(props.autoRevise)), [row?.key, props.autoRevise]);
  const facts = useApprovalFacts(row, props.canDecide || props.canProcedure, props.threadRefresh);

  if (!row) return null;

  const f = procedureFieldsOf(row);
  const extra = Object.entries(detailFieldsOf(row.source.kind)).filter(([k]) => k !== 'typeName' && row[k] !== undefined && row[k] !== null);
  const otView = row.source.kind === 'OT' ? otRequestView(row) : null;
  const terminal = isTerminalProcedureStatus(progress?.status);
  const procedureMode = props.canProcedure && progress?.canAct !== false && !terminal;
  const instanceId = f.instanceId ?? row.link?.instance_id;
  const procedureHref = procedureInstanceHref(instanceId);
  const projectName = row.source.kind === 'OT' || row.source.kind === 'BUSINESS_TRIP' ? requestProjectName(row) : '';
  const sent = formatDateTimeVn(row.created);
  const content = rowContent(row);
  const canEditApproved = Boolean(props.canEditApproved && props.onEditApproved) && !props.canDecide && !procedureMode;
  const myPartDone = Boolean(props.myPartDone) && !props.canDecide && !procedureMode;
  const canReviseHere = Boolean(revisionKindOf(row.source.kind) && onRevise);
  const hasActions = procedureMode || props.canDecide || props.canReverse || canEditApproved || myPartDone;

  return (
    <aside aria-label="Chi tiết đơn" className="flex min-h-0 flex-1 flex-col bg-white">
      <div className="shrink-0 space-y-3 border-b border-slate-100 px-4 py-3 pr-12 sm:px-5 sm:pr-12">
        <div className="flex items-center justify-between gap-2">
          {props.onPrev || props.onNext ? (
            <div className="-ml-1 flex items-center gap-1" role="group" aria-label="Chuyển đơn">
              <button
                type="button"
                aria-label="Đơn trước"
                disabled={!props.onPrev}
                onClick={props.onPrev}
                className="flex size-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-30"
              >
                <ChevronLeft className="size-4" />
              </button>
              {props.position ? <span className="min-w-12 text-center text-[13px] tabular-nums text-slate-500">{props.position}</span> : null}
              <button
                type="button"
                aria-label="Đơn sau"
                disabled={!props.onNext}
                onClick={props.onNext}
                className="flex size-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-30"
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
          ) : (
            <span />
          )}
          {row.link || f.instanceId ? (
            <a
              href={procedureHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[14px] font-semibold text-blue-700 hover:underline"
            >
              <Workflow className="size-4" />
              Xem quy trình
            </a>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[15px] font-bold text-slate-600">{initialsOf(row.employeeName)}</span>
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-[18px] font-bold leading-tight text-slate-900">
              <OnBehalfName name={row.employeeName} onBehalf={row.createdOnBehalf === true} byName={row.onBehalfByName} reason={row.onBehalfReason} />
            </h2>
            {row.department ? <p className="break-words text-[14px] text-slate-500">{row.department}</p> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-lg px-2.5 py-1 text-[13px] font-semibold ${kindChip(row.source.kind)}`} data-testid="detail-title">
            {rowKindLabel(row)}
          </span>
          <span className={`rounded-lg px-2.5 py-1 text-[13px] font-semibold ${statusTone(row.status)}`}>{states[row.status] ?? row.status}</span>
          {sent ? <span className="text-[13px] text-slate-500">Gửi lúc {sent}</span> : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5">
        {row.createdOnBehalf === true ? (
          <p
            role="note"
            data-testid="approval-detail-on-behalf"
            className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[14px] text-amber-900"
          >
            <b>Đơn tạo hộ.</b> {String(row.onBehalfByName || 'Một người dùng')} tạo hộ {row.employeeName}. Lý do:{' '}
            {String(row.onBehalfReason || '—')}
          </p>
        ) : null}

        {row.reversalReason ? (
          <p className="rounded-xl border border-orange-200 bg-orange-50 px-3 py-2.5 text-[14px] text-orange-900">
            <b>{row.status === 'REVERSED' ? 'Đã hủy phê duyệt.' : 'Đã hủy phê duyệt lần trước.'}</b> Lý do: {row.reversalReason}
          </p>
        ) : null}

        <section aria-label="Nội dung" className="rounded-xl bg-slate-50 px-3.5 py-3">
          <h3 className="mb-2 text-[15px] font-bold text-slate-900">Nội dung</h3>
          {content.empty ? (
            <p className="text-[14px] italic text-slate-400" data-testid="approval-detail-empty">
              Không có nội dung
              {isUnpaidOt(row) ? (
                <Badge variant="outline" className="ml-1.5 border-amber-200 bg-amber-50 text-[12px] font-semibold not-italic text-amber-800">
                  Không lương
                </Badge>
              ) : null}
            </p>
          ) : (
            <dl className="space-y-2.5">
              <div>
                <dt className="text-[13px] text-slate-500">Lý do</dt>
                <dd className="mt-0.5 whitespace-pre-line break-words text-[15px] font-medium text-slate-900" data-testid="approval-detail-reason">
                  {content.reason || '—'}
                  {isUnpaidOt(row) ? (
                    <Badge variant="outline" className="ml-1.5 border-amber-200 bg-amber-50 text-[12px] font-semibold text-amber-800">
                      Không lương
                    </Badge>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt className="text-[13px] text-slate-500">Mô tả</dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words text-[15px] text-slate-900" data-testid="approval-detail-description">
                  {content.description || '—'}
                </dd>
              </div>
            </dl>
          )}
        </section>

        <section aria-label="Thông tin chính">
          <h3 className={SECTION_TITLE}>Thông tin chính</h3>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
            {otView ? <OtTimeFields view={otView} /> : <Field label="Thời gian" wide>{readable(row.period || '—')}</Field>}
            {projectName ? (
              <Field label="Dự án" wide>
                <span data-testid="approval-detail-project">{projectName}</span>
              </Field>
            ) : null}
            {extra.map(([key, label]) => {
              const val = row[key];
              const isObject = typeof val === 'object' && val !== null;
              return (
                <Field key={key} label={label} wide={isObject || key === 'destination' || key === 'workReference'}>
                  {key === 'newCheckInAt' || key === 'newCheckOutAt' ? (
                    formatClockTime(val)
                  ) : key === 'duration' && row.source.kind === 'LEAVE' ? (
                    leaveQuantityLabel(val, row.leaveUnit)
                  ) : typeof val === 'boolean' ? (
                    val ? 'Có' : 'Không'
                  ) : typeof val === 'number' && key.toLowerCase().includes('amount') ? (
                    <span className="text-emerald-700">{val.toLocaleString('vi-VN')} đ</span>
                  ) : typeof val === 'number' && key.toLowerCase().includes('minutes') ? (
                    `${val} phút`
                  ) : key === 'workReference' && isObject ? (
                    <span>
                      {(val as any).code ? `${(val as any).code} · ` : ''}{(val as any).title || (val as any).name || (val as any).id || '—'}
                    </span>
                  ) : isObject ? (
                    <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-2 text-left font-mono text-[12px]">{JSON.stringify(val, null, 2)}</pre>
                  ) : (
                    String(val)
                  )}
                </Field>
              );
            })}
            {approvalFactFields(facts, otView?.totalMinutes).map(([label, value]) => (
              <Field key={label} label={label} wide>
                {value}
              </Field>
            ))}
            {row.attachmentFileId ? (
              <Field label="Tệp đính kèm" wide>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 font-medium text-blue-700 hover:underline"
                  onClick={async () => {
                    try {
                      const file = await hrmFetch<{ data: { url: string } }>(`/attachments/${row.attachmentFileId}/download`);
                      downloadFromUrl(file.data.url);
                    } catch (e) {
                      props.onError(e instanceof Error ? e.message : 'Không tải được chứng từ');
                    }
                  }}
                >
                  <Paperclip className="size-4" />
                  Xem chứng từ
                  <ExternalLink className="size-3.5" />
                </button>
              </Field>
            ) : null}
          </dl>
        </section>

        {row.changes && Object.keys(row.changes).length > 0 ? (
          <section aria-label="Nội dung đề xuất cập nhật hồ sơ" className="rounded-xl border border-slate-200 p-3">
            <h3 className="mb-2 flex items-center gap-1.5 text-[14px] font-bold text-slate-900">
              <Layers className="size-4 text-blue-700" />
              Nội dung đề xuất cập nhật hồ sơ
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {Object.entries(row.changes).map(([k, v]) => (
                <div key={k} className="rounded-lg bg-slate-50 p-2">
                  <span className="block text-[13px] text-slate-500">{k}</span>
                  <span className="block break-words text-[14px] font-semibold text-slate-900">{String(v ?? '—')}</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section aria-label="Người duyệt">
          <h3 className={SECTION_TITLE}>Người duyệt</h3>
          <FlowStepper row={row} progress={progress} direct={props.directApprovals} />
          {row.link ? (
            <details className="mt-3 rounded-xl border border-slate-200 px-3 py-2 text-[13px]">
              <summary className="cursor-pointer text-[14px] font-semibold text-slate-700">
                Chi tiết tiến độ quy trình {row.link.instance_code ? `(${row.link.instance_code})` : ''}
              </summary>
              <div className="mt-2">
                <ProcedureProgressPanel
                  progress={progress}
                  loading={props.progressLoading}
                  hasInstance={Boolean(f.instanceId ?? row.link.instance_id)}
                  onRefresh={() => props.onRefreshProgress(false)}
                  syncStatus={row.link.status}
                  lastError={row.link.last_error}
                  fallbackStepName={f.currentStepName}
                  fallbackAssigneeName={f.currentAssigneeName}
                  approverName={row.approvedByName}
                />
              </div>
            </details>
          ) : null}
        </section>

        {props.canReverse ? (
          <section aria-label="Hoàn duyệt" data-testid="reverse-section" className="rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2.5">
            <h3 className="text-[15px] font-bold text-amber-900">Hoàn duyệt</h3>
            <p className="mt-1 text-[13.5px] leading-snug text-amber-900">
              Hoàn tác kết quả đã duyệt và đưa đơn về chờ duyệt: công, quỹ phép, giờ làm thêm được trả về như trước khi duyệt; người nộp được báo kèm lý
              do. Không hoàn duyệt được khi kỳ lương đã chốt hoặc tháng công đã khóa. Dùng nút Hoàn duyệt ở cuối hộp này.
            </p>
          </section>
        ) : null}

        <PostApprovalHistory kind={row.source.kind} requestId={row.id} refreshKey={props.threadRefresh} />

        <RequestThread
          kind={row.source.kind}
          requestId={row.id}
          refreshKey={props.threadRefresh}
          highlightCommentId={props.highlightCommentId}
        />
      </div>

      {hasActions || props.error ? (
        <div className="shrink-0 space-y-2 border-t border-slate-200 bg-white px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-4px_12px_rgba(15,23,42,0.04)] sm:px-5 xl:rounded-b-2xl" data-testid="detail-actions">
          {props.error ? (
            <p role="alert" className="text-[13px] font-semibold text-red-700">
              {props.error}
            </p>
          ) : null}
          {myPartDone ? (
            <div className="space-y-2" data-testid="my-part-done">
              <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-[14px] font-semibold text-emerald-800">
                {waitingNotice(props.waitingFor ?? [])}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                {canReviseHere ? (
                  <Button
                    variant="outline"
                    disabled={props.busy}
                    onClick={() => setRevising(true)}
                    title="Sửa thông tin của đơn; sau khi sửa mọi người duyệt phải duyệt lại"
                    className="h-12 w-full border-slate-300 text-[15px] font-semibold text-slate-700 sm:h-11"
                  >
                    Chỉnh sửa
                  </Button>
                ) : null}
                {props.onWithdraw ? (
                  <Button
                    variant="outline"
                    disabled={props.busy}
                    onClick={props.onWithdraw}
                    title="Xóa lượt duyệt của bạn để duyệt lại hoặc từ chối"
                    className="h-12 w-full border-amber-300 text-[15px] font-semibold text-amber-800 hover:bg-amber-50 sm:h-11"
                  >
                    Rút lại duyệt của tôi
                  </Button>
                ) : null}
              </div>
            </div>
          ) : procedureMode || props.canDecide ? (
            <ApprovalActionBar
              rowKey={row.key}
              busy={props.busy}
              canRevise={Boolean(revisionKindOf(row.source.kind) && props.onRevise)}
              onApprove={props.onApprove}
              onReject={props.onReject}
              onRevise={() => setRevising(true)}
              onDirtyChange={props.onDirtyChange}
            />
          ) : props.canReverse || canEditApproved ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              {canEditApproved ? (
                <Button
                  variant="outline"
                  disabled={props.busy}
                  onClick={props.onEditApproved}
                  title="Sửa nội dung đơn đã duyệt (kèm lý do); đơn giữ trạng thái đã duyệt, không cần duyệt lại"
                  className="h-12 w-full border-indigo-300 text-[15px] font-semibold text-indigo-800 hover:bg-indigo-50 sm:h-11"
                >
                  Chỉnh sửa
                </Button>
              ) : null}
              {props.canReverse ? (
                <Button
                  variant="outline"
                  disabled={props.busy}
                  onClick={props.onReverse}
                  title="Hoàn tác kết quả đã duyệt và đưa đơn về chờ duyệt"
                  className="h-12 w-full border-amber-300 text-[15px] font-semibold text-amber-800 hover:bg-amber-50 sm:h-11"
                >
                  Hoàn duyệt
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {onRevise ? (
        <RequestRevisionDialog
          open={revising}
          onOpenChange={setRevising}
          mode="revise"
          kind={row.source.kind}
          raw={row}
          title={rowKindLabel(row)}
          onSubmit={(fields, options) => onRevise(fields, options)}
        />
      ) : null}
    </aside>
  );
}
