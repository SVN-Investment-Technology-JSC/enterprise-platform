import type { ApprovalProcedureOption } from '@enterprise-platform/contracts-inventory';

export const PROCEDURE_APPROVAL = Symbol('PROCEDURE_APPROVAL');

/** Thông tin nguồn cho người duyệt ở Quy trình (cùng dạng `ProcedureSourceSummary`). */
export interface ProcedureApprovalSummary {
  readonly title?: string;
  readonly items: readonly { readonly label: string; readonly value: string }[];
  readonly url?: string;
  readonly urlLabel?: string;
}

export interface StartProcedureApproval {
  readonly definitionId: string;
  readonly title: string;
  /** `inventory_material_proposal` hoặc `inventory_purchase_order`. */
  readonly sourceType: string;
  readonly sourceId: string;
  readonly idempotencyKey: string;
  readonly initiatedBy: string;
  readonly sourceSummary?: ProcedureApprovalSummary;
}

/** Trạng thái một hồ sơ duyệt khi đối soát. */
export interface ProcedureApprovalStatus {
  readonly instanceId: string;
  readonly instanceCode: string | null;
  /** `running`, `completed`, `rejected`, `cancelled`, `reversed`. */
  readonly status: string;
  readonly currentStepName: string | null;
  readonly currentAssigneeName: string | null;
}

/** Phiên người dùng để Quy trình tự lọc các quy trình người đó được thấy. */
export interface ProcedureApprovalSession {
  readonly cookie?: string;
  readonly authorization?: string;
}

/**
 * Duyệt qua Quy trình (bản sao riêng của Kho theo mẫu HRM và Bán hàng): mở hồ sơ, đối soát trạng thái, hỏi ai đang được
 * giao xử lý, huỷ hồ sơ. Chỉ qua API nội bộ của Quy trình (luật 4), không đọc `procedure_schema`. Lỗi hạ tầng ném 503
 * `PROCEDURE_UNAVAILABLE`; Quy trình từ chối mở hồ sơ ném 422 `PROCEDURE_REJECTED` kèm lời của Quy trình.
 */
export interface ProcedureApprovalPort {
  start(tenantId: string, request: StartProcedureApproval): Promise<{ id: string; code: string | null }>;
  statuses(tenantId: string, ids: readonly string[]): Promise<ProcedureApprovalStatus[]>;
  /** Trong các hồ sơ `ids`, những hồ sơ người dùng đang được giao duyệt hoặc từ chối. */
  actionable(tenantId: string, actorUserId: string, ids: readonly string[]): Promise<string[]>;
  /** `finished`: hồ sơ đã kết thúc khác (đã duyệt, bị từ chối) nên không huỷ được. */
  cancel(
    tenantId: string,
    instanceId: string,
    input: { readonly reason: string; readonly actorUserId?: string },
  ): Promise<'cancelled' | 'missing' | 'finished'>;
  /** Quy trình đã công bố; `null` khi không tồn tại hoặc chưa có phiên bản công bố. */
  publishedDefinition(tenantId: string, definitionId: string): Promise<ApprovalProcedureOption | null>;
  /** Danh sách quy trình đã công bố để chọn, theo phiên của người cấu hình. */
  listPublished(tenantId: string, session: ProcedureApprovalSession): Promise<ApprovalProcedureOption[]>;
}
