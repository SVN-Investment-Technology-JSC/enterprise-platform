'use client';

import { OBJECT_APPROVAL_STATUS_LABELS, procedureInstanceHref, type ApprovalObjectKind, type ObjectApprovalInfo } from '@enterprise-platform/contracts-crm';
import { ExternalLink, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { crmReturnPath, PROCEDURE_ACTION_LABEL } from '../tasks/tasks.model';
import { Callout, ConfirmDecision } from '../ui';
import { ObjectApprovalFlowProgress } from './approval-flow-progress';
import { ApprovalWaitingText, useObjectApprovalWaiting, waitingNames } from './approval-waiting';

/** Xác nhận bị chặn: đang chờ duyệt, hoặc có luồng Hoạt động mà chưa duyệt xong. */
export function approvalBlocksConfirm(approval: ObjectApprovalInfo | null | undefined): boolean {
  if (!approval) return false;
  return approval.status === 'PENDING' || (approval.required && approval.status !== 'APPROVED');
}

const TONE = { NONE: 'info', PENDING: 'warning', APPROVED: 'success', REJECTED: 'danger' } as const;

/**
 * Khối duyệt ở chi tiết hợp đồng, đơn bán: trạng thái (Chờ duyệt / Đã duyệt / Bị từ chối), lý do từ chối, nút Trình duyệt và
 * Thu hồi, kèm thanh tiến trình các bước. Chỉ hiện khi đối tượng có luồng duyệt Hoạt động hoặc đã từng trình.
 */
export function ObjectApprovalCard({
  kind,
  id,
  approval,
  canWrite,
  busy,
  submitBlocker,
  onSubmit,
  onWithdraw,
}: {
  kind: ApprovalObjectKind;
  id: string;
  approval: ObjectApprovalInfo | null | undefined;
  canWrite: boolean;
  busy: boolean;
  /** Vì sao chưa trình duyệt được: khoá nút Trình duyệt và hiện câu này. */
  submitBlocker?: string;
  /** Chỉ gọi sau khi người dùng đồng ý ở hộp xác nhận; ném lỗi thì hộp giữ mở. */
  onSubmit: () => void | Promise<unknown>;
  onWithdraw: () => void | Promise<unknown>;
}) {
  const [asking, setAsking] = useState<'submit' | 'withdraw'>();
  const { people } = useCrm();
  const waiting = useObjectApprovalWaiting(kind, id, approval);
  const names = waitingNames(waiting, people);
  if (!approval) return null;
  const noun = kind === 'CONTRACT' ? 'hợp đồng' : 'đơn';
  const flow = approval.flowName ? `“${approval.flowName}”` : 'duyệt';
  // Chính người xem được Quy trình giao duyệt: dẫn thẳng sang hồ sơ, duyệt xong Quy trình quay về đây.
  const hash = typeof window === 'undefined' ? '' : window.location.hash;
  const approveHref =
    waiting?.awaitingMe && approval.instanceId
      ? procedureInstanceHref(approval.instanceId, crmReturnPath(hash, `#${kind === 'CONTRACT' ? 'contracts' : 'orders'}/${id}`))
      : undefined;
  const title =
    approval.status === 'PENDING'
      ? `${approveHref ? 'Chờ bạn duyệt' : OBJECT_APPROVAL_STATUS_LABELS.PENDING}: ${noun} đang được duyệt theo quy trình ${flow}`
      : approval.status === 'APPROVED'
        ? `${OBJECT_APPROVAL_STATUS_LABELS.APPROVED} theo quy trình ${flow}`
        : approval.status === 'REJECTED'
          ? `${OBJECT_APPROVAL_STATUS_LABELS.REJECTED}${approval.reason ? `: ${approval.reason}` : ''}`
          : `Cần trình duyệt trước khi xác nhận ${noun} (quy trình ${flow})`;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Callout
        tone={TONE[approval.status]}
        role="status"
        title={title}
        actions={
          <>
            {approval.canSubmit ? (
              <button type="button" className={styles.buttonPrimary} disabled={busy || !!submitBlocker} onClick={() => setAsking('submit')}>
                Trình duyệt
              </button>
            ) : null}
            {approveHref ? (
              <a className={styles.buttonPrimary} href={approveHref}>
                <ExternalLink size={14} aria-hidden /> {PROCEDURE_ACTION_LABEL}
              </a>
            ) : null}
            {approval.status === 'PENDING' && canWrite ? (
              <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => setAsking('withdraw')}>
                <Undo2 size={14} /> Thu hồi
              </button>
            ) : null}
          </>
        }
      >
        {waiting && names ? (
          <p style={{ margin: 0 }}>
            Đang chờ: <ApprovalWaitingText waiting={waiting} names={names} />.
          </p>
        ) : null}
        {approval.canSubmit && submitBlocker ? <p style={{ margin: 0 }}>{submitBlocker}</p> : null}
        {approval.status === 'REJECTED'
          ? `Sửa ${noun} rồi trình duyệt lại.`
          : approval.status === 'PENDING'
            ? [approval.instanceCode ? `Hồ sơ ${approval.instanceCode}.` : '', canWrite ? `Thu hồi lần trình duyệt để sửa ${noun}.` : ''].filter(Boolean).join(' ') || undefined
            : undefined}
      </Callout>
      <ObjectApprovalFlowProgress kind={kind} id={id} instanceId={approval.instanceId} status={approval.status} assignee={names?.short} />
      {asking === 'submit' ? (
        <ConfirmDecision title={`Trình duyệt ${noun}?`} confirmLabel="Đồng ý trình duyệt" onClose={() => setAsking(undefined)} onConfirm={onSubmit}>
          <p className={styles.muted}>
            Gửi {noun} đi duyệt theo quy trình {flow}. Trong lúc chờ duyệt không sửa được {noun}.
          </p>
        </ConfirmDecision>
      ) : null}
      {asking === 'withdraw' ? (
        <ConfirmDecision title="Thu hồi lần trình duyệt?" confirmLabel="Đồng ý thu hồi" danger onClose={() => setAsking(undefined)} onConfirm={onWithdraw}>
          <p className={styles.muted}>Người duyệt không xử lý được nữa. Sửa {noun} xong thì trình duyệt lại.</p>
        </ConfirmDecision>
      ) : null}
    </div>
  );
}
