'use client';

import { CheckCircle2, Clock, ExternalLink, ShieldCheck, XCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import buttons from '../sales.module.scss';
import { ConfirmDecision } from './confirm-decision';
import styles from './approval.module.scss';

export type ApprovalState = 'pending' | 'approved' | 'rejected';

export interface ApprovalPanelProps {
  /** Việc cần duyệt: "Báo giá BG-0012 v2", "Vượt hạn mức tín dụng", "Phương án thầu". */
  readonly subject: string;
  readonly state: ApprovalState;
  /** Người xem có quyền ra quyết định ngay ở đây. */
  readonly canDecide: boolean;
  /** Ai trình, lúc nào ("Nguyễn Văn A · 12/11/2026 09:30"). */
  readonly submitted?: ReactNode;
  /** Đang chờ ai (khi người xem không duyệt được): "Trưởng phòng kinh doanh". */
  readonly waitingOn?: ReactNode;
  /** Lý do cần duyệt hoặc lý do bị từ chối. */
  readonly reasons?: readonly ReactNode[];
  /** Số liệu chính để quyết: tổng tiền, biên lợi nhuận, dư nợ... (nhãn: giá trị). */
  readonly facts?: readonly { readonly label: string; readonly value: ReactNode }[];
  /** Duyệt qua Quy trình: không duyệt tại đây, có nút mở hồ sơ Quy trình. */
  readonly procedureHref?: string;
  /** Câu giải thích vì sao chưa làm được hết tại đây. */
  readonly note?: ReactNode;
  /** Nhãn hai nút; mặc định "Duyệt" / "Từ chối". */
  readonly approveLabel?: string;
  readonly rejectLabel?: string;
  /**
   * Định danh của việc đang quyết (ví dụ bước, vai trò của hồ sơ). Đổi trong lúc hộp xác nhận đang mở thì không gửi, người
   * dùng phải đóng hộp và bấm lại.
   */
  readonly decisionKey?: string;
  /** Ý kiến khi duyệt có bắt buộc không (mặc định không). Từ chối luôn bắt buộc lý do. */
  readonly commentRequiredOnApprove?: boolean;
  readonly onApprove?: (comment: string) => Promise<void> | void;
  readonly onReject?: (reason: string) => Promise<void> | void;
  /** Nút phụ cạnh hai nút quyết (ví dụ "Xem phương án kinh doanh"). */
  readonly extra?: ReactNode;
  /** Gọn một dòng (dùng trong danh sách Chờ duyệt). */
  readonly compact?: boolean;
}

const STATE_TEXT: Record<ApprovalState, string> = {
  pending: 'Đang chờ duyệt',
  approved: 'Đã duyệt',
  rejected: 'Bị từ chối',
};

/**
 * Khối duyệt dùng chung cho mọi loại duyệt của CRM (báo giá, phương án kinh doanh, phương án thầu, vượt hạn mức,
 * điều chỉnh công nợ): cùng vị trí (ngay dưới đầu trang chi tiết), cùng bố cục, cùng hai nút Duyệt / Từ chối đặt cạnh
 * nhau và một ô ý kiến. Từ chối bắt buộc ghi lý do. Bấm nút chỉ mở hộp xác nhận, đồng ý mới gửi quyết định. Người không có
 * quyền chỉ thấy đang chờ ai.
 */
export function ApprovalPanel({
  subject,
  state,
  canDecide,
  submitted,
  waitingOn,
  reasons = [],
  facts = [],
  procedureHref,
  note,
  approveLabel = 'Duyệt',
  rejectLabel = 'Từ chối',
  commentRequiredOnApprove = false,
  onApprove,
  onReject,
  extra,
  compact = false,
  decisionKey,
}: ApprovalPanelProps) {
  const [comment, setComment] = useState('');
  /** Quyết định đang chờ xác nhận: việc gì, ý kiến nào, lúc bấm đang quyết cái gì. */
  const [asking, setAsking] = useState<{ kind: 'approve' | 'reject'; text: string; key?: string }>();
  const [error, setError] = useState<string>();
  const decidable = state === 'pending' && canDecide && !procedureHref && Boolean(onApprove || onReject);
  // Đến lượt người xem duyệt: duyệt ngay tại đây, hoặc (duyệt qua Quy trình) mở hồ sơ Quy trình để duyệt.
  const mine = state === 'pending' && canDecide && (decidable || Boolean(procedureHref));

  function ask(kind: 'approve' | 'reject') {
    const text = comment.trim();
    if (kind === 'reject' && !text) return setError('Ghi lý do từ chối để người trình biết cần sửa gì.');
    if (kind === 'approve' && commentRequiredOnApprove && !text) return setError('Ghi ý kiến duyệt.');
    setError(undefined);
    setAsking({ kind, text, key: decisionKey });
  }

  async function send() {
    if (!asking) return;
    const handler = asking.kind === 'approve' ? onApprove : onReject;
    if (asking.key !== decisionKey || !handler) throw new Error('Việc cần duyệt đã thay đổi. Đóng hộp này, xem lại rồi bấm lại.');
    await handler(asking.text);
    setComment('');
  }

  const verb = (asking?.kind === 'reject' ? rejectLabel : approveLabel).toLocaleLowerCase('vi-VN');

  const icon =
    state === 'approved' ? <CheckCircle2 size={18} /> : state === 'rejected' ? <XCircle size={18} /> : mine ? <ShieldCheck size={18} /> : <Clock size={18} />;
  const heading =
    state !== 'pending' ? `${subject}: ${STATE_TEXT[state].toLowerCase()}` : mine ? `Chờ bạn duyệt: ${subject}` : `${subject}: đang chờ duyệt`;

  return (
    <section className={`${styles.panel} ${styles[`panel_${mine ? 'mine' : state}`]} ${compact ? styles.compact : ''}`} aria-label={heading}>
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          {icon}
        </span>
        <div className={styles.headText}>
          <h2 className={styles.title}>{heading}</h2>
          <p className={styles.meta}>
            {submitted ? <span>Trình: {submitted}</span> : null}
            {state === 'pending' && (!mine || procedureHref) && waitingOn ? <span>Đang chờ: {waitingOn}</span> : null}
          </p>
        </div>
        {facts.length ? (
          <dl className={styles.facts}>
            {facts.map((fact) => (
              <div key={fact.label} className={styles.fact}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      {reasons.length ? (
        <ul className={styles.reasons} aria-label={state === 'rejected' ? 'Lý do từ chối' : 'Lý do cần duyệt'}>
          {reasons.map((reason, index) => (
            <li key={index}>{reason}</li>
          ))}
        </ul>
      ) : null}
      {note && state === 'pending' ? <p className={styles.meta}>{note}</p> : null}
      {decidable ? (
        <div className={styles.decide}>
          <textarea
            className={`${buttons.textarea} ${styles.comment}`}
            rows={compact ? 1 : 2}
            maxLength={1000}
            placeholder="Ý kiến (bắt buộc khi từ chối)"
            aria-label="Ý kiến duyệt"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className={styles.actions}>
            {extra}
            {onReject ? (
              <button type="button" className={buttons.buttonDangerGhost} onClick={() => ask('reject')}>
                <XCircle size={15} /> {rejectLabel}
              </button>
            ) : null}
            {onApprove ? (
              <button type="button" className={styles.approveButton} onClick={() => ask('approve')}>
                <CheckCircle2 size={15} /> {approveLabel}
              </button>
            ) : null}
          </div>
        </div>
      ) : procedureHref && state === 'pending' ? (
        <div className={styles.actions}>
          {extra}
          <a className={buttons.buttonPrimary} href={procedureHref}>
            <ExternalLink size={15} /> {canDecide ? 'Duyệt trên Quy trình' : 'Xem hồ sơ Quy trình'}
          </a>
        </div>
      ) : extra ? (
        <div className={styles.actions}>{extra}</div>
      ) : null}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      {asking ? (
        <ConfirmDecision
          title={`Xác nhận ${verb}?`}
          subtitle={subject}
          confirmLabel={`Đồng ý ${verb}`}
          danger={asking.kind === 'reject'}
          onClose={() => setAsking(undefined)}
          onConfirm={send}
        >
          {facts.length ? (
            <dl className={styles.facts}>
              {facts.map((fact) => (
                <div key={fact.label} className={styles.fact}>
                  <dt>{fact.label}</dt>
                  <dd>{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <p className={styles.meta}>{asking.text ? `Ý kiến sẽ gửi: “${asking.text}”` : 'Gửi không kèm ý kiến.'}</p>
        </ConfirmDecision>
      ) : null}
    </section>
  );
}
