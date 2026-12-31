'use client';

import { CREDIT_REQUEST_STATUS_LABELS, type SalesOrderDetail } from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { Wallet } from 'lucide-react';
import { StatusPill } from '../components/crm-ui';
import { decideOrderCredit, errorMessage } from '../crm-api';
import { useCrm } from '../crm-context';
import { creditFlow } from '../orders/fulfillment-steps';
import { TotalRow, Totals } from '../orders/fulfillment-ui';
import local from '../orders/fulfillment.module.scss';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import { ApprovalPanel, Card, FlowList, formatDisplayDate } from '../ui';

/**
 * Khối duyệt vượt hạn mức công nợ (D5) ngay dưới đầu trang và thanh bước của đơn: đơn đang chờ duyệt thì hiện dư nợ,
 * giá trị đơn, hạn mức, lý do; người duyệt trực tiếp trong Bán hàng có Duyệt / Từ chối cạnh nhau và một ô ý kiến (từ
 * chối bắt buộc lý do, đơn về Nháp). Duyệt qua Quy trình thì chỉ báo đang chờ hồ sơ nào. Đơn về Nháp sau khi bị từ chối
 * thì khối hiện lý do từ chối cho người lập.
 *
 * `onDecided` nhận đơn mới sau khi duyệt hoặc từ chối; lỗi hiện ngay trong khối.
 */
export function OrderCreditCallout({ detail, onDecided }: { detail: SalesOrderDetail; onDecided: (next: SalesOrderDetail) => void }) {
  const { capabilities, people } = useCrm();
  const credit = detail.creditRequest;
  if (!credit) return null;
  const pending = credit.status === 'PENDING' && detail.status === 'CREDIT_PENDING';
  const rejected = credit.status === 'REJECTED' && detail.status === 'DRAFT';
  if (!pending && !rejected) return null;
  const canDecide = credit.mode === 'DIRECT' && (capabilities.isTenantAdmin || capabilities.canApproveOrderCredit === true);
  async function decide(decision: 'approve' | 'reject', comment: string) {
    try {
      const next = await decideOrderCredit(detail.id, decision, decision === 'reject' || comment ? { reason: comment } : {});
      onDecided(next);
      toast.success(decision === 'approve' ? 'Đã duyệt vượt hạn mức; đơn được xác nhận và gửi phiếu yêu cầu xuất sang Kho.' : 'Đã từ chối; đơn về Nháp.');
    } catch (cause) {
      throw new Error(errorMessage(cause, 'Không thực hiện được thao tác.'));
    }
  }
  const reasons = pending
    ? [
        credit.message ??
          `Dư nợ ${formatMoney(credit.balance)} cộng giá trị đơn ${formatMoney(credit.orderAmount)} vượt hạn mức ${formatMoney(credit.creditLimit)}.`,
      ]
    : [`${credit.decidedBy ? personName(people, credit.decidedBy) : 'Người duyệt'}: ${credit.decisionNote || 'Từ chối duyệt vượt hạn mức.'}`];
  return (
    <ApprovalPanel
      subject="Vượt hạn mức công nợ"
      state={pending ? 'pending' : 'rejected'}
      canDecide={canDecide}
      submitted={`Hệ thống · ${formatDisplayDate(credit.createdAt, true)}`}
      waitingOn={
        credit.mode === 'PROCEDURE'
          ? `Quy trình${credit.procedureInstanceCode ? `, hồ sơ ${credit.procedureInstanceCode}` : ' (đang tạo hồ sơ)'}`
          : 'Người có quyền duyệt công nợ'
      }
      reasons={reasons}
      facts={[
        { label: 'Dư nợ', value: formatMoney(credit.balance) },
        { label: 'Giá trị đơn', value: formatMoney(credit.orderAmount) },
        { label: 'Hạn mức', value: formatMoney(credit.creditLimit) },
      ]}
      approveLabel="Duyệt vượt hạn mức"
      onApprove={canDecide ? (comment) => decide('approve', comment) : undefined}
      onReject={canDecide ? (comment) => decide('reject', comment) : undefined}
    />
  );
}

/**
 * Thẻ công nợ của đơn ở cột tóm tắt (T5-11): đã ghi nợ, đã thu, điều chỉnh, còn phải thu theo sổ; luồng duyệt vượt
 * hạn mức gần nhất. Không có số liệu và chưa từng xin duyệt thì không hiện.
 */
export function OrderReceivableCard({ detail, onOpenReceivables }: { detail: SalesOrderDetail; onOpenReceivables?: (customerId: string) => void }) {
  const { people } = useCrm();
  const balance = detail.receivable;
  const credit = detail.creditRequest;
  const hasBalance = Boolean(balance && (balance.debited || balance.collected || balance.adjusted));
  if (!hasBalance && !credit) return null;
  return (
    <Card
      title="Công nợ của đơn"
      icon={<Wallet size={15} />}
      extra={
        onOpenReceivables ? (
          <button type="button" className={styles.linkButton} onClick={() => onOpenReceivables(detail.customerId)}>
            Sổ công nợ khách
          </button>
        ) : undefined
      }
    >
      {balance && hasBalance ? (
        <Totals aria-label="Công nợ của đơn">
          <TotalRow label="Đã ghi nợ">{formatMoney(balance.debited)}</TotalRow>
          <TotalRow label="Đã thu (đã ghi sổ)" tone="success">
            {formatMoney(balance.collected)}
          </TotalRow>
          {balance.adjusted ? <TotalRow label="Điều chỉnh, đảo">{formatMoney(balance.adjusted)}</TotalRow> : null}
          <TotalRow label="Còn phải thu" grand tone={balance.outstanding > 0 ? 'danger' : undefined}>
            {formatMoney(balance.outstanding)}
          </TotalRow>
        </Totals>
      ) : null}
      {credit ? (
        <section aria-label="Duyệt vượt hạn mức">
          <p className={local.sectionLead}>
            Duyệt vượt hạn mức <StatusPill tone={credit.status === 'PENDING' ? 'warning' : credit.status === 'APPROVED' ? 'success' : 'neutral'}>{CREDIT_REQUEST_STATUS_LABELS[credit.status]}</StatusPill>
          </p>
          <FlowList
            aria-label="Luồng duyệt vượt hạn mức"
            entries={creditFlow(credit, (userId) => personName(people, userId), (at) => formatDisplayDate(at, true))}
          />
        </section>
      ) : null}
    </Card>
  );
}
