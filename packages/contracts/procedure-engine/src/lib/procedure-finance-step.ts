/**
 * Bước Tài chính: một bước của quy trình mà việc làm thật nằm ở module Tài chính.
 *
 * Khi hồ sơ tới bước này, Quy trình phát `procedure.step.finance_voucher_requested`;
 * Tài chính tự tạo phiếu thu/chi và báo kết quả bằng `finance.voucher.*`. Hai bên
 * không gọi API ghi của nhau và không import hợp đồng của nhau: Tài chính khai lại
 * đúng các tên sự kiện và hình dạng payload dưới đây.
 */
import type { ProcedureAttributeType } from './procedure-flow.types.js';

/** Loại phiếu bước Tài chính tạo ra. Lệnh chuyển tiền không đi qua quy trình. */
export const PROCEDURE_FINANCE_VOUCHER_KINDS = ['PAYMENT', 'RECEIPT'] as const;
export type ProcedureFinanceVoucherKind = (typeof PROCEDURE_FINANCE_VOUCHER_KINDS)[number];

export const PROCEDURE_FINANCE_VOUCHER_KIND_LABELS: Readonly<Record<ProcedureFinanceVoucherKind, string>> = {
  PAYMENT: 'Phiếu chi',
  RECEIPT: 'Phiếu thu',
};

/** Trường của phiếu được lấy từ thuộc tính của hồ sơ. */
export const FINANCE_VOUCHER_SOURCE_FIELDS = [
  'amount',
  'content',
  'counterpartyName',
  'counterpartyAccountNo',
  'counterpartyBank',
  'voucherDate',
] as const;
export type FinanceVoucherSourceField = (typeof FINANCE_VOUCHER_SOURCE_FIELDS)[number];

export const FINANCE_VOUCHER_SOURCE_FIELD_LABELS: Readonly<Record<FinanceVoucherSourceField, string>> = {
  amount: 'Số tiền',
  content: 'Nội dung',
  counterpartyName: 'Người nộp/nhận tiền',
  counterpartyAccountNo: 'Số tài khoản',
  counterpartyBank: 'Ngân hàng',
  voucherDate: 'Ngày lập phiếu',
};

/**
 * Mã thuộc tính tự khớp khi bước không khai ánh xạ, theo thứ tự ưu tiên. Cùng quy
 * ước mã với chiều phiếu → hồ sơ (`FINANCE_PROCEDURE_ATTRIBUTES` bên Tài chính).
 */
export const FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES: Readonly<Record<FinanceVoucherSourceField, readonly string[]>> = {
  amount: ['so_tien', 'amount', 'tong_tien'],
  content: ['noi_dung', 'content'],
  // Thêm cả mã sinh ra từ nhãn hay đặt ở form thanh toán ("Người nhận", "STK người nhận", "Ngân hàng người nhận").
  counterpartyName: [
    'nguoi_nop_nhan',
    'counterparty',
    'nguoi_nhan',
    'nguoi_nhan_tien',
    'ten_nguoi_nhan',
    'nguoi_thu_huong',
    'nguoi_nop',
    'nguoi_nop_tien',
  ],
  counterpartyAccountNo: [
    'so_tai_khoan',
    'account_no',
    'stk',
    'stk_nguoi_nhan',
    'stk_nhan',
    'so_tai_khoan_nhan',
    'so_tai_khoan_nguoi_nhan',
    'stk_nguoi_nop',
    'so_tai_khoan_nguoi_nop',
  ],
  counterpartyBank: [
    'ngan_hang',
    'bank',
    'ngan_hang_nguoi_nhan',
    'ngan_hang_nhan',
    'ngan_hang_nhan_tien',
    'ngan_hang_nguoi_nop',
  ],
  voucherDate: ['ngay_lap', 'voucher_date'],
};

/** Kiểu thuộc tính chấp nhận cho từng trường phiếu. */
export const FINANCE_VOUCHER_SOURCE_FIELD_TYPES: Readonly<Record<FinanceVoucherSourceField, readonly ProcedureAttributeType[]>> = {
  amount: ['money', 'number'],
  content: ['text', 'select'],
  counterpartyName: ['text', 'user', 'select'],
  counterpartyAccountNo: ['text'],
  counterpartyBank: ['text', 'select'],
  voucherDate: ['date'],
};

/**
 * Trường phiếu được phép tính bằng công thức (cùng cú pháp công thức của điều kiện rẽ nhánh). Chỉ trường số: công thức
 * luôn cho ra một số.
 */
export const FINANCE_VOUCHER_FORMULA_FIELDS = ['amount'] as const;
export type FinanceVoucherFormulaField = (typeof FINANCE_VOUCHER_FORMULA_FIELDS)[number];

/**
 * Cấu hình tích hợp của một bước định nghĩa. Vắng mặt = bước thường.
 *
 * Tổng quát theo `module`/`action` để sau này module khác dùng lại cùng cơ chế;
 * hiện chỉ có Tài chính.
 */
export interface ProcedureStepIntegration {
  readonly module: 'finance';
  readonly action: 'voucher';
  readonly voucherKind: ProcedureFinanceVoucherKind;
  /**
   * Trường phiếu ← khoá thuộc tính hồ sơ (`process:<code>` hoặc `step:<stepId>:<code>`).
   * Trường không khai thì tự khớp theo `FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES`.
   */
  readonly mapping?: Partial<Record<FinanceVoucherSourceField, string>>;
  /**
   * Trường phiếu ← công thức tính từ thuộc tính số của hồ sơ, ví dụ `[so_tien] * 1.1 + [phi]`. Biến viết `[ma]` (cấp
   * quy trình) hoặc `[ma_buoc.ma]` (cấp bước). Trường có công thức thì dùng công thức, bỏ qua `mapping` của trường đó;
   * tính không ra (biến trống, chia 0...) thì giá trị gửi sang Tài chính là `null`.
   */
  readonly formulas?: Partial<Record<FinanceVoucherFormulaField, string>>;
  /**
   * Bước (id bước định nghĩa) nhận hồ sơ khi kế toán trả về. Lúc lưu nháp được phép
   * ghi mã bước; server đổi sang id. Bỏ trống = bước liền trước trên đường đã đi.
   */
  readonly returnToStepId?: string;
  /**
   * "Tách phiếu theo dự án": hồ sơ chia số tiền cho nhiều dự án (bảng phân bổ), bước này sinh MỖI DỰ ÁN MỘT PHIẾU với số
   * tiền của dự án đó. Vắng/false = một hồ sơ một phiếu như cũ. Chỉ công bố được khi Tài chính báo `splitByProject`.
   */
  readonly splitByProject?: boolean;
  /** Giới hạn số dự án trong một hồ sơ khi tách phiếu; vắng = không giới hạn. */
  readonly maxProjects?: number;
}

/**
 * Tiến trình của phiếu ở một bước Tài chính đang chạy, ghi trên bước của hồ sơ.
 *
 * - `requested`: đã phát yêu cầu, chờ Tài chính tạo phiếu.
 * - `linked`: Tài chính đã tạo/cập nhật phiếu nháp.
 * - `posted`: đã ghi sổ — bước được đóng.
 * - `returned`: kế toán trả hồ sơ về.
 */
export type ProcedureFinanceVoucherState = 'requested' | 'linked' | 'posted' | 'returned';

/**
 * Một phiếu của bước Tài chính tách theo dự án (một dòng phân bổ).
 *
 * - `requested`: chờ Tài chính tạo phiếu; `linked`: phiếu nháp đang chờ ghi sổ; `posted`: đã ghi sổ;
 * - `cancelled`: kế toán đã huỷ riêng phiếu này (không ảnh hưởng hồ sơ và phiếu khác), phiếu không còn hiệu lực.
 */
export type ProcedureFinanceVoucherItemState = 'requested' | 'linked' | 'posted' | 'cancelled';

export interface ProcedureStepFinanceVoucherItem {
  /** Khoá dòng phân bổ (`ProcedureProjectAllocation.key`). */
  allocationKey: string;
  projectId: string;
  projectCode: string;
  projectName?: string;
  /** Số tiền hồ sơ đề nghị cho dự án này. */
  requestedAmount?: number;
  state: ProcedureFinanceVoucherItemState;
  voucherId?: string;
  code?: string;
  /** Số tiền trên phiếu (kế toán có thể sửa). */
  amount?: number;
  postedAt?: string;
  postedBy?: string;
  postedByName?: string;
  /** Lý do huỷ phiếu. */
  cancelledReason?: string;
  /** Phiếu bị huỷ sau khi đã ghi sổ (đã đảo bút toán). */
  wasPosted?: boolean;
  updatedAt?: string;
}

export interface ProcedureStepFinanceVoucher {
  /** Lần kích hoạt bước, tăng 1 mỗi lần bước được mở lại. Sự kiện của lần cũ bị bỏ qua. */
  activation: number;
  state: ProcedureFinanceVoucherState;
  requestedAt: string;
  /**
   * Bước tách phiếu theo dự án: mỗi dòng phân bổ một phiếu. Bước đóng (`state = posted`) khi MỌI phiếu còn hiệu lực
   * (khác `cancelled`) đã ghi sổ. Các trường đơn lẻ bên dưới vẫn được điền (phiếu đầu, tổng tiền) cho ứng dụng cũ.
   */
  vouchers?: ProcedureStepFinanceVoucherItem[];
  /** Giữ qua các lần kích hoạt: một hồ sơ chỉ có một phiếu (bước tách phiếu: phiếu của dòng đầu). */
  voucherId?: string;
  code?: string;
  amount?: number;
  postedAt?: string;
  postedBy?: string;
  postedByName?: string;
  returnedReason?: string;
  updatedAt?: string;
}

/* --------------------------------- Sự kiện --------------------------------- */

/**
 * Một dòng của yêu cầu tạo phiếu khi bước tách phiếu theo dự án. Trường người nhận/nội dung/ngày đã được Quy trình gộp sẵn
 * (giá trị riêng của dòng, không có thì giá trị chung của hồ sơ). Khai lại ĐÚNG như vậy bên Tài chính
 * (`FinanceStepVoucherAllocation`).
 */
export interface ProcedureFinanceVoucherAllocation {
  /** Khoá dòng phân bổ, cố định suốt đời hồ sơ: Tài chính tạo/cập nhật phiếu theo (hồ sơ, khoá dòng). */
  readonly key: string;
  /** Thứ tự dòng, bắt đầu từ 1 ("Phiếu i/N"). */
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
  /** Công việc Workspace của hồ sơ trong dự án này (nếu đã tạo xong), để hiện ở mục "Liên quan" của phiếu. */
  readonly workItemId?: string;
}

/** Trường thêm vào các sự kiện của Tài chính khi phiếu thuộc bước tách theo dự án; vắng ở phiếu một-hồ-sơ-một-phiếu. */
export interface FinanceVoucherAllocationRef {
  /** Khoá dòng phân bổ của phiếu. */
  readonly allocationKey?: string;
  /** Tổng số phiếu của hồ sơ ở lần kích hoạt này. */
  readonly allocationCount?: number;
}

/** Quy trình → Tài chính: hồ sơ vừa tới bước Tài chính (hoặc tới lại sau khi bị trả về). */
export const PROCEDURE_STEP_FINANCE_VOUCHER_REQUESTED = 'procedure.step.finance_voucher_requested';
/** Tài chính → Quy trình: đã tạo/cập nhật phiếu nháp cho bước. */
export const FINANCE_VOUCHER_LINKED = 'finance.voucher.linked';
/** Tài chính → Quy trình: phiếu đã ghi sổ; bước được đóng. */
export const FINANCE_VOUCHER_POSTED = 'finance.voucher.posted';
/** Tài chính → Quy trình: kế toán trả hồ sơ về. */
export const FINANCE_VOUCHER_RETURNED = 'finance.voucher.returned';
/**
 * Tài chính → Quy trình: kế toán HUỶ GHI SỔ phiếu của bước (đã ghi bút toán đảo, phiếu về nháp, nguồn về chờ ghi sổ). Hồ sơ đã
 * xong (hoặc đã đi tiếp) được mở lại về bước Tài chính cho tới khi phiếu được ghi sổ lại.
 */
export const FINANCE_VOUCHER_UNPOSTED = 'finance.voucher.unposted';
/**
 * Tài chính → Quy trình: kế toán HUỶ RIÊNG một phiếu của bước tách theo dự án (phiếu nháp bị xoá, hoặc phiếu đã ghi sổ được
 * đảo bút toán rồi huỷ). Chỉ phiếu đó hết hiệu lực; hồ sơ và các phiếu khác giữ nguyên. Phiếu một-hồ-sơ-một-phiếu không phát
 * sự kiện này (huỷ vẫn là "trả hồ sơ về" như cũ).
 */
export const FINANCE_VOUCHER_CANCELLED = 'finance.voucher.cancelled';

/** Giá trị lấy từ thuộc tính hồ sơ; `null` khi hồ sơ không có. */
export interface ProcedureFinanceVoucherRequestedValues {
  readonly amount: number | null;
  readonly content: string | null;
  readonly counterpartyName: string | null;
  readonly counterpartyAccountNo: string | null;
  readonly counterpartyBank: string | null;
  /** YYYY-MM-DD. */
  readonly voucherDate: string | null;
}

/** Chủ thể được giao vai R ở bước mà không phải gán thẳng cho người (đơn vị, chức danh). */
export interface ProcedureFinanceStepAssigneeSubject {
  readonly subjectType: string;
  readonly subjectId: string;
  readonly subjectLabel?: string;
}

export interface ProcedureFinanceVoucherRequestedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly instanceTitle: string;
  readonly definitionId: string;
  readonly definitionName: string;
  readonly stepInstanceId: string;
  readonly stepName: string;
  readonly activation: number;
  readonly voucherKind: ProcedureFinanceVoucherKind;
  readonly values: ProcedureFinanceVoucherRequestedValues;
  /** Dự án gắn với hồ sơ (`workspaceLink`). */
  readonly projectId?: string;
  /** Công việc "Theo quy trình" đã mở hồ sơ (`sourceType = workspace_work_item`). */
  readonly workItemId?: string;
  readonly initiatedBy: string;
  readonly initiatedByName?: string;
  /**
   * Người được gán THẲNG vai R (kể cả người duyệt động đã phân giải). Chỉ để lọc và
   * hiển thị — không dùng để cấp quyền; quyền hỏi `can-act` lúc thao tác.
   */
  readonly assigneeIds: readonly string[];
  /** Vai R gán cho đơn vị/chức danh: bên nhận tự giải bằng sơ đồ tổ chức nếu cần. */
  readonly assigneeSubjects: readonly ProcedureFinanceStepAssigneeSubject[];
  /** Nhãn người phụ trách để hiển thị, ví dụ "Kế toán thanh toán". */
  readonly assigneeLabel?: string;
  readonly requestedAt: string;
  /**
   * Bước tách phiếu theo dự án: mỗi dòng một phiếu. Vắng (hoặc rỗng) = một phiếu như cũ (dự án ở `projectId`). Có thì
   * `values.amount` là tổng các dòng, `projectId` là dự án của dòng đầu.
   */
  readonly allocations?: readonly ProcedureFinanceVoucherAllocation[];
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

export interface FinanceVoucherPostedPayload extends FinanceVoucherAllocationRef {
  readonly instanceId: string;
  readonly stepInstanceId: string;
  readonly activation: number;
  readonly voucherId: string;
  readonly code: string;
  readonly amount: number;
  readonly postedAt: string;
  readonly postedBy: string;
  readonly postedByName?: string;
}

export interface FinanceVoucherReturnedPayload extends FinanceVoucherAllocationRef {
  readonly instanceId: string;
  readonly stepInstanceId: string;
  readonly activation: number;
  readonly voucherId: string;
  readonly reason: string;
  readonly actorId: string;
  readonly actorName?: string;
}

/**
 * Tài chính → Quy trình: phiếu của bước đã được HUỶ GHI SỔ. `activation` là lần kích hoạt của bước lúc phiếu đã ghi sổ (khớp
 * `ProcedureStepFinanceVoucher.activation` đang ở trạng thái `posted`); `newActivation` là lần kích hoạt mới Tài chính đã đặt cho
 * phiếu nháp (= `activation + 1`) — Quy trình ghi nó vào bước để lần ghi sổ lại (`finance.voucher.posted` mang `newActivation`) được
 * áp, không bị khoá idempotency của lần cũ chặn.
 */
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

/** Tài chính → Quy trình: một phiếu của bước tách theo dự án bị huỷ riêng (`FINANCE_VOUCHER_CANCELLED`). */
export interface FinanceVoucherCancelledPayload {
  readonly instanceId: string;
  readonly stepInstanceId: string;
  readonly activation: number;
  readonly voucherId: string;
  readonly code: string;
  readonly allocationKey: string;
  readonly allocationCount: number;
  /** Phiếu đã ghi sổ trước khi huỷ (đã đảo bút toán). */
  readonly wasPosted: boolean;
  readonly reason: string;
  readonly actorId: string;
  readonly actorName?: string;
  readonly cancelledAt: string;
}

/* ------------------------------ API nội bộ ------------------------------ */

/** `GET {FINANCE_API_URL}/v1/internal/integration/capabilities` — Quy trình hỏi lúc công bố. */
export interface ProcedureFinanceCapabilities {
  readonly voucherKinds: readonly ProcedureFinanceVoucherKind[];
  /** Tài chính đã sẵn sàng sinh nhiều phiếu cho một hồ sơ (code mới + migration pha 2 đã áp). Vắng = chưa. */
  readonly splitByProject?: boolean;
}

/** `POST /api/procedure/v1/internal/instances/:instanceId/steps/:stepInstanceId/can-act`. */
export interface ProcedureFinanceStepCanActRequest {
  readonly userId: string;
  readonly activation: number;
}

export interface ProcedureFinanceStepCanActResponse {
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

/**
 * `GET /api/procedure/v1/internal/instances/:instanceId/steps/:stepInstanceId/unpost-check?activation=N` (chỉ đọc, service
 * token): Tài chính hỏi TRƯỚC khi huỷ ghi sổ — hồ sơ có mở lại được về bước Tài chính này không. Không được thì Tài chính không
 * đổi gì và báo `reason` cho người dùng.
 */
export interface ProcedureFinanceUnpostCheckResponse {
  readonly allowed: boolean;
  readonly reason?: string;
}
