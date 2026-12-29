import type {
  ProcedureDecisionOptions,
  ProcedureDecisionOptionsRequest,
  ProcedureDecisionRequest,
  ProcedureDecisionResult,
} from '@enterprise-platform/contracts-procedure-engine';

/** Phiên bản báo giá đứng sau một hồ sơ Quy trình (`procedure_links` nguồn `crm_quote`). */
export interface QuoteApprovalTarget {
  /** Id liên kết, chính là `sourceId` của hồ sơ bên Quy trình. */
  readonly linkId: string;
  readonly linkStatus: string;
  readonly quoteId: string;
  readonly versionNo: number;
  readonly currentVersion: number;
  readonly versionStatus: string;
  readonly submittedBy: string | null;
}

/** Kết quả cuối của hồ sơ, áp ngay vào báo giá mà không đợi sự kiện. */
export interface FinishedQuoteDecision {
  readonly instanceId: string;
  readonly linkId: string;
  readonly status: 'completed' | 'rejected' | 'cancelled';
  readonly actorId: string;
  readonly comment?: string;
}

export interface QuoteProcedureApprovals {
  find(tenantId: string, instanceId: string): Promise<QuoteApprovalTarget | undefined>;
  /** Áp đúng một liên kết; sự kiện kết quả đến sau tự bị bỏ qua. */
  apply(tenantId: string, decision: FinishedQuoteDecision): Promise<void>;
}

/** API duyệt tại chỗ của Quy trình (service token). */
export interface ProcedureDecisionClient {
  decisionOptions(tenantId: string, instanceId: string, request: ProcedureDecisionOptionsRequest): Promise<ProcedureDecisionOptions>;
  decide(tenantId: string, instanceId: string, request: ProcedureDecisionRequest): Promise<ProcedureDecisionResult>;
}
