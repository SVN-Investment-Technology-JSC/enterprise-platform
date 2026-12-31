import type { MaterialProposal } from '@enterprise-platform/contracts-inventory';

export interface ProposalApprovalActions {
  readonly submit: boolean;
  readonly withdraw: boolean;
  readonly approve: boolean;
}

/**
 * Nút duyệt nào hiện cho một đề xuất vật tư. Máy chủ tính sẵn `canApprove` và `canWithdraw` theo người đang xem,
 * và luôn để `canApprove` là false khi duyệt theo quy trình (người duyệt làm ở Quy trình), nên không hiện nút Duyệt
 * hay Từ chối tại Kho ở chế độ đó.
 */
export function proposalApprovalActions(proposal: MaterialProposal, canWrite: boolean): ProposalApprovalActions {
  const approval = proposal.approval;
  const pending = proposal.status === 'PENDING_APPROVAL';
  const reopenable = pending && approval?.mode === 'PROCEDURE' && !approval.procedure;
  return {
    submit: canWrite && (proposal.status === 'REJECTED' || reopenable),
    withdraw: pending && Boolean(approval?.canWithdraw),
    approve: pending && Boolean(approval?.canApprove),
  };
}
