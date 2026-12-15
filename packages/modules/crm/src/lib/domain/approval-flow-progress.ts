import type { ApprovalProgress, ApprovalProgressState, ApprovalProgressStep } from '@enterprise-platform/contracts-crm';

/** Tiến trình một hồ sơ (`GET /v1/internal/instances/:id/step-overview`), chỉ phần Bán hàng dùng. */
export interface ProcedureStepOverview {
  readonly instanceCode: string;
  readonly definitionId?: string;
  readonly definitionName?: string;
  readonly status: string;
  readonly currentStepId?: string;
  readonly steps: readonly {
    readonly id: string;
    readonly name: string;
    readonly order: number;
    readonly status: string;
    readonly roleStage: string | null;
    readonly assigneeLabel: string;
  }[];
  readonly gateways?: readonly {
    readonly id: string;
    readonly afterStepId: string;
    readonly chosenBranchId?: string;
    readonly branches: readonly { readonly id: string; readonly label: string; readonly isDefault: boolean; readonly stepIds: readonly string[] }[];
  }[];
}

const STATE_OF_STEP: Readonly<Record<string, ApprovalProgressState>> = {
  completed: 'done',
  active: 'current',
  ready: 'current',
  pending: 'waiting',
  returned: 'waiting',
  rejected: 'rejected',
  skipped: 'skipped',
  cancelled: 'skipped',
};

/**
 * Thanh tiến trình duyệt gọn từ các bước của hồ sơ Quy trình: bỏ bước đầu (người lập gửi duyệt), chỉ giữ các bước nằm
 * trên đường đi thật (bước trục chính và bước của nhánh điều kiện đã chọn). Điểm rẽ chưa tới thì chưa biết nhánh nào nên
 * chưa liệt kê bước của nhánh; hồ sơ đã hoàn thành thì bước chưa làm (nhánh không chọn) không hiện.
 */
export function buildApprovalProgress(overview: ProcedureStepOverview, flowName: string): ApprovalProgress {
  const ordered = [...overview.steps].sort((left, right) => left.order - right.order);
  const first = ordered[0];
  const branchOf = new Map<string, { gatewayId: string; branchId: string; label: string }>();
  const chosenLabels: string[] = [];
  for (const gateway of overview.gateways ?? []) {
    for (const branch of gateway.branches) {
      for (const stepId of branch.stepIds) branchOf.set(stepId, { gatewayId: gateway.id, branchId: branch.id, label: branch.label });
    }
    const chosen = gateway.branches.find((branch) => branch.id === gateway.chosenBranchId);
    if (chosen) chosenLabels.push(chosen.isDefault ? 'Còn lại' : chosen.label);
  }
  const chosenByGateway = new Map((overview.gateways ?? []).map((gateway) => [gateway.id, gateway.chosenBranchId]));
  const steps: ApprovalProgressStep[] = [];
  for (const step of ordered) {
    if (first && step.id === first.id) continue;
    const branch = branchOf.get(step.id);
    if (branch && chosenByGateway.get(branch.gatewayId) !== branch.branchId) continue;
    steps.push({
      name: step.name,
      assignee: step.assigneeLabel ?? '',
      state: STATE_OF_STEP[step.status] ?? 'waiting',
    });
  }
  return {
    flowName,
    instanceCode: overview.instanceCode,
    status: overview.status,
    steps,
    branchLabel: chosenLabels.length ? chosenLabels.join(' · ') : null,
  };
}
