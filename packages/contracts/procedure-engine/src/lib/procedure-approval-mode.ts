/**
 * Cách hoàn thành một pha (vai R, C hoặc A của một bước) khi pha đó có từ 2 người duyệt trở lên.
 *
 * "Người duyệt" ở đây là một DÒNG PHÂN CÔNG (`ProcedureRaciAssignment`) của vai đó trong bước — một người, một chức
 * danh hoặc một đơn vị. Phân công theo chức danh/đơn vị chỉ cần MỘT người giữ chức danh đó duyệt. Bản người dự phòng do
 * hệ thống sinh khi phân giải "Quản lý trực tiếp" (`fallbackOfAssignmentId`) là người THAY cho quản lý, nên đi chung một
 * suất với quản lý chứ không thành một người duyệt riêng.
 *
 *  - `any` (mặc định, đúng hành vi trước khi có tuỳ chọn này): người đầu tiên duyệt là pha xong; các người duyệt còn lại
 *    "không cần duyệt nữa".
 *  - `all`: pha chỉ xong khi mọi người duyệt đều đã duyệt.
 *
 * Ở cả hai chế độ, một người TỪ CHỐI là đơn kết thúc (bị từ chối), một người TRẢ LẠI là đơn quay về bước trước — theo
 * đúng luật sẵn có của máy chạy quy trình.
 */
import type { ProcedureRaciAssignment, ProcedureRaciRole } from './procedure-engine.contracts.js';

export const PROCEDURE_APPROVAL_MODES = ['any', 'all'] as const;

export type ProcedureApprovalMode = (typeof PROCEDURE_APPROVAL_MODES)[number];

/** Chế độ của bước không cấu hình: giữ nguyên hành vi cũ (một người duyệt là đủ). */
export const PROCEDURE_DEFAULT_APPROVAL_MODE: ProcedureApprovalMode = 'any';

/** Vai áp dụng chế độ nhiều người duyệt: người thực hiện (R), kiểm soát (C) và phê duyệt (A). */
export const PROCEDURE_MULTI_APPROVER_ROLES: readonly ProcedureRaciRole[] = ['R', 'C', 'A'];

/** Nhãn tiếng Việt của từng chế độ, dùng chung cho trình thiết kế và các module hiển thị tóm tắt. */
export const PROCEDURE_APPROVAL_MODE_LABELS: Readonly<Record<ProcedureApprovalMode, string>> = {
  any: 'Một trong số những người duyệt duyệt là đủ',
  all: 'Tất cả người duyệt phải duyệt',
};

export function isProcedureApprovalMode(value: unknown): value is ProcedureApprovalMode {
  return typeof value === 'string' && (PROCEDURE_APPROVAL_MODES as readonly string[]).includes(value);
}

/** Chế độ thực tế của một bước (định nghĩa hoặc hồ sơ); bỏ trống là `any`. */
export function effectiveApprovalMode(step: { readonly approvalMode?: ProcedureApprovalMode | null }): ProcedureApprovalMode {
  return step.approvalMode === 'all' ? 'all' : PROCEDURE_DEFAULT_APPROVAL_MODE;
}

/** Một suất người duyệt trong một pha: phân công chính, kèm bản dự phòng (nếu có) cùng suất. */
export interface ProcedureApprovalSlot {
  /** Id phân công chính của suất. */
  readonly id: string;
  readonly role: ProcedureRaciRole;
  /** Id phân công chính và các bản dự phòng đi cùng; ai khớp một trong số này là khớp suất. */
  readonly assignmentIds: readonly string[];
  /** Nhãn hiển thị (tên người / chức danh / đơn vị), kèm người dự phòng nếu có. */
  readonly label: string;
}

/** Dòng phân công tối thiểu để đếm người duyệt (dữ liệu nhập chưa có id vẫn dùng được). */
export interface ApproverCountInput {
  readonly role: ProcedureRaciRole;
  readonly fallbackOfAssignmentId?: string;
}

type SlotAssignment = Pick<ProcedureRaciAssignment, 'id' | 'role' | 'subjectLabel' | 'fallbackOfAssignmentId'>;

/**
 * Các suất người duyệt của `role` trong một bước đã có id phân công (định nghĩa đã lưu hoặc hồ sơ). Bản dự phòng gộp vào
 * suất của phân công chính; bản dự phòng mồ côi (không còn phân công chính) đứng thành suất riêng.
 */
export function procedureApprovalSlots(
  assignments: readonly SlotAssignment[],
  role: ProcedureRaciRole,
): ProcedureApprovalSlot[] {
  const ofRole = assignments.filter((assignment) => assignment.role === role);
  const primaryIds = new Set(ofRole.filter((item) => !item.fallbackOfAssignmentId).map((item) => item.id));
  const slots: ProcedureApprovalSlot[] = [];
  for (const assignment of ofRole) {
    if (assignment.fallbackOfAssignmentId && primaryIds.has(assignment.fallbackOfAssignmentId)) continue;
    const fallbacks = ofRole.filter((item) => item.fallbackOfAssignmentId === assignment.id);
    const labels = [assignment, ...fallbacks].map((item) => item.subjectLabel?.trim()).filter((label): label is string => !!label);
    slots.push({
      id: assignment.id,
      role,
      assignmentIds: [assignment.id, ...fallbacks.map((item) => item.id)],
      label: [...new Set(labels)].join(' / ') || role,
    });
  }
  return slots;
}

/**
 * Số người duyệt (số suất) của từng vai R/C/A trong một bước, đếm được cả trên dữ liệu nhập chưa có id (trình thiết
 * kế). Định nghĩa chưa có bản dự phòng sinh sẵn nên mỗi dòng phân công là một suất.
 */
export function procedureApproverCounts(
  assignments: readonly ApproverCountInput[],
): Partial<Record<ProcedureRaciRole, number>> {
  const counts: Partial<Record<ProcedureRaciRole, number>> = {};
  for (const assignment of assignments) {
    if (!PROCEDURE_MULTI_APPROVER_ROLES.includes(assignment.role) || assignment.fallbackOfAssignmentId) continue;
    counts[assignment.role] = (counts[assignment.role] ?? 0) + 1;
  }
  return counts;
}

/** Bước có ít nhất một vai R/C/A với từ 2 người duyệt trở lên: lúc đó chế độ nhiều người duyệt mới có tác dụng. */
export function hasMultipleApprovers(
  assignments: readonly ApproverCountInput[],
): boolean {
  return Object.values(procedureApproverCounts(assignments)).some((count) => (count ?? 0) >= 2);
}

/** Quyết định của một người ở một pha trong lần kích hoạt hiện tại của bước (lưu trong hồ sơ). */
export interface ProcedureStageDecision {
  readonly role: ProcedureRaciRole;
  /**
   * Suất (id phân công chính) mà quyết định này đáp ứng. Rỗng khi người quyết định không giữ suất nào (quản trị can
   * thiệp từ chối / trả lại thay).
   */
  readonly slotIds: readonly string[];
  readonly decision: 'approved' | 'rejected' | 'returned';
  readonly userId: string;
  readonly userName: string;
  readonly at: string;
  /** Quản trị can thiệp duyệt thay cho các suất còn lại. */
  readonly override?: boolean;
}

/**
 * Trạng thái của một người duyệt:
 *  - `approved`: đã duyệt; `rejected`: đã từ chối; `returned`: đã trả lại;
 *  - `pending`: đang chờ người này; `waiting`: chưa tới lượt (bước / pha sau);
 *  - `not_required`: không cần duyệt nữa (người khác đã duyệt ở chế độ một-trong-số, hoặc đơn đã kết thúc).
 */
export type ProcedureApproverStatus = 'approved' | 'rejected' | 'returned' | 'pending' | 'waiting' | 'not_required';

/** Một người duyệt của một bước, để hiển thị ai đã duyệt / đang chờ. */
export interface ProcedureStepApprover {
  /** Id suất (phân công chính); vắng ở dòng dựng từ nhật ký của hồ sơ cũ hoặc quản trị duyệt thay. */
  readonly slotId?: string;
  readonly role: ProcedureRaciRole;
  /** Người / chức danh / đơn vị được giao (nhãn phân công). */
  readonly label: string;
  readonly status: ProcedureApproverStatus;
  /** Người thật đã quyết định (duyệt / từ chối / trả lại). */
  readonly actorName?: string;
  /** Thời điểm quyết định (ISO). */
  readonly at?: string;
  /** `not_required`: người đã duyệt thay cho suất này (chế độ một-trong-số). */
  readonly resolvedByName?: string;
}

/** Người duyệt của một bước trong tóm tắt của hồ sơ (`ProcedureApprovalSummary`). */
export interface ProcedureApprovalSummaryEntry extends ProcedureStepApprover {
  readonly stepId: string;
  readonly stepName: string;
  readonly approvalMode: ProcedureApprovalMode;
}

/**
 * Tóm tắt người duyệt của cả hồ sơ cho cột danh sách: mọi người duyệt của các bước trên đường đi (theo thứ tự bước),
 * số lượt duyệt đã có và số lượt cần để hồ sơ xong (bước `any`: 1 mỗi pha; bước `all`: mỗi suất một lượt).
 */
export interface ProcedureApprovalSummary {
  readonly approvedCount: number;
  readonly requiredCount: number;
  readonly approvers: readonly ProcedureApprovalSummaryEntry[];
}
