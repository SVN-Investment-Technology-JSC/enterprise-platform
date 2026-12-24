import type {
  ApprovalObjectKind,
  ApprovalWaiting,
  ApprovalWaitingApprover,
  ObjectApprovalInfo,
  QuoteDetail,
} from '@enterprise-platform/contracts-crm';
import { computeNearestSuperiorUserIds, type ReportingLineSnapshot } from '../domain/reporting-line.js';
import type { CrmActor } from './crm-actor.js';
import type { ReportingLineReader } from './organization-scope.port.js';
import type { ProcedureActionableReader, ProcedureCurrentStep } from './quote-store.port.js';

/**
 * Ai đang phải duyệt báo giá, hợp đồng, đơn bán. Tách khỏi chi tiết đối tượng để Quy trình hay Tenant Core chậm không làm
 * chậm màn chính. Người xem phải thấy được đối tượng (phạm vi kiểm khi đọc chi tiết); còn lỗi tra người thì trả rỗng, màn
 * hình giữ câu chung "Đang chờ duyệt".
 */
export class ApprovalWaitingService {
  constructor(
    private readonly quotes: { get(actor: CrmActor, id: string, versionNo?: unknown): Promise<QuoteDetail> },
    private readonly objects: Record<ApprovalObjectKind, { view(actor: CrmActor, id: string): Promise<{ approval?: ObjectApprovalInfo | null }> }>,
    private readonly procedures: Pick<ProcedureActionableReader, 'instanceStatuses' | 'actionableInstanceIds'>,
    private readonly reportingLines: ReportingLineReader,
  ) {}

  async forQuote(actor: CrmActor, id: string, versionNo?: unknown): Promise<ApprovalWaiting | null> {
    const { version, procedure } = await this.quotes.get(actor, id, versionNo);
    if (version.status !== 'PENDING') return null;
    if (procedure) return procedure.instanceId ? this.fromProcedure(actor.tenantId, procedure.instanceId) : null;
    return version.submittedBy ? this.nearestSuperior(actor.tenantId, version.submittedBy) : null;
  }

  async forObject(actor: CrmActor, kind: ApprovalObjectKind, id: string): Promise<ApprovalWaiting | null> {
    const { approval } = await this.objects[kind].view(actor, id);
    if (approval?.status !== 'PENDING' || !approval.instanceId) return null;
    const { instanceId } = approval;
    const [waiting, actionable] = await Promise.all([
      this.fromProcedure(actor.tenantId, instanceId),
      this.procedures.actionableInstanceIds(actor.tenantId, actor.userId, [instanceId]).catch((): string[] => []),
    ]);
    if (!actionable.includes(instanceId)) return waiting;
    return { ...(waiting ?? { source: 'PROCEDURE', stepName: null, approvers: [] }), awaitingMe: true };
  }

  private async nearestSuperior(tenantId: string, submittedBy: string): Promise<ApprovalWaiting | null> {
    const snapshot = await this.reportingLines.snapshot(tenantId).catch(() => null);
    const approvers = snapshot ? computeNearestSuperiorUserIds(snapshot, submittedBy).map(byUser) : [];
    return approvers.length ? { source: 'DIRECT', stepName: null, approvers } : null;
  }

  private async fromProcedure(tenantId: string, instanceId: string): Promise<ApprovalWaiting | null> {
    let step: ProcedureCurrentStep | undefined;
    try {
      step = (await this.procedures.instanceStatuses?.(tenantId, [instanceId]))?.find((entry) => entry.instanceId === instanceId);
    } catch {
      return null;
    }
    if (step?.status !== 'running') return null;
    const approvers = await this.approversOf(tenantId, step);
    return approvers.length ? { source: 'PROCEDURE', stepName: step.currentStepName ?? null, approvers } : null;
  }

  /** Chức danh đổi ra người đang giữ; không ai giữ, hoặc đơn vị, thì giữ nhãn đã cấu hình. */
  private async approversOf(tenantId: string, step: ProcedureCurrentStep): Promise<ApprovalWaitingApprover[]> {
    if (!step.currentAssignees) return step.currentAssigneeName ? [{ userId: null, label: step.currentAssigneeName }] : [];
    const needsHolders = step.currentAssignees.some((assignee) => assignee.subjectType === 'position');
    const snapshot: ReportingLineSnapshot | null = needsHolders ? await this.reportingLines.snapshot(tenantId).catch(() => null) : null;
    const found = new Map<string, ApprovalWaitingApprover>();
    const add = (approver: ApprovalWaitingApprover) => {
      const key = approver.userId ?? approver.label;
      if (key && !found.has(key)) found.set(key, approver);
    };
    for (const { subjectType, subjectId, label } of step.currentAssignees) {
      if (subjectType === 'user') {
        add({ userId: subjectId, label });
        continue;
      }
      const holders = subjectType === 'position' ? (snapshot?.assignments ?? []).filter((entry) => entry.positionId === subjectId) : [];
      if (holders.length) holders.forEach((holder) => add(byUser(holder.userId)));
      else add({ userId: null, label });
    }
    return [...found.values()];
  }
}

const byUser = (userId: string): ApprovalWaitingApprover => ({ userId, label: null });
