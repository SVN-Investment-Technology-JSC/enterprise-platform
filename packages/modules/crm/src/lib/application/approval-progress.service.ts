import type { ApprovalObjectKind, ApprovalProgress, ObjectApprovalInfo, QuoteDetail } from '@enterprise-platform/contracts-crm';
import { buildApprovalProgress } from '../domain/approval-flow-progress.js';
import type { ApprovalFlowStore } from './approval-flow.port.js';
import type { CrmActor } from './crm-actor.js';
import type { ProcedureClient } from './quote-store.port.js';

/**
 * Thanh tiến trình duyệt trong chi tiết báo giá: chỉ cho hồ sơ do một luồng duyệt của Kinh doanh sinh ra và luồng bật
 * "Hiển thị sơ đồ duyệt trong chi tiết". Người xem phải thấy được báo giá (phạm vi dữ liệu kiểm ở `quotes.get`). Lỗi đọc
 * Quy trình không chặn màn báo giá: trả rỗng.
 */
export class ApprovalProgressService {
  constructor(
    private readonly quotes: { get(actor: CrmActor, id: string, versionNo?: unknown): Promise<QuoteDetail> },
    private readonly procedures: ProcedureClient,
    private readonly flows: Pick<ApprovalFlowStore, 'byDefinition'>,
    /** Hợp đồng, đơn bán: đọc chi tiết (đã kiểm phạm vi) để lấy hồ sơ duyệt. */
    private readonly objects?: Record<ApprovalObjectKind, { view(actor: CrmActor, id: string): Promise<{ approval?: ObjectApprovalInfo | null }> }>,
  ) {}

  async forObject(actor: CrmActor, kind: ApprovalObjectKind, id: string): Promise<ApprovalProgress | null> {
    const detail = await this.objects?.[kind].view(actor, id);
    const instanceId = detail?.approval?.instanceId;
    return instanceId ? this.progressOf(actor.tenantId, instanceId) : null;
  }

  private async progressOf(tenantId: string, instanceId: string): Promise<ApprovalProgress | null> {
    if (!this.procedures.stepOverview) return null;
    try {
      const overview = await this.procedures.stepOverview(tenantId, instanceId);
      if (!overview?.definitionId) return null;
      const flow = await this.flows.byDefinition(tenantId, overview.definitionId);
      if (!flow || !flow.showDiagram) return null;
      return { ...buildApprovalProgress(overview, flow.name), flowId: flow.id };
    } catch {
      return null;
    }
  }

  async forQuote(actor: CrmActor, quoteId: string, versionNo?: unknown): Promise<ApprovalProgress | null> {
    const detail = await this.quotes.get(actor, quoteId, versionNo);
    const link = detail.procedure;
    if (!link?.instanceId) return null;
    return this.progressOf(actor.tenantId, link.instanceId);
  }
}
