import {
  PROCEDURE_INLINE_DECISION_SOURCE_TYPES,
  procedureBulkPlan,
  type ProcedureDecisionOptions,
  type ProcedureInlineDecisionAction,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import { deriveProcedureAuthorization, hasFinishedOwnApproval, type ProcedureActor } from './procedure-authorization.js';
import { ProcedureEngineError } from './procedure-engine.error.js';

/**
 * Hồ sơ đúng là của chứng từ nguồn đang hỏi và loại nguồn được duyệt tại chỗ; sai bất kỳ điều gì đều báo "không tìm
 * thấy" để service token không dò được hồ sơ khác.
 */
export function requireInlineDecisionInstance(
  instances: readonly ProcedureInstance[],
  instanceId: string,
  sourceType: string,
  sourceId: string,
): ProcedureInstance {
  const instance = instances.find((candidate) => candidate.id === instanceId);
  if (
    !instance ||
    instance.deletion ||
    !(PROCEDURE_INLINE_DECISION_SOURCE_TYPES as readonly string[]).includes(sourceType) ||
    instance.sourceType !== sourceType ||
    instance.sourceId !== sourceId
  ) {
    throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
  }
  return instance;
}

/**
 * Người này duyệt / từ chối được gì tại chỗ. Chỉ ở pha phê duyệt (A) hoặc kiểm soát (C, nơi `approve` là duyệt thật),
 * không bao giờ thay bằng `complete`; điều kiện vướng dùng chung `procedureBulkPlan` với duyệt hàng loạt.
 */
export function inlineDecisionOptions(instance: ProcedureInstance, actor: ProcedureActor): ProcedureDecisionOptions {
  const authorization = deriveProcedureAuthorization(instance, actor);
  const current = instance.status === 'running' ? instance.steps.find((step) => step.id === instance.currentStepId) : undefined;
  const stage = current?.currentRoleStage ?? null;
  const at = { stepId: current?.id ?? null, roleStage: stage };
  const blocked = (blocker: string): ProcedureDecisionOptions => ({ canApprove: false, canReject: false, ...at, blocker });

  if (instance.status !== 'running') return blocked('Hồ sơ đã kết thúc.');
  if (hasFinishedOwnApproval(instance, actor)) {
    return blocked('Bạn đã duyệt phần của mình ở bước này; đang chờ những người duyệt còn lại.');
  }
  if (!stage || !authorization.myRoles.includes(stage)) return blocked('Chưa tới lượt bạn xử lý bước hiện tại.');
  if (stage !== 'A' && stage !== 'C') {
    return blocked('Bước hiện tại không phải bước phê duyệt; hãy mở hồ sơ ở phân hệ Quy trình để xử lý.');
  }

  const approve = procedureBulkPlan(instance, authorization, 'approve');
  const canApprove = approve.ok && approve.runtimeAction === 'approve';
  const canReject = procedureBulkPlan(instance, authorization, 'reject').ok;
  return { canApprove, canReject, ...at, blocker: approve.ok ? null : approve.message };
}

/** Ném lỗi khi người này không làm được thao tác: 409 khi bước còn cần nhập / làm thêm, 403 khi không phải lượt họ. */
export function requireInlineDecision(
  instance: ProcedureInstance,
  actor: ProcedureActor,
  action: ProcedureInlineDecisionAction,
): void {
  const options = inlineDecisionOptions(instance, actor);
  if (action === 'approve' ? options.canApprove : options.canReject) return;
  const authorization = deriveProcedureAuthorization(instance, actor);
  const stage = authorization.currentRoleStage;
  const approverTurn = (stage === 'A' || stage === 'C') && authorization.myRoles.includes(stage);
  const plan = procedureBulkPlan(instance, authorization, action);
  throw new ProcedureEngineError(
    approverTurn && !plan.ok && plan.reason === 'input_required' ? 'conflict' : 'forbidden',
    options.blocker ?? 'Bạn không có thao tác này ở bước hiện tại.',
  );
}
