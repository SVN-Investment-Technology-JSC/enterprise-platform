'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Ban, BookCheck, Check, CircleHelp, Copy, CornerUpLeft, Link2, Lock, Paperclip, Pencil, RefreshCw, Send, Undo2, UserCheck, X } from 'lucide-react';
import {
  MODULE_EMBED_MESSAGE,
  postModuleEmbedMessage,
  postModuleEmbedSummary,
  type ModuleEmbedBadgeTone,
} from '@enterprise-platform/feature-module-shell';
import { Popconfirm, RelatedProjectsList, authFetch, toast } from '@enterprise-platform/shared-ui';
import {
  FINANCE_ALLOCATION_LABELS,
  FINANCE_SOURCE_MODULE_PROCEDURE,
  FINANCE_VOUCHER_EVENT_LABELS,
  FINANCE_VOUCHER_STATUS_LABELS,
  financeAllocationLabel,
  financeMissingFieldsMessage,
  type FinanceCancelVoucherResult,
  type FinanceProcedureProgress,
  type FinanceSourceLockedField,
  type FinanceVoucher,
  type FinanceVoucherSource,
  type FinanceVoucherKind,
} from '@enterprise-platform/contracts-finance';
import { formatBytes, openFinanceAttachment } from '../attachment-upload';
import { financeErrorMessage, financeFetch, financePost } from '../finance-api';
import { useFinanceCrumbs } from '../finance-crumbs';
import { dateTimeVn, dateVn, duplicateReason, money, newFinanceIdempotencyKey } from '../finance-format';
import { FINANCE_KIND_CONFIG } from '../finance-kinds';
import { FINANCE_EMBED_PREFIX, isFinanceEmbedPath } from '../finance-navigation';
import { useFinancePermissions } from '../finance-permissions';
import { Button } from '../ui/button';
import { EmptyState, ErrorBanner, StatusBadge } from '../ui/form-parts';
import { NoteView } from '../ui/note-view';
import { EditApprovedDialog, LinkProjectDialog } from '../ui/voucher-post-approval-dialogs';

/** Màu nhãn trạng thái phiếu ở tiêu đề popup của bên chủ (chỉ hai trạng thái hiển thị: Nháp, Đã duyệt). */
const STATUS_TONE: Record<FinanceVoucher['status'], ModuleEmbedBadgeTone> = {
  DRAFT: 'neutral',
  PENDING: 'neutral',
  APPROVED: 'success',
  REJECTED: 'neutral',
  CANCELLED: 'neutral',
};

const STEP_STATUS_TEXT: Record<string, string> = {
  running: 'Đang chạy',
  completed: 'Đã hoàn thành',
  rejected: 'Bị từ chối',
  cancelled: 'Đã huỷ',
  reversed: 'Đã huỷ hiệu lực',
};

/** Khối theo dõi hồ sơ quy trình của phiếu: ai đang xử lý, tiến độ và lỗi cần người dùng xử lý. */
function ProcedurePanel({ procedure }: { procedure: FinanceProcedureProgress }) {
  const stuck = procedure.syncStatus === 'CONFLICT';
  return (
    <section aria-label="Quy trình duyệt" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold text-slate-900">Quy trình duyệt</h2>
      <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
        <Info label="Hồ sơ quy trình">
          {procedure.instanceId ? (
            <a className="font-medium text-link hover:underline" href={`/modules/procedure#workspace/${encodeURIComponent(procedure.instanceId)}`}>
              {procedure.instanceCode ?? 'Mở hồ sơ'}
            </a>
          ) : (
            'Đang khởi tạo'
          )}
        </Info>
        <Info label="Trạng thái">{STEP_STATUS_TEXT[procedure.status] ?? procedure.status}</Info>
        <Info label="Bước hiện tại">
          {procedure.currentStepName}
          {procedure.currentAssigneeName ? <span className="block text-xs text-slate-500">Người xử lý: {procedure.currentAssigneeName}</span> : null}
        </Info>
      </dl>
      {procedure.syncStatus === 'START_PENDING' || procedure.syncStatus === 'FAILED' ? (
        <p role="status" className="mt-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-800">
          Hồ sơ quy trình chưa được tạo{procedure.lastError ? `: ${procedure.lastError}` : ''}. Hệ thống sẽ tự thử lại; có thể bấm Thử lại.
        </p>
      ) : null}
      {stuck ? (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 p-2 text-sm text-red-700">
          Quy trình đã duyệt nhưng chưa ghi sổ được: {procedure.lastError}. Xử lý nguyên nhân (ví dụ nạp tiền vào tài khoản) rồi bấm Áp lại.
        </p>
      ) : null}
    </section>
  );
}

const SOURCE_STATUS_TEXT: Record<FinanceVoucherSource['status'], string> = {
  OPEN: 'Chờ ghi sổ',
  RETURNED: 'Đã trả hồ sơ, chờ hồ sơ quay lại',
  POSTED: 'Đã ghi sổ',
  CLOSED: 'Đã đóng',
  REVERSAL_PENDING: 'Hồ sơ đã huỷ hiệu lực, chờ đảo phiếu',
  REVERSED: 'Đã đảo phiếu',
};

/** Nhãn phân hệ nguồn không phải Quy trình. */
const SOURCE_MODULE_TEXT: Record<string, string> = { crm: 'CRM' };

const WORK_ITEM_STATUS_TEXT: Record<string, string> = {
  todo: 'Chưa làm',
  in_progress: 'Đang làm',
  blocked: 'Vướng mắc',
  review: 'Chờ duyệt',
  done: 'Hoàn thành',
  cancelled: 'Đã huỷ',
};

/** Đường dẫn mở dự án trong Workspace (cùng dạng với liên kết từ nơi khác trong hệ thống). */
const projectHref = (projectId: string) => `/modules/workspace?project=${encodeURIComponent(projectId)}#projects/project/${encodeURIComponent(projectId)}`;

/**
 * Khối "Liên quan" (như phiếu của 1Office): những gì phiếu gắn với nhau — dự án hạch toán, hồ sơ Quy trình đã tạo hay duyệt phiếu,
 * công việc Workspace của hồ sơ đó — mỗi dòng mở được sang module gốc. Hạch toán chỉ ở cấp dự án; công việc ở đây chỉ để tra cứu.
 */
function RelatedPanel({ voucher }: { voucher: FinanceVoucher }) {
  const procedure = voucher.source?.instanceId
    ? { id: voucher.source.instanceId, code: voucher.source.instanceCode, title: voucher.source.instanceTitle, detail: voucher.source.definitionName }
    : voucher.procedure?.instanceId
      ? { id: voucher.procedure.instanceId, code: voucher.procedure.instanceCode ?? voucher.procedure.instanceId, title: null, detail: voucher.procedure.currentStepName }
      : null;
  const item = voucher.linkedWorkItem;
  if (!voucher.allocation && !procedure && !item) return null;
  return (
    <section aria-label="Liên quan" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="mb-2 text-sm font-semibold text-slate-900">Liên quan</h2>
      <ul className="space-y-2 text-sm text-slate-700">
        {voucher.allocation ? (
          <li>
            <span className="mr-2 inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">Dự án</span>
            <a className="font-medium text-link hover:underline" href={projectHref(voucher.allocation.projectId)}>
              {financeAllocationLabel(voucher.allocation)}
            </a>
            <span className="ml-1 text-xs text-slate-500">hạch toán</span>
          </li>
        ) : null}
        {procedure ? (
          <li>
            <span className="mr-2 inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">Hồ sơ</span>
            <a className="font-medium text-link hover:underline" href={`/modules/procedure#workspace/${encodeURIComponent(procedure.id)}`}>
              {procedure.code}
            </a>
            {procedure.title ? <span className="ml-1">{procedure.title}</span> : null}
            {procedure.detail ? <span className="ml-1 text-xs text-slate-500">({procedure.detail})</span> : null}
          </li>
        ) : null}
        {item ? (
          <li>
            <span className="mr-2 inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">Công việc</span>
            <a className="font-medium text-link hover:underline" href={`${projectHref(item.projectId)}`}>
              {item.code} - {item.title}
            </a>
            <span className="ml-1 text-xs text-slate-500">{WORK_ITEM_STATUS_TEXT[item.status] ?? item.status}</span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

interface SourceActivity {
  id: string;
  action: string;
  actorName: string;
  comment?: string;
  createdAt: string;
}

interface SourceFile {
  id: string;
  fileName: string;
  downloadUrl?: string;
}

/** Ý kiến mới nhất và tệp của hồ sơ, đọc bằng quyền của người xem ở Quy trình: không xem được hồ sơ thì không hiện gì. */
function SourceOpinions({ instanceId }: { instanceId: string }) {
  const [opinions, setOpinions] = useState<SourceActivity[]>([]);
  const [files, setFiles] = useState<SourceFile[]>([]);

  useEffect(() => {
    let active = true;
    const read = async <T,>(path: string, apply: (data: T) => void) => {
      const response = await authFetch(`/api/procedure/v1/instances/${encodeURIComponent(instanceId)}${path}`);
      const data = response.ok ? ((await response.json()) as T) : null;
      if (active && data) apply(data);
    };
    read<{ activity: SourceActivity[] }>('', ({ activity }) =>
      setOpinions(activity.filter((entry) => entry.comment && !['attachment_delete', 'relink'].includes(entry.action)).slice(0, 3)),
    ).catch(() => undefined);
    read<SourceFile[]>('/attachments', setFiles).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [instanceId]);

  return (
    <>
      {opinions.length ? (
        <div className="sm:col-span-3">
          <Info label="Ý kiến">
            {opinions.map((entry) => (
              <p key={entry.id}>
                {entry.actorName}, {dateTimeVn(entry.createdAt).slice(0, 10)}: {entry.comment}
              </p>
            ))}
          </Info>
        </div>
      ) : null}
      {files.length ? (
        <div className="sm:col-span-3">
          <Info label="Tệp của hồ sơ">
            {files.map((file, index) => (
              <span key={file.id}>
                {index ? ', ' : ''}
                <a className="text-link hover:underline" href={file.downloadUrl} target="_blank" rel="noreferrer">
                  {file.fileName}
                </a>
              </span>
            ))}
          </Info>
        </div>
      ) : null}
    </>
  );
}

/** Trạng thái ngắn của một phiếu anh em trong hồ sơ nhiều dự án. */
function siblingStatusText(status: string, sourceStatus: FinanceVoucherSource['status']): string {
  if (status === 'APPROVED') return 'Đã ghi sổ';
  if (status === 'CANCELLED') return 'Đã huỷ';
  return SOURCE_STATUS_TEXT[sourceStatus] ?? 'Chờ ghi sổ';
}

/** Khối "Nguồn": hồ sơ quy trình đã tạo ra phiếu, giá trị nhận từ hồ sơ, ai phụ trách và ai đang xử lý. */
function SourcePanel({
  source,
  embedded,
  voucherHref,
  currentId,
}: {
  source: FinanceVoucherSource;
  embedded: boolean;
  /** Đường mở một phiếu anh em (cùng loại phiếu, cùng kiểu trang đầy đủ/nhúng). */
  voucherHref?: (voucherId: string) => string;
  currentId?: string;
}) {
  const values = source.values;
  const allocation = source.allocation;
  return (
    <section aria-label="Nguồn hồ sơ quy trình" className="rounded-xl border border-sky-200 bg-white p-4 shadow-sm">
      {source.instanceId ? (
        <h2 className="mb-3 text-sm font-semibold text-slate-900">
          Nguồn: hồ sơ{' '}
          <a className="font-semibold text-link hover:underline" href={`/modules/procedure#workspace/${encodeURIComponent(source.instanceId)}`}>
            {source.instanceCode}
          </a>
          {source.definitionName ? <span className="font-normal text-slate-600"> – {source.definitionName}</span> : null}
        </h2>
      ) : (
        <h2 className="mb-3 text-sm font-semibold text-slate-900">
          Nguồn: {SOURCE_MODULE_TEXT[source.sourceModule] ?? source.sourceModule} – {source.instanceCode}
        </h2>
      )}
      {allocation ? (
        <div className="mb-3 rounded-lg border border-sky-100 bg-sky-50 p-3 text-sm text-sky-900">
          <p className="flex flex-wrap items-center gap-1 font-medium">
            Phiếu {allocation.index}/{allocation.count} · {allocation.projectCode ?? ''}
            {allocation.projectName ? ` - ${allocation.projectName}` : ''}
            <span
              role="img"
              aria-label="Hồ sơ nhiều dự án: mỗi dự án một phiếu, ghi sổ/trả về/huỷ riêng từng phiếu; bước Tài chính đóng khi mọi phiếu còn hiệu lực đã ghi sổ."
              title="Hồ sơ nhiều dự án: mỗi dự án một phiếu, ghi sổ/trả về/huỷ riêng từng phiếu; bước Tài chính đóng khi mọi phiếu còn hiệu lực đã ghi sổ."
              className="inline-flex cursor-help text-sky-500"
            >
              <CircleHelp className="size-3.5" aria-hidden />
            </span>
          </p>
          {source.siblings && source.siblings.length > 1 ? (
            <ul aria-label="Các phiếu của hồ sơ" className="mt-2 max-h-48 space-y-1 overflow-y-auto">
              {source.siblings.map((sibling) => (
                <li key={sibling.voucherId} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="tabular-nums text-slate-500">{sibling.index}.</span>
                  {sibling.voucherId === currentId || !voucherHref ? (
                    <span className="font-semibold">{sibling.code}</span>
                  ) : (
                    <a className="font-medium text-link hover:underline" href={voucherHref(sibling.voucherId)}>
                      {sibling.code}
                    </a>
                  )}
                  <span className="break-words">{[sibling.projectCode, sibling.projectName].filter(Boolean).join(' - ')}</span>
                  <span className="tabular-nums">{money(sibling.amount)}</span>
                  <span className="text-slate-600">{siblingStatusText(sibling.status, sibling.sourceStatus)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
        <Info label="Bước">{source.stepName}</Info>
        <Info label="Tình trạng">{SOURCE_STATUS_TEXT[source.status]}</Info>
        <Info label="Phụ trách">{source.assigneeLabel}</Info>
        <Info label="Số tiền đề nghị">{values.amount !== null ? <span className="tabular-nums">{money(values.amount)}</span> : null}</Info>
        <Info label="Người nhận">{values.counterpartyName}</Info>
        <Info label="Tài khoản người nhận">{[values.counterpartyAccountNo, values.counterpartyBank].filter(Boolean).join(' · ')}</Info>
        <div className="sm:col-span-3"><Info label="Nội dung đề nghị">{values.content}</Info></div>
        {/* Popup nhúng mở ngay trên hồ sơ nên không lặp lại. */}
        {source.status === 'OPEN' && source.instanceId && !embedded ? <SourceOpinions instanceId={source.instanceId} /> : null}
      </dl>
      {source.handlingBy ? (
        <p role="status" className="mt-3 text-sm text-slate-700">
          Đang xử lý: <span className="font-medium">{source.handlingByName ?? 'Người khác'}</span>
          {source.handlingSince ? ` (từ ${dateTimeVn(source.handlingSince)})` : ''}
        </p>
      ) : null}
      {source.status === 'OPEN' && source.canAct === null && source.canActReason ? (
        <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-800">{source.canActReason}</p>
      ) : null}
      {source.status === 'REVERSAL_PENDING' ? (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 p-2 text-sm text-red-700">
          {source.reversalReason ? `${source.reversalReason}. ` : ''}Chưa đảo được phiếu{source.reversalError ? `: ${source.reversalError}` : ''}. Xử lý nguyên
          nhân (mở khoá sổ, bổ sung số dư) rồi bấm Đảo lại.
        </p>
      ) : null}
      {source.status === 'OPEN' && source.canAct === false ? (
        <p role="status" className="mt-3 rounded-lg bg-slate-50 p-2 text-sm text-slate-600">
          {source.canActReason ?? 'Bạn không được giao bước Tài chính của hồ sơ này.'} Phiếu chỉ xem.
        </p>
      ) : null}
    </section>
  );
}

/**
 * Nhãn kèm biểu tượng khoá cho trường lấy từ nguồn ngoài Quy trình (lần thu của Bán hàng). Phiếu từ hồ sơ Quy trình không khoá trường
 * nào: kế toán sửa được hết, kể cả số tiền.
 */
function lockedLabel(label: string, source: FinanceVoucherSource | null, field: FinanceSourceLockedField): ReactNode {
  const external = Boolean(source && (source.sourceModule ?? FINANCE_SOURCE_MODULE_PROCEDURE) !== FINANCE_SOURCE_MODULE_PROCEDURE);
  const locked = Boolean(source && external && (field === 'content' || field === 'amount' || source.lockedFields.includes(field)));
  if (!locked) return label;
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <span title="Lấy từ hồ sơ, muốn sửa thì trả hồ sơ về" className="inline-flex text-slate-400">
        <Lock className="size-3" aria-label="Lấy từ hồ sơ" />
      </span>
    </span>
  );
}

function Info({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-slate-900">{children || <span className="text-slate-400">-</span>}</dd>
    </div>
  );
}

export default function VoucherDetailScreen({ kind, id }: { kind: FinanceVoucherKind; id: string }) {
  const config = FINANCE_KIND_CONFIG[kind];
  const router = useRouter();
  // Trang nhúng trong popup của phân hệ khác (`/embed/...`): điều hướng nội bộ giữ trong khung nhúng, việc xong thì báo bên chủ.
  const embedded = isFinanceEmbedPath(usePathname());
  const basePath = embedded ? `${FINANCE_EMBED_PREFIX}${config.path}` : config.path;
  const [voucher, setVoucher] = useState<FinanceVoucher | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const { capabilities } = useFinancePermissions();
  const canDuplicate = Boolean(capabilities?.[kind === 'RECEIPT' ? 'receipt' : kind === 'PAYMENT' ? 'payment' : 'transfer']?.create);

  useFinanceCrumbs([config.singular.replace(/^./, (c) => c.toUpperCase()), voucher?.code ?? '']);

  const load = useCallback(async () => {
    try {
      setVoucher(await financeFetch<FinanceVoucher>(`/vouchers/${id}`));
      setError(null);
    } catch (e) {
      setError(financeErrorMessage(e, 'Không tải được phiếu.'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Trong popup: mã và trạng thái hiện ở tiêu đề popup của bên chủ, nên trang không tự lặp lại chúng (xem `header` bên dưới).
  useEffect(() => {
    if (!embedded || !voucher) return;
    const badges: { label: string; tone: ModuleEmbedBadgeTone }[] = [
      { label: FINANCE_VOUCHER_STATUS_LABELS[voucher.status], tone: STATUS_TONE[voucher.status] },
    ];
    if (voucher.posted && voucher.status === 'APPROVED') badges.push({ label: 'Đã ghi sổ tài khoản', tone: 'success' });
    postModuleEmbedSummary({
      code: voucher.code,
      ...(voucher.draftCode && voucher.draftCode !== voucher.code ? { note: `Mã nháp: ${voucher.draftCode}` } : {}),
      badges,
    });
  }, [embedded, voucher]);

  async function act(path: string, body: unknown, success: string) {
    setBusy(true);
    try {
      setVoucher(await financePost<FinanceVoucher>(`/vouchers/${id}/${path}`, body));
      setError(null);
      toast.success(success);
      postModuleEmbedMessage(MODULE_EMBED_MESSAGE.changed);
    } catch (e) {
      setError(financeErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const viaProcedure = voucher?.approvalMode === 'PROCEDURE';
  const decide = (action: 'approve' | 'reject', comment: string | undefined, success: string) =>
    viaProcedure
      ? act('procedure-action', { action, comment, idempotencyKey: newFinanceIdempotencyKey() }, success)
      : act(action, { note: comment }, success);

  /**
   * Huỷ phiếu, không hỏi xác nhận: phiếu chưa ghi sổ bị xoá hẳn; phiếu đã ghi sổ được đảo bút toán rồi ẩn khỏi danh sách. Xong thì
   * rời trang (phiếu không còn trong danh sách nữa).
   */
  async function cancelVoucher() {
    setBusy(true);
    try {
      const result = await financePost<FinanceCancelVoucherResult>(`/vouchers/${id}/cancel`, {});
      toast.success(result.deleted ? `Đã huỷ và xoá ${result.code}` : `Đã huỷ ${result.code} và đảo bút toán`);
      if (embedded) {
        postModuleEmbedMessage(MODULE_EMBED_MESSAGE.changed);
        postModuleEmbedMessage(MODULE_EMBED_MESSAGE.close);
      } else {
        router.push(config.path);
      }
    } catch (e) {
      setError(financeErrorMessage(e));
      setBusy(false);
    }
  }

  if (loading) return <div role="status" className="p-8 text-sm text-slate-500">Đang tải phiếu…</div>;
  if (!voucher)
    return (
      <div className="p-4">
        <ErrorBanner message={error ?? 'Không tìm thấy phiếu.'} />
        {embedded ? null : (
          <Button type="button" variant="outline" className="mt-3" onClick={() => router.push(config.path)}>Về danh sách</Button>
        )}
      </div>
    );

  const can = voucher.permissions;
  const sourced = can.sourced;
  const source = voucher.approvalMode === 'INHERITED' ? voucher.source : null;
  const isTransfer = kind === 'TRANSFER';
  // Trường bắt buộc còn thiếu (máy chủ tính theo luật chung): ai xem phiếu nháp cũng thấy cần bổ sung gì trước khi duyệt ghi sổ.
  const missingMessage = voucher.missingFields?.length ? financeMissingFieldsMessage(kind, voucher.missingFields) : '';
  const canFill = can.canEdit || sourced.canEditSourced;

  // Dải nút thao tác: ở đầu trang thường; trong popup nhúng nằm ở chân popup (xem `footer` bên dưới).
  // Thứ tự: nút phụ, Trả hồ sơ, rồi Ghi sổ ngoài cùng bên phải.
  const actionBar = (
    <div className="flex flex-wrap items-center gap-2">
      {sourced.canEditSourced ? (
        <Button type="button" variant="outline" onClick={() => router.push(`${basePath}/${id}/edit`)}>
          <Pencil aria-hidden /> Sửa
        </Button>
      ) : null}
      {sourced.canReturnSource ? (
        <Popconfirm
          title="Trả hồ sơ"
          description="Hồ sơ quay về bước đã cấu hình để người lập sửa; phiếu chỉ xem cho tới khi hồ sơ quay lại."
          reasonRequired
          reasonLabel="Lý do trả hồ sơ"
          reasonPlaceholder="Nhập lý do để người lập chỉnh sửa hồ sơ"
          okText="Trả hồ sơ"
          onConfirm={(reason) => act('return-source', { reason, revision: voucher.revision }, 'Đã trả hồ sơ')}
        >
          <Button type="button" variant="destructive" disabled={busy}><CornerUpLeft aria-hidden /> Trả hồ sơ</Button>
        </Popconfirm>
      ) : null}
      {sourced.canPost ? (
        <Popconfirm
          title="Ghi sổ phiếu này?"
          description="Tiền được ghi vào sổ tài khoản, phiếu nhận mã chính thức và bước Tài chính của hồ sơ được đóng."
          okType="primary"
          okText="Ghi sổ"
          onConfirm={() => act('post-sourced', { revision: voucher.revision }, 'Đã ghi sổ')}
        >
          <Button type="button" disabled={busy}><BookCheck aria-hidden /> Ghi sổ</Button>
        </Popconfirm>
      ) : null}
      {sourced.canTakeOver ? (
        <Popconfirm
          title="Nhận xử lý thay?"
          description={`${source?.handlingByName ?? 'Người khác'} đang xử lý phiếu này. Việc nhận thay được ghi vào lịch sử phiếu.`}
          okType="primary"
          okText="Nhận xử lý"
          onConfirm={() => act('take-over', {}, 'Đã nhận xử lý phiếu')}
        >
          <Button type="button" variant="outline" disabled={busy}><UserCheck aria-hidden /> Nhận xử lý thay</Button>
        </Popconfirm>
      ) : null}
      {sourced.canUnpost ? (
        <Popconfirm
          title="Huỷ ghi sổ phiếu này?"
          description="Hệ thống ghi bút toán đảo vào hôm nay, phiếu về nháp (giữ mã) và hồ sơ quy trình quay lại bước Tài chính; công việc gắn hồ sơ trở về chưa hoàn thành cho tới khi phiếu được ghi sổ lại."
          reasonRequired
          reasonLabel="Lý do huỷ ghi sổ"
          reasonPlaceholder="Nhập lý do huỷ ghi sổ (lưu vào lịch sử phiếu và hồ sơ)"
          okText="Huỷ ghi sổ"
          onConfirm={(reason) => act('unpost-source', { reason, revision: voucher.revision }, 'Đã huỷ ghi sổ, hồ sơ quay lại chờ ghi sổ')}
        >
          <Button type="button" variant="destructive" disabled={busy}><Undo2 aria-hidden /> Huỷ ghi sổ</Button>
        </Popconfirm>
      ) : null}
      {sourced.canRetryReversal ? (
        <Button type="button" variant="outline" disabled={busy} onClick={() => act('retry-source-reversal', {}, 'Đã đảo phiếu theo hồ sơ')}>
          <RefreshCw aria-hidden /> Đảo lại
        </Button>
      ) : null}
      {can.canEdit ? (
        <Button type="button" variant="outline" onClick={() => router.push(`${basePath}/${id}/edit`)}>
          <Pencil aria-hidden /> Sửa
        </Button>
      ) : null}
      {can.canSubmit ? (
        <Popconfirm title="Gửi phiếu để duyệt?" description="Sau khi gửi, phiếu không sửa được cho đến khi được duyệt hoặc từ chối." okType="primary" okText="Gửi duyệt" onConfirm={() => act('submit', {}, 'Đã gửi duyệt')}>
          <Button type="button" disabled={busy}><Send aria-hidden /> Gửi duyệt</Button>
        </Popconfirm>
      ) : null}
      {can.canApprove ? (
        <Popconfirm title="Duyệt và ghi sổ phiếu này?" description={viaProcedure ? 'Phiếu qua quy trình: tiền được ghi sổ khi bước duyệt cuối hoàn tất.' : 'Tiền sẽ được ghi vào sổ tài khoản ngay khi duyệt.'} okType="primary" okText="Duyệt" onConfirm={() => decide('approve', undefined, viaProcedure ? 'Đã duyệt bước của bạn' : 'Đã duyệt và ghi sổ')}>
          <Button type="button" disabled={busy}><Check aria-hidden /> Duyệt</Button>
        </Popconfirm>
      ) : null}
      {can.canReject ? (
        <Popconfirm title="Từ chối phiếu" reasonRequired reasonLabel="Lý do từ chối" reasonPlaceholder="Nhập lý do để người lập chỉnh sửa" okText="Từ chối" onConfirm={(reason) => decide('reject', reason, 'Đã từ chối phiếu')}>
          <Button type="button" variant="destructive" disabled={busy}><X aria-hidden /> Từ chối</Button>
        </Popconfirm>
      ) : null}
      {can.canRetryProcedure ? (
        <Button type="button" variant="outline" disabled={busy} onClick={() => act('procedure-retry', {}, 'Đã thử lại')}>
          <RefreshCw aria-hidden /> {voucher.procedure?.syncStatus === 'CONFLICT' ? 'Áp lại' : 'Thử lại'}
        </Button>
      ) : null}
      {can.approveBlockedReason && !can.canApprove && !sourced.canPost ? (
        // Có quyền duyệt nhưng chưa duyệt ghi sổ được ngay: nút mờ kèm lý do (thiếu thông tin, không tự duyệt, qua quy trình...).
        <Button type="button" disabled title={can.approveBlockedReason} aria-label={`Duyệt ghi sổ: ${can.approveBlockedReason}`}>
          <BookCheck aria-hidden /> Duyệt ghi sổ
        </Button>
      ) : null}
      {can.canLinkProject ? (
        // Phiếu thu, chi đã duyệt: gắn / đổi dự án hạch toán nội bộ, không phải huỷ phiếu rồi lập lại.
        <Button type="button" variant="outline" disabled={busy} onClick={() => setLinkOpen(true)}>
          <Link2 aria-hidden /> Liên kết dự án
        </Button>
      ) : null}
      {can.canEditApproved ? (
        // Chỉ người đã duyệt phiếu: sửa nội dung, diễn giải sau duyệt (có lịch sử).
        <Button type="button" variant="outline" disabled={busy} onClick={() => setEditOpen(true)}>
          <Pencil aria-hidden /> Chỉnh sửa
        </Button>
      ) : null}
      {canDuplicate ? (
        // Nhân bản: phiếu mới điền sẵn như phiếu này (cả dự án hạch toán) nhưng là phiếu thường, không gắn với hồ sơ Quy trình.
        <Button type="button" variant="outline" disabled={busy} onClick={() => router.push(`${basePath}/new?from=${id}`)}>
          <Copy aria-hidden /> Nhân bản
        </Button>
      ) : null}
      {can.canCancel ? (
        // Huỷ không hỏi lại: chưa ghi sổ thì xoá hẳn, đã ghi sổ thì đảo bút toán rồi ẩn.
        <Button type="button" variant="outline" disabled={busy} onClick={() => void cancelVoucher()}>
          <Ban aria-hidden /> Huỷ
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {embedded ? null : (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-5 py-3">
          <div className="flex items-center gap-3">
            <div>
              <h1 className="text-lg font-semibold text-slate-900">{voucher.code}</h1>
              {voucher.draftCode && voucher.draftCode !== voucher.code ? (
                <p className="text-xs text-slate-500">Mã nháp: {voucher.draftCode}</p>
              ) : null}
            </div>
            <StatusBadge status={voucher.status} />
            {voucher.posted && voucher.status === 'APPROVED' ? <span className="text-xs text-emerald-700">Đã ghi sổ tài khoản</span> : null}
          </div>
          {actionBar}
        </header>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-4">
        <ErrorBanner message={error} />
        {missingMessage ? (
          <div
            role="alert"
            aria-label="Phiếu còn thiếu thông tin"
            className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          >
            <span>
              <span className="font-medium">Phiếu chưa đủ thông tin để duyệt ghi sổ.</span> {missingMessage}
            </span>
            {canFill ? (
              <Button type="button" size="sm" variant="outline" onClick={() => router.push(`${basePath}/${id}/edit`)}>
                <Pencil aria-hidden /> Bổ sung thông tin
              </Button>
            ) : null}
          </div>
        ) : null}
        {voucher.duplicates?.length ? (
          <div role="alert" aria-label="Phiếu có thể trùng" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {voucher.duplicates.map((duplicate) => (
              <p key={duplicate.id}>
                Có thể trùng với{' '}
                <button type="button" className="font-medium text-link hover:underline" onClick={() =>
                    // Trong popup của hồ sơ Quy trình: mở tab khác để không mất phiếu đang xử lý.
                    embedded ? window.open(`/modules/finance${config.path}/${duplicate.id}`, '_blank') : router.push(`${basePath}/${duplicate.id}`)
                  }>
                  {duplicate.code}
                </button>
                {duplicateReason(duplicate)}
              </p>
            ))}
          </div>
        ) : null}
        <div className="mt-2 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-4">
            {source ? <SourcePanel source={source} embedded={embedded} voucherHref={(voucherId) => `${basePath}/${voucherId}`} currentId={id} /> : null}
            <section aria-label="Thông tin chung" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h2 className="mb-3 text-sm font-semibold text-slate-900">Thông tin chung</h2>
              <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
                <Info label={config.dateLabel}>{dateVn(voucher.voucherDate)}</Info>
                <Info label="Ngày hạch toán">{dateVn(voucher.postingDate)}</Info>
                <Info label={lockedLabel('Số tiền', source, 'amount')}><span className="font-semibold tabular-nums">{money(voucher.totalAmount)}</span></Info>
                <div className="sm:col-span-3"><Info label={lockedLabel(config.contentLabel, source, 'content')}>{voucher.content}</Info></div>
                {isTransfer ? (
                  <>
                    <Info label={config.accountLabel}>{voucher.accountName}</Info>
                    <Info label="Tài khoản đích">{voucher.destAccountName}</Info>
                  </>
                ) : (
                  <>
                    <Info label={config.reasonLabel}>{voucher.reasonName}</Info>
                    <Info label={config.accountLabel}>{voucher.accountName}</Info>
                    <Info label={config.counterpartyLabel}>{voucher.counterpartyGroupName}</Info>
                    <Info label={lockedLabel(config.personLabel, source, 'counterpartyName')}>{voucher.counterpartyName}</Info>
                    <Info label={lockedLabel(config.personAccountLabel, source, 'counterpartyAccountNo')}>{voucher.counterpartyAccountNo}</Info>
                    <Info label={lockedLabel(config.personBankLabel, source, 'counterpartyBank')}>{voucher.counterpartyBank}</Info>
                    <Info label={lockedLabel('Hạch toán nội bộ', source, 'allocation')}>
                      {voucher.allocation ? `${FINANCE_ALLOCATION_LABELS[voucher.allocation.type]}: ${financeAllocationLabel(voucher.allocation)}` : null}
                    </Info>
                  </>
                )}
                {source && source.instanceId === null && (source.sourceModule ?? FINANCE_SOURCE_MODULE_PROCEDURE) !== FINANCE_SOURCE_MODULE_PROCEDURE ? (
                  <>
                    <Info label="Người lập">{voucher.createdByName}</Info>
                    <Info label={`Người đề nghị (${SOURCE_MODULE_TEXT[source.sourceModule] ?? source.sourceModule})`}>
                      {[source.requestedByName, `Lần thu ${source.instanceCode}`].filter(Boolean).join(' · ')}
                    </Info>
                  </>
                ) : (
                  <Info label="Người tạo">{voucher.createdByName}</Info>
                )}
                <Info label="Ngày tạo">{dateTimeVn(voucher.createdAt)}</Info>
              </dl>
              {voucher.decisionNote ? (
                <p className="mt-3 rounded-lg bg-slate-50 p-2 text-sm text-slate-700">
                  <span className="font-medium">{voucher.status === 'REJECTED' ? 'Lý do từ chối: ' : 'Ghi chú xử lý: '}</span>
                  {voucher.decisionNote}
                </p>
              ) : null}
            </section>

            {voucher.procedure ? <ProcedurePanel procedure={voucher.procedure} /> : null}

            {!isTransfer ? (
              <section aria-label={config.detailTitle} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="mb-3 text-sm font-semibold text-slate-900">{config.detailTitle}</h2>
                {voucher.lines.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-left text-xs text-slate-500">
                          <th className="py-1.5 pr-2 font-medium">Diễn giải</th>
                          <th className="px-2 text-right font-medium">Số lượng</th>
                          <th className="px-2 text-right font-medium">Số tiền</th>
                          <th className="pl-2 text-right font-medium">Tổng tiền</th>
                        </tr>
                      </thead>
                      <tbody>
                        {voucher.lines.map((line) => (
                          <tr key={line.id ?? line.lineNo} className="border-b border-slate-50">
                            <td className="py-1.5 pr-2">{line.description}</td>
                            <td className="px-2 text-right tabular-nums">{line.quantity}</td>
                            <td className="px-2 text-right tabular-nums">{money(line.unitAmount)}</td>
                            <td className="pl-2 text-right tabular-nums">{money(line.total)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={3} className="pt-2 text-right font-semibold">Tổng cộng</td>
                          <td className="pt-2 text-right font-semibold tabular-nums">{money(voucher.totalAmount)}</td>
                        </tr>
                        {voucher.taxIncluded ? (
                          <tr>
                            <td colSpan={3} className="text-right text-xs text-slate-500">Đã gồm thuế {voucher.taxRate}%, trong đó thuế</td>
                            <td className="text-right text-xs tabular-nums text-slate-500">{money(voucher.taxAmount)}</td>
                          </tr>
                        ) : null}
                      </tfoot>
                    </table>
                  </div>
                ) : (
                  <EmptyState>Chưa có dòng chi tiết.</EmptyState>
                )}
                {voucher.invoices.length ? (
                  <div className="mt-4">
                    <h3 className="mb-1 text-xs font-semibold text-slate-600">Hóa đơn</h3>
                    <ul className="space-y-1 text-sm">
                      {voucher.invoices.map((invoice) => (
                        <li key={invoice.id} className="flex justify-between gap-2">
                          <span>{invoice.invoiceNo}{invoice.invoiceDate ? ` · ${dateVn(invoice.invoiceDate)}` : ''}{invoice.taxCode ? ` · MST ${invoice.taxCode}` : ''}</span>
                          <span className="tabular-nums">{money(invoice.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </section>
            ) : null}

            {voucher.attachments.length ? (
              <section aria-label="Đính kèm" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="mb-2 text-sm font-semibold text-slate-900">Đính kèm</h2>
                <ul className="divide-y divide-slate-100 text-sm">
                  {voucher.attachments.map((file) => (
                    <li key={file.id} className="flex items-center gap-2 py-1.5">
                      <Paperclip className="size-4 shrink-0 text-slate-400" aria-hidden />
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left font-medium text-link hover:underline"
                        onClick={() => void openFinanceAttachment(voucher.id, file.id).catch((e) => setError(financeErrorMessage(e)))}
                      >
                        {file.fileName}
                      </button>
                      <span className="text-xs text-slate-500">{formatBytes(file.sizeBytes)}</span>
                      <span className="hidden text-xs text-slate-400 sm:inline">{file.uploadedByName}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <RelatedPanel voucher={voucher} />

            {/* Dự án, công việc đã gắn phiếu này từ Không gian làm việc (tab Liên quan của dự án); ẩn khi chưa có. */}
            <RelatedProjectsList
              kind={kind === 'RECEIPT' ? 'finance.receipt' : kind === 'PAYMENT' ? 'finance.payment' : 'finance.transfer'}
              objectId={voucher.id}
              className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
            />

            {voucher.note || voucher.relatedProjects.length ? (
              <section aria-label="Ghi chú và đối tượng liên quan" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                {voucher.note ? (
                  <>
                    <h2 className="mb-1 text-sm font-semibold text-slate-900">Ghi chú</h2>
                    <NoteView voucherId={voucher.id} html={voucher.note} />
                  </>
                ) : null}
                {voucher.relatedProjects.length ? (
                  <>
                    <h2 className="mt-3 mb-1 text-sm font-semibold text-slate-900">Đối tượng liên quan</h2>
                    <ul className="list-inside list-disc text-sm text-slate-700">
                      {voucher.relatedProjects.map((project) => (
                        <li key={project.projectId}>{`${project.projectCode} - ${project.projectName}`}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </section>
            ) : null}
          </div>

          <aside aria-label="Lịch sử xử lý" className="h-fit rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="mb-3 text-sm font-semibold text-slate-900">Lịch sử xử lý</h2>
            <ol className="space-y-3">
              {voucher.events.map((event) => (
                <li key={event.id} className="border-l-2 border-emerald-200 pl-3">
                  <div className="text-sm font-medium text-slate-900">{FINANCE_VOUCHER_EVENT_LABELS[event.action]}</div>
                  <div className="text-xs text-slate-500">{event.actorName ?? 'Hệ thống'} · {dateTimeVn(event.createdAt)}</div>
                  {event.note ? <div className="mt-0.5 text-xs text-slate-700">{event.note}</div> : null}
                </li>
              ))}
            </ol>
          </aside>
        </div>
      </div>

      {embedded ? (
        // Chỉ hiện khi có nút nào; luôn nằm sát đáy popup dù nội dung dài phải cuộn.
        <footer className="hidden flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-white px-5 py-3 has-[button]:flex">
          {actionBar}
        </footer>
      ) : null}
      <LinkProjectDialog open={linkOpen} voucher={voucher} onOpenChange={setLinkOpen} onSaved={(saved) => { setVoucher(saved); postModuleEmbedMessage(MODULE_EMBED_MESSAGE.changed); }} />
      <EditApprovedDialog open={editOpen} voucher={voucher} onOpenChange={setEditOpen} onSaved={(saved) => { setVoucher(saved); postModuleEmbedMessage(MODULE_EMBED_MESSAGE.changed); }} />
    </div>
  );
}
