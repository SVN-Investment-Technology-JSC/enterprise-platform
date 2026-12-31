'use client';

/**
 * Phần duyệt của màn báo giá: thanh các bước và khối duyệt (báo giá, PAKD) dưới đầu trang, cảnh báo cần duyệt trước khi
 * gửi, lịch sử duyệt và nhật ký dạng dòng thời gian, hộp ghi lý do khi khách từ chối.
 */
import { QUOTE_STATUS_LABELS, type ApprovalWaiting, type CrmTaskApprovalTarget, type QuoteDetail } from '@enterprise-platform/contracts-crm';
import { formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { useState, type ReactNode } from 'react';
import { ApprovalProgressStrip, useBusinessPlanApprovalProgress, useQuoteApprovalProgress } from '../approval-flows/approval-flow-progress';
import { withCurrentAssignee } from '../approval-flows/approval-flow.model';
import { ApprovalWaitingText, useBusinessPlanApprovalWaiting, waitingNames } from '../approval-flows/approval-waiting';
import { CrmDialog, Field } from '../components/crm-ui';
import { businessPlanAction } from '../crm-api';
import { useCrm } from '../crm-context';
import { formatPercent } from '../pricing/pricing.model';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import { crmReturnPath, procedureHrefOf } from '../tasks/tasks.model';
import { ApprovalPanel, Callout, EmptyState, FlowList, Steps } from '../ui';
import { isPlanConflict, isPlanInProcedure, planActions, planConflictMessage, planReasons } from './business-plan.model';
import { approvalFlowEntries, historyFlowEntry, procedureStatusText, quoteProgressSteps, withFlowSteps } from './quote-approval.model';
import { ProcedureQuoteApproval } from './procedure-quote-approval';
import local from './quote-workspace.module.scss';

/**
 * Tiến độ phiên bản đang xem: Lập báo giá → Duyệt → Gửi khách → Khách phản hồi. Duyệt theo quy trình thì "Duyệt" được thay
 * bằng từng bước duyệt của quy trình, kèm tên quy trình phía trên.
 */
export function QuoteProgress({ detail, waiting }: { detail: QuoteDetail; waiting?: ApprovalWaiting | null }) {
  const { people, capabilities } = useCrm();
  const progress = useQuoteApprovalProgress(detail);
  const nameOf = (userId: string | null | undefined) => personName(people, userId);
  const waitingFor = waitingNames(waiting, people)?.short;
  const overview = quoteProgressSteps(
    detail.version,
    nameOf,
    detail.approvalCheck,
    waitingFor,
    detail.approvalFlow ? 'flow' : capabilities.isTenantAdmin ? 'admin' : undefined,
    detail.businessPlanGate?.required ? { status: detail.businessPlan?.status ?? null, fromVersionNo: detail.businessPlanGate.approvedVersionNo, outdated: !!detail.businessPlanGate.blocker } : undefined,
  );
  const steps = withFlowSteps(overview, progress, detail.version, nameOf, waitingFor);
  return (
    <div className={local.progress}>
      {progress && steps !== overview ? (
        <p className={local.progressCaption}>
          Duyệt theo quy trình “{progress.flowName}”{progress.branchLabel ? ` · Điều kiện: ${progress.branchLabel}` : ''}
        </p>
      ) : null}
      <Steps steps={steps} aria-label={`Tiến độ phiên bản ${detail.version.versionNo}`} />
    </div>
  );
}

/**
 * Trước khi gửi duyệt (phiên bản Nháp): báo giá có phải duyệt không và vì sao. Chỉ là thông tin; việc duyệt nằm ở
 * `QuoteApprovalPanels` ngay dưới đầu trang.
 */
export function ApprovalCheckCallout({ detail, onOpenBusinessPlan }: { detail: QuoteDetail; onOpenBusinessPlan?: () => void }) {
  const { capabilities } = useCrm();
  if (detail.version.status !== 'DRAFT') return null;
  // Quy định PAKD đang chặn trình duyệt: nói việc phải làm, không hứa "được duyệt ngay".
  const blocker = detail.businessPlanGate?.blocker;
  const blocked = blocker ? (
    <Callout
      tone="warning"
      role="status"
      title="Chưa trình duyệt được báo giá"
      actions={
        onOpenBusinessPlan ? (
          <button type="button" className={styles.buttonGhost} onClick={onOpenBusinessPlan}>
            {OPEN_BUSINESS_PLAN_LABEL}
          </button>
        ) : undefined
      }
    >
      {blocker}
    </Callout>
  ) : null;
  // Có luồng duyệt Hoạt động thì luồng quyết định ai duyệt (kể cả khi không vượt ngưỡng): báo rõ để người lập biết trước.
  if (detail.approvalFlow) {
    return (
      <>
        {blocked}
        <Callout tone="info" role="status" title={`Báo giá sẽ được duyệt theo quy trình “${detail.approvalFlow.name}”.`}>
          Người duyệt do quy trình quyết định theo điều kiện của báo giá.
        </Callout>
      </>
    );
  }
  if (blocked) return blocked;
  if (!detail.approvalCheck) return null;
  // Chưa có luồng Hoạt động thì máy chủ duyệt thẳng khi quản trị viên tenant trình, dù có lý do cần duyệt.
  return detail.approvalCheck.length ? (
    <Callout
      tone="warning"
      role="status"
      title={
        capabilities.isTenantAdmin
          ? 'Bạn là quản trị viên nên báo giá được duyệt ngay khi trình. Người khác sẽ phải chờ duyệt vì:'
          : 'Báo giá này cần duyệt khi gửi:'
      }
    >
      <ul className={local.reasonList}>
        {detail.approvalCheck.map((reason) => (
          <li key={`${reason.code}-${reason.message}`}>{reason.message}</li>
        ))}
      </ul>
    </Callout>
  ) : (
    <Callout tone="success">Không vượt ngưỡng duyệt: gửi duyệt sẽ được duyệt ngay.</Callout>
  );
}

/** `id` của khung tab Phương án kinh doanh trên màn báo giá, để cuộn tới. */
export const BUSINESS_PLAN_SECTION_ID = 'quote-section-business-plan';

export const OPEN_BUSINESS_PLAN_LABEL = 'Mở Phương án kinh doanh';

/** Đường dẫn CRM đang mở làm `returnTo`, để Quy trình duyệt xong quay lại đúng màn báo giá này. */
function currentReturnPath(quoteId: string): string {
  const hash = typeof window === 'undefined' ? '' : window.location.hash;
  return crmReturnPath(hash, `#quotes/${quoteId}`);
}

/** "Nguyễn Văn A · 12/11/2026 09:30"; thiếu phần nào thì bỏ phần đó. */
function submittedText(name: string | undefined, at: string | null | undefined): string | undefined {
  const parts = [name, at ? formatDateTime(at) : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}

/** Đang chờ ai duyệt PAKD: chính người xem trên Quy trình, hồ sơ đang tạo, hoặc người có quyền duyệt. */
function planWaitingOn(mine: CrmTaskApprovalTarget | null, href: string | undefined): string {
  if (href) return `Bạn, trên Quy trình${mine?.procedureInstanceCode ? ` (hồ sơ ${mine.procedureInstanceCode})` : ''}`;
  if (mine?.mode === 'PROCEDURE') return 'Hồ sơ Quy trình đang được tạo; vui lòng tải lại sau ít phút.';
  return 'Người có quyền duyệt báo giá';
}

export type QuoteDecision = 'approve' | 'reject';

/**
 * Khối duyệt của màn báo giá, đặt ngay dưới đầu trang (cùng chỗ với mọi màn CRM khác): một `ApprovalPanel` cho báo giá
 * đang chờ duyệt (hoặc vừa bị từ chối) và một cho phương án kinh doanh (PAKD) đang chờ duyệt (hoặc vừa bị từ chối).
 * Duyệt qua Quy trình thì có nút sang hồ sơ (Quy trình tự quay về màn này); người không duyệt được chỉ thấy đang chờ ai.
 *
 * `onDecideQuote` gửi quyết định báo giá và ném lỗi (câu cho người dùng) để khối giữ ý kiến đang nhập. PAKD gọi API ngay
 * tại đây với `version` của PAKD; xung đột (409) hoặc PAKD đang ở Quy trình thì tải lại báo giá (`onReload`).
 */
export function QuoteApprovalPanels({
  detail,
  waiting,
  canDecideQuote,
  onDecideQuote,
  onReload,
  onOpenBusinessPlan,
}: {
  detail: QuoteDetail;
  /** Người đang phải duyệt báo giá; rỗng thì hiện câu chung. */
  waiting?: ApprovalWaiting | null;
  /** Người xem được duyệt trực tiếp báo giá này (theo `quoteActions`). */
  canDecideQuote: boolean;
  onDecideQuote: (decision: QuoteDecision, comment: string) => Promise<void>;
  /** Tải lại báo giá; `decided` khi người xem vừa tự ghi quyết định và đã được báo kết quả. */
  onReload: (decided?: boolean) => void;
  /** Sang tab Phương án kinh doanh và cuộn tới. */
  onOpenBusinessPlan?: () => void;
}) {
  const { capabilities, people, currentUserId } = useCrm();
  const nameOf = (userId: string | null | undefined) => (userId ? personName(people, userId) : undefined);
  const version = detail.version;
  const isCurrent = version.versionNo === detail.currentVersion;
  const awaiting = detail.awaitingMyApproval ?? null;
  const names = waitingNames(waiting, people);
  const planWaiting = useBusinessPlanApprovalWaiting(detail);
  const planProgress = useBusinessPlanApprovalProgress(detail);
  const planNames = waitingNames(planWaiting, people);
  const panels: ReactNode[] = [];

  // Báo giá.
  if (isCurrent && (version.status === 'PENDING' || (version.status === 'REJECTED' && version.decisionReason))) {
    const mine = awaiting?.subject === 'QUOTE' ? awaiting : null;
    const href = procedureHrefOf(mine, currentReturnPath(detail.id));
    const creating = mine?.mode === 'PROCEDURE' && !href;
    const pending = version.status === 'PENDING';
    const facts = [
      { label: 'Tổng cộng', value: formatMoney(version.totals.totalAmount) },
      ...(version.costHidden || version.totals.marginPercent === null
        ? []
        : [{ label: 'Biên lợi nhuận', value: formatPercent(version.totals.marginPercent) }]),
      { label: 'Chiết khấu', value: formatPercent(version.totals.discountPercent) },
    ];
    const subject = `Báo giá phiên bản ${version.versionNo}`;
    panels.push(
      pending && href && mine?.procedureInstanceId ? (
        <ProcedureQuoteApproval
          key="quote"
          instanceId={mine.procedureInstanceId}
          procedureHref={href}
          subject={subject}
          submitted={submittedText(nameOf(version.submittedBy), version.submittedAt)}
          waitingOn={`Bạn, trên Quy trình${mine.procedureInstanceCode ? ` (hồ sơ ${mine.procedureInstanceCode})` : ''}`}
          reasons={version.approvalReasons.map((reason) => reason.message)}
          facts={facts}
          approveLabel="Duyệt báo giá"
          rejectLabel="Từ chối duyệt"
          onDecided={() => onReload(true)}
          onStale={() => onReload()}
          // Mở được chỉ vì đến lượt duyệt (ngoài phạm vi): không dẫn sang phân hệ Quy trình mà họ có thể không vào được.
          hideProcedureLink={detail.approverOnly}
        />
      ) : (
      <ApprovalPanel
        key="quote"
        subject={subject}
        state={pending ? 'pending' : 'rejected'}
        canDecide={Boolean(href) || (canDecideQuote && !creating)}
        procedureHref={href}
        submitted={submittedText(nameOf(version.submittedBy), version.submittedAt)}
        waitingOn={
          href
            ? `Bạn, trên Quy trình${mine?.procedureInstanceCode ? ` (hồ sơ ${mine.procedureInstanceCode})` : ''}`
            : creating
              ? 'Hồ sơ Quy trình đang được tạo; vui lòng tải lại sau ít phút.'
              : waiting && names
                ? <ApprovalWaitingText waiting={waiting} names={names} />
                : procedureStatusText(detail.procedure) ?? 'Người có quyền duyệt báo giá'
        }
        reasons={
          pending
            ? version.approvalReasons.map((reason) => reason.message)
            : [`${nameOf(version.rejectedBy) ?? 'Người duyệt'}: ${version.decisionReason}`]
        }
        facts={facts}
        approveLabel="Duyệt báo giá"
        rejectLabel="Từ chối duyệt"
        onApprove={canDecideQuote ? (comment) => onDecideQuote('approve', comment) : undefined}
        onReject={canDecideQuote ? (comment) => onDecideQuote('reject', comment) : undefined}
      />
      ),
    );
  }

  // Phương án kinh doanh (PAKD) của phiên bản đang xem.
  const plan = detail.businessPlan;
  const planMine = awaiting?.subject === 'BUSINESS_PLAN' ? awaiting : null;
  if (plan && (plan.status === 'PENDING' || (plan.status === 'REJECTED' && plan.decisionReason))) {
    const pending = plan.status === 'PENDING';
    const viaProcedure = planMine?.mode === 'PROCEDURE';
    const href = procedureHrefOf(planMine, currentReturnPath(detail.id));
    const direct = !viaProcedure && planWaiting?.source !== 'PROCEDURE' && planActions(plan, capabilities, currentUserId).includes('approve');
    async function decide(action: QuoteDecision, comment: string) {
      if (!plan) return;
      try {
        await businessPlanAction(detail.id, version.versionNo, action, { version: plan.version, reason: comment || undefined });
        toast.success(action === 'approve' ? 'Đã duyệt phương án kinh doanh.' : 'Đã từ chối phương án kinh doanh.');
        onReload(true);
      } catch (cause) {
        // Có người sửa trước, hoặc PAKD đang duyệt qua Quy trình: tải lại báo giá để thấy bản mới, nút Duyệt trên Quy trình.
        if (isPlanConflict(cause) || isPlanInProcedure(cause)) onReload();
        throw new Error(planConflictMessage(cause, 'Không thực hiện được thao tác.'));
      }
    }
    const figures = plan.figures;
    panels.push(
      <ApprovalPanel
        key="plan"
        subject={`Phương án kinh doanh phiên bản ${plan.quoteVersionNo}`}
        state={pending ? 'pending' : 'rejected'}
        canDecide={Boolean(href) || direct}
        procedureHref={viaProcedure ? href : undefined}
        submitted={submittedText(nameOf(plan.submittedBy), plan.submittedAt)}
        waitingOn={
          !planMine && planWaiting && planNames ? <ApprovalWaitingText waiting={planWaiting} names={planNames} /> : planWaitingOn(planMine, href)
        }
        reasons={
          pending
            ? planReasons([...(detail.approvalCheck ?? []), ...version.approvalReasons]).map((reason) => reason.message)
            : [`${nameOf(plan.decidedBy) ?? 'Người duyệt'}: ${plan.decisionReason}`]
        }
        facts={[
          { label: 'Doanh thu', value: formatMoney(plan.visibleFigures.revenue) },
          ...(plan.costVisible && figures
            ? [
                { label: 'Lợi nhuận', value: formatMoney(figures.profit) },
                ...(figures.marginPercent === null ? [] : [{ label: 'Tỷ suất', value: formatPercent(figures.marginPercent) }]),
              ]
            : []),
        ]}
        approveLabel="Duyệt phương án"
        rejectLabel="Từ chối phương án"
        onApprove={direct ? (comment) => decide('approve', comment) : undefined}
        onReject={direct ? (comment) => decide('reject', comment) : undefined}
        extra={
          onOpenBusinessPlan ? (
            <button type="button" className={styles.buttonGhost} onClick={onOpenBusinessPlan}>
              {OPEN_BUSINESS_PLAN_LABEL}
            </button>
          ) : undefined
        }
      />,
    );
  } else if (planMine && !plan) {
    // PAKD trình riêng chờ người xem duyệt nhưng chưa tải được PAKD của phiên bản này: vẫn báo và dẫn tới khối PAKD.
    const href = procedureHrefOf(planMine, currentReturnPath(detail.id));
    panels.push(
      <ApprovalPanel
        key="plan"
        subject="Phương án kinh doanh"
        state="pending"
        canDecide={Boolean(href)}
        procedureHref={href}
        waitingOn={planMine.mode === 'PROCEDURE' ? planWaitingOn(planMine, href) : 'Bạn, ở khối Phương án kinh doanh'}
        extra={
          onOpenBusinessPlan ? (
            <button type="button" className={styles.buttonGhost} onClick={onOpenBusinessPlan}>
              {OPEN_BUSINESS_PLAN_LABEL}
            </button>
          ) : undefined
        }
      />,
    );
  }

  if (planProgress?.steps.length) {
    panels.push(<ApprovalProgressStrip key="plan-progress" progress={withCurrentAssignee(planProgress, planNames?.short)} />);
  }

  if (!panels.length) return null;
  return (
    <div className={local.approvals} aria-label="Duyệt">
      {panels}
    </div>
  );
}

/** Lịch sử duyệt (mới nhất ở trên) và nhật ký mọi thao tác của báo giá. */
export function QuoteHistory({ detail, waiting }: { detail: QuoteDetail; waiting?: ApprovalWaiting | null }) {
  const { people } = useCrm();
  const nameOf = (userId: string | null | undefined) => personName(people, userId);
  const approvals = approvalFlowEntries(detail, nameOf, formatDateTime, waitingNames(waiting, people)?.short);
  const log = [...detail.history].reverse().map((entry) => historyFlowEntry(entry, nameOf, formatDateTime));
  return (
    <div className={local.historyGrid}>
      <section aria-label="Lịch sử duyệt" className={local.historyColumn}>
        <h3 className={local.blockTitle}>Lịch sử duyệt</h3>
        {approvals.length ? <FlowList entries={approvals} aria-label="Các lần duyệt" /> : <EmptyState compact title="Chưa gửi duyệt" />}
      </section>
      <section aria-label="Nhật ký" className={local.historyColumn}>
        <h3 className={local.blockTitle}>Nhật ký</h3>
        {log.length ? <FlowList entries={log} aria-label="Nhật ký báo giá" /> : <EmptyState compact title="Chưa có thao tác nào" />}
      </section>
    </div>
  );
}

/** Hộp ghi lý do bắt buộc cho một thao tác trên báo giá; lỗi gửi giữ hộp mở để sửa. */
function QuoteReasonDialog({
  detail,
  title,
  submitLabel,
  danger,
  children,
  onClose,
  onConfirm,
}: {
  detail: QuoteDetail;
  title: string;
  submitLabel: string;
  danger?: boolean;
  children?: ReactNode;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function save() {
    if (!reason.trim()) return setError('Vui lòng ghi lý do.');
    setSaving(true);
    try {
      await onConfirm(reason.trim());
    } finally {
      setSaving(false);
    }
  }
  return (
    <CrmDialog
      open
      danger={danger}
      title={title}
      subtitle={`Phiên bản ${detail.version.versionNo} · ${detail.customerName} · ${formatMoney(detail.version.totals.totalAmount)}`}
      submitLabel={submitLabel}
      submitting={saving}
      dirty={Boolean(reason.trim())}
      error={error}
      onClose={onClose}
      onSubmit={() => void save()}
    >
      {children}
      <Field label="Lý do" required wide>
        <textarea
          className={styles.textarea}
          rows={4}
          maxLength={2000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
    </CrmDialog>
  );
}

type QuoteReasonProps = { detail: QuoteDetail; onClose: () => void; onConfirm: (reason: string) => Promise<void> };

/** Khách từ chối báo giá. Duyệt, từ chối duyệt không dùng hộp này mà dùng khối duyệt dưới đầu trang. */
export function DeclineDialog(props: QuoteReasonProps) {
  return <QuoteReasonDialog {...props} danger title="Khách từ chối báo giá" submitLabel="Ghi nhận khách từ chối" />;
}

/** Hoàn tác "Khách chấp nhận" hoặc "Khách từ chối" bấm nhầm: đưa báo giá về Gửi khách. */
export function ReopenDialog({ expired, ...props }: QuoteReasonProps & { /** Hạn hiệu lực đã qua. */ expired: boolean }) {
  return (
    <QuoteReasonDialog {...props} title="Hoàn tác phản hồi của khách" submitLabel="Hoàn tác">
      <p>
        Báo giá trở lại trạng thái &quot;{QUOTE_STATUS_LABELS.SENT}&quot;; ngày gửi và bản đã gửi khách giữ nguyên.
      </p>
      {expired ? (
        <Callout tone="warning" title="Báo giá đã quá hạn hiệu lực">
          Sau khi hoàn tác, hệ thống sẽ tự chuyển báo giá sang Hết hạn và không ghi nhận khách chấp nhận lại được.
        </Callout>
      ) : null}
    </QuoteReasonDialog>
  );
}
