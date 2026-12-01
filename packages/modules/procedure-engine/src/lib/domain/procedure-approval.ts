/**
 * Nhiều người duyệt trong một pha (vai R/C/A của một bước): ghi quyết định của từng người, xét pha đã đủ người duyệt
 * chưa theo chế độ của bước (`any` | `all`), và dựng danh sách "ai đã duyệt / đang chờ / không cần duyệt nữa" để hiển thị.
 *
 * File này không biết người dùng là ai (không import phân quyền): việc khớp người với suất nằm ở
 * `procedure-authorization.ts`, nơi gọi truyền vào id suất đã khớp.
 */
import {
  PROCEDURE_MULTI_APPROVER_ROLES,
  PROCEDURE_STAGE_ORDER,
  PROCEDURE_SYSTEM_ACTOR_ID,
  effectiveApprovalMode,
  procedureApprovalSlots,
  type ProcedureApprovalSlot,
  type ProcedureApprovalSummary,
  type ProcedureApprovalSummaryEntry,
  type ProcedureInstance,
  type ProcedureInstanceStep,
  type ProcedureRaciAssignment,
  type ProcedureRaciRole,
  type ProcedureStageDecision,
  type ProcedureStepApprover,
} from '@enterprise-platform/contracts-procedure-engine';

function stagesOf(assignments: readonly ProcedureRaciAssignment[]): ProcedureRaciRole[] {
  return PROCEDURE_STAGE_ORDER.filter((role) => assignments.some((assignment) => assignment.role === role));
}

/** Pha này có áp chế độ nhiều người duyệt không (vai R/C/A). */
export function isApproverStage(role: ProcedureRaciRole | null | undefined): role is ProcedureRaciRole {
  return !!role && PROCEDURE_MULTI_APPROVER_ROLES.includes(role);
}

export function stageSlots(step: ProcedureInstanceStep, role: ProcedureRaciRole): ProcedureApprovalSlot[] {
  return procedureApprovalSlots(step.assignments, role);
}

/** Pha cần TẤT CẢ người duyệt: bước đặt `all` và pha có từ 2 suất trở lên. */
export function requiresAllApprovers(step: ProcedureInstanceStep, role: ProcedureRaciRole | null | undefined): boolean {
  return isApproverStage(role) && effectiveApprovalMode(step) === 'all' && stageSlots(step, role).length >= 2;
}

/** Id các suất đã được duyệt ở pha `role` trong lần kích hoạt hiện tại của bước. */
export function approvedSlotIds(step: ProcedureInstanceStep, role: ProcedureRaciRole): Set<string> {
  return new Set(
    (step.stageDecisions ?? [])
      .filter((decision) => decision.role === role && decision.decision === 'approved')
      .flatMap((decision) => decision.slotIds),
  );
}

/** Suất của pha `role` còn chờ duyệt. */
export function openSlots(step: ProcedureInstanceStep, role: ProcedureRaciRole): ProcedureApprovalSlot[] {
  const approved = approvedSlotIds(step, role);
  return stageSlots(step, role).filter((slot) => !approved.has(slot.id));
}

/** Ghi quyết định của một người ở pha hiện tại (giữ trong hồ sơ tới khi bước được kích hoạt lại). */
export function recordStageDecision(step: ProcedureInstanceStep, decision: ProcedureStageDecision): void {
  step.stageDecisions = [...(step.stageDecisions ?? []), decision];
}

/** Hoàn duyệt: bỏ lượt duyệt của người này ở pha `role` để suất của họ trở lại chờ duyệt. */
export function revokeStageApproval(step: ProcedureInstanceStep, role: ProcedureRaciRole, userId: string): void {
  if (!step.stageDecisions?.length) return;
  const kept = step.stageDecisions.filter(
    (decision) => !(decision.role === role && decision.userId === userId && decision.decision === 'approved'),
  );
  step.stageDecisions = kept.length ? kept : undefined;
}

/** Người này đã duyệt ở pha `role` trong lần kích hoạt hiện tại (lượt duyệt chưa đủ người, chưa rời pha). */
export function hasApprovedInStage(step: ProcedureInstanceStep, role: ProcedureRaciRole, userId: string): boolean {
  return (step.stageDecisions ?? []).some(
    (decision) => decision.role === role && decision.userId === userId && decision.decision === 'approved',
  );
}

/** Số lượt duyệt đã có ở pha hiện tại; đổi khi có người duyệt mà pha chưa xong (chế độ `all`). */
export function currentStageApprovalCount(step: ProcedureInstanceStep | undefined): number {
  if (!step?.currentRoleStage) return 0;
  return approvedSlotIds(step, step.currentRoleStage).size;
}

// ------------------------------------------------------------------ Hiển thị

const DECISIVE_LEGACY_ACTIONS = ['approve', 'complete'];

/**
 * Hồ sơ cũ (chưa ghi `stageDecisions`): dựng lại người đã xong từng pha từ nhật ký. Ở luật cũ mỗi lượt duyệt/hoàn thành
 * đưa bước qua đúng một pha, hoàn duyệt rút lại lượt gần nhất; nên đọc nhật ký của bước (cũ trước) như một ngăn xếp.
 */
function legacyStageActors(
  instance: ProcedureInstance,
  step: ProcedureInstanceStep,
): { actorName: string; at: string }[] {
  const since = step.startedAt ?? '';
  const entries = instance.activity
    .filter((entry) => entry.stepInstanceId === step.id && (!since || entry.createdAt >= since))
    .slice()
    .reverse();
  const stack: { actorName: string; at: string }[] = [];
  for (const entry of entries) {
    if (DECISIVE_LEGACY_ACTIONS.includes(entry.action)) {
      stack.push({ actorName: entry.actorName?.trim() || 'Người xử lý', at: entry.createdAt });
    } else if (entry.action === 'withdraw') {
      stack.pop();
    }
  }
  return stack;
}

function legacyFinalDecision(
  instance: ProcedureInstance,
  step: ProcedureInstanceStep,
  action: string,
): { actorName: string; at: string } | undefined {
  const entry = instance.activity.find(
    (item) => item.stepInstanceId === step.id && item.action === action && item.actorId !== PROCEDURE_SYSTEM_ACTOR_ID,
  );
  return entry ? { actorName: entry.actorName?.trim() || 'Người xử lý', at: entry.createdAt } : undefined;
}

type StagePhase = 'passed' | 'current' | 'upcoming' | 'decided' | 'closed';

const CLOSING_ACTION: Readonly<Record<string, { action: string; status: ProcedureStepApprover['status'] }>> = {
  rejected: { action: 'reject', status: 'rejected' },
  returned: { action: 'return', status: 'returned' },
  cancelled: { action: 'cancel', status: 'not_required' },
};

function phaseOf(
  instance: ProcedureInstance,
  step: ProcedureInstanceStep,
  stages: readonly ProcedureRaciRole[],
  role: ProcedureRaciRole,
): StagePhase {
  if (step.status === 'pending' || step.status === 'skipped') return 'upcoming';
  if (step.status === 'completed') return 'passed';
  const index = stages.indexOf(role);
  const current = step.currentRoleStage ? stages.indexOf(step.currentRoleStage) : -1;
  if (step.status === 'active' || step.status === 'ready') {
    if (index < current) return 'passed';
    if (index > current) return instance.status === 'running' ? 'upcoming' : 'closed';
    return instance.status === 'running' ? 'current' : 'closed';
  }
  // Bước đã chốt bằng từ chối / trả lại / huỷ.
  if (index < current) return 'passed';
  if (index === current) return 'decided';
  return 'closed';
}

/**
 * Từng người duyệt của các pha R/C/A trong bước và trạng thái của họ. Bước chưa tới (chờ / nhánh không đi) thì mọi
 * người "chưa tới lượt". Quyết định không gắn suất nào (quản trị can thiệp) đứng thành một dòng riêng.
 */
export function buildStepApprovers(instance: ProcedureInstance, step: ProcedureInstanceStep): ProcedureStepApprover[] {
  const stages = stagesOf(step.assignments);
  const roles = stages.filter((role) => isApproverStage(role));
  if (!roles.length) return [];
  const inactive = step.status === 'pending' || step.status === 'skipped';
  const decisions: readonly ProcedureStageDecision[] = inactive ? [] : (step.stageDecisions ?? []);
  const legacy = !inactive && step.stageDecisions === undefined;
  const legacyActors = legacy ? legacyStageActors(instance, step) : [];
  const closing = CLOSING_ACTION[step.status];
  const closingDecision = legacy && closing ? legacyFinalDecision(instance, step, closing.action) : undefined;
  const result: ProcedureStepApprover[] = [];

  for (const role of roles) {
    const phase = phaseOf(instance, step, stages, role);
    const slots = stageSlots(step, role);
    const mine = decisions.filter((decision) => decision.role === role);
    const approvers = mine.filter((decision) => decision.decision === 'approved').map((decision) => decision.userName);
    const decider = mine.find((decision) => decision.decision !== 'approved');

    // Hồ sơ cũ: mỗi lượt duyệt/hoàn thành trong nhật ký đưa bước qua đúng một pha, theo thứ tự pha.
    const legacyActor = legacy && phase === 'passed' ? legacyActors[stages.indexOf(role)] : undefined;
    const legacyDecider = legacy && phase === 'decided' ? closingDecision : undefined;

    if (legacy && slots.length > 1 && (legacyActor || legacyDecider)) {
      // Không biết người đã quyết định giữ suất nào: chỉ hiện người thật.
      const actor = (legacyActor ?? legacyDecider) as { actorName: string; at: string };
      result.push({
        role,
        label: actor.actorName,
        status: legacyActor ? 'approved' : (closing?.status ?? 'not_required'),
        actorName: actor.actorName,
        at: actor.at,
      });
      continue;
    }

    for (const slot of slots) {
      const decision = [...mine].reverse().find((item) => item.slotIds.includes(slot.id));
      if (decision) {
        result.push({
          slotId: slot.id,
          role,
          label: slot.label,
          status: decision.decision,
          actorName: decision.userName,
          at: decision.at,
        });
        continue;
      }
      if (legacyActor || legacyDecider) {
        const actor = (legacyActor ?? legacyDecider) as { actorName: string; at: string };
        result.push({
          slotId: slot.id,
          role,
          label: slot.label,
          status: legacyActor ? 'approved' : (closing?.status ?? 'not_required'),
          actorName: actor.actorName,
          at: actor.at,
        });
        continue;
      }
      const resolvedBy = phase === 'decided' ? decider?.userName : approvers.join(', ') || undefined;
      const status: ProcedureStepApprover['status'] =
        phase === 'current' ? 'pending' : phase === 'upcoming' ? 'waiting' : 'not_required';
      result.push({
        slotId: slot.id,
        role,
        label: slot.label,
        status,
        ...(status === 'not_required' && resolvedBy ? { resolvedByName: resolvedBy } : {}),
      });
    }

    // Quyết định không gắn suất (quản trị duyệt / từ chối / trả lại thay).
    for (const decision of mine.filter((item) => item.slotIds.length === 0)) {
      result.push({
        role,
        label: decision.userName,
        status: decision.decision,
        actorName: decision.userName,
        at: decision.at,
      });
    }
  }
  return result;
}

/** Số lượt duyệt cần để bước xong: mỗi pha R/C/A một lượt, pha `all` có từ 2 suất thì mỗi suất một lượt. */
function requiredApprovals(step: ProcedureInstanceStep): number {
  return stagesOf(step.assignments)
    .filter((role) => isApproverStage(role))
    .reduce((sum, role) => sum + (requiresAllApprovers(step, role) ? stageSlots(step, role).length : 1), 0);
}

/** Tóm tắt người duyệt của cả hồ sơ, theo thứ tự bước; bỏ bước thuộc nhánh không đi. */
export function buildApprovalSummary(instance: ProcedureInstance): ProcedureApprovalSummary {
  const steps = instance.steps
    .filter((step) => step.status !== 'skipped')
    .slice()
    .sort((left, right) => left.order - right.order);
  const approvers: ProcedureApprovalSummaryEntry[] = [];
  let required = 0;
  for (const step of steps) {
    const entries = buildStepApprovers(instance, step);
    if (!entries.length) continue;
    required += requiredApprovals(step);
    const approvalMode = effectiveApprovalMode(step);
    for (const entry of entries) approvers.push({ ...entry, stepId: step.id, stepName: step.name, approvalMode });
  }
  const approvedCount = approvers.filter((entry) => entry.status === 'approved').length;
  return { approvedCount, requiredCount: Math.max(required, approvedCount), approvers };
}
