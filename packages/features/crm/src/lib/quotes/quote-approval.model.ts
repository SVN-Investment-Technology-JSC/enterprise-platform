import { QUOTE_STATUS_LABELS, type ApprovalProgress, type BusinessPlanStatus, type QuoteDetail, type QuoteHistoryEntry, type QuoteStatus, type QuoteVersion } from '@enterprise-platform/contracts-crm';
import { approvalProgressSteps, withCurrentAssignee } from '../approval-flows/approval-flow.model';
import { QUOTE_ACTION_LABELS } from '../sales.model';
import type { FlowEntry, FlowTone, StepItem } from '../ui/steps';

/**
 * Logic thuần cho phần duyệt của màn báo giá: thanh các bước (Lập → Duyệt → Gửi khách → Khách phản hồi) và dòng thời
 * gian lịch sử duyệt, nhật ký. Chỉ dựng dữ liệu hiển thị; thao tác vẫn theo `quoteActions`.
 */

/** Tên người theo id; người không còn trong danh bạ thì bên gọi tự trả "Người dùng khác". */
export type NameOf = (userId: string | null | undefined) => string;

type StepVersion = Pick<
  QuoteVersion,
  | 'status'
  | 'requiresApproval'
  | 'approvalReasons'
  | 'submittedAt'
  | 'submittedBy'
  | 'approvedAt'
  | 'approvedBy'
  | 'rejectedAt'
  | 'rejectedBy'
  | 'sentAt'
  | 'respondedAt'
  | 'createdAt'
>;

/**
 * Cách người xem sẽ trình bản Nháp, khi không chỉ theo ngưỡng: `flow` là có luồng duyệt Hoạt động (luôn đi theo luồng);
 * `admin` là quản trị viên tenant và chưa có luồng (máy chủ duyệt thẳng dù có lý do cần duyệt).
 */
export type SubmitRoute = 'flow' | 'admin';

const pad = (value: number) => String(value).padStart(2, '0');

/** `dd/MM/yyyy` theo giờ máy (cùng cách hiện ngày của bảng CRM); rỗng thì rỗng. */
export function formatDay(value: string | null | undefined): string {
  if (!value) return '';
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) return `${dateOnly[3]}/${dateOnly[2]}/${dateOnly[1]}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/** "Nguyễn Văn A · 12/11/2026"; thiếu người hoặc ngày thì bỏ phần đó. */
function byline(nameOf: NameOf, userId: string | null | undefined, at: string | null | undefined): string | undefined {
  const parts = [userId ? nameOf(userId) : '', at ? formatDay(at) : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}

/** Trạng thái kết thúc mà không qua bước còn lại (hết hiệu lực, bị thay bằng phiên bản mới). */
const CLOSED_EARLY: readonly QuoteStatus[] = ['EXPIRED', 'SUPERSEDED'];

/**
 * Bốn bước của một phiên bản báo giá. Bước đã qua lấy theo mốc thời gian của phiên bản (đã gửi duyệt, đã duyệt, đã gửi
 * khách), nên phiên bản hết hiệu lực hay bị thay thế vẫn hiện đúng những bước đã đi qua. `waitingFor`: tên người đang
 * phải duyệt, thiếu thì hiện câu chung.
 */
export function quoteProgressSteps(
  version: StepVersion,
  nameOf: NameOf,
  approvalCheck?: QuoteDetail['approvalCheck'],
  waitingFor?: string,
  submitRoute?: SubmitRoute,
  /** Chỉ truyền khi phiên bản bắt buộc có PAKD được duyệt: thêm bước PAKD giữa Lập báo giá và Duyệt. */
  requiredPlan?: { readonly status: BusinessPlanStatus | null; /** Phiên bản này chưa lập PAKD riêng mà dùng PAKD đã duyệt ở phiên bản trước. */ readonly fromVersionNo?: number | null; /** Báo giá đã lệch quá mức so với PAKD đó. */ readonly outdated?: boolean },
): StepItem[] {
  const { status } = version;
  const closedEarly = CLOSED_EARLY.includes(status);

  const draft: StepItem =
    status === 'DRAFT'
      ? { id: 'draft', label: 'Lập báo giá', sub: 'Đang soạn', state: 'current' }
      : { id: 'draft', label: 'Lập báo giá', sub: byline(nameOf, version.submittedBy, version.submittedAt ?? version.createdAt), state: 'done' };

  let approval: StepItem;
  if (status === 'PENDING') approval = { id: 'approval', label: 'Duyệt', sub: waitingFor ? `Chờ ${waitingFor}` : 'Đang chờ duyệt', state: 'current' };
  else if (version.rejectedAt || status === 'REJECTED')
    approval = { id: 'approval', label: 'Từ chối duyệt', sub: byline(nameOf, version.rejectedBy, version.rejectedAt), state: 'rejected' };
  else if (version.approvedAt)
    approval = {
      id: 'approval',
      label: 'Duyệt',
      // Duyệt thẳng mà vẫn có lý do cần duyệt: chỉ xảy ra khi quản trị viên tenant trình.
      sub: version.requiresApproval
        ? byline(nameOf, version.approvedBy, version.approvedAt)
        : version.approvalReasons.length
          ? 'Quản trị viên trình, duyệt thẳng'
          : 'Không vượt ngưỡng, duyệt thẳng',
      state: 'done',
    };
  else if (status === 'DRAFT') approval = { id: 'approval', label: 'Duyệt', sub: draftApprovalText(approvalCheck, submitRoute), state: 'pending' };
  else approval = { id: 'approval', label: 'Duyệt', state: closedEarly ? 'skipped' : 'done' };

  const rejected = approval.state === 'rejected';
  let send: StepItem;
  if (version.sentAt) send = { id: 'send', label: 'Gửi khách', sub: formatDay(version.sentAt), state: 'done' };
  else if (status === 'APPROVED') send = { id: 'send', label: 'Gửi khách', sub: 'Sẵn sàng gửi', state: 'current' };
  else send = { id: 'send', label: 'Gửi khách', state: closedEarly || rejected ? 'skipped' : 'pending' };

  let response: StepItem;
  if (status === 'ACCEPTED') response = { id: 'response', label: 'Khách chấp nhận', sub: formatDay(version.respondedAt) || undefined, state: 'done' };
  else if (status === 'DECLINED') response = { id: 'response', label: 'Khách từ chối', sub: formatDay(version.respondedAt) || undefined, state: 'rejected' };
  else if (status === 'SENT') response = { id: 'response', label: 'Khách phản hồi', sub: 'Chờ khách trả lời', state: 'current' };
  else if (closedEarly) response = { id: 'response', label: QUOTE_STATUS_LABELS[status], state: 'skipped' };
  else response = { id: 'response', label: 'Khách phản hồi', state: rejected ? 'skipped' : 'pending' };

  return requiredPlan ? [draft, planStep(requiredPlan, status), approval, send, response] : [draft, approval, send, response];
}

/** Bước PAKD bắt buộc; báo giá đã đi qua khỏi Nháp mà không có PAKD (quy định bật sau) thì bỏ qua. */
function planStep(required: { readonly status: BusinessPlanStatus | null; readonly fromVersionNo?: number | null; readonly outdated?: boolean }, quote: QuoteStatus): StepItem {
  const plan = required.status;
  const step = { id: 'business-plan', label: 'Phương án kinh doanh' };
  if (plan === 'APPROVED') return { ...step, sub: 'Đã duyệt', state: 'done' };
  if (plan === null && required.fromVersionNo) {
    if (required.outdated) return { ...step, sub: 'Cần lập lại', state: 'pending' };
    return { ...step, sub: `Đã duyệt ở phiên bản ${required.fromVersionNo}`, state: 'done' };
  }
  if (quote !== 'DRAFT' && (plan === null || (quote !== 'PENDING' && quote !== 'REJECTED'))) return { ...step, state: 'skipped' };
  if (plan === 'PENDING') return { ...step, sub: 'Chờ duyệt', state: 'current' };
  if (plan === 'REJECTED') return { ...step, sub: 'Bị từ chối', state: 'rejected' };
  if (plan === 'DRAFT') return { ...step, sub: 'Đang soạn', state: 'current' };
  return { ...step, sub: 'Chưa lập', state: 'pending' };
}

/**
 * Thay bước "Duyệt" bằng các bước duyệt của quy trình, để màn báo giá chỉ có một thanh tiến trình. "Gửi duyệt" và ô kết
 * quả của quy trình trùng với "Lập báo giá" và "Gửi khách" nên bỏ. Trả nguyên `steps` khi chưa có bước nào để thay, hoặc
 * sơ đồ không khớp phiên bản (bản nháp, hết hiệu lực khi chưa duyệt, bị từ chối mà sơ đồ chưa ghi bước từ chối, đang chờ
 * duyệt mà không bước nào đang chờ vì hồ sơ bị trả lại người lập).
 */
export function withFlowSteps(
  steps: StepItem[],
  progress: ApprovalProgress | null,
  version: StepVersion,
  nameOf: NameOf,
  waitingFor?: string,
): StepItem[] {
  if (!progress?.steps.length || version.status === 'DRAFT') return steps;
  const flow = approvalProgressSteps(withCurrentAssignee(progress, waitingFor)).slice(1, -1);
  let merged: StepItem[];
  if (version.rejectedAt || version.status === 'REJECTED') {
    const at = flow.findIndex((step) => step.state === 'rejected');
    if (at < 0) return steps;
    const by = byline(nameOf, version.rejectedBy, version.rejectedAt);
    merged = flow.map((step, index): StepItem => {
      if (index === at) return { ...step, sub: by ? `Từ chối · ${by}` : 'Từ chối' };
      return index > at ? { ...step, state: 'skipped' } : step;
    });
  } else if (version.approvedAt) {
    const last = flow.map((step) => step.state !== 'skipped').lastIndexOf(true);
    const by = byline(nameOf, version.approvedBy, version.approvedAt);
    // Bước đã xong mang tên mọi người đã duyệt bước đó (máy chủ trả); chỉ bước cuối thêm ngày duyệt.
    const day = formatDay(version.approvedAt);
    merged = flow.map((step, index): StepItem => {
      if (step.state === 'skipped') return step;
      const sub = index !== last ? step.sub : step.sub ? `${step.sub} · ${day}` : by;
      return { ...step, state: 'done', sub };
    });
  } else if (version.status === 'PENDING' && flow.some((step) => step.state === 'current' || step.state === 'rejected')) {
    merged = flow.map((step): StepItem => (step.state === 'current' ? { ...step, sub: `Chờ ${step.sub ?? 'người duyệt'}` } : step));
  } else {
    return steps;
  }
  return steps.flatMap((step) => (step.id === 'approval' ? merged : [step]));
}

/** Câu dự báo ở bước Duyệt của bản Nháp; chưa biết thì để trống. */
function draftApprovalText(approvalCheck: QuoteDetail['approvalCheck'] | undefined, submitRoute: SubmitRoute | undefined): string | undefined {
  if (submitRoute === 'flow') return 'Theo quy trình';
  if (!approvalCheck) return undefined;
  if (!approvalCheck.length) return 'Không cần duyệt';
  return submitRoute === 'admin' ? 'Duyệt ngay (quản trị viên)' : `Cần duyệt (${approvalCheck.length} lý do)`;
}

const APPROVAL_ACTIONS: ReadonlySet<string> = new Set(['submit', 'approve', 'reject']);

const ACTION_TONE: Readonly<Record<string, FlowTone>> = {
  submit: 'current',
  approve: 'done',
  reject: 'rejected',
  accept: 'done',
  decline: 'rejected',
  reopen: 'warning',
  send: 'done',
  create: 'done',
  revise: 'done',
};

function entryTitle(entry: QuoteHistoryEntry, withStatus: boolean): string {
  const action = QUOTE_ACTION_LABELS[entry.action] ?? entry.action;
  const version = entry.versionNo ? ` · phiên bản ${entry.versionNo}` : '';
  const status =
    withStatus && entry.toStatus && entry.toStatus in QUOTE_STATUS_LABELS ? `: ${QUOTE_STATUS_LABELS[entry.toStatus as QuoteStatus]}` : '';
  return `${action}${version}${status}`;
}

/** Một dòng lịch sử thành mục dòng thời gian: tiêu đề, người · thời điểm (`formatAt` định dạng ngày giờ), ý kiến. */
export function historyFlowEntry(entry: QuoteHistoryEntry, nameOf: NameOf, formatAt: (at: string) => string, withStatus = false): FlowEntry {
  return {
    id: entry.id,
    title: entryTitle(entry, withStatus),
    meta: `${entry.actorId ? nameOf(entry.actorId) : 'Hệ thống'} · ${formatAt(entry.at)}`,
    note: entry.reason ?? undefined,
    tone: ACTION_TONE[entry.action] ?? 'done',
  };
}

/**
 * Lịch sử duyệt (gửi duyệt, duyệt, từ chối) mới nhất ở trên; phiên bản đang chờ duyệt thì thêm mục "Đang chờ duyệt"
 * ở đầu để người xem biết bước kế tiếp.
 */
export function approvalFlowEntries(
  detail: Pick<QuoteDetail, 'history' | 'procedure'> & { version: Pick<QuoteVersion, 'status' | 'versionNo'> },
  nameOf: NameOf,
  formatAt: (at: string) => string,
  waitingFor?: string,
): FlowEntry[] {
  const entries = detail.history
    .filter((entry) => APPROVAL_ACTIONS.has(entry.action))
    .map((entry) => historyFlowEntry(entry, nameOf, formatAt, true))
    .reverse();
  if (detail.version.status !== 'PENDING') return entries;
  const link = detail.procedure;
  const waiting: FlowEntry = {
    id: 'waiting',
    title: `${waitingFor ? `Đang chờ ${waitingFor} duyệt` : 'Đang chờ duyệt'} · phiên bản ${detail.version.versionNo}`,
    meta: link ? `Duyệt qua Quy trình${link.instanceCode ? ` (hồ sơ ${link.instanceCode})` : ''}` : 'Người có quyền duyệt báo giá duyệt trực tiếp',
    tone: 'warning',
  };
  return [waiting, ...entries];
}

/** Câu tình trạng hồ sơ Quy trình của phiên bản đang duyệt (rỗng khi không duyệt qua Quy trình). */
export function procedureStatusText(link: QuoteDetail['procedure']): string | undefined {
  if (!link) return undefined;
  const code = link.instanceCode ? ` (hồ sơ ${link.instanceCode})` : '';
  const state =
    link.status === 'START_PENDING'
      ? 'đang tạo hồ sơ.'
      : link.status === 'FAILED'
        ? `chưa tạo được hồ sơ, hệ thống đang thử lại${link.lastError ? ` (${link.lastError})` : ''}.`
        : link.status === 'RUNNING'
          ? 'đang chờ người duyệt trên Quy trình.'
          : 'đã có kết quả.';
  return `Duyệt qua Quy trình${code}: ${state}`;
}
