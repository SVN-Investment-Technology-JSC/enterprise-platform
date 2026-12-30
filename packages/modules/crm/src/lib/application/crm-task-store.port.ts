import type { AdjustmentDirection } from '@enterprise-platform/contracts-crm';
import type { CrmDataScope } from './data-scope.js';

/**
 * Port đọc "Việc cần xử lý" (plan mục 17.4, D3-32): báo giá và PAKD trình riêng đang chờ duyệt trong phạm vi dữ liệu,
 * việc chờ duyệt khác của Bán hàng (vượt hạn mức, điều chỉnh công nợ, phương án chào thầu), và việc của báo giá người
 * xem phụ trách. Chỉ đọc; quyết định ai duyệt được nằm ở `CrmTaskService`.
 */
export const CRM_TASK_STORE = Symbol('CRM_TASK_STORE');

/** Liên kết Quy trình của việc chờ duyệt (`procedure_links`). */
export interface TaskProcedureLink {
  readonly status: string;
  readonly instanceId: string | null;
  readonly instanceCode: string | null;
}

/** Báo giá (phiên bản hiện tại Chờ duyệt) hoặc PAKD trình riêng đang chờ duyệt. */
export interface PendingApprovalRecord {
  readonly subject: 'QUOTE' | 'BUSINESS_PLAN';
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly quoteName: string | null;
  readonly versionNo: number;
  readonly customerId: string;
  readonly customerName: string;
  readonly ownerUserId: string;
  readonly submittedBy: string | null;
  readonly submittedAt: string | null;
  readonly totalAmount: number;
  /** Biên của phiên bản (báo giá) hoặc của PAKD (bản chụp lúc trình). */
  readonly marginPercent: number | null;
  readonly reasons: readonly string[];
  /** Mã của từng lý do trong `reasons` (cùng thứ tự), để che chữ về giá vốn, biên. */
  readonly reasonCodes?: readonly string[];
  readonly link: TaskProcedureLink | null;
  /** Phiên bản gửi kèm quyết định: `revision` của phiên bản báo giá, `version` của PAKD. */
  readonly revision?: number | null;
}

/** Loại việc chờ duyệt ngoài báo giá, PAKD. */
export type OtherApprovalSubject = 'ORDER_CREDIT' | 'ADJUSTMENT' | 'TENDER_PLAN' | 'CONTRACT' | 'ORDER';

/**
 * Việc chờ duyệt ngoài báo giá: yêu cầu duyệt vượt hạn mức đang chờ của đơn Chờ duyệt hạn mức, điều chỉnh công nợ
 * Nháp (chờ duyệt), phương án chào thầu đang chờ duyệt, hợp đồng và đơn bán đang chờ duyệt theo luồng. Phạm vi dữ liệu như màn của từng loại: đơn theo người phụ
 * trách đơn, điều chỉnh theo người phụ trách khách, phương án thầu theo cơ hội.
 */
export interface OtherPendingRecord {
  readonly subject: OtherApprovalSubject;
  /** Id để ra quyết định: đơn bán (vượt hạn mức), điều chỉnh, cơ hội (phương án thầu). */
  readonly subjectId: string;
  /** Mã đơn, mã điều chỉnh, mã gói thầu. */
  readonly code: string | null;
  /** Tên gói thầu, tên hợp đồng; rỗng với loại khác. */
  readonly title: string | null;
  readonly customerId: string;
  readonly customerName: string;
  /** Người phụ trách đơn, khách, cơ hội. */
  readonly ownerUserId: string;
  /** Người lập yêu cầu, người lập điều chỉnh, người trình phương án. */
  readonly submittedBy: string | null;
  readonly submittedAt: string | null;
  /** Giá trị đơn lúc trình, số tiền điều chỉnh, giá trị dự kiến của cơ hội (0 khi chưa có). */
  readonly amount: number;
  readonly reasons: readonly string[];
  /** Phiên bản gửi kèm quyết định: `revision` của điều chỉnh, `version` của hồ sơ thầu; null với vượt hạn mức. */
  readonly revision: number | null;
  readonly orderId: string | null;
  readonly orderCode: string | null;
  readonly opportunityId: string | null;
  /** Cách duyệt ghi trên yêu cầu vượt hạn mức; null với loại khác (theo liên kết Quy trình). */
  readonly mode: 'DIRECT' | 'PROCEDURE' | null;
  readonly link: TaskProcedureLink | null;
  readonly balance?: number | null;
  readonly creditLimit?: number | null;
  readonly direction?: AdjustmentDirection | null;
  readonly inviterName?: string | null;
  readonly submissionDeadline?: string | null;
}

export type OwnerTaskKind = 'QUOTE_REJECTED' | 'QUOTE_READY_TO_SEND' | 'BUSINESS_PLAN_REJECTED';

/** Việc của báo giá người xem phụ trách. */
export interface OwnerTaskRecord {
  readonly kind: OwnerTaskKind;
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly quoteName: string | null;
  readonly versionNo: number;
  readonly customerId: string;
  readonly customerName: string;
  readonly ownerUserId: string;
  /** Người ra kết quả (duyệt, từ chối). */
  readonly actorUserId: string | null;
  readonly at: string | null;
  readonly totalAmount: number;
  readonly marginPercent: number | null;
  /** Lý do từ chối (rỗng với báo giá đã duyệt). */
  readonly reasons: readonly string[];
}

/**
 * Lần thu người xem ghi nhận đang cần sửa: Tài chính trả lại (`RETURNED`) hoặc từ chối tạo phiếu (`PENDING_VOUCHER` có lỗi).
 * Việc của người thu (`created_by`), không theo phạm vi dữ liệu.
 */
export interface ReceiptTaskRecord {
  readonly receiptId: string;
  readonly code: string;
  readonly customerId: string;
  readonly customerName: string;
  /** Người phụ trách khách. */
  readonly ownerUserId: string;
  readonly amount: number;
  /** Kế toán trả lại (nhật ký lần thu); null khi Tài chính từ chối tự động. */
  readonly actorUserId: string | null;
  readonly actorName: string | null;
  readonly at: string | null;
  /** Lý do trả lại hoặc lỗi Tài chính trả về. */
  readonly reason: string | null;
  readonly revision: number;
}

export interface CrmTaskStore {
  /**
   * Việc chờ duyệt trong phạm vi `scope`, mới trình trước, tối đa `limit`. `quoteIds` thì chỉ các báo giá đó (màn
   * chi tiết báo giá). `procedureQuotesOnly`: chỉ báo giá đã có hồ sơ Quy trình (tìm việc của người đang đến lượt duyệt).
   */
  pendingApprovals(
    tenantId: string,
    scope: CrmDataScope,
    options: { readonly limit: number; readonly quoteIds?: readonly string[]; readonly procedureQuotesOnly?: boolean },
  ): Promise<PendingApprovalRecord[]>;
  /** Việc chờ duyệt ngoài báo giá trong phạm vi `scope`, mỗi loại mới trình trước, tối đa `limit` mỗi loại. */
  otherPendingApprovals(tenantId: string, scope: CrmDataScope, options: { readonly limit: number }): Promise<OtherPendingRecord[]>;
  /** Việc của báo giá `ownerUserId` phụ trách, mới nhất trước, tối đa `limit`. */
  ownerTasks(tenantId: string, ownerUserId: string, limit: number): Promise<OwnerTaskRecord[]>;
  /** Lần thu `collectorUserId` ghi nhận đang bị trả lại hoặc bị từ chối, mới nhất trước, tối đa `limit`. */
  returnedReceipts(tenantId: string, collectorUserId: string, limit: number): Promise<ReceiptTaskRecord[]>;
}
