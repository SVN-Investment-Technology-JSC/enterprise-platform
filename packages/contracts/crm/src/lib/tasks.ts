/**
 * Việc cần xử lý của người dùng trong CRM (phase 3, plan mục 17.4, D3-32): mọi việc chờ duyệt của Bán hàng (báo giá,
 * PAKD, đơn vượt hạn mức công nợ, điều chỉnh công nợ, phương án chào thầu) mà người xem duyệt được, việc của báo giá
 * người xem phụ trách, và việc đang chờ người khác duyệt để theo dõi. `GET /v1/my-tasks` cần `crm.read`; mỗi nhóm đã
 * lọc theo phạm vi dữ liệu.
 */
import type { ApprovalMode } from './quotes.js';
import type { AdjustmentDirection } from './receivables.js';

export const CRM_TASK_KINDS = [
  /** Báo giá Chờ duyệt, người xem duyệt được. */
  'QUOTE_APPROVAL',
  /** PAKD trình riêng đang chờ, người xem duyệt được. */
  'BUSINESS_PLAN_APPROVAL',
  /** Báo giá người xem phụ trách bị từ chối duyệt (phiên bản hiện tại). */
  'QUOTE_REJECTED',
  /** Báo giá người xem phụ trách đã duyệt, chờ gửi khách. */
  'QUOTE_READY_TO_SEND',
  /** PAKD trình riêng của báo giá người xem phụ trách bị từ chối. */
  'BUSINESS_PLAN_REJECTED',
  /** Báo giá đang Chờ duyệt mà người xem không duyệt được: người trình, người phụ trách, hoặc quản trị theo dõi. */
  'QUOTE_PENDING',
  /** PAKD trình riêng đang chờ, người xem không duyệt được (người trình, người phụ trách, quản trị). */
  'BUSINESS_PLAN_PENDING',
  /** Đơn bán Chờ duyệt vượt hạn mức công nợ, người xem duyệt được. */
  'ORDER_CREDIT_APPROVAL',
  /** Đơn bán Chờ duyệt vượt hạn mức, người xem không duyệt được (người lập, người phụ trách đơn, quản trị). */
  'ORDER_CREDIT_PENDING',
  /** Điều chỉnh công nợ Chờ duyệt, người xem duyệt được. */
  'ADJUSTMENT_APPROVAL',
  /** Điều chỉnh công nợ Chờ duyệt, người xem không duyệt được (người lập, người phụ trách khách, quản trị). */
  'ADJUSTMENT_PENDING',
  /** Phương án chào thầu đang chờ duyệt, người xem duyệt được. */
  'TENDER_PLAN_APPROVAL',
  /** Phương án chào thầu đang chờ duyệt, người xem không duyệt được (người trình, người phụ trách cơ hội, quản trị). */
  'TENDER_PLAN_PENDING',
  /** Hợp đồng chờ duyệt theo luồng, người xem được Quy trình giao duyệt. */
  'CONTRACT_APPROVAL',
  /** Hợp đồng chờ duyệt theo luồng, người xem không duyệt được (người trình, người phụ trách, quản trị). */
  'CONTRACT_PENDING',
  /** Đơn bán chờ duyệt theo luồng, người xem được Quy trình giao duyệt. */
  'ORDER_APPROVAL',
  /** Đơn bán chờ duyệt theo luồng, người xem không duyệt được (người trình, người phụ trách, quản trị). */
  'ORDER_PENDING',
  /** Lần thu người xem ghi nhận bị Tài chính trả lại hoặc từ chối tạo phiếu: sửa và gửi lại, hoặc huỷ. */
  'RECEIPT_RETURNED',
] as const;
export type CrmTaskKind = (typeof CRM_TASK_KINDS)[number];

export const CRM_TASK_KIND_LABELS: Readonly<Record<CrmTaskKind, string>> = {
  QUOTE_APPROVAL: 'Duyệt báo giá',
  BUSINESS_PLAN_APPROVAL: 'Duyệt phương án kinh doanh',
  QUOTE_REJECTED: 'Báo giá bị từ chối duyệt',
  QUOTE_READY_TO_SEND: 'Báo giá đã duyệt, chờ gửi khách',
  BUSINESS_PLAN_REJECTED: 'Phương án kinh doanh bị từ chối',
  QUOTE_PENDING: 'Báo giá đang chờ duyệt',
  BUSINESS_PLAN_PENDING: 'Phương án kinh doanh đang chờ duyệt',
  ORDER_CREDIT_APPROVAL: 'Duyệt đơn vượt hạn mức công nợ',
  ORDER_CREDIT_PENDING: 'Đơn vượt hạn mức đang chờ duyệt',
  ADJUSTMENT_APPROVAL: 'Duyệt điều chỉnh công nợ',
  ADJUSTMENT_PENDING: 'Điều chỉnh công nợ đang chờ duyệt',
  TENDER_PLAN_APPROVAL: 'Duyệt phương án chào thầu',
  TENDER_PLAN_PENDING: 'Phương án chào thầu đang chờ duyệt',
  CONTRACT_APPROVAL: 'Duyệt hợp đồng',
  CONTRACT_PENDING: 'Hợp đồng đang chờ duyệt',
  ORDER_APPROVAL: 'Duyệt đơn bán',
  ORDER_PENDING: 'Đơn bán đang chờ duyệt',
  RECEIPT_RETURNED: 'Lần thu bị trả lại cần sửa',
};

/**
 * Đối tượng của một việc: báo giá, PAKD trình riêng của báo giá, yêu cầu duyệt vượt hạn mức của đơn bán, điều chỉnh
 * công nợ, phương án chào thầu của cơ hội, hợp đồng và đơn bán duyệt theo luồng, lần thu tiền (bị Tài chính trả lại).
 */
export const CRM_TASK_SUBJECTS = ['QUOTE', 'BUSINESS_PLAN', 'ORDER_CREDIT', 'ADJUSTMENT', 'TENDER_PLAN', 'CONTRACT', 'ORDER', 'RECEIPT'] as const;
export type CrmTaskSubject = (typeof CRM_TASK_SUBJECTS)[number];

export const CRM_TASK_SUBJECT_LABELS: Readonly<Record<CrmTaskSubject, string>> = {
  QUOTE: 'Báo giá',
  BUSINESS_PLAN: 'Phương án kinh doanh',
  ORDER_CREDIT: 'Vượt hạn mức',
  ADJUSTMENT: 'Điều chỉnh công nợ',
  TENDER_PLAN: 'Phương án thầu',
  CONTRACT: 'Hợp đồng',
  ORDER: 'Đơn bán',
  RECEIPT: 'Lần thu tiền',
};

/** Đối tượng của một loại việc (dùng khi việc không có `subjectType`, ví dụ máy chủ cũ). */
export const CRM_TASK_KIND_SUBJECT: Readonly<Record<CrmTaskKind, CrmTaskSubject>> = {
  QUOTE_APPROVAL: 'QUOTE',
  QUOTE_REJECTED: 'QUOTE',
  QUOTE_READY_TO_SEND: 'QUOTE',
  QUOTE_PENDING: 'QUOTE',
  BUSINESS_PLAN_APPROVAL: 'BUSINESS_PLAN',
  BUSINESS_PLAN_REJECTED: 'BUSINESS_PLAN',
  BUSINESS_PLAN_PENDING: 'BUSINESS_PLAN',
  ORDER_CREDIT_APPROVAL: 'ORDER_CREDIT',
  ORDER_CREDIT_PENDING: 'ORDER_CREDIT',
  ADJUSTMENT_APPROVAL: 'ADJUSTMENT',
  ADJUSTMENT_PENDING: 'ADJUSTMENT',
  TENDER_PLAN_APPROVAL: 'TENDER_PLAN',
  TENDER_PLAN_PENDING: 'TENDER_PLAN',
  CONTRACT_APPROVAL: 'CONTRACT',
  CONTRACT_PENDING: 'CONTRACT',
  ORDER_APPROVAL: 'ORDER',
  ORDER_PENDING: 'ORDER',
  RECEIPT_RETURNED: 'RECEIPT',
};

/** Đích duyệt: cách duyệt và hồ sơ Quy trình (nếu duyệt qua Quy trình). */
export interface CrmTaskApprovalTarget {
  /** Báo giá, PAKD trình riêng, vượt hạn mức, điều chỉnh công nợ hay phương án chào thầu. */
  readonly subject: CrmTaskSubject;
  readonly mode: ApprovalMode;
  /** Có khi `mode = 'PROCEDURE'` và hồ sơ đã tạo; mở bằng `/modules/procedure#workspace/<id>`. */
  readonly procedureInstanceId: string | null;
  readonly procedureInstanceCode: string | null;
}

/**
 * Một việc. Các trường `quote*`, `versionNo` có từ trước và chỉ có nghĩa với việc của báo giá, PAKD; việc khác để
 * `quoteId`, `quoteCode` rỗng, `quoteName` null, `versionNo` 0 và dùng các trường `subject*`. Máy chủ luôn điền
 * `subjectType`, `subjectId`; các trường tuỳ chọn khác có khi đúng loại việc.
 */
export interface CrmTask {
  readonly kind: CrmTaskKind;
  /** Rỗng với việc không phải báo giá, PAKD. */
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly quoteName: string | null;
  readonly versionNo: number;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly ownerUserId: string;
  readonly ownerName: string | null;
  /** Người trình (việc chờ duyệt) hoặc người ra kết quả (việc của tôi). */
  readonly actorUserId: string | null;
  readonly actorName: string | null;
  /** Lúc trình (việc chờ duyệt) hoặc lúc có kết quả (việc của tôi). */
  readonly at: string | null;
  readonly totalAmount: number;
  /** Biên lợi nhuận ước tính (%); rỗng khi người xem không được xem giá vốn hoặc chưa tính được. */
  readonly marginPercent: number | null;
  /** Lý do cần duyệt (việc chờ duyệt) hoặc lý do từ chối (việc của tôi). */
  readonly reasons: readonly string[];
  /** Có ở việc chờ duyệt (chờ tôi duyệt, đang chờ duyệt). */
  readonly approval: CrmTaskApprovalTarget | null;
  /**
   * Việc đang chờ duyệt: đang chờ ai, ví dụ "Duyệt · Trần Văn B" (bước và người xử lý bên Quy trình) hoặc "Người có
   * quyền duyệt báo giá" (duyệt trực tiếp); rỗng khi chưa biết (Quy trình chưa tạo hồ sơ hoặc không trả lời).
   */
  readonly waitingOn?: string | null;
  /** Đối tượng của việc; thiếu thì suy từ `kind` (`CRM_TASK_KIND_SUBJECT`). */
  readonly subjectType?: CrmTaskSubject;
  /**
   * Id dùng để ra quyết định: báo giá (báo giá, PAKD), đơn bán (vượt hạn mức), điều chỉnh (điều chỉnh công nợ), cơ hội
   * (phương án chào thầu), hợp đồng, đơn bán (duyệt theo luồng), lần thu (lần thu bị trả lại; mở bằng `receiptDeepLink`).
   */
  readonly subjectId?: string;
  /** Mã chứng từ: mã báo giá, mã đơn, mã điều chỉnh, mã gói thầu (có thể rỗng). */
  readonly subjectCode?: string | null;
  /** Tên để đọc: tên báo giá, tên gói thầu, lý do điều chỉnh... */
  readonly subjectTitle?: string | null;
  /** Số tiền chính để quyết (bằng `totalAmount`): tổng báo giá, giá trị đơn, số tiền điều chỉnh, giá trị dự kiến của cơ hội. */
  readonly amount?: number | null;
  /**
   * Phiên bản để gửi kèm quyết định (khoá lạc quan): `revision` của phiên bản báo giá, `version` của PAKD, `revision`
   * của điều chỉnh, `version` của hồ sơ thầu; null với vượt hạn mức (không cần).
   */
  readonly revision?: number | null;
  /** Đơn bán liên quan (vượt hạn mức; điều chỉnh gắn đơn). */
  readonly orderId?: string | null;
  readonly orderCode?: string | null;
  /** Cơ hội liên quan (phương án chào thầu). */
  readonly opportunityId?: string | null;
  /** Vượt hạn mức: dư nợ và hạn mức của khách lúc trình. */
  readonly balance?: number | null;
  readonly creditLimit?: number | null;
  /** Điều chỉnh công nợ: giảm trừ hay tăng nợ. */
  readonly adjustmentDirection?: AdjustmentDirection | null;
  /** Phương án chào thầu: bên mời thầu và hạn nộp hồ sơ. */
  readonly inviterName?: string | null;
  readonly submissionDeadline?: string | null;
}

/** Đối tượng của một việc (`subjectType`, hoặc suy từ `kind`). */
export function crmTaskSubject(task: Pick<CrmTask, 'kind' | 'subjectType'>): CrmTaskSubject {
  return task.subjectType ?? CRM_TASK_KIND_SUBJECT[task.kind];
}

export interface CrmTaskList {
  readonly awaitingMe: readonly CrmTask[];
  readonly mine: readonly CrmTask[];
  /**
   * Đang chờ duyệt, người xem không duyệt được: báo giá, PAKD, đơn vượt hạn mức, điều chỉnh công nợ, phương án chào
   * thầu người xem trình (lập) hoặc phụ trách; quản trị bán hàng và quản trị tenant thấy mọi việc chờ duyệt trong phạm
   * vi dữ liệu. Chỉ để theo dõi.
   */
  readonly waiting: readonly CrmTask[];
}

/**
 * Đường dẫn mở "Việc cần xử lý" và chỉ sẵn một việc (thông báo chờ duyệt): `#tasks/<id đối tượng>`, id là `subjectId`
 * của việc (điều chỉnh công nợ, đơn vượt hạn mức, phương án thầu) hoặc `quoteId`. Liên kết cũ `#tasks` vẫn mở danh sách.
 */
export function crmTaskDeepLink(subjectId: string): string {
  return `/modules/crm#tasks/${encodeURIComponent(subjectId)}`;
}

/** Đường dẫn mở hồ sơ Quy trình rồi quay về `returnTo` (đường dẫn nội bộ, cơ chế `returnTo` của shared-ui). */
export function procedureInstanceHref(instanceId: string, returnTo: string): string {
  return `/modules/procedure?returnTo=${encodeURIComponent(returnTo)}#workspace/${encodeURIComponent(instanceId)}`;
}
