import { evaluateStepSla } from '@enterprise-platform/contracts-procedure-engine';
import type {
  ProcedureCurrentAssignee,
  ProcedureInstance,
  ProcedureInstanceProgress,
  ProcedureInstanceRow,
  ProcedureInstanceStepOverview,
  ProcedureInstanceStepOverviewGateway,
  ProcedureInstanceStep,
  ProcedureInstanceStatusEntry,
  ProcedureInstanceStepChangedPayload,
  ProcedureInstanceProgressSubtask,
  ProcedureInstanceRejection,
  ProcedureProgress,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  approvedSlotIds,
  buildApprovalSummary,
  buildStepApprovers,
  currentStageApprovalCount,
  requiresAllApprovers,
  stageSlots,
} from './procedure-approval.js';

/**
 * Nguồn được phát sự kiện step_changed: đơn HRM và phiếu Bảo trì (hai module tiêu thụ), tránh ồn cho
 * hồ sơ thủ công / nguồn khác không ai nghe.
 */
export const STEP_CHANGED_SOURCE_TYPES: readonly string[] = ['hrm_request', 'maintenance_occurrence'];

/** Phân công đang được chờ ở pha hiện tại của bước hiện tại. */
function currentAssignments(instance: ProcedureInstance): ProcedureInstanceStep['assignments'] {
  const current = instance.steps.find((step) => step.id === instance.currentStepId);
  if (!current) return [];
  // Pha "tất cả phải duyệt": người đã duyệt xong phần mình không còn là người đang được chờ.
  const stage = current.currentRoleStage;
  const approvedIds = new Set<string>();
  if (stage && requiresAllApprovers(current, stage)) {
    const approved = approvedSlotIds(current, stage);
    for (const slot of stageSlots(current, stage)) {
      if (approved.has(slot.id)) for (const id of slot.assignmentIds) approvedIds.add(id);
    }
  }
  return current.assignments
    .filter((assignment) => !current.currentRoleStage || assignment.role === current.currentRoleStage)
    .filter((assignment) => !approvedIds.has(assignment.id));
}

/** Nhãn người xử lý ở pha hiện tại của bước hiện tại. */
export function currentAssigneeLabels(instance: ProcedureInstance): string[] {
  return [
    ...new Set(
      currentAssignments(instance)
        .map((assignment) => assignment.subjectLabel?.trim())
        .filter((label): label is string => !!label),
    ),
  ];
}

/** Chủ thể (người, chức danh, đơn vị...) đang được chờ, không trùng. */
export function currentAssignees(instance: ProcedureInstance): ProcedureCurrentAssignee[] {
  const found = new Map<string, ProcedureCurrentAssignee>();
  for (const { subjectType, subjectId, subjectLabel } of currentAssignments(instance)) {
    const key = `${subjectType}|${subjectId}`;
    if (!found.has(key)) found.set(key, { subjectType, subjectId, label: subjectLabel?.trim() || undefined });
  }
  return [...found.values()];
}

/**
 * Số thứ tự tăng dần theo hồ sơ: mỗi hành động ghi một dòng nhật ký (unshift),
 * nên độ dài nhật ký không bao giờ giảm và khác nhau giữa hai giao dịch. Trao đổi đã xoá bị gỡ khỏi nhật ký nhưng vẫn còn dấu vết
 * (`deletedComments`), được cộng lại để xoá một trao đổi không làm số thứ tự lùi hay trùng với lần ghi sau.
 */
export function instanceSequence(instance: ProcedureInstance): number {
  return Math.max(1, instance.activity.length + (instance.deletedComments?.length ?? 0));
}

/**
 * Dấu vân tay vị trí hiện tại; đổi nghĩa là bước hoặc pha RACI đã đổi, hoặc thêm một người duyệt ở pha "tất cả phải
 * duyệt" (người đang được chờ thay đổi dù pha chưa đổi).
 */
export function stepPositionKey(instance: ProcedureInstance): string {
  const current = instance.steps.find((step) => step.id === instance.currentStepId);
  const approvals = currentStageApprovalCount(current);
  return `${instance.status}|${instance.currentStepId ?? ''}|${current?.currentRoleStage ?? ''}${approvals ? `|${approvals}` : ''}`;
}

/**
 * Hồ sơ cần phát step_changed trong giao dịch này: đang chạy, nguồn thuộc danh sách,
 * và vị trí (bước / pha RACI) khác trước giao dịch — hoặc vừa được tạo.
 */
export function instancesWithStepChange(
  before: readonly ProcedureInstance[],
  after: readonly ProcedureInstance[],
): ProcedureInstance[] {
  const previous = new Map(before.map((item) => [item.id, stepPositionKey(item)]));
  return after.filter(
    (instance) =>
      instance.status === 'running' &&
      !!instance.sourceType &&
      STEP_CHANGED_SOURCE_TYPES.includes(instance.sourceType) &&
      previous.get(instance.id) !== stepPositionKey(instance),
  );
}

export function buildStepChangedPayload(
  instance: ProcedureInstance,
  occurredAt: string,
): ProcedureInstanceStepChangedPayload {
  const current = instance.steps.find((step) => step.id === instance.currentStepId);
  return {
    instanceId: instance.id,
    instanceCode: instance.code,
    sourceType: instance.sourceType,
    sourceId: instance.sourceId,
    stepId: current?.id,
    stepName: current?.name,
    assignees: currentAssigneeLabels(instance),
    status: instance.status,
    sequence: instanceSequence(instance),
    occurredAt,
  };
}

export function buildInstanceStatusEntry(instance: ProcedureInstance): ProcedureInstanceStatusEntry {
  const current = instance.steps.find((step) => step.id === instance.currentStepId);
  const assignees = currentAssigneeLabels(instance);
  const waiting = currentAssignees(instance);
  return {
    instanceId: instance.id,
    instanceCode: instance.code,
    status: instance.status,
    currentStepId: current?.id,
    currentStepName: current?.name,
    currentAssigneeName: assignees.length ? assignees.join(', ') : undefined,
    currentAssignees: waiting.length ? waiting : undefined,
    completedAt: instance.completedAt,
    lastActorId: instance.activity[0]?.actorId,
    sequence: instanceSequence(instance),
    approvalSummary: buildApprovalSummary(instance),
  };
}

/** Một dòng tra cứu hồ sơ: đang ở bước nào, chờ ai, quá hạn chưa. */
export function buildInstanceRow(instance: ProcedureInstance, now: Date): ProcedureInstanceRow {
  const { code, title, definitionName, status, startedAt, completedAt } = instance;
  const row = { code, title, definitionName, status, initiatorName: initiatorName(instance), startedAt, completedAt };
  const step = status === 'running' ? instance.steps.find((item) => item.id === instance.currentStepId) : undefined;
  if (!step) return row;
  return {
    ...row,
    currentStepName: step.name,
    currentAssigneeName: currentAssigneeLabels(instance).join(', '),
    stepStartedAt: step.startedAt,
    stepDueAt: step.slaDueAt,
    sla: evaluateStepSla(step, instance, now).state,
  };
}

/** Vai chỉ để nhận thông tin / làm đầu việc, không phải người xử lý bước. */
const NON_HANDLER_ROLES: readonly string[] = ['I', 'E'];

/**
 * Nhãn "người xử lý" của một bước:
 *  - Bước chỉ có vai S: danh sách S chỉ là tập người được phép khởi tạo, nên hiện người khởi tạo thật.
 *  - Bước đã xong: người đã duyệt/hoàn thành thật (từ nhật ký), nếu có.
 *  - Còn lại: phân công của pha đang xử lý (hoặc mọi vai xử lý khi chưa có pha), bỏ I/E/S, khử trùng lặp.
 */
export function stepRoleTitle(instance: ProcedureInstance, step: ProcedureInstanceStep): string {
  const handlers = step.assignments.filter(
    (assignment) => assignment.role !== 'S' && !NON_HANDLER_ROLES.includes(assignment.role),
  );
  if (!handlers.length) {
    return step.assignments.some((assignment) => assignment.role === 'S') ? initiatorName(instance) : '';
  }
  // Bước đã chốt (duyệt, từ chối, trả lại): hiện người thật đã quyết định, không liệt kê các chức danh được giao.
  const decisionActions = DECISION_ACTIONS_BY_STATUS[step.status];
  if (decisionActions) {
    const actors = actualActorNames(instance, step, decisionActions);
    if (actors.length) return actors.join(', ');
  }
  const stage = step.currentRoleStage;
  const scoped = stage && handlers.some((assignment) => assignment.role === stage)
    ? handlers.filter((assignment) => assignment.role === stage)
    : handlers;
  return unique(scoped.map((assignment) => assignment.subjectLabel?.trim() || assignment.role)).join(', ');
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function initiatorName(instance: ProcedureInstance): string {
  const entry =
    instance.activity.find((item) => item.action === 'start' && item.actorName?.trim()) ??
    instance.activity.find((item) => item.actorId === instance.initiatedBy && item.actorName?.trim());
  return entry?.actorName.trim() || 'Người khởi tạo';
}

const DECISION_ACTIONS_BY_STATUS: Readonly<Record<string, readonly string[]>> = {
  completed: ['approve', 'complete'],
  rejected: ['reject'],
  returned: ['return'],
};

function actualActorNames(
  instance: ProcedureInstance,
  step: ProcedureInstanceStep,
  actions: readonly string[],
): string[] {
  return unique(
    instance.activity
      .filter(
        (entry) =>
          entry.stepInstanceId === step.id &&
          actions.includes(entry.action) &&
          entry.actorId !== SYSTEM_ACTOR_ID,
      )
      .map((entry) => entry.actorName?.trim() ?? '')
      .reverse(),
  );
}

/** Nhãn người/chức danh vai E của bước (người thực hiện đầu việc), khi stepRoleTitle bỏ vai E. */
function executorLabels(step: ProcedureInstanceStep): string[] {
  return unique(
    step.assignments
      .filter((assignment) => assignment.role === 'E')
      .map((assignment) => assignment.subjectLabel?.trim() ?? ''),
  );
}

/**
 * Người/chức danh phụ trách bước: bước đang chạy thì pha hiện tại; bước khác thì như `stepRoleTitle`;
 * bước chỉ có vai E (thực hiện đầu việc) thì nhãn vai E. Không có ai được phân công thì vắng (undefined).
 */
export function stepAssigneeLabel(instance: ProcedureInstance, step: ProcedureInstanceStep): string | undefined {
  if (instance.status === 'running' && step.id === instance.currentStepId) {
    const stage = currentAssigneeLabels(instance).join(', ');
    if (stage) return stage;
  }
  return stepRoleTitle(instance, step) || executorLabels(step).join(', ') || undefined;
}

/** Người thật đã duyệt/hoàn thành bước (nhật ký mới nhất trước); chỉ bước đã xong. */
function stepCompletedByName(instance: ProcedureInstance, step: ProcedureInstanceStep): string | undefined {
  if (step.status !== 'completed') return undefined;
  const entry = instance.activity.find(
    (item) =>
      item.stepInstanceId === step.id &&
      ['approve', 'complete'].includes(item.action) &&
      item.actorId !== SYSTEM_ACTOR_ID &&
      !!item.actorName?.trim(),
  );
  return entry?.actorName.trim();
}

/**
 * Đầu việc của hồ sơ cho bên ngoài, theo thứ tự rồi thời điểm tạo. Giữ cả đầu việc đã huỷ (status 'cancelled', done=false):
 * bên tiêu thụ tự loại nó khỏi mẫu số khi đếm. `evidenceCounts` (id đầu việc -> số tệp minh chứng) là tuỳ chọn;
 * không có thì vắng `evidenceCount`.
 */
export function buildProgressSubtasks(
  instance: ProcedureInstance,
  evidenceCounts?: ReadonlyMap<string, number>,
): ProcedureInstanceProgressSubtask[] {
  const stepNames = new Map(instance.steps.map((step) => [step.id, step.name]));
  return (instance.subtasks ?? [])
    .slice()
    .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt))
    .map((subtask) => {
      const done = subtask.status === 'completed';
      const stepName = subtask.stepInstanceId ? stepNames.get(subtask.stepInstanceId) : undefined;
      const assigneeName = subtask.assigneeName?.trim();
      const assignedByName = subtask.assignedByName?.trim();
      const evidenceCount = evidenceCounts?.get(subtask.id);
      return {
        id: subtask.id,
        title: subtask.title,
        done,
        ...(done && subtask.completedAt ? { doneAt: subtask.completedAt } : {}),
        ...(done && subtask.completedByName ? { doneByName: subtask.completedByName } : {}),
        status: subtask.status,
        ...(subtask.assigneeId ? { assigneeId: subtask.assigneeId } : {}),
        ...(assigneeName ? { assigneeName } : {}),
        weight: subtask.weight,
        ...(subtask.dueAt ? { dueAt: subtask.dueAt } : {}),
        ...(stepName ? { stepName } : {}),
        ...(assignedByName ? { assignedByName } : {}),
        ...(evidenceCount !== undefined ? { evidenceCount } : {}),
      };
    });
}

/**
 * Bước có đầu việc mẫu (vai E, `eTaskConfig.taskTemplate`) nhưng người E chưa "Lưu phân rã" (hồ sơ chưa có đầu việc
 * nào, kể cả đã huỷ, cho bước đó). Ưu tiên bước hiện tại, sau đó bước chưa xong gần nhất theo thứ tự.
 * Hồ sơ không còn chạy thì không nhắc. Undefined khi không có.
 */
export function buildPlannedTasks(instance: ProcedureInstance): { stepName: string; count: number } | undefined {
  if (instance.status !== 'running') return undefined;
  const decomposed = new Set((instance.subtasks ?? []).map((subtask) => subtask.stepInstanceId));
  const open = instance.steps.filter((step) => ['pending', 'active', 'ready', 'returned'].includes(step.status));
  const current = open.filter((step) => step.id === instance.currentStepId);
  const rest = open.filter((step) => step.id !== instance.currentStepId).sort((a, b) => a.order - b.order);
  for (const step of [...current, ...rest]) {
    if (decomposed.has(step.id)) continue;
    const count = step.assignments
      .filter((assignment) => assignment.role === 'E')
      .reduce((max, assignment) => Math.max(max, assignment.eTaskConfig?.taskTemplate?.length ?? 0), 0);
    if (count > 0) return { stepName: step.name, count };
  }
  return undefined;
}

/**
 * Mục nhật ký kết thúc hồ sơ: hành động từ chối (hồ sơ rejected) hoặc huỷ (cancelled), mới nhất trước.
 * Hồ sơ hoàn thành thì lấy hành động quyết định cuối của người.
 */
export function resolveFinalActivity(
  instance: Pick<ProcedureInstance, 'activity' | 'status'>,
): ProcedureInstance['activity'][number] | undefined {
  const wanted =
    instance.status === 'rejected'
      ? ['reject']
      : instance.status === 'cancelled'
        ? ['cancel']
        : ['approve', 'reject', 'complete', 'cancel', 'return'];
  return (
    instance.activity.find((entry) => wanted.includes(entry.action) && entry.actorId && entry.actorId !== SYSTEM_ACTOR_ID) ??
    instance.activity.find((entry) => wanted.includes(entry.action))
  );
}

/** Bước gắn với hành động kết thúc; rơi về bước bị từ chối/huỷ, hoặc bước xong sau cùng khi hồ sơ hoàn thành. */
export function resolveFinalStepName(instance: ProcedureInstance): string | undefined {
  const entry = resolveFinalActivity(instance);
  const byActivity = entry?.stepInstanceId
    ? instance.steps.find((step) => step.id === entry.stepInstanceId)
    : undefined;
  if (byActivity) return byActivity.name;
  const terminalStatus = instance.status === 'rejected' ? 'rejected' : instance.status === 'cancelled' ? 'cancelled' : 'completed';
  const candidates = instance.steps.filter((step) => step.status === terminalStatus);
  const latest = candidates.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '') || b.order - a.order)[0];
  return latest?.name;
}

/** Nguyên nhân hồ sơ bị từ chối/huỷ; undefined khi hồ sơ không ở hai trạng thái này. */
export function buildInstanceRejection(instance: ProcedureInstance): ProcedureInstanceRejection | undefined {
  if (instance.status !== 'rejected' && instance.status !== 'cancelled') return undefined;
  const entry = resolveFinalActivity(instance);
  const reason = entry?.comment?.trim() || entry?.summary?.trim() || '';
  const stepName = resolveFinalStepName(instance);
  return {
    reason,
    ...(entry?.actorName?.trim() ? { byName: entry.actorName.trim() } : {}),
    ...((entry?.createdAt ?? instance.completedAt) ? { at: entry?.createdAt ?? instance.completedAt } : {}),
    ...(stepName ? { stepName } : {}),
  };
}

/** Số bước đã xong / tổng: dùng số đã tính của hồ sơ, hồ sơ cũ chưa có thì đếm từ các bước. */
export function buildInstanceStepProgress(instance: ProcedureInstance): ProcedureProgress {
  if (instance.progress) {
    return {
      completed: instance.progress.completed,
      total: instance.progress.total,
      isEstimate: instance.progress.isEstimate,
    };
  }
  return {
    completed: instance.steps.filter((step) => step.status === 'completed').length,
    total: instance.steps.length,
    isEstimate: false,
  };
}

export function buildInstanceProgress(
  instance: ProcedureInstance,
  evidenceCounts?: ReadonlyMap<string, number>,
): ProcedureInstanceProgress {
  const entry = buildInstanceStatusEntry(instance);
  const subtasks = buildProgressSubtasks(instance, evidenceCounts);
  const plannedTasks = buildPlannedTasks(instance);
  const rejection = buildInstanceRejection(instance);
  return {
    instanceId: entry.instanceId,
    instanceCode: entry.instanceCode,
    status: entry.status,
    currentStepId: instance.currentStepId,
    currentStepName: entry.currentStepName,
    currentAssigneeName: entry.currentAssigneeName,
    completedAt: instance.completedAt,
    steps: instance.steps.map((step) => {
      const assigneeLabel = stepAssigneeLabel(instance, step);
      const completedByName = stepCompletedByName(instance, step);
      const approvers = buildStepApprovers(instance, step);
      return {
        id: step.id,
        name: step.name,
        status: step.status,
        order: step.order,
        currentRoleStage: step.currentRoleStage,
        slaHours: step.slaHours,
        slaDueAt: step.slaDueAt,
        completedAt: step.completedAt,
        roleTitle: stepRoleTitle(instance, step),
        ...(assigneeLabel ? { assigneeLabel } : {}),
        ...(completedByName ? { completedByName } : {}),
        ...(step.approvalMode ? { approvalMode: step.approvalMode } : {}),
        ...(approvers.length ? { approvers } : {}),
      };
    }),
    activity: instance.activity,
    ...(subtasks.length > 0 ? { subtasks } : {}),
    ...(plannedTasks ? { plannedTasks } : {}),
    ...(rejection ? { rejection } : {}),
    progress: buildInstanceStepProgress(instance),
  };
}

/** Số dòng nhật ký tối đa trong `buildInstanceStepOverview`. */
export const STEP_OVERVIEW_MAX_EVENTS = 50;

/** Loại nhật ký chỉ mang văn bản tự do; không đưa ra ngoài module. */
const FREE_TEXT_ACTIONS: readonly string[] = ['comment'];

/**
 * Điểm rẽ nhánh của hồ sơ, đổi id bước định nghĩa sang id bước của hồ sơ. Chỉ lấy id, nhãn, cờ mặc định
 * và nhánh đã chọn; không bao giờ lấy điều kiện, giá trị đầu vào hay kết quả đánh giá.
 */
function buildOverviewGateways(instance: ProcedureInstance): ProcedureInstanceStepOverviewGateway[] {
  const byDefinitionId = new Map<string, string>();
  for (const step of instance.steps) {
    if (step.definitionStepId && !byDefinitionId.has(step.definitionStepId)) {
      byDefinitionId.set(step.definitionStepId, step.id);
    }
  }
  const result: ProcedureInstanceStepOverviewGateway[] = [];
  for (const gateway of instance.flow?.gateways ?? []) {
    const afterStepId = byDefinitionId.get(gateway.afterStepId);
    if (!afterStepId) continue;
    let latest: { chosenBranchId: string; evaluatedAt: string } | undefined;
    for (const decision of instance.decisions ?? []) {
      if (decision.gatewayId !== gateway.id || decision.supersededAt) continue;
      if (!latest || decision.evaluatedAt >= latest.evaluatedAt) {
        latest = { chosenBranchId: decision.chosenBranchId, evaluatedAt: decision.evaluatedAt };
      }
    }
    const chosenBranchId = latest?.chosenBranchId;
    result.push({
      id: gateway.id,
      name: gateway.name,
      afterStepId,
      ...(chosenBranchId ? { chosenBranchId } : {}),
      branches: gateway.branches.map((branch) => ({
        id: branch.id,
        label: branch.label,
        isDefault: branch.isDefault,
        stepIds: branch.stepIds
          .map((definitionStepId) => byDefinitionId.get(definitionStepId))
          .filter((id): id is string => !!id),
      })),
    });
  }
  return result;
}

/**
 * Các bước và nhật ký đã lọc của hồ sơ, cho Workspace vẽ đường đi. Chỉ chép từng trường cần,
 * không spread đối tượng nguồn để trường mới của hồ sơ không vô tình lộ ra.
 */
export function buildInstanceStepOverview(instance: ProcedureInstance): ProcedureInstanceStepOverview {
  const completedCount = instance.steps.filter((step) => step.status === 'completed').length;
  const progress = instance.progress
    ? { completed: instance.progress.completed, total: instance.progress.total }
    : { completed: completedCount, total: instance.steps.length };
  const gateways = buildOverviewGateways(instance);
  return {
    instanceId: instance.id,
    instanceCode: instance.code,
    definitionId: instance.definitionId,
    definitionName: instance.definitionName,
    status: instance.status,
    currentStepId: instance.currentStepId,
    completedAt: instance.completedAt,
    progress,
    steps: instance.steps.map((step) => ({
      id: step.id,
      name: step.name,
      order: step.order,
      status: step.status,
      roleStage: step.currentRoleStage,
      assigneeLabel: stepRoleTitle(instance, step),
      slaHours: step.slaHours,
      slaDueAt: step.slaDueAt,
      startedAt: step.startedAt,
      completedAt: step.completedAt,
    })),
    ...(gateways.length > 0 ? { gateways } : {}),
    events: instance.activity
      .filter((entry) => !FREE_TEXT_ACTIONS.includes(entry.action))
      .slice(0, STEP_OVERVIEW_MAX_EVENTS)
      .map((entry) => ({
        id: entry.id,
        action: entry.action,
        actorName: entry.actorName,
        createdAt: entry.createdAt,
        stepId: entry.stepInstanceId,
      })),
  };
}

/**
 * Người thực hiện hành động quyết định cuối (approve/reject/complete/cancel/return) của hồ sơ.
 * activity xếp mới nhất trước; bỏ qua nhật ký hệ thống (rẽ nhánh, tự hoàn thành) và bình luận
 * để không mất dấu người duyệt thật. Không có hành động người thì rơi về mục mới nhất.
 */
export function resolveFinalActorId(instance: Pick<ProcedureInstance, 'activity'>): string | undefined {
  const decisive = ['approve', 'reject', 'complete', 'cancel', 'return'];
  const human = instance.activity.find(
    (entry) => decisive.includes(entry.action) && entry.actorId && entry.actorId !== SYSTEM_ACTOR_ID,
  );
  return human?.actorId ?? instance.activity[0]?.actorId;
}

/**
 * Thông tin kết thúc hồ sơ cho sự kiện `procedure.instance.completed`: lý do (bình luận của hành động từ chối/huỷ),
 * người thực hiện và bước. Chỉ có `reason` khi hồ sơ bị từ chối/huỷ và hành động có nội dung.
 */
export function buildCompletionDetails(instance: ProcedureInstance): {
  reason?: string;
  actorName?: string;
  finalStepName?: string;
} {
  const entry = resolveFinalActivity(instance);
  const reason =
    instance.status === 'rejected' || instance.status === 'cancelled' ? entry?.comment?.trim() || undefined : undefined;
  const actorName = entry?.actorName?.trim() || undefined;
  const finalStepName = resolveFinalStepName(instance);
  return {
    ...(reason ? { reason } : {}),
    ...(actorName ? { actorName } : {}),
    ...(finalStepName ? { finalStepName } : {}),
  };
}
const SYSTEM_ACTOR_ID = '00000000-0000-4000-8000-000000000001';
