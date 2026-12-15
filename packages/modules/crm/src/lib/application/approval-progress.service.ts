import type { ApprovalProgress, QuoteDetail } from '@enterprise-platform/contracts-crm';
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
  ) {}

  async forQuote(actor: CrmActor, quoteId: string, versionNo?: unknown): Promise<ApprovalProgress | null> {
    const detail = await this.quotes.get(actor, quoteId, versionNo);
    const link = detail.procedure;
    if (!link?.instanceId || !this.procedures.stepOverview) return null;
    try {
      const overview = await this.procedures.stepOverview(actor.tenantId, link.instanceId);
      if (!overview?.definitionId) return null;
      const flow = await this.flows.byDefinition(actor.tenantId, overview.definitionId);
      if (!flow || !flow.showDiagram) return null;
      return { ...buildApprovalProgress(overview, flow.name), flowId: flow.id };
    } catch {
      return null;
    }
  }
}
