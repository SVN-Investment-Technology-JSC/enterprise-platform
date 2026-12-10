import type { HrmRequestKind, HrmRequestRevisionChange, ReviseHrmRequestFields } from './contracts-hrm.js';

/**
 * Sửa đơn từ SAU KHI đã duyệt (người có thẩm quyền duyệt; không phải người nộp). Đơn giữ trạng thái đã duyệt, không duyệt lại;
 * hậu quả (quỹ phép, giờ làm thêm, công, ca) được tính lại trong cùng giao dịch và mỗi lần sửa ghi một dòng lịch sử bất biến.
 */

/** Loại đơn đã hỗ trợ sửa sau duyệt. Đính chính hồ sơ và đơn tuỳ chỉnh chưa hỗ trợ (xem `postApprovalUnsupportedReason`). */
export const HRM_POST_APPROVAL_EDIT_KINDS = ['leave', 'ot', 'business_trip', 'correction', 'shift_change', 'advance'] as const;
export type HrmPostApprovalEditKind = (typeof HRM_POST_APPROVAL_EDIT_KINDS)[number];

/** Trường nội dung gửi lên (như sửa đơn đang chờ duyệt) và riêng tạm ứng: số tiền duyệt. */
export interface HrmPostApprovalFields extends ReviseHrmRequestFields {
  /** Tạm ứng: số tiền đã duyệt mới (0 < số tiền <= số tiền đề nghị; chưa giải ngân). */
  readonly approvedAmount?: number;
}

/** Một khoản khác trong nhóm (nghỉ nhiều khoản, OT nhiều khoảng) được sửa cùng lần, cùng lý do. */
export interface HrmPostApprovalMember {
  readonly id: string;
  /** Phiên bản khoản đó lúc tải (`updatedAt`); bắt buộc để không ghi đè người khác. */
  readonly expectedUpdatedAt: string;
  readonly changes: HrmPostApprovalFields;
}

/** POST /requests/:kind/:id/edit-approved và /requests/:kind/:id/edit-approved/preview. */
export interface HrmPostApprovalEditPayload {
  /** Lý do chỉnh sửa (bắt buộc, 5 đến 2000 ký tự). */
  readonly reason: string;
  /** `updatedAt` của đơn lúc tải; lệch thì 409 HRM_STALE_VERSION. */
  readonly expectedUpdatedAt: string;
  readonly changes: HrmPostApprovalFields;
  /** Các khoản khác của cùng nhóm (nghỉ / OT nhiều khoản) cần sửa cùng lần. */
  readonly members?: readonly HrmPostApprovalMember[];
  /** Gửi lại cùng khoá thì trả kết quả lần đã ghi, không sửa thêm lần nữa. */
  readonly idempotencyKey?: string;
}

/** Hậu quả đã tính lại của một lần sửa. `code` ổn định để máy đọc; `label` / `detail` tiếng Việt để hiển thị. */
export interface HrmPostApprovalConsequence {
  readonly code:
    | 'LEAVE_BALANCE'
    | 'LEAVE_DAYS'
    | 'OT_MINUTES'
    | 'OT_BLOCKS'
    | 'OT_COMP_OFF'
    | 'TRIP_DAYS'
    | 'TRIP_DAY_LINES'
    | 'ATTENDANCE_REBUILT'
    | 'SCHEDULE_REBUILT'
    | 'ADVANCE_AMOUNT'
    | 'TIMESHEET_RECALC'
    | 'PROCEDURE_SNAPSHOT';
  readonly label: string;
  readonly detail: string;
  /** Số liệu kèm theo (chênh lệch quỹ phép theo năm, số ca đã sinh lại...). */
  readonly data?: Record<string, unknown>;
}

export interface HrmPostApprovalEditRecord {
  readonly id: string;
  readonly requestKind: HrmRequestKind;
  readonly requestId: string;
  /** Nhóm nhiều khoản (nghỉ / OT); các khoản sửa cùng lần dùng chung `batchId`. */
  readonly groupId: string | null;
  readonly batchId: string;
  /** Số thứ tự lần sửa của đơn này (1, 2, 3...). */
  readonly editNo: number;
  readonly employeeId: string;
  readonly actorId: string;
  readonly actorName: string;
  /** Căn cứ thẩm quyền: APPROVE_ALL, MANAGER_SCOPE, APPROVER_OF_RECORD. */
  readonly actorBasis: HrmPostApprovalActorBasis;
  readonly actorBasisLabel: string;
  readonly reason: string;
  readonly changes: readonly HrmRequestRevisionChange[];
  readonly consequences: readonly HrmPostApprovalConsequence[];
  /** Ảnh chụp giá trị hiển thị trước / sau (nhãn → giá trị). */
  readonly before: Record<string, string>;
  readonly after: Record<string, string>;
  readonly createdAt: string;
}

export type HrmPostApprovalActorBasis = 'APPROVE_ALL' | 'MANAGER_SCOPE' | 'APPROVER_OF_RECORD';

export interface HrmPostApprovalEditResult {
  readonly requestKind: HrmRequestKind;
  readonly requestId: string;
  /** Các lần sửa vừa ghi (một cho mỗi khoản; nhiều hơn một khi sửa cả nhóm). */
  readonly edits: readonly HrmPostApprovalEditRecord[];
  /** `updatedAt` mới của từng đơn đã sửa, để lần sửa kế tiếp dùng làm `expectedUpdatedAt`. */
  readonly versions: Readonly<Record<string, string>>;
  /** true khi gọi lại cùng `idempotencyKey` và trả kết quả lần trước. */
  readonly replayed: boolean;
}

/** Kết quả xem trước: chạy toàn bộ kiểm tra và tính lại rồi huỷ giao dịch, không ghi gì. */
export interface HrmPostApprovalEditPreview {
  readonly requestKind: HrmRequestKind;
  readonly requestId: string;
  readonly items: readonly {
    readonly requestId: string;
    readonly changes: readonly HrmRequestRevisionChange[];
    readonly consequences: readonly HrmPostApprovalConsequence[];
  }[];
}

/** GET /requests/:kind/:id/edit-approved/capability */
export interface HrmPostApprovalCapability {
  readonly requestKind: HrmRequestKind;
  readonly requestId: string;
  readonly canEdit: boolean;
  /** Lý do không sửa được (tiếng Việt); rỗng khi sửa được. */
  readonly reason: string | null;
  /** Mã máy đọc của lý do: NOT_APPROVED, UNSUPPORTED_KIND, NO_PERMISSION, OUT_OF_SCOPE, PERIOD_LOCKED, ... */
  readonly reasonCode: string | null;
  /** Trường được phép gửi trong `changes` cho loại đơn này. */
  readonly editableFields: readonly string[];
  /** Cùng nhóm nhiều khoản: mã các khoản của nhóm (kể cả khoản này). */
  readonly groupMemberIds: readonly string[];
  readonly editCount: number;
  readonly updatedAt: string | null;
}

/** GET /requests/:kind/:id/edit-approved/history */
export interface HrmPostApprovalHistory {
  readonly requestKind: HrmRequestKind;
  readonly requestId: string;
  readonly edits: readonly HrmPostApprovalEditRecord[];
}

const UNSUPPORTED: Readonly<Record<string, string>> = {
  profile_correction:
    'Đơn đính chính hồ sơ đã ghi thẳng vào hồ sơ nhân viên; hãy sửa hồ sơ nhân viên hoặc tạo đơn đính chính mới.',
  custom: 'Đơn tuỳ chỉnh có biểu mẫu riêng theo từng loại đơn nên chưa sửa sau duyệt được.',
  absence: 'Đơn vắng mặt chưa sửa sau duyệt được; hãy hủy phê duyệt rồi tạo đơn mới với khoảng giờ đúng.',
};

export function isPostApprovalEditKind(kind: string): kind is HrmPostApprovalEditKind {
  return (HRM_POST_APPROVAL_EDIT_KINDS as readonly string[]).includes(kind);
}

/** Vì sao loại đơn chưa sửa sau duyệt được; null nếu hỗ trợ. */
export function postApprovalUnsupportedReason(kind: string): string | null {
  if (isPostApprovalEditKind(kind)) return null;
  return UNSUPPORTED[kind] ?? 'Loại đơn này chưa sửa sau duyệt được.';
}
