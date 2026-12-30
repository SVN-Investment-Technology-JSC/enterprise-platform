import type { ProcedureInstanceStatus, ProcedureRaciRole } from './procedure-engine.contracts.js';

/**
 * Duyệt / từ chối hồ sơ ngay tại phân hệ nguồn. Phân hệ nguồn xác thực người dùng rồi gọi Quy trình bằng service token
 * (`POST v1/internal/instances/:instanceId/decision-options` và `.../decision`); Quy trình xử lý đúng như khi bấm trong
 * phân hệ Quy trình.
 */

/** Loại nguồn được phép duyệt tại chỗ. */
export const PROCEDURE_INLINE_DECISION_SOURCE_TYPES = ['crm_quote'] as const;
export type ProcedureInlineDecisionSourceType = (typeof PROCEDURE_INLINE_DECISION_SOURCE_TYPES)[number];

export const PROCEDURE_INLINE_DECISION_ACTIONS = ['approve', 'reject'] as const;
export type ProcedureInlineDecisionAction = (typeof PROCEDURE_INLINE_DECISION_ACTIONS)[number];

export interface ProcedureDecisionOptionsRequest {
  /** Người đang đăng nhập ở phân hệ nguồn (lấy từ phiên, không lấy từ body của trình duyệt). */
  readonly actorUserId: string;
  readonly sourceType: ProcedureInlineDecisionSourceType;
  readonly sourceId: string;
}

export interface ProcedureDecisionOptions {
  readonly canApprove: boolean;
  readonly canReject: boolean;
  readonly stepId: string | null;
  readonly roleStage: ProcedureRaciRole | null;
  /** Vì sao không duyệt (hoặc không làm được gì) tại chỗ; `null` là không vướng. */
  readonly blocker: string | null;
}

export interface ProcedureDecisionRequest extends ProcedureDecisionOptionsRequest {
  readonly action: ProcedureInlineDecisionAction;
  /** Bắt buộc với `reject` (lý do không duyệt). */
  readonly comment?: string;
  /** Bước và pha người bấm đang nhìn thấy; hồ sơ đã chuyển đi thì từ chối (409). */
  readonly expectedStepId: string;
  readonly expectedRoleStage: ProcedureRaciRole;
  readonly idempotencyKey: string;
}

export interface ProcedureDecisionResult {
  readonly status: ProcedureInstanceStatus;
  /** `null` khi hồ sơ đã kết thúc. */
  readonly currentStepId: string | null;
  readonly currentRoleStage: ProcedureRaciRole | null;
}
