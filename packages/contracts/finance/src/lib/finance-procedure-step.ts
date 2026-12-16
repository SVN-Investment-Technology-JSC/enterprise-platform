/**
 * Bước Tài chính của quy trình: hồ sơ tới bước này thì Tài chính tạo phiếu thu/chi, kế toán ghi sổ hoặc trả hồ sơ về.
 *
 * Hai module chỉ trao đổi bằng sự kiện và không import hợp đồng của nhau: tên sự kiện và hình dạng payload dưới đây khai lại
 * ĐÚNG như `procedure-finance-step.ts` của Procedure Engine. Đổi một bên thì phải đổi bên kia.
 */
/** Loại phiếu bước Tài chính tạo ra. Lệnh chuyển tiền không đi qua quy trình. */
export const FINANCE_STEP_VOUCHER_KINDS = ['PAYMENT', 'RECEIPT'] as const;
export type FinanceStepVoucherKind = (typeof FINANCE_STEP_VOUCHER_KINDS)[number];

/* --------------------------------- Sự kiện --------------------------------- */

/** Quy trình → Tài chính: hồ sơ vừa tới bước Tài chính (hoặc tới lại sau khi bị trả về). */
export const FINANCE_STEP_VOUCHER_REQUESTED = 'procedure.step.finance_voucher_requested';
/** Tài chính → Quy trình: đã tạo/cập nhật phiếu nháp cho bước. */
export const FINANCE_VOUCHER_LINKED = 'finance.voucher.linked';
/** Tài chính → Quy trình: phiếu đã ghi sổ; bước được đóng. */
export const FINANCE_VOUCHER_POSTED = 'finance.voucher.posted';
/** Tài chính → Quy trình: kế toán trả hồ sơ về. */
export const FINANCE_VOUCHER_RETURNED = 'finance.voucher.returned';
/** Tài chính → Quy trình: kế toán huỷ ghi sổ; hồ sơ được mở lại về bước Tài chính (khai lại đúng như bên Quy trình). */
export const FINANCE_VOUCHER_UNPOSTED = 'finance.voucher.unposted';
/** Tài chính → Quy trình: huỷ RIÊNG một phiếu của bước tách theo dự án (khai lại đúng như bên Quy trình). */
export const FINANCE_VOUCHER_CANCELLED = 'finance.voucher.cancelled';

/**
 * Một dòng của yêu cầu tạo phiếu khi bước Tài chính tách phiếu theo dự án (`ProcedureFinanceVoucherAllocation` bên Quy
 * trình): mỗi dòng một phiếu, idempotent theo (hồ sơ, `key`). Người nhận/nội dung/ngày đã gộp sẵn (riêng của dòng, không có
 * thì chung của hồ sơ).
 */
export interface FinanceStepVoucherAllocation {
  readonly key: string;
  /** Thứ tự dòng, từ 1. */
  readonly index: number;
  readonly projectId: string;
  readonly projectCode?: string;
  readonly projectName?: string;
  readonly amount: number;
  readonly content: string | null;
  readonly counterpartyName: string | null;
  readonly counterpartyAccountNo: string | null;
  readonly counterpartyBank: string | null;
  /** YYYY-MM-DD. */
  readonly voucherDate: string | null;
  readonly workItemId?: string;
}

/** Trường thêm vào sự kiện của phiếu thuộc bước tách theo dự án; vắng ở phiếu một-hồ-sơ-một-phiếu. */
export interface FinanceVoucherAllocationRef {
  readonly allocationKey?: string;
  readonly allocationCount?: number;
}

/** Giá trị lấy từ thuộc tính hồ sơ; `null` khi hồ sơ không có. */
export interface FinanceStepVoucherRequestedValues {
  readonly amount: number | null;
  readonly content: string | null;
  readonly counterpartyName: string | null;
  readonly counterpartyAccountNo: string | null;
  readonly counterpartyBank: string | null;
  /** YYYY-MM-DD. */
  readonly voucherDate: string | null;
}

/** Chủ thể được giao vai R ở bước mà không phải gán thẳng cho người (đơn vị, chức danh). */
export interface FinanceStepAssigneeSubject {
  readonly subjectType: string;
  readonly subjectId: string;
  readonly subjectLabel?: string;
}

export interface FinanceStepVoucherRequestedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly instanceTitle: string;
  readonly definitionId: string;
  readonly definitionName: string;
  readonly stepInstanceId: string;
  readonly stepName: string;
  readonly activation: number;
  readonly voucherKind: FinanceStepVoucherKind;
  readonly values: FinanceStepVoucherRequestedValues;
  /** Dự án gắn với hồ sơ (`workspaceLink`). */
  readonly projectId?: string;
  /** Công việc "Theo quy trình" đã mở hồ sơ; Tài chính tự hỏi Workspace dự án chứa nó. */
  readonly workItemId?: string;
  readonly initiatedBy: string;
  readonly initiatedByName?: string;
  /** Người được gán THẲNG vai R. Chỉ để lọc và hiển thị; quyền hỏi `can-act` lúc thao tác. */
  readonly assigneeIds: readonly string[];
  /** Vai R gán cho đơn vị/chức danh. */
  readonly assigneeSubjects: readonly FinanceStepAssigneeSubject[];
  /** Nhãn người phụ trách để hiển thị, ví dụ "Kế toán thanh toán". */
  readonly assigneeLabel?: string;
  readonly requestedAt: string;
  /** Bước tách phiếu theo dự án: mỗi dòng một phiếu. Vắng/rỗng = một phiếu như cũ. */
  readonly allocations?: readonly FinanceStepVoucherAllocation[];
}

export interface FinanceVoucherLinkedPayload extends FinanceVoucherAllocationRef {
  readonly instanceId: string;
  readonly stepInstanceId: string;
  readonly activation: number;
  readonly voucherId: string;
  readonly code: string;
  readonly status: string;
  readonly amount: number;
}

/**
 * Phân hệ tạo ra phiếu có nguồn. Sự kiện `posted`/`returned` mang trường này để mỗi bên nghe chỉ lấy phiếu của mình: Quy trình
 * lọc theo `instanceId` (null với nguồn khác), Bán hàng lọc `sourceModule = 'crm'`.
 */
export const FINANCE_SOURCE_MODULE_PROCEDURE = 'procedure-engine';
export const FINANCE_SOURCE_MODULE_CRM = 'crm';
/** Phân hệ được tạo phiếu có nguồn qua `POST /v1/internal/voucher-sources`. */
export const FINANCE_EXTERNAL_SOURCE_MODULES = [FINANCE_SOURCE_MODULE_CRM] as const;
export type FinanceExternalSourceModule = (typeof FINANCE_EXTERNAL_SOURCE_MODULES)[number];
export type FinanceSourceModule = typeof FINANCE_SOURCE_MODULE_PROCEDURE | FinanceExternalSourceModule;

/**
 * Ba trường `instanceId`, `stepInstanceId`, `activation` chỉ có với nguồn Quy trình; nguồn khác để null (Quy trình bỏ qua sự kiện
 * không nhắm tới bước nào). `sourceModule`, `sourceRef`, `voucherCode` là trường thêm sau, không thay trường cũ.
 */
export interface FinanceVoucherPostedPayload extends FinanceVoucherAllocationRef {
  readonly instanceId: string | null;
  readonly stepInstanceId: string | null;
  readonly activation: number | null;
  readonly voucherId: string;
  readonly code: string;
  /** Như `code` (mã chính thức sau ghi sổ). */
  readonly voucherCode: string;
  readonly amount: number;
  readonly postedAt: string;
  readonly postedBy: string;
  readonly postedByName?: string;
  readonly sourceModule: FinanceSourceModule;
  /** Id bản ghi bên phân hệ nguồn (id lần thu của Bán hàng); null với nguồn Quy trình. */
  readonly sourceRef: string | null;
}

export interface FinanceVoucherReturnedPayload extends FinanceVoucherAllocationRef {
  readonly instanceId: string | null;
  readonly stepInstanceId: string | null;
  readonly activation: number | null;
  readonly voucherId: string;
  readonly reason: string;
  readonly actorId: string;
  readonly actorName?: string;
  readonly sourceModule: FinanceSourceModule;
  readonly sourceRef: string | null;
}

/** Giống `FinanceVoucherUnpostedPayload` của Quy trình: `newActivation` = `activation + 1` đã đặt cho phiếu nháp. */
export interface FinanceVoucherUnpostedPayload extends FinanceVoucherAllocationRef {
  readonly instanceId: string;
  readonly stepInstanceId: string;
  readonly activation: number;
  readonly newActivation: number;
  readonly voucherId: string;
  readonly code: string;
  readonly reason: string;
  readonly actorId: string;
  readonly actorName?: string;
}

/** Giống `FinanceVoucherCancelledPayload` của Quy trình. */
export interface FinanceVoucherCancelledPayload {
  readonly instanceId: string;
  readonly stepInstanceId: string;
  readonly activation: number;
  readonly voucherId: string;
  readonly code: string;
  readonly allocationKey: string;
  readonly allocationCount: number;
  readonly wasPosted: boolean;
  readonly reason: string;
  readonly actorId: string;
  readonly actorName?: string;
  readonly cancelledAt: string;
}

/** Procedure trả lời `GET .../unpost-check` (xem `ProcedureFinanceUnpostCheckResponse`). */
export interface FinanceProcedureUnpostCheck {
  readonly allowed: boolean;
  readonly reason?: string;
}

/** `POST /v1/vouchers/:id/unpost-source`: huỷ ghi sổ phiếu từ hồ sơ Quy trình. */
export interface FinanceUnpostSourcedRequest {
  /** Bắt buộc, 3–1000 ký tự. */
  reason: string;
  /** Phiên bản đang xem, để không huỷ ghi sổ phiếu đã bị người khác đổi. */
  revision?: number;
}

/* ------------------------------- API nội bộ ------------------------------- */

/** `GET /api/finance/v1/internal/integration/capabilities`: Procedure hỏi lúc công bố quy trình có bước Tài chính. */
export interface FinanceIntegrationCapabilities {
  readonly voucherKinds: readonly FinanceStepVoucherKind[];
  /** Đã sinh được nhiều phiếu cho một hồ sơ (migration pha 2 đã áp). */
  readonly splitByProject?: boolean;
}

/** `POST /api/procedure/v1/internal/instances/:instanceId/steps/:stepInstanceId/can-act`. */
export interface FinanceStepCanActRequest {
  readonly userId: string;
  readonly activation: number;
}

export interface FinanceStepCanActResponse {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly viaDelegation?: boolean;
  readonly viaEscalation?: boolean;
  /**
   * Bị chặn CHỈ vì người này không được giao vai R (hay uỷ quyền R) ở bước: hồ sơ còn chạy, bước đang chờ đúng lần kích hoạt.
   * Tài chính dùng cờ này để người có quyền `finance.voucher.source.override` xử lý thay; mọi lý do khác thì không vượt được.
   */
  readonly notAssigned?: boolean;
}

/* ----------------------------- Phiếu có nguồn ----------------------------- */

/**
 * Trường phiếu lấy từ hồ sơ. Kế toán vẫn sửa được mọi trường này (kể cả số tiền: chi một phần từ tài khoản này, phần còn lại
 * nhân bản sang phiếu khác); danh sách chỉ để biết trường nào sẽ được cập nhật lại khi hồ sơ quay lại bước Tài chính.
 */
export type FinanceSourceLockedField =
  | 'amount'
  | 'content'
  | 'counterpartyName'
  | 'counterpartyAccountNo'
  | 'counterpartyBank'
  | 'voucherDate'
  | 'allocation';

/**
 * OPEN: chờ kế toán ghi sổ; RETURNED: đã trả hồ sơ về, chờ hồ sơ quay lại; POSTED: đã ghi sổ; CLOSED: hồ sơ huỷ/huỷ hiệu lực.
 * REVERSAL_PENDING: hồ sơ đã bị huỷ hiệu lực nhưng chưa đảo được phiếu đã ghi sổ (khoá sổ, số dư...); không tự thử lại,
 * người có quyền ghi sổ bấm "Đảo lại" sau khi xử lý nguyên nhân.
 * REVERSED: phiếu nguồn ngoài Quy trình (Bán hàng) đã ghi sổ rồi bị người có quyền duyệt đảo thủ công.
 */
export type FinanceVoucherSourceStatus = 'OPEN' | 'RETURNED' | 'POSTED' | 'CLOSED' | 'REVERSAL_PENDING' | 'REVERSED';

/** Khoá mềm "đang xử lý" hết hạn sau khoảng này không có thao tác. */
export const FINANCE_SOURCE_HANDLING_TTL_MINUTES = 30;

/** Nguồn hồ sơ quy trình của một phiếu tạo từ bước Tài chính (`approvalMode = 'INHERITED'`). */
export interface FinanceVoucherSource {
  sourceModule: FinanceSourceModule;
  /** Id bản ghi bên phân hệ nguồn; null với nguồn Quy trình. */
  sourceRef: string | null;
  /** Hồ sơ quy trình; null với nguồn khác (khi đó `instanceCode` là mã bản ghi bên nguồn, chỉ để hiển thị). */
  instanceId: string | null;
  instanceCode: string;
  instanceTitle: string | null;
  definitionName: string | null;
  stepName: string | null;
  activation: number;
  status: FinanceVoucherSourceStatus;
  /** Giá trị đã nhận từ hồ sơ (chỉ đọc). */
  values: FinanceStepVoucherRequestedValues;
  /** Dự án / công việc hồ sơ yêu cầu hạch toán (id), kể cả khi chưa xác nhận được với Workspace. */
  requestedProjectId: string | null;
  requestedWorkItemId: string | null;
  lockedFields: FinanceSourceLockedField[];
  assigneeLabel: string | null;
  /** Người đang xử lý (khoá mềm còn hiệu lực); null khi chưa ai nhận hoặc đã hết hạn. */
  handlingBy: string | null;
  handlingByName: string | null;
  handlingSince: string | null;
  /**
   * Người xem có đang được giao bước Tài chính không, theo Procedure (`can-act`). null: không hỏi (không có quyền ghi sổ hoặc
   * phiếu không còn chờ) hoặc Procedure không trả lời — khi đó không được thao tác.
   */
  canAct: boolean | null;
  /** Lý do Procedure trả khi không cho thao tác, hoặc thông báo không xác minh được. */
  canActReason: string | null;
  /** Hồ sơ đã bị huỷ hiệu lực mà chưa đảo được phiếu: lý do huỷ hiệu lực và lỗi của lần đảo gần nhất. */
  reversalReason: string | null;
  reversalError: string | null;
  /**
   * Người đề nghị bên phân hệ nguồn (người thu tiền bên CRM), khác "Người lập" của Tài chính (phiếu nguồn CRM do hệ thống lập).
   * Phiếu tạo trước khi tách hai vai thì lấy theo người lập. null với nguồn Quy trình.
   */
  requestedBy?: string | null;
  requestedByName?: string | null;
  /**
   * Hồ sơ nhiều dự án (bước tách phiếu theo dự án): phiếu này là "Phiếu i/N" của hồ sơ, ứng với một dòng phân bổ. Vắng ở
   * phiếu một-hồ-sơ-một-phiếu.
   */
  allocation?: FinanceVoucherSourceAllocation | null;
  /** Các phiếu khác của cùng hồ sơ (anh em), theo thứ tự dòng; chỉ có khi `allocation` có. */
  siblings?: FinanceVoucherSourceSibling[];
}

export interface FinanceVoucherSourceAllocation {
  key: string;
  /** Thứ tự dòng, từ 1. */
  index: number;
  count: number;
  projectId: string;
  projectCode: string | null;
  projectName: string | null;
}

export interface FinanceVoucherSourceSibling {
  voucherId: string;
  code: string;
  /** Trạng thái phiếu (DRAFT, APPROVED, CANCELLED...). */
  status: string;
  sourceStatus: FinanceVoucherSourceStatus;
  index: number;
  projectCode: string | null;
  projectName: string | null;
  amount: number;
}

/** Thao tác trên phiếu có nguồn. */
export interface FinanceSourcedVoucherPermissions {
  /** Sửa phiếu: phần kế toán (tài khoản, lý do, ngày hạch toán, hoá đơn...) và cả các trường lấy từ hồ sơ, trừ mã phiếu. */
  canEditSourced: boolean;
  canPost: boolean;
  canReturnSource: boolean;
  /** Người khác đang giữ khoá mềm: được nhận xử lý thay. */
  canTakeOver: boolean;
  /** Hồ sơ đã huỷ hiệu lực nhưng phiếu chưa đảo được: thử đảo lại ngay. */
  canRetryReversal: boolean;
  /** Phiếu từ hồ sơ Quy trình đã ghi sổ: huỷ ghi sổ để hồ sơ quay lại chờ ghi sổ (quyền `finance.voucher.source.unpost`). */
  canUnpost?: boolean;
}

/** Procedure hỏi trước khi huỷ hiệu lực một hồ sơ có bước Tài chính. */
export interface FinanceInstanceReversalCheck {
  allowed: boolean;
  reason?: string;
}

export interface FinanceReturnSourceRequest {
  reason: string;
}

export interface FinancePostSourcedRequest {
  note?: string;
  /** Phiên bản đang xem, để không ghi sổ phiếu đã bị người khác sửa. */
  revision?: number;
}

/* ------------------------- Nguồn ngoài Quy trình (Bán hàng) ------------------------- */

/**
 * `POST /api/finance/v1/internal/voucher-sources` (service token): phân hệ khác yêu cầu tạo phiếu thu nháp có nguồn (INHERITED).
 * Gọi lặp cùng `idempotencyKey` và cùng nội dung trả lại đúng phiếu cũ; cùng khoá mà khác nội dung thì 409.
 */
export interface CreateFinanceVoucherSourceRequest {
  readonly idempotencyKey: string;
  readonly sourceModule: FinanceExternalSourceModule;
  /** Id bản ghi bên nguồn (id lần thu). Một bản ghi = một phiếu. */
  readonly sourceRef: string;
  /** Mã bản ghi bên nguồn để hiển thị trên phiếu (ví dụ mã lần thu); không có thì lấy theo `sourceRef`. */
  readonly sourceCode?: string;
  readonly kind: 'RECEIPT';
  readonly amount: number;
  readonly content: string;
  readonly counterpartyName: string;
  /** YYYY-MM-DD. */
  readonly voucherDate: string;
  /** Người ghi nhận bên nguồn: là người lập phiếu, không được tự ghi sổ khi cài đặt không cho tự duyệt. */
  readonly initiatedBy: string;
  readonly initiatedByName?: string;
  readonly description?: string;
  /** Hạch toán theo dự án Workspace (tuỳ chọn); xác nhận được với Workspace thì bị khoá. */
  readonly projectId?: string;
}

/** Trạng thái phiếu của một bản ghi nguồn (`GET /api/finance/v1/internal/voucher-sources/:sourceRef?sourceModule=crm`). */
export interface FinanceVoucherSourceState {
  readonly voucherId: string;
  readonly voucherCode: string;
  /** Trạng thái phiếu (DRAFT, APPROVED, CANCELLED...). */
  readonly status: string;
  readonly sourceStatus: FinanceVoucherSourceStatus;
  readonly sourceModule: FinanceSourceModule;
  readonly sourceRef: string;
  readonly amount: number;
  readonly postedAt: string | null;
}
