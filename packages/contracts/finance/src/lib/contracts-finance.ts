/**
 * Hợp đồng dữ liệu của module Tài chính (Finance).
 *
 * Phiếu thu, phiếu chi và lệnh chuyển tiền dùng chung một bảng `vouchers`; khác nhau ở `kind`.
 * Tiền được ghi sổ (sổ cái tài khoản) khi phiếu được DUYỆT, không phải khi lập.
 */
import type { FinanceSourcedVoucherPermissions, FinanceVoucherSource } from './finance-procedure-step.js';

export const FINANCE_VOUCHER_KINDS = ['RECEIPT', 'PAYMENT', 'TRANSFER'] as const;
export type FinanceVoucherKind = (typeof FINANCE_VOUCHER_KINDS)[number];

export const FINANCE_VOUCHER_KIND_LABELS: Readonly<Record<FinanceVoucherKind, string>> = {
  RECEIPT: 'Phiếu thu',
  PAYMENT: 'Phiếu chi',
  TRANSFER: 'Lệnh chuyển tiền',
};

/**
 * Tiền tố mã phiếu. Mã chính thức `PC-2610-0045` (cấp lúc ghi sổ), mã nháp `NHAP_PC_2610_0045` (cấp lúc lập).
 * Xem `formatFinanceOfficialCode` / `formatFinanceDraftCode`.
 */
export const FINANCE_VOUCHER_CODE_PREFIX: Readonly<Record<FinanceVoucherKind, string>> = {
  RECEIPT: 'PT',
  PAYMENT: 'PC',
  TRANSFER: 'CT',
};

export const FINANCE_VOUCHER_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type FinanceVoucherStatus = (typeof FINANCE_VOUCHER_STATUSES)[number];

/**
 * Nhãn trạng thái phiếu. Người dùng chỉ thấy HAI trạng thái: "Đã duyệt" (đã ghi sổ) và "Nháp" (mọi phiếu chưa ghi sổ: nháp,
 * đang chờ duyệt, bị từ chối). Trạng thái nội bộ vẫn giữ để chạy luồng gửi duyệt/quy trình như cũ. Phiếu ĐÃ HUỶ không hiện ở
 * danh sách nào (Huỷ là xoá phiếu); nhãn "Đã huỷ" chỉ còn cho phiếu đã ghi sổ rồi bị đảo, mở được từ sổ tài khoản.
 */
export const FINANCE_VOUCHER_STATUS_LABELS: Readonly<Record<FinanceVoucherStatus, string>> = {
  DRAFT: 'Nháp',
  PENDING: 'Nháp',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Nháp',
  CANCELLED: 'Đã huỷ',
};

/** Hai trạng thái hiển thị của phiếu (tab lọc ở danh sách). Lọc `DRAFT` gồm cả phiếu đang chờ duyệt và bị từ chối. */
export const FINANCE_VOUCHER_DISPLAY_STATUSES = ['DRAFT', 'APPROVED'] as const satisfies readonly FinanceVoucherStatus[];
export type FinanceVoucherDisplayStatus = (typeof FINANCE_VOUCHER_DISPLAY_STATUSES)[number];

/** Trạng thái nội bộ thuộc nhóm hiển thị "Nháp": chưa ghi sổ và chưa huỷ. */
export const FINANCE_VOUCHER_DRAFT_LIKE_STATUSES: readonly FinanceVoucherStatus[] = ['DRAFT', 'PENDING', 'REJECTED'];

/** Gộp số đếm (hoặc số tiền) theo trạng thái nội bộ về hai trạng thái hiển thị. */
export function financeDisplayStatusTotals(byStatus: Readonly<Record<FinanceVoucherStatus, number>>): Record<FinanceVoucherDisplayStatus, number> {
  return {
    DRAFT: FINANCE_VOUCHER_DRAFT_LIKE_STATUSES.reduce((sum, status) => sum + (byStatus[status] ?? 0), 0),
    APPROVED: byStatus.APPROVED ?? 0,
  };
}

export type FinanceAccountType = 'BANK' | 'CASH';
export const FINANCE_ACCOUNT_TYPE_LABELS: Readonly<Record<FinanceAccountType, string>> = {
  BANK: 'Tài khoản ngân hàng',
  CASH: 'Quỹ tiền mặt',
};

export const FINANCE_CURRENCY = 'VND';

/** Số tiền tối đa một dòng: giữ trong miền số nguyên an toàn của JSON và numeric(18,2). */
export const FINANCE_MAX_AMOUNT = 999_999_999_999_999;

/** Danh sách ngân hàng thường dùng tại Việt Nam, cho ô chọn "Ngân hàng". */
export const FINANCE_BANKS: readonly string[] = [
  'Vietcombank (VCB)',
  'VietinBank (CTG)',
  'BIDV',
  'Agribank',
  'Techcombank (TCB)',
  'MB Bank (MBB)',
  'ACB',
  'VPBank',
  'Sacombank (STB)',
  'TPBank',
  'HDBank',
  'VIB',
  'SHB',
  'OCB',
  'MSB',
  'SeABank',
  'Eximbank (EIB)',
  'LPBank',
  'Nam A Bank',
  'Bac A Bank',
  'ABBank',
  'PVcomBank',
  'Kienlongbank',
  'Viet Capital Bank',
  'NCB',
  'Saigonbank',
  'BaoViet Bank',
  'VietBank',
  'PG Bank',
  'Shinhan Bank Việt Nam',
  'Woori Bank Việt Nam',
  'HSBC Việt Nam',
  'Standard Chartered Việt Nam',
  'Ngân hàng khác',
];

/* ----------------------------- Tài khoản ----------------------------- */

export interface FinanceAccount {
  id: string;
  code: string;
  name: string;
  accountType: FinanceAccountType;
  bankName: string | null;
  accountNumber: string | null;
  accountHolder: string | null;
  branch: string | null;
  currency: string;
  /** null khi người xem không được xem số dư, như `balance`. */
  openingBalance: number | null;
  openingDate: string;
  /** Cho phép số dư âm (thấu chi). Mặc định không: phiếu chi/chuyển làm âm số dư sẽ không được duyệt. */
  allowNegative: boolean;
  isActive: boolean;
  note: string | null;
  /**
   * Số dư hiện tại = số dư đầu kỳ + toàn bộ bút toán đã ghi sổ.
   * null khi người xem chỉ có quyền lập phiếu (được chọn tài khoản nhưng không xem số dư).
   */
  balance: number | null;
  /** Tổng phiếu chi/chuyển đang chờ duyệt: tiền có thể sắp ra khỏi tài khoản. */
  pendingOut: number | null;
  /**
   * Số phiếu ĐÃ DUYỆT liên quan tới tài khoản, theo loại (chuyển tiền tính cho cả tài khoản nguồn và đích).
   * null khi người xem không được xem số liệu tài khoản.
   */
  receiptCount: number | null;
  paymentCount: number | null;
  transferCount: number | null;
  /**
   * Tiền thu = mọi khoản đã ghi sổ vào tài khoản (phiếu thu và chuyển tiền đến), Tiền chi = mọi khoản đã ghi sổ ra
   * (phiếu chi và chuyển tiền đi); phần đảo phiếu trừ vào đúng bên đã ghi. Số dư (Tổng tiền) = đầu kỳ + thu - chi.
   */
  totalReceipts: number | null;
  totalPayments: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface SaveFinanceAccountRequest {
  code: string;
  name: string;
  accountType: FinanceAccountType;
  bankName?: string | null;
  accountNumber?: string | null;
  accountHolder?: string | null;
  branch?: string | null;
  /** Chỉ nhận khi tạo mới, hoặc khi tài khoản chưa có bút toán nào. */
  openingBalance?: number;
  openingDate?: string;
  allowNegative?: boolean;
  isActive?: boolean;
  note?: string | null;
}

/** Một dòng sổ cái của tài khoản. */
export interface FinanceLedgerEntry {
  id: string;
  accountId: string;
  voucherId: string;
  voucherCode: string;
  voucherKind: FinanceVoucherKind;
  postedDate: string;
  /** Dương: tiền vào; âm: tiền ra. */
  amount: number;
  /** Số dư sau bút toán (tính theo thứ tự ghi sổ). */
  balanceAfter: number;
  description: string | null;
  isReversal: boolean;
  createdAt: string;
}

/* ------------------------------ Danh mục ------------------------------ */

export interface FinanceReason {
  id: string;
  /** Lý do thu hoặc lý do chi. */
  kind: 'RECEIPT' | 'PAYMENT';
  code: string;
  name: string;
  isActive: boolean;
  note: string | null;
  /** Phiếu dùng lý do này bắt buộc hạch toán cho dự án (như "Chi theo dự án"). */
  requireProject: boolean;
}
export interface SaveFinanceReasonRequest {
  kind: 'RECEIPT' | 'PAYMENT';
  code: string;
  name: string;
  isActive?: boolean;
  note?: string | null;
  requireProject?: boolean;
}

/** Nhóm đối tượng thu/chi (khách hàng, nhà cung cấp, nhân viên...). */
export interface FinanceCounterpartyGroup {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}
export interface SaveFinanceCounterpartyGroupRequest {
  code: string;
  name: string;
  isActive?: boolean;
}

export interface FinanceCatalogs {
  reasons: FinanceReason[];
  counterpartyGroups: FinanceCounterpartyGroup[];
}

/* ------------------------------- Phiếu ------------------------------- */

export interface FinanceVoucherLine {
  id?: string;
  lineNo?: number;
  description: string;
  quantity: number;
  unitAmount: number;
  /** = quantity * unitAmount, làm tròn 2 chữ số. Server luôn tính lại. */
  total: number;
}

export interface FinanceVoucherInvoice {
  id?: string;
  invoiceNo: string;
  invoiceDate: string | null;
  taxCode: string | null;
  amount: number;
}

/**
 * Hạch toán nội bộ của phiếu thu/chi: tiền thuộc về một dự án hoặc một công việc của dự án (Workspace).
 * Chỉ phần này được cộng vào tổng thu chi của dự án. Mã và tên là bản chụp lúc gắn, do Workspace xác nhận khi lưu phiếu.
 */
export type FinanceAllocationType = 'PROJECT';
export const FINANCE_ALLOCATION_LABELS: Readonly<Record<FinanceAllocationType, string>> = {
  PROJECT: 'Hạch toán cho dự án',
};

export interface FinanceAllocation {
  type: FinanceAllocationType;
  projectId: string;
  projectCode: string;
  projectName: string;
  /** Luôn rỗng: hạch toán chỉ ở cấp dự án. Giữ trường để client cũ đọc được. */
  workItemId: null;
  workItemCode: null;
  workItemTitle: null;
}

/** Nhãn gọn của hạch toán: "DA001 - Tên dự án". */
export function financeAllocationLabel(allocation: Pick<FinanceAllocation, 'projectCode' | 'projectName'>): string {
  return `${allocation.projectCode} - ${allocation.projectName}`;
}

/** Dự án liên quan: chỉ để tham chiếu, không cộng vào tổng thu chi của dự án. */
export interface FinanceRelatedProject {
  projectId: string;
  projectCode: string;
  projectName: string;
}

/**
 * Yêu cầu gắn hạch toán; mã/tên không nhận từ client mà lấy từ Workspace.
 *
 * Hạch toán nội bộ chỉ ở CẤP DỰ ÁN (như sổ chứng từ theo dự án): không hạch toán xuống công việc. Phiếu cũ từng hạch toán cho
 * công việc vẫn còn dữ liệu nhưng được đọc như hạch toán cho dự án chứa công việc đó.
 */
export interface FinanceAllocationInput {
  type: 'PROJECT';
  projectId: string;
}

/** Chứng từ đính kèm thủ công (ATTACHMENT) hay ảnh dán trực tiếp vào ô Ghi chú (NOTE_IMAGE); hai loại dùng chung kho nhưng đếm giới hạn riêng. */
export type FinanceAttachmentPurpose = 'ATTACHMENT' | 'NOTE_IMAGE';

export interface FinanceVoucherAttachment {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string | null;
  uploadedByName: string | null;
  uploadedAt: string;
  purpose: FinanceAttachmentPurpose;
}

/** Ghi chú lưu HTML (rich text); ảnh dán vào được tham chiếu bằng marker ổn định, không nhúng base64. */
export const FINANCE_NOTE_MAX_LENGTH = 20_000;
export const financeNoteImageMarker = (attachmentId: string): string => `voucher-note-image://${attachmentId}`;
const NOTE_IMAGE_MARKER_PATTERN = /^voucher-note-image:\/\/([0-9a-f-]{36})$/i;
export const financeNoteImageIdOf = (src: string): string | null => NOTE_IMAGE_MARKER_PATTERN.exec(src)?.[1] ?? null;

export type FinanceVoucherEventAction =
  | 'CREATED'
  | 'UPDATED'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'RETURNED'
  | 'CANCELLED'
  | 'REVERSED'
  /** Phiếu tạo từ bước Tài chính: người khác nhận xử lý thay người đang giữ khoá mềm. */
  | 'TAKEN_OVER';

export const FINANCE_VOUCHER_EVENT_LABELS: Readonly<Record<FinanceVoucherEventAction, string>> = {
  CREATED: 'Tạo phiếu',
  UPDATED: 'Sửa phiếu',
  SUBMITTED: 'Gửi duyệt',
  APPROVED: 'Duyệt và ghi sổ',
  REJECTED: 'Từ chối',
  RETURNED: 'Trả về chỉnh sửa',
  CANCELLED: 'Huỷ phiếu',
  REVERSED: 'Huỷ phiếu đã ghi sổ (đảo bút toán)',
  TAKEN_OVER: 'Nhận xử lý thay',
};

export interface FinanceVoucherEvent {
  id: string;
  action: FinanceVoucherEventAction;
  actorId: string | null;
  actorName: string | null;
  note: string | null;
  createdAt: string;
}

export interface FinanceVoucherSummary {
  id: string;
  kind: FinanceVoucherKind;
  code: string;
  voucherDate: string;
  postingDate: string;
  content: string;
  reasonId: string | null;
  reasonName: string | null;
  accountId: string | null;
  accountName: string | null;
  destAccountId: string | null;
  destAccountName: string | null;
  counterpartyGroupName: string | null;
  /** Người nộp tiền (phiếu thu) / người nhận tiền (phiếu chi); chữ tự do, không bắt buộc. */
  counterpartyName: string | null;
  totalAmount: number;
  status: FinanceVoucherStatus;
  createdBy: string;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  /**
   * Đang chạy qua quy trình duyệt (Procedure), duyệt trực tiếp, hay INHERITED: phiếu tạo từ bước Tài chính của một hồ sơ
   * quy trình (đã duyệt ở quy trình, kế toán chỉ ghi sổ hoặc trả hồ sơ).
   */
  approvalMode: FinanceApprovalMode;
  /** Hạch toán nội bộ, hiển thị ở danh sách. */
  allocation: FinanceAllocation | null;
  /** Mã nháp cấp lúc lập phiếu; giữ suốt vòng đời để tra cứu. Null với phiếu cũ đã ghi sổ trước khi có mã nháp. */
  draftCode: string | null;
  /** Mã chính thức cấp lúc ghi sổ; null khi phiếu chưa từng ghi sổ. `code` là mã đang hiển thị. */
  officialCode: string | null;
  /** Mã hồ sơ quy trình đã tạo ra phiếu (INHERITED); null với phiếu thường. */
  sourceCode: string | null;
  /** Phiếu có nguồn ngoài Quy trình (CRM): người đề nghị bên nguồn; "Người lập" là hệ thống ("Tự động từ CRM"). */
  requestedByName?: string | null;
  /**
   * Trường bắt buộc còn thiếu để duyệt ghi sổ (`financeMissingFields`), chỉ tính cho phiếu thu/chi chưa ghi sổ; rỗng khi đã đủ.
   * Vắng ở dữ liệu cũ hoặc nơi không tính (bảng điều khiển).
   */
  missingFields?: FinanceRequiredField[];
  /** Phiếu chi khác người xem thấy được và có thể là cùng một khoản; chỉ tính cho phiếu chi chưa ghi sổ. */
  duplicates?: FinanceVoucherDuplicate[];
}

export interface FinanceVoucherDuplicate {
  id: string;
  code: string;
  voucherDate: string;
  /** Hoá đơn trùng; null khi trùng người nhận và số tiền, ngày phiếu gần nhau. */
  invoiceNo: string | null;
}

export interface FinanceVoucher extends FinanceVoucherSummary {
  counterpartyGroupId: string | null;
  counterpartyAccountNo: string | null;
  counterpartyBank: string | null;
  /** Hạch toán nội bộ (null: chưa hạch toán). Lệnh chuyển tiền không có. */
  allocation: FinanceAllocation | null;
  taxIncluded: boolean;
  taxRate: number;
  /** Phần thuế trong tổng tiền khi "Bao gồm thuế". */
  taxAmount: number;
  note: string | null;
  decisionNote: string | null;
  decidedBy: string | null;
  decidedByName: string | null;
  revision: number;
  lines: FinanceVoucherLine[];
  invoices: FinanceVoucherInvoice[];
  relatedProjects: FinanceRelatedProject[];
  attachments: FinanceVoucherAttachment[];
  events: FinanceVoucherEvent[];
  /** Phiếu đã ghi sổ: tiền đã vào/ra tài khoản. */
  posted: boolean;
  /** Tiến độ quy trình (chế độ PROCEDURE). */
  procedure: FinanceProcedureProgress | null;
  /** Hồ sơ quy trình đã tạo ra phiếu (chế độ INHERITED). */
  source: FinanceVoucherSource | null;
  /**
   * Công việc Workspace gắn với hồ sơ đã tạo phiếu, để hiện ở khối "Liên quan" (chỉ tham chiếu, KHÔNG phải đích hạch toán). Null khi
   * phiếu không từ hồ sơ có công việc, hoặc Workspace không trả lời lúc đọc phiếu.
   */
  linkedWorkItem?: FinanceLinkedWorkItem | null;
  /** Thao tác người xem được phép làm ngay bây giờ. */
  permissions: FinanceVoucherPermissions;
}

/** Công việc Workspace liên quan tới phiếu (qua hồ sơ Quy trình). */
export interface FinanceLinkedWorkItem {
  id: string;
  code: string;
  title: string;
  status: string;
  projectId: string;
}

/** Liên kết (đổi) dự án hạch toán nội bộ của phiếu đã duyệt. Dự án do Workspace tra, không nhận mã tên từ client. */
export interface LinkFinanceVoucherProjectRequest {
  projectId: string;
  note?: string;
  revision?: number;
}

/** Sửa nội dung, diễn giải của phiếu đã duyệt (không đổi số tiền, tài khoản, ngày). Chỉ người đã duyệt phiếu. */
export interface EditApprovedFinanceVoucherRequest {
  content?: string;
  lines?: { id: string; description: string }[];
  note?: string;
  revision?: number;
}

export interface FinanceVoucherPermissions {
  canEdit: boolean;
  canSubmit: boolean;
  canApprove: boolean;
  canReject: boolean;
  canCancel: boolean;
  /** Huỷ phiếu đã ghi sổ (đảo bút toán). */
  canReverse: boolean;
  /** Phiếu đã duyệt (không từ hồ sơ quy trình): liên kết / đổi dự án hạch toán nội bộ; người có quyền Tài chính trên loại phiếu. */
  canLinkProject?: boolean;
  /** Phiếu đã duyệt (không từ hồ sơ quy trình): sửa nội dung, diễn giải; chỉ người đã duyệt phiếu này. */
  canEditApproved?: boolean;
  canDelete: boolean;
  /** Phiếu duyệt qua quy trình đang kẹt (chưa tạo được hồ sơ hoặc chưa ghi sổ được): được bấm thử lại/áp lại. */
  canRetryProcedure: boolean;
  /**
   * Người xem có quyền duyệt loại phiếu này nhưng chưa "Duyệt ghi sổ" ngay được (thiếu thông tin bắt buộc, không được tự duyệt,
   * loại phiếu duyệt qua quy trình...): lý do để giao diện hiện nút mờ kèm giải thích. null khi duyệt được hoặc không liên quan.
   * Áp cho cả duyệt thường (`canApprove`) và ghi sổ phiếu có nguồn (`sourced.canPost`).
   */
  approveBlockedReason?: string | null;
  /** Phiếu có nguồn hồ sơ (INHERITED): thao tác của kế toán. Phiếu thường luôn là false. */
  sourced: FinanceSourcedVoucherPermissions;
}

export interface SaveFinanceVoucherRequest {
  kind: FinanceVoucherKind;
  voucherDate: string;
  postingDate: string;
  content: string;
  reasonId?: string | null;
  /** Phiếu thu/chi: tài khoản thu/chi. Lệnh chuyển: tài khoản nguồn. */
  accountId?: string | null;
  destAccountId?: string | null;
  counterpartyGroupId?: string | null;
  /** Người nộp/nhận tiền, số tài khoản, ngân hàng: chữ tự do, không bắt buộc. */
  counterpartyName?: string | null;
  counterpartyAccountNo?: string | null;
  counterpartyBank?: string | null;
  /** Hạch toán nội bộ cho dự án/công việc (phiếu thu/chi). */
  allocation?: FinanceAllocationInput | null;
  taxIncluded?: boolean;
  taxRate?: number;
  note?: string | null;
  /** Lệnh chuyển tiền: số tiền một dòng. Phiếu thu/chi tính từ `lines`. */
  amount?: number;
  lines?: FinanceVoucherLine[];
  invoices?: FinanceVoucherInvoice[];
  /** Id dự án liên quan (tham chiếu, không cộng vào tổng của dự án). */
  relatedProjectIds?: string[];
  /** Phiên bản đang sửa, để phát hiện sửa chồng. */
  revision?: number;
}

export interface FinanceVoucherListQuery {
  kind: FinanceVoucherKind;
  status?: FinanceVoucherStatus;
  search?: string;
  accountId?: string;
  reasonId?: string;
  /** Phiếu hạch toán cho dự án này (kể cả công việc thuộc dự án). */
  projectId?: string;
  from?: string;
  to?: string;
  /**
   * Chỉ phiếu của tôi / chờ tôi duyệt / chờ tôi ghi sổ (phiếu từ quy trình mà tôi được giao bước Tài chính) /
   * chờ ghi sổ (mọi phiếu từ quy trình đang chờ, cho người có quyền duyệt loại phiếu).
   */
  scope?: 'mine' | 'to-approve' | 'to-post' | 'awaiting-post';
  /** Chỉ phiếu tạo từ quy trình. */
  source?: 'procedure';
  /** Bỏ phiếu lương: Trợ lý không được đọc lương. */
  excludePayroll?: boolean;
  /** Sắp xếp theo cột (danh sách trắng `FINANCE_VOUCHER_SORT_KEYS`); vắng thì mới nhất trước theo ngày phiếu. */
  sort?: FinanceVoucherSortKey;
  /** Chiều sắp xếp; mặc định `asc` khi có `sort`. */
  direction?: FinanceSortDirection;
  page?: number;
  pageSize?: number;
}

/** Cột sắp xếp được của danh sách phiếu (máy chủ chỉ nhận đúng các mã này). */
export const FINANCE_VOUCHER_SORT_KEYS = [
  'code',
  'voucher-date',
  'content',
  'reason',
  'account',
  'counterparty',
  'person',
  'allocation',
  'amount',
  'status',
  'created-by',
] as const;
export type FinanceVoucherSortKey = (typeof FINANCE_VOUCHER_SORT_KEYS)[number];
export type FinanceSortDirection = 'asc' | 'desc';

export interface FinancePage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface FinanceVoucherList extends FinancePage<FinanceVoucherSummary> {
  /** Số phiếu theo trạng thái (theo bộ lọc nhưng không theo trạng thái), cho các tab. */
  statusCounts: Record<FinanceVoucherStatus, number>;
  /** Tổng tiền các phiếu đã duyệt trong bộ lọc. */
  approvedTotal: number;
  /** Tổng tiền theo trạng thái (cùng bộ lọc như `statusCounts`), cho thẻ tổng kết kỳ: đã duyệt, chờ duyệt, nháp... */
  statusAmounts: Record<FinanceVoucherStatus, number>;
}

/* ------------------- Phiếu cần tôi xử lý (thẻ ở Bảng điều khiển) ------------------- */

/** Việc của một phiếu với người xử lý: duyệt ghi sổ phiếu chờ duyệt, hoặc ghi sổ phiếu từ quy trình được giao cho mình. */
export const FINANCE_TASK_KINDS = ['to-approve', 'to-post'] as const;
export type FinanceTaskKind = (typeof FINANCE_TASK_KINDS)[number];

export const FINANCE_TASK_LABELS: Readonly<Record<FinanceTaskKind, string>> = {
  'to-approve': 'Chờ duyệt',
  'to-post': 'Chờ ghi sổ',
};

/** Đường dẫn trang Tài chính (đã gồm `/modules/finance`) cho từng loại phiếu. */
export const FINANCE_KIND_ROUTES: Readonly<Record<FinanceVoucherKind, string>> = {
  RECEIPT: '/modules/finance/receipts',
  PAYMENT: '/modules/finance/payments',
  TRANSFER: '/modules/finance/transfers',
};

/** Một phiếu đang chờ người dùng xử lý. */
export interface FinanceMyTaskItem {
  id: string;
  kind: FinanceVoucherKind;
  task: FinanceTaskKind;
  code: string;
  /** Nội dung phiếu, dùng làm tiêu đề dòng. */
  title: string;
  createdByName: string | null;
  /** null khi người xem không được xem tiền của phiếu (quy tắc xem phiếu của Tài chính). */
  amount: number | null;
  voucherDate: string;
  createdAt: string;
  /** Trạng thái nội bộ của phiếu. */
  status: FinanceVoucherStatus;
  /** Trang mở phiếu, ví dụ `/modules/finance/payments/<id>`. */
  path: string;
}

/** Số phiếu chờ theo loại phiếu và loại việc, kèm trang danh sách đã lọc sẵn để xem đủ. */
export interface FinanceMyTaskGroup {
  kind: FinanceVoucherKind;
  task: FinanceTaskKind;
  total: number;
  path: string;
}

/** `GET /v1/my-tasks`: phiếu cần người dùng xử lý. `canProcess = false` khi người dùng không có quyền duyệt hay ghi sổ loại phiếu nào. */
export interface FinanceMyTasks {
  canProcess: boolean;
  total: number;
  /** Tối đa `limit` phiếu, chờ lâu nhất lên đầu. */
  items: FinanceMyTaskItem[];
  groups: FinanceMyTaskGroup[];
}

export interface FinanceDecisionRequest {
  note?: string;
}

/**
 * Kết quả "Huỷ" phiếu (`POST /vouchers/:id/cancel`). Phiếu chưa từng ghi sổ bị XOÁ hẳn (`deleted = true`). Phiếu đã ghi sổ được
 * đảo bút toán rồi ẩn khỏi mọi danh sách (`deleted = false`): sổ cái chỉ được thêm, không xoá, nên dòng phiếu còn giữ để bút toán
 * gốc và bút toán đảo vẫn trỏ về được.
 */
export interface FinanceCancelVoucherResult {
  id: string;
  code: string;
  deleted: boolean;
}

/** Cột hiển thị của một danh sách phiếu theo từng người dùng; `columns: null` là dùng bộ cột mặc định. */
export interface FinanceListColumns {
  listKey: FinanceVoucherKind;
  columns: string[] | null;
}
export interface SaveFinanceListColumnsRequest {
  columns: string[] | null;
}

/** Số phiếu tối đa mỗi lần duyệt hàng loạt. */
export const FINANCE_BULK_APPROVE_MAX = 100;

export interface FinanceBulkApproveRequest {
  ids: string[];
  note?: string;
}

/**
 * Nhóm lý do một phiếu bị bỏ qua khi duyệt hàng loạt: INCOMPLETE thiếu thông tin bắt buộc (hoặc thông tin không hợp lệ: lý do,
 * tài khoản ngừng dùng...); FORBIDDEN không được duyệt (không có quyền, không được tự duyệt, không thấy phiếu); SOURCED phiếu tạo
 * từ hồ sơ quy trình hoặc phân hệ khác (ghi sổ từng phiếu); PROCEDURE loại phiếu hoặc phiếu đang duyệt qua quy trình; STATE phiếu
 * đã duyệt hoặc đã huỷ; OTHER các lỗi ghi sổ khác (khoá sổ, số dư không đủ...).
 */
export type FinanceBulkSkipReason = 'INCOMPLETE' | 'FORBIDDEN' | 'SOURCED' | 'PROCEDURE' | 'STATE' | 'OTHER';
export const FINANCE_BULK_SKIP_REASON_LABELS: Readonly<Record<FinanceBulkSkipReason, string>> = {
  INCOMPLETE: 'Chưa đủ thông tin',
  FORBIDDEN: 'Không được duyệt',
  SOURCED: 'Phiếu từ hồ sơ quy trình',
  PROCEDURE: 'Duyệt qua quy trình',
  STATE: 'Không còn chờ duyệt',
  OTHER: 'Chưa ghi sổ được',
};

/**
 * Duyệt hàng loạt: mỗi phiếu ghi sổ trong giao dịch riêng, phiếu không đủ điều kiện bị bỏ qua (`failed`, kèm lý do) và không làm
 * hỏng các phiếu khác.
 */
export interface FinanceBulkApproveResult {
  approved: { id: string; code: string }[];
  failed: { id: string; code: string | null; message: string; reason?: FinanceBulkSkipReason }[];
}

/* --------------------------- Quy trình duyệt --------------------------- */

/** Cách duyệt của phiếu. Cấu hình theo loại phiếu chỉ chọn DIRECT/PROCEDURE; INHERITED chỉ có ở phiếu tạo từ quy trình. */
export type FinanceApprovalMode = 'DIRECT' | 'PROCEDURE' | 'INHERITED';
export type FinanceBindingMode = Exclude<FinanceApprovalMode, 'INHERITED'>;

export interface FinanceApprovalBinding {
  kind: FinanceVoucherKind;
  mode: FinanceBindingMode;
  procedureDefinitionId: string | null;
  procedureDefinitionName: string | null;
  isActive: boolean;
}
export interface SaveFinanceApprovalBindingRequest {
  mode: FinanceBindingMode;
  procedureDefinitionId?: string | null;
}

export interface SaveFinanceApprovalBindingResponse {
  binding: FinanceApprovalBinding;
  /** Cảnh báo cấu hình (không chặn lưu), ví dụ bước đầu của quy trình không chỉ có vai S. */
  warnings: string[];
}

/** Thao tác trên hồ sơ quy trình của phiếu, thực hiện bằng phiên của chính người dùng. */
export type FinanceProcedureActionKind = 'approve' | 'reject' | 'return';
export interface FinanceProcedureActionRequest {
  action: FinanceProcedureActionKind;
  comment?: string;
  /** Mã chống gửi trùng do giao diện sinh cho mỗi lần bấm. */
  idempotencyKey: string;
}

export interface FinanceProcedureProgress {
  instanceId: string | null;
  instanceCode: string | null;
  status: string;
  currentStepName: string | null;
  currentAssigneeName: string | null;
  canAct: boolean | null;
  /**
   * START_PENDING/FAILED: chưa tạo được hồ sơ; RUNNING: đang chạy; APPLIED: kết quả đã áp vào phiếu;
   * CONFLICT: quy trình đã duyệt nhưng chưa ghi sổ được (xem lastError); CLOSED: lần gửi cũ.
   */
  syncStatus: string;
  lastError: string | null;
}

export interface FinanceProcedureDefinitionOption {
  id: string;
  code: string;
  name: string;
}

/* ------------------------------- Báo cáo ------------------------------- */

export interface FinanceReportQuery {
  from: string;
  to: string;
  accountId?: string;
  /** Nhiều tài khoản (báo cáo chọn theo danh sách); có thì thay cho `accountId`. Bỏ trống: mọi tài khoản. */
  accountIds?: readonly string[];
  /** Chỉ phiếu hạch toán cho dự án này. */
  projectId?: string;
}

export interface FinanceCashflowPoint {
  /** Ngày (YYYY-MM-DD) hoặc tháng (YYYY-MM) tuỳ độ chi tiết. */
  period: string;
  receipts: number;
  payments: number;
  net: number;
}

export interface FinanceBreakdownRow {
  id: string | null;
  name: string;
  amount: number;
  count: number;
}

export interface FinanceAccountMovement {
  accountId: string;
  accountName: string;
  openingBalance: number;
  receipts: number;
  payments: number;
  transfersIn: number;
  transfersOut: number;
  closingBalance: number;
}

export interface FinanceReport {
  from: string;
  to: string;
  granularity: 'day' | 'month';
  totals: { receipts: number; payments: number; net: number; receiptCount: number; paymentCount: number; transferCount: number };
  cashflow: FinanceCashflowPoint[];
  receiptsByReason: FinanceBreakdownRow[];
  paymentsByReason: FinanceBreakdownRow[];
  /** Theo dự án hạch toán (công việc gộp về dự án chứa nó); phiếu chưa hạch toán gộp vào "Chưa hạch toán". */
  receiptsByProject: FinanceBreakdownRow[];
  paymentsByProject: FinanceBreakdownRow[];
  accounts: FinanceAccountMovement[];
}

export interface FinanceLedgerReportQuery {
  from: string;
  to: string;
  /** Bỏ trống: tồn quỹ toàn công ty (chuyển tiền nội bộ không hiện vì tổng không đổi). */
  accountId?: string;
  /** Nhiều tài khoản; có thì thay cho `accountId`. Chuyển tiền giữa các tài khoản đã chọn hiện cả hai chiều. */
  accountIds?: readonly string[];
  /** Vị trí dòng bắt đầu của trang. */
  offset?: number;
  limit?: number;
  /** Tìm chung theo mã phiếu và nội dung (không phân biệt hoa thường). */
  search?: string;
}

/** Một dòng báo cáo thu chi: một bút toán sổ cái kèm tồn quỹ sau bút toán. */
export interface FinanceLedgerReportRow {
  id: string;
  voucherId: string;
  voucherCode: string;
  voucherKind: FinanceVoucherKind;
  content: string;
  createdByName: string | null;
  createdAt: string;
  postedDate: string;
  accountId: string;
  accountName: string;
  /** Phát sinh thu (tiền vào), 0 nếu là chi. */
  receipt: number;
  /** Phát sinh chi (tiền ra), 0 nếu là thu. */
  payment: number;
  /** Tồn quỹ sau dòng này (theo ngày hạch toán rồi thứ tự ghi sổ). */
  balanceAfter: number;
  isReversal: boolean;
}

export interface FinanceLedgerReport {
  from: string;
  to: string;
  /** Dư đầu kỳ = số dư đầu kỳ tài khoản + bút toán trước ngày bắt đầu. */
  openingBalance: number;
  /** Tồn quỹ cuối kỳ (cả kỳ, không phụ thuộc ô tìm kiếm). */
  closingBalance: number;
  /** Cộng phát sinh của các dòng khớp tìm kiếm (không tìm: cả kỳ). */
  totalReceipts: number;
  totalPayments: number;
  /** Số dòng khớp tìm kiếm (để cắt trang). */
  total: number;
  offset: number;
  items: FinanceLedgerReportRow[];
}

export interface FinanceDashboard {
  today: string;
  monthFrom: string;
  monthTo: string;
  monthReceipts: number;
  monthPayments: number;
  monthNet: number;
  totalBalance: number;
  pendingApprovalCount: number;
  pendingApprovalAmount: number;
  myDraftCount: number;
  cashflow: FinanceCashflowPoint[];
  accounts: Pick<FinanceAccount, 'id' | 'code' | 'name' | 'accountType' | 'balance' | 'pendingOut'>[];
  recent: FinanceVoucherSummary[];
}

/* ---------------------------- Cài đặt & quyền ---------------------------- */

export interface FinanceSettings {
  /** Không ghi sổ/đảo phiếu có ngày hạch toán trước hoặc bằng ngày này. */
  booksLockedUntil: string | null;
  /** Cho phép người lập tự duyệt phiếu của mình (mặc định tắt: tách người lập và người duyệt). */
  allowSelfApproval: boolean;
  /**
   * Bắt buộc hạch toán dự án: phiếu thu/chi phải chọn dự án (hoặc công việc) mới gửi duyệt hay ghi sổ được. Mặc định tắt.
   * Bật thì mọi khoản thu chi đều có chỗ ở một dự án, nên sổ chứng từ của dự án không bỏ sót khoản nào.
   */
  requireAllocation: boolean;
  /**
   * Mặc định điền sẵn ở form SỬA phiếu sinh từ quy trình khi lý do / tài khoản còn trống (id danh mục của chính tenant).
   * Không ghi vào DB lúc tạo phiếu; để trống (null) thì không điền.
   */
  procedureVoucherDefaults: FinanceProcedureVoucherDefaults;
}
export interface FinanceProcedureVoucherDefaults {
  expenseReasonId: string | null;
  incomeReasonId: string | null;
  expenseAccountId: string | null;
  incomeAccountId: string | null;
}
export interface SaveFinanceSettingsRequest {
  booksLockedUntil?: string | null;
  allowSelfApproval?: boolean;
  requireAllocation?: boolean;
  /** Gửi nguyên khối 4 giá trị (null = bỏ chọn); vắng thì giữ nguyên. */
  procedureVoucherDefaults?: Partial<FinanceProcedureVoucherDefaults>;
}

export const EMPTY_PROCEDURE_VOUCHER_DEFAULTS: FinanceProcedureVoucherDefaults = {
  expenseReasonId: null,
  incomeReasonId: null,
  expenseAccountId: null,
  incomeAccountId: null,
};

/**
 * Giá trị điền sẵn ở form sửa phiếu từ quy trình. Chỉ điền ô còn trống, chỉ khi mặc định tenant cấu hình còn hiệu lực
 * (lý do đúng loại và còn dùng; tài khoản còn dùng). Phiếu chuyển tiền không có lý do nên không điền.
 */
export function procedureVoucherPrefill(
  kind: FinanceVoucherKind,
  current: { reasonId?: string | null; accountId?: string | null },
  defaults: FinanceProcedureVoucherDefaults | null | undefined,
  catalogs: { reasons: readonly Pick<FinanceReason, 'id' | 'kind' | 'isActive'>[] } | null | undefined,
  accounts: readonly Pick<FinanceAccount, 'id' | 'isActive'>[] | null | undefined,
): { reasonId?: string; accountId?: string } {
  if (!defaults || kind === 'TRANSFER') return {};
  const reasonId = kind === 'PAYMENT' ? defaults.expenseReasonId : defaults.incomeReasonId;
  const accountId = kind === 'PAYMENT' ? defaults.expenseAccountId : defaults.incomeAccountId;
  const patch: { reasonId?: string; accountId?: string } = {};
  if (!current.reasonId && reasonId && catalogs?.reasons.some((r) => r.id === reasonId && r.isActive && r.kind === (kind === 'PAYMENT' ? 'PAYMENT' : 'RECEIPT'))) patch.reasonId = reasonId;
  if (!current.accountId && accountId && accounts?.some((a) => a.id === accountId && a.isActive)) patch.accountId = accountId;
  return patch;
}

export interface FinanceCapabilities {
  canManage: boolean;
  canReadAll: boolean;
  receipt: { create: boolean; approve: boolean; reverse?: boolean; delete?: boolean };
  payment: { create: boolean; approve: boolean; reverse?: boolean; delete?: boolean };
  transfer: { create: boolean; approve: boolean; reverse?: boolean; delete?: boolean };
  canManageAccounts: boolean;
  canReadReports: boolean;
  canManageSettings: boolean;
  canLockBooks?: boolean;
  canProcessVoucherSource?: boolean;
  canTakeOverVoucherSource?: boolean;
  procedureAvailable: boolean;
}

/** Quyền tạo/duyệt theo loại phiếu. */
export const FINANCE_KIND_PERMISSIONS: Readonly<
  Record<FinanceVoucherKind, { create: string; approve: string; reverse: string; delete: string }>
> = {
  RECEIPT: { create: 'finance.receipt.create', approve: 'finance.receipt.approve', reverse: 'finance.receipt.reverse', delete: 'finance.receipt.delete' },
  PAYMENT: { create: 'finance.payment.create', approve: 'finance.payment.approve', reverse: 'finance.payment.reverse', delete: 'finance.payment.delete' },
  TRANSFER: { create: 'finance.transfer.create', approve: 'finance.transfer.approve', reverse: 'finance.transfer.reverse', delete: 'finance.transfer.delete' },
};

/* --------------------------- Hàm tính dùng chung --------------------------- */

/** Làm tròn tiền 2 chữ số thập phân (half away from zero) mà không sinh sai số nhị phân. */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  // Dịch dấu phẩy bằng số mũ trên chuỗi thập phân để 1.005 làm tròn thành 1.01 (1.005 * 100 = 100.49999...).
  const text = String(abs);
  if (text.includes('e')) return (sign * Math.round(abs * 100)) / 100;
  return sign * Number(`${Math.round(Number(`${text}e2`))}e-2`);
}

export function financeLineTotal(quantity: number, unitAmount: number): number {
  return roundMoney(quantity * unitAmount);
}

export function financeLinesTotal(lines: readonly Pick<FinanceVoucherLine, 'quantity' | 'unitAmount'>[]): number {
  return roundMoney(lines.reduce((sum, line) => sum + financeLineTotal(line.quantity, line.unitAmount), 0));
}

/** Phần thuế nằm trong tổng đã gồm thuế: total - total / (1 + rate%). */
export function financeIncludedTax(total: number, taxRate: number): number {
  if (!(taxRate > 0)) return 0;
  return roundMoney(total - total / (1 + taxRate / 100));
}

/** Kỳ đánh số của một ngày `YYYY-MM-DD`: `YYMM` (2026-10-14 → 2610). */
export function financePeriodOf(date: string): string {
  const [year, month] = date.split('-');
  return `${year.slice(-2)}${month}`;
}

/** Mã chính thức, cấp lúc ghi sổ, đánh số lại từ 1 mỗi kỳ: `PC-2610-0045`. */
export function formatFinanceOfficialCode(kind: FinanceVoucherKind, period: string, sequence: number): string {
  return `${FINANCE_VOUCHER_CODE_PREFIX[kind]}-${period}-${String(sequence).padStart(4, '0')}`;
}

/** Mã nháp, cấp lúc lập phiếu theo dãy riêng: `NHAP_PC_2610_0045`. */
export function formatFinanceDraftCode(kind: FinanceVoucherKind, period: string, sequence: number): string {
  return `NHAP_${FINANCE_VOUCHER_CODE_PREFIX[kind]}_${period}_${String(sequence).padStart(4, '0')}`;
}

export function formatFinanceMoney(value: number): string {
  return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(value);
}

/* ------------------ Trường bắt buộc trước khi duyệt ghi sổ ------------------ */

/**
 * Trường bắt buộc của phiếu thu/chi trước khi gửi duyệt hoặc "Duyệt ghi sổ". Lưu nháp vẫn được khi còn thiếu; máy chủ chặn duyệt
 * (một phiếu, hàng loạt, menu chuột phải) và giao diện báo đúng các trường này. Thứ tự theo thứ tự ô trên biểu mẫu.
 */
export const FINANCE_REQUIRED_FIELDS = [
  'voucherDate',
  'postingDate',
  'content',
  'reason',
  'account',
  'counterpartyName',
  'counterpartyAccountNo',
  'counterpartyBank',
  'allocation',
  'amount',
] as const;
export type FinanceRequiredField = (typeof FINANCE_REQUIRED_FIELDS)[number];

const REQUIRED_FIELD_LABELS: Readonly<Record<'RECEIPT' | 'PAYMENT', Readonly<Record<FinanceRequiredField, string>>>> = {
  RECEIPT: {
    voucherDate: 'Ngày thu',
    postingDate: 'Ngày hạch toán',
    content: 'Nội dung thu',
    reason: 'Lý do thu',
    account: 'Tài khoản thu',
    counterpartyName: 'Người nộp tiền',
    counterpartyAccountNo: 'Số tài khoản nộp tiền',
    counterpartyBank: 'Ngân hàng nộp tiền',
    allocation: 'Dự án hạch toán',
    amount: 'Số tiền (lớn hơn 0)',
  },
  PAYMENT: {
    voucherDate: 'Ngày chi',
    postingDate: 'Ngày hạch toán',
    content: 'Nội dung chi',
    reason: 'Lý do chi',
    account: 'Tài khoản chi',
    counterpartyName: 'Người nhận tiền',
    counterpartyAccountNo: 'Số tài khoản nhận tiền',
    counterpartyBank: 'Ngân hàng nhận tiền',
    allocation: 'Dự án hạch toán',
    amount: 'Số tiền (lớn hơn 0)',
  },
};

/** Dữ liệu tối thiểu để biết phiếu còn thiếu trường nào; dùng chung cho máy chủ (phiếu đã lưu) và biểu mẫu (đang nhập). */
export interface FinanceCompletenessInput {
  kind: FinanceVoucherKind;
  voucherDate?: string | null;
  postingDate?: string | null;
  content?: string | null;
  /** Tổng tiền phiếu (tổng các dòng chi tiết). */
  totalAmount: number;
  reasonId?: string | null;
  accountId?: string | null;
  /** Loại tài khoản thu/chi đã chọn; vắng khi chưa biết thì bỏ qua điều kiện riêng của tài khoản ngân hàng. */
  accountType?: FinanceAccountType | null;
  counterpartyGroupId?: string | null;
  counterpartyName?: string | null;
  counterpartyAccountNo?: string | null;
  counterpartyBank?: string | null;
  /** Phiếu đã hạch toán cho dự án. */
  hasAllocation?: boolean;
  /** Bắt buộc hạch toán dự án: cài đặt chung bật, hoặc lý do đã chọn yêu cầu (như "Chi theo dự án"). */
  allocationRequired?: boolean;
}

const blank = (value: string | null | undefined): boolean => !value || !value.trim();

/**
 * Trường bắt buộc còn thiếu (rỗng = đủ để duyệt ghi sổ). Phiếu thu/chi cần: ngày phiếu, ngày hạch toán, nội dung, lý do, tài khoản
 * thu/chi, số tiền lớn hơn 0, dự án khi bắt buộc hạch toán. Đối tượng thu/chi và người nộp/nhận tiền, số tài khoản và ngân hàng của họ
 * có thể có hoặc không (kể cả phiếu chi từ tài khoản ngân hàng), nên không bắt. Lệnh chuyển tiền giữ luật riêng (không dùng
 * danh sách này).
 */
export function financeMissingFields(input: FinanceCompletenessInput): FinanceRequiredField[] {
  if (input.kind === 'TRANSFER') return [];
  const missing = new Set<FinanceRequiredField>();
  if (blank(input.voucherDate)) missing.add('voucherDate');
  if (blank(input.postingDate)) missing.add('postingDate');
  if (blank(input.content)) missing.add('content');
  if (blank(input.reasonId)) missing.add('reason');
  if (blank(input.accountId)) missing.add('account');
  if (input.allocationRequired && !input.hasAllocation) missing.add('allocation');
  if (!(input.totalAmount > 0)) missing.add('amount');
  return FINANCE_REQUIRED_FIELDS.filter((field) => missing.has(field));
}

/** Nhãn trường bắt buộc theo loại phiếu, khớp nhãn ô trên biểu mẫu ("Tài khoản chi", "Người nhận tiền"...). */
export function financeRequiredFieldLabel(kind: FinanceVoucherKind, field: FinanceRequiredField): string {
  return REQUIRED_FIELD_LABELS[kind === 'RECEIPT' ? 'RECEIPT' : 'PAYMENT'][field];
}

/** Câu báo thiếu: "Còn thiếu: Tài khoản chi, Lý do chi, Người nhận tiền." (rỗng khi không thiếu gì). */
export function financeMissingFieldsMessage(kind: FinanceVoucherKind, fields: readonly FinanceRequiredField[]): string {
  if (!fields.length) return '';
  return `Còn thiếu: ${fields.map((field) => financeRequiredFieldLabel(kind, field)).join(', ')}.`;
}

/* ----------------- Phiếu của dự án (Workspace đọc qua API nội bộ) ----------------- */

/** Phiếu hiển thị trên trang dự án. Chỉ dữ kiện cần thiết: không tài khoản ngân hàng, không người nộp/nhận tiền. */
export interface FinanceProjectVoucher {
  id: string;
  kind: FinanceVoucherKind;
  code: string;
  voucherDate: string;
  content: string;
  reasonName: string | null;
  status: FinanceVoucherStatus;
  totalAmount: number;
  /** ALLOCATION: hạch toán cho dự án/công việc của dự án (được cộng vào tổng); RELATED: chỉ liên quan (không cộng). */
  link: 'ALLOCATION' | 'RELATED';
  workItem: { id: string; code: string; title: string } | null;
  createdByName: string | null;
  /** Ngày hạch toán `YYYY-MM-DD` (sổ chứng từ xếp theo ngày này). */
  postingDate: string;
  /** Lúc lập phiếu. */
  createdAt: string;
  /**
   * Dòng tiền luỹ kế của dự án sau phiếu này (thu trừ chi, cộng dồn theo ngày hạch toán rồi giờ lập), chỉ có ở phiếu ĐÃ GHI SỔ
   * hạch toán cho dự án. Phiếu chờ duyệt/chờ ghi sổ hay chỉ liên quan thì `null`: chưa phải tiền thật của dự án.
   * Tính trên toàn bộ phiếu của dự án nên vẫn đúng khi danh sách bị cắt ở trần.
   */
  balance: number | null;
}

/** Tổng thu/chi của một nhóm phiếu hạch toán: đã duyệt là đã ghi sổ, chờ duyệt chưa ghi sổ. */
export interface FinanceProjectTotals {
  received: number;
  paid: number;
  pendingReceived: number;
  pendingPaid: number;
  receiptCount: number;
  paymentCount: number;
}

/** Thu/chi hạch toán riêng cho một công việc; chi đã duyệt chính là chi phí thực tế của công việc. */
export interface FinanceProjectWorkItemTotals extends FinanceProjectTotals {
  workItemId: string;
  code: string;
  title: string;
}

export interface FinanceProjectVoucherList {
  items: FinanceProjectVoucher[];
  /** Chỉ tính phiếu HẠCH TOÁN cho dự án (gồm cả phiếu hạch toán cho công việc của dự án). */
  totals: FinanceProjectTotals;
  /** Phần hạch toán cho cả dự án, không gắn công việc nào (chi phí chung, thu chung). */
  projectLevel: FinanceProjectTotals;
  /** Phần hạch toán cho từng công việc của dự án; `totals` = `projectLevel` + tổng các dòng này. */
  workItems: FinanceProjectWorkItemTotals[];
  /** Có phiếu nhiều hơn số trả về (trần danh sách). */
  truncated: boolean;
}
