import {
  PROCEDURE_COMMENT_DELETED,
  PROCEDURE_INSTANCE_ADJUSTMENT_REQUESTED,
  PROCEDURE_INSTANCE_REOPENED,
  PROCEDURE_INSTANCE_REVERSED,
  PROCEDURE_LINKED_SOURCE_TYPE,
  PROCEDURE_SYSTEM_ACTOR_ID,
  type ProcedureInstance,
  type ProcedureInstanceReopenedPayload,
  type ProcedureInstanceReversedPayload,
} from '@enterprise-platform/contracts-procedure-engine';
import { MAX_MENTION_RECIPIENTS } from '../domain/procedure-mentions.js';
import { isApproverStage, requiresAllApprovers, stageSlots } from '../domain/procedure-approval.js';
import { isFinanceStep } from '../domain/procedure-finance-step.js';
import { buildCompletionDetails, resolveFinalActorId } from '../domain/procedure-progress.js';

export interface ProcedureNotificationEvent {
  readonly type:
    | 'procedure.assignment.created'
    | 'procedure.step.processed'
    | 'procedure.step.acted'
    | 'procedure.instance.completed'
    | 'procedure.mention.created'
    | typeof PROCEDURE_COMMENT_DELETED
    | 'procedure.subtask.assigned'
    | typeof PROCEDURE_APPROVAL_NOT_REQUIRED
    | typeof PROCEDURE_INSTANCE_RELINKED
    | typeof PROCEDURE_INSTANCE_REVERSED
    | typeof PROCEDURE_INSTANCE_REOPENED
    | typeof PROCEDURE_INSTANCE_ADJUSTMENT_REQUESTED;
  readonly aggregateType: 'procedure-instance';
  readonly aggregateId: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export function procedureStepRecipientUserIds(
  instance: ProcedureInstance,
): readonly string[] {
  const step = instance.steps.find((candidate) => candidate.id === instance.currentStepId);
  if (!step) return [];
  const fixed = step.assignments
    .filter(
      (assignment) =>
        assignment.subjectType === 'user' &&
        (!step.currentRoleStage || assignment.role === step.currentRoleStage),
    )
    .map((assignment) => assignment.subjectId);
  const resolved = (step.resolutions ?? [])
    .filter((resolution) => resolution.resolvedTo.subjectType === 'user')
    .map((resolution) => resolution.resolvedTo.subjectId);
  return [...new Set([...fixed, ...resolved])];
}

/**
 * Các vai đang đến lượt ở bước hiện tại mà KHÔNG phải gán thẳng cho người (đơn vị, chức danh).
 * Worker giải chúng thành người dùng bằng sơ đồ tổ chức; module này không đọc được sơ đồ.
 *
 * Bỏ vai S: gán S cho đơn vị nghĩa là "ai trong đơn vị cũng khởi tạo được hồ sơ", còn người nộp đơn
 * đã chính là người khởi tạo. Báo cho cả đơn vị mỗi khi có đơn mới chỉ là thông báo thừa.
 */
export function procedureStepOrganizationAssignments(
  instance: ProcedureInstance,
): readonly { subjectType: string; subjectId: string; role: string }[] {
  const step = instance.steps.find((candidate) => candidate.id === instance.currentStepId);
  if (!step) return [];
  return step.assignments
    .filter(
      (assignment) =>
        assignment.subjectType !== 'user' &&
        assignment.role !== 'S' &&
        (!step.currentRoleStage || assignment.role === step.currentRoleStage),
    )
    .map((assignment) => ({
      subjectType: assignment.subjectType,
      subjectId: assignment.subjectId,
      role: assignment.role,
    }));
}

/** Đường mở form tạo đơn điền sẵn từ hồ sơ bị huỷ hiệu lực. */
export function adjustmentLaunchUrl(instanceId: string): string {
  return `/modules/procedure?adjustFrom=${encodeURIComponent(instanceId)}#workspace`;
}

/**
 * Người giữ vai S ở mọi bước của hồ sơ — những người được lập hồ sơ điều chỉnh.
 * Gán thẳng cho người thì trả id người; gán cho đơn vị/chức danh thì để worker
 * giải bằng sơ đồ tổ chức (module này không đọc được sơ đồ).
 */
function submitters(instance: ProcedureInstance) {
  const userIds = new Set<string>();
  const assignments: { subjectType: string; subjectId: string; role: string }[] = [];
  for (const step of instance.steps) {
    for (const assignment of step.assignments) {
      if (assignment.role !== 'S') continue;
      if (assignment.subjectType === 'user') userIds.add(assignment.subjectId);
      else
        assignments.push({
          subjectType: assignment.subjectType,
          subjectId: assignment.subjectId,
          role: 'S',
        });
    }
  }
  return { userIds: [...userIds], assignments };
}

/**
 * Thông báo "bạn được nhắc" cho từng trao đổi MỚI có nhắc tên người, và cho người MỚI được nhắc khi một trao đổi được sửa.
 *
 * Chỉ nhìn các mục `comment` chưa có ở bản trước hoặc vừa đổi `editedAt`, nên ghi lại hồ sơ không báo lại những lần nhắc cũ và sửa
 * trao đổi không báo lại người đã được nhắc.
 * Không báo cho chính người gửi. `mentions` là id người dùng (giao diện đã mở rộng chức danh/đơn vị
 * thành từng người), nên không cần giải sơ đồ tổ chức ở đây.
 */
export function procedureMentionEvents(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
): readonly ProcedureNotificationEvent[] {
  const before = new Map((prior?.activity ?? []).map((entry) => [entry.id, entry]));
  const events: ProcedureNotificationEvent[] = [];
  for (const entry of instance.activity) {
    if (entry.action !== 'comment' || !entry.mentions?.length) continue;
    const old = before.get(entry.id);
    // Trao đổi đã có: chỉ khi vừa được sửa, và chỉ người MỚI được nhắc (người đã được báo ở lần gửi hoặc lần sửa trước thì không báo lại).
    if (old && old.editedAt === entry.editedAt) continue;
    const alreadyNotified = new Set(old?.mentions ?? []);
    const recipients = [...new Set(entry.mentions)]
      .filter((userId) => userId && userId !== entry.actorId && !alreadyNotified.has(userId))
      .slice(0, MAX_MENTION_RECIPIENTS);
    if (recipients.length === 0) continue;
    const body = (entry.comment ?? '').replace(/\s+/g, ' ').trim();
    events.push({
      type: 'procedure.mention.created',
      aggregateType: 'procedure-instance',
      aggregateId: instance.id,
      payload: {
        mentionId: entry.id,
        threadId: instance.id,
        instanceId: instance.id,
        instanceCode: instance.code,
        mentionedUserIds: recipients,
        actorUserId: entry.actorId,
        // Kèm tên người gửi và mã hồ sơ: thông báo là thứ duy nhất người được nhắc nhìn thấy trước khi mở.
        excerpt: `${entry.actorName} · ${instance.code}: ${body}`.slice(0, 160),
        deepLink: `/procedures/instances/${instance.id}`,
        sourceType: 'procedure_comment',
      },
    });
  }
  return events;
}

/**
 * Trao đổi vừa bị xoá: một sự kiện cho mỗi trao đổi mới có dấu vết xoá (`deletedComments`) so với bản trước, để
 * notification-worker xoá thông báo "bạn được nhắc" đã phát vì trao đổi đó. Chỉ mang định danh, không mang nội dung. Ghi lại hồ sơ
 * mà không xoá thêm gì thì không phát lại (so với bản trước).
 */
export function procedureCommentDeletedEvents(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
): readonly ProcedureNotificationEvent[] {
  if (!prior) return [];
  const known = new Set((prior.deletedComments ?? []).map((trace) => trace.id));
  return (instance.deletedComments ?? [])
    .filter((trace) => !known.has(trace.id))
    .map((trace) => ({
      type: PROCEDURE_COMMENT_DELETED,
      aggregateType: 'procedure-instance' as const,
      aggregateId: instance.id,
      payload: { commentId: trace.id, instanceId: instance.id, deletedBy: trace.deletedBy },
    }));
}

/**
 * Người tạo hồ sơ: người khởi tạo và, khi có người tạo hộ, cả người tạo hộ. Hai bên đều là "người tạo quy trình" nên đều
 * muốn biết hồ sơ của mình đã đi tới đâu.
 */
function creatorUserIds(instance: ProcedureInstance): readonly string[] {
  return [...new Set([instance.initiatedBy, instance.createdOnBehalfBy?.userId].filter((id): id is string => Boolean(id)))];
}

/** Có chữ "lương" là coi như nội dung lương, kể cả tên người: lý do bị ẩn nhầm vẫn đọc được trong hồ sơ. */
const SALARY = /lương/i;

/**
 * Lý do trả lại / từ chối được in trong thông báo. Đơn nhân sự (kể cả hồ sơ con mở từ đơn đó) và hồ sơ nhắc tới lương thì
 * không in: thông báo đẩy hiện cả trên màn hình khoá.
 */
function sharedReason(
  instance: ProcedureInstance,
  previous: ReadonlyMap<string, ProcedureInstance>,
  reason: string | undefined,
): string | undefined {
  let root: ProcedureInstance | undefined = instance;
  // Lần lên hồ sơ gốc qua cả hồ sơ xin vật tư lẫn hồ sơ nối tiếp: hồ sơ con của đơn nhân sự cũng không in lý do.
  while (root?.sourceType === 'auto_from_parent' || root?.sourceType === PROCEDURE_LINKED_SOURCE_TYPE) {
    root = previous.get(root.sourceId ?? '');
  }
  if (!root || root.sourceType?.startsWith('hrm_')) return undefined;
  return [root.title, instance.title, reason ?? ''].some((text) => SALARY.test(text.normalize('NFC'))) ? undefined : reason;
}

/** Những thao tác xử lý đáng báo người tạo hồ sơ (trao đổi không tính). */
const PROCESSING_ACTIONS: readonly string[] = ['complete', 'approve', 'return', 'withdraw'];

/**
 * Báo người tạo hồ sơ MỖI LẦN hồ sơ ĐANG CHẠY được xử lý ở một bước: người này duyệt hay xác nhận, trả lại, hoặc hoàn
 * duyệt. Xong một pha trong bước (vd Kế toán kiểm tra xong, chờ Kế toán trưởng duyệt) cũng báo, không chỉ khi cả bước xong.
 *
 * - Căn cứ vào các mục nhật ký MỚI so với bản trước, nên một lần lưu có nhiều thao tác thì báo từng thao tác và lưu lại
 *   hồ sơ không đổi gì thì không báo lại.
 * - Thao tác làm hồ sơ kết thúc (bước cuối, từ chối, huỷ) đã có thông báo "Quy trình đã kết thúc" riêng: bỏ qua ở đây.
 * - Người tạo chính là người vừa thao tác thì không tự báo cho mình.
 * - Hồ sơ vừa đến lượt một vai mới (sang bước mới, hay sang pha kế trong cùng bước) mà người tạo là người giữ vai đó thì
 *   họ đã nhận "Đến lượt bạn xử lý": không báo trùng.
 */
export function procedureStepProcessedEvents(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
  previous: ReadonlyMap<string, ProcedureInstance>,
): readonly ProcedureNotificationEvent[] {
  if (!prior || prior.status !== 'running' || instance.status !== 'running') return [];
  const known = new Set(prior.activity.map((entry) => entry.id));
  const fresh = instance.activity
    .filter((entry) => !known.has(entry.id) && PROCESSING_ACTIONS.includes(entry.action))
    .reverse();
  if (fresh.length === 0) return [];

  const creators = creatorUserIds(instance);
  // Tới lượt vai mới (sang bước mới, hay sang vai kế trong cùng bước) thì người giữ vai đó đã nhận thông báo giao việc.
  const nextAssignees = turnChanged(prior, instance) ? new Set(procedureStepRecipientUserIds(instance)) : new Set<string>();
  const priorStatus = new Map(prior.steps.map((step) => [step.id, step.status]));
  const current = instance.steps.find((step) => step.id === instance.currentStepId);
  const events: ProcedureNotificationEvent[] = [];
  for (const entry of fresh) {
    const recipients = creators.filter((userId) => userId !== entry.actorId && !nextAssignees.has(userId));
    if (recipients.length === 0) continue;
    const step = instance.steps.find((candidate) => candidate.id === entry.stepInstanceId);
    if (!step) continue;
    const kind =
      entry.action === 'return'
        ? 'return'
        : entry.action === 'withdraw'
          ? 'withdraw'
          : step.status === 'completed' && priorStatus.get(step.id) !== 'completed'
            ? 'step'
            : 'stage';
    const waitingStage = current?.currentRoleStage;
    events.push({
      type: 'procedure.step.processed',
      aggregateType: 'procedure-instance',
      aggregateId: instance.id,
      payload: {
        instanceId: instance.id,
        instanceCode: instance.code,
        title: instance.title,
        kind,
        stepInstanceId: step.id,
        stepName: step.name,
        // Bước hồ sơ đang ở sau thao tác này: bước kế tiếp (xong bước), bước được trả về, hay chính bước này.
        ...(current ? { currentStepName: current.name } : {}),
        ...(kind === 'stage' ? { waiting: waitingStage === 'A' || waitingStage === 'C' ? 'duyệt' : 'thực hiện' } : {}),
        ...(kind === 'return' ? { notifyReason: sharedReason(instance, previous, entry.comment) } : {}),
        actorName: entry.actorName,
        recipientUserIds: recipients,
        actorUserId: entry.actorId,
      },
    });
  }
  return events;
}

/** Hồ sơ vừa được đổi sang dự án / công việc khác (Workspace đã tạo xong công việc mới). */
export const PROCEDURE_INSTANCE_RELINKED = 'procedure.instance.relinked';

/**
 * Báo người tạo hồ sơ (và người tạo hộ) khi hồ sơ được đổi dự án / công việc liên kết: liên kết đang chờ đổi
 * (`replacesWorkItemId`) vừa thành `linked`. Báo lúc Workspace đã đổi xong chứ không phải lúc gửi yêu cầu, để bị
 * từ chối thì không có thông báo sai. Không báo cho chính người đổi.
 */
export function procedureRelinkedEvents(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
): readonly ProcedureNotificationEvent[] {
  const requested = prior?.workspaceLink;
  const link = instance.workspaceLink;
  if (requested?.status !== 'pending' || !requested.replacesWorkItemId || link?.status !== 'linked') return [];
  const actorId = requested.requestedBy;
  const recipients = creatorUserIds(instance).filter((userId) => userId !== actorId);
  if (recipients.length === 0) return [];
  const request = instance.activity.find((entry) => entry.action === 'relink' && entry.actorId === actorId);
  return [
    {
      type: PROCEDURE_INSTANCE_RELINKED,
      aggregateType: 'procedure-instance',
      aggregateId: instance.id,
      payload: {
        instanceId: instance.id,
        instanceCode: instance.code,
        title: instance.title,
        projectId: link.projectId,
        projectCode: link.projectCode,
        ...(link.projectName ? { projectName: link.projectName } : {}),
        ...(link.workItemCode ? { workItemCode: link.workItemCode } : {}),
        ...(request?.actorName ? { actorName: request.actorName } : {}),
        recipientUserIds: recipients,
        actorUserId: actorId,
      },
    },
  ];
}

/** Đầu việc còn phải làm: chỉ đầu việc đang mở mới đáng báo người nhận. */
function isOpenSubtask(subtask: NonNullable<ProcedureInstance['subtasks']>[number]): boolean {
  return subtask.status !== 'completed' && subtask.status !== 'cancelled';
}

/** Khoá nhận diện "đầu việc này giao cho người này": lưu phân rã sinh id mới mỗi lần nên không so được theo id. */
function subtaskAssignmentKey(subtask: NonNullable<ProcedureInstance['subtasks']>[number]): string {
  return JSON.stringify([
    subtask.stepInstanceId ?? '',
    subtask.assigneeId ?? '',
    subtask.title.replace(/\s+/g, ' ').trim().toLowerCase(),
  ]);
}

/** Số tên đầu việc đưa vào thông báo; còn lại ghi "và n việc khác". */
const SUBTASK_TITLES_IN_NOTIFICATION = 3;

/**
 * Thông báo "bạn được giao đầu việc" cho người nhận đầu việc E(x) khi vai E lưu phân rã.
 *
 * - Gộp một thông báo cho MỖI người nhận trong một lần lưu (giao ba việc cho một người thì một thông báo "3 đầu việc").
 * - Chỉ báo phần MỚI: lưu lại phân rã mà người nhận không đổi thì không báo lại. Lưu phân rã tạo id đầu việc mới nên so
 *   theo (bước, người nhận, tên đầu việc); giao việc đã có cho người khác, hoặc thêm đầu việc mới, thì người nhận mới được báo.
 * - Không báo cho chính người lưu phân rã (`assignedById`), vì họ tự giao cho mình.
 * - Không báo đầu việc đã xong / đã bỏ.
 */
export function procedureSubtaskAssignmentEvents(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
): readonly ProcedureNotificationEvent[] {
  if (!prior || instance.status !== 'running') return [];
  const subtasks = instance.subtasks ?? [];
  if (subtasks.length === 0) return [];

  const before = new Map<string, number>();
  for (const subtask of prior.subtasks ?? []) {
    if (!subtask.assigneeId) continue;
    const key = subtaskAssignmentKey(subtask);
    before.set(key, (before.get(key) ?? 0) + 1);
  }

  // Còn bao nhiêu lượt "đã giao từ trước" của từng khoá để trừ dần: hai đầu việc cùng tên cho cùng một người thì lượt thứ ba mới là mới.
  const remaining = new Map(before);
  const byAssignee = new Map<string, NonNullable<ProcedureInstance['subtasks']>>();
  for (const subtask of subtasks) {
    if (!subtask.assigneeId || !isOpenSubtask(subtask)) continue;
    const key = subtaskAssignmentKey(subtask);
    const left = remaining.get(key) ?? 0;
    if (left > 0) {
      remaining.set(key, left - 1);
      continue;
    }
    if (subtask.assignedById && subtask.assignedById === subtask.assigneeId) continue;
    byAssignee.set(subtask.assigneeId, [...(byAssignee.get(subtask.assigneeId) ?? []), subtask]);
  }
  if (byAssignee.size === 0) return [];

  const events: ProcedureNotificationEvent[] = [];
  for (const [assigneeId, items] of byAssignee) {
    const stepIds = [...new Set(items.map((item) => item.stepInstanceId))];
    const step = stepIds.length === 1 ? instance.steps.find((candidate) => candidate.id === stepIds[0]) : undefined;
    const first = items[0];
    events.push({
      type: 'procedure.subtask.assigned',
      aggregateType: 'procedure-instance',
      aggregateId: instance.id,
      payload: {
        instanceId: instance.id,
        instanceCode: instance.code,
        title: instance.title,
        ...(step ? { stepInstanceId: step.id, stepName: step.name } : {}),
        subtaskCount: items.length,
        subtaskTitles: items.slice(0, SUBTASK_TITLES_IN_NOTIFICATION).map((item) => item.title),
        recipientUserIds: [assigneeId],
        ...(first?.assignedById ? { actorUserId: first.assignedById } : {}),
        ...(first?.assignedByName ? { actorName: first.assignedByName } : {}),
        deepLink: `/procedures/instances/${instance.id}`,
      },
    });
  }
  return events;
}

/** Người duyệt còn lại của một pha "một người là đủ" không cần duyệt nữa vì người khác vừa duyệt. */
export const PROCEDURE_APPROVAL_NOT_REQUIRED = 'procedure.approval.not_required';

const RESOLVING_ACTIONS: readonly string[] = ['approve', 'complete'];

/**
 * Báo những người duyệt CÒN LẠI của một pha R/C/A chạy chế độ "một trong số những người duyệt là đủ" (`any`) khi một
 * người vừa duyệt làm pha đó đóng: "Đơn … đã được X duyệt; bạn không cần duyệt nữa".
 *
 * - Chỉ khi pha có từ 2 người duyệt (suất) và lượt duyệt MỚI (so với bản trước) chính là lượt đóng pha: bản trước pha đó
 *   đang là pha hiện tại của bước, bản sau thì không còn. Chế độ `all` không báo (người còn lại vẫn phải duyệt).
 * - Người nhận: các suất chưa có quyết định của pha đó — người gán thẳng ghi ở `assigneeUserIds`, chức danh / đơn vị ghi ở
 *   `assignments` để worker giải bằng sơ đồ tổ chức. Không gồm suất của người vừa duyệt; `actorUserId` loại thêm chính
 *   người đó (họ có thể cũng giữ chức danh của suất khác).
 * - Mỗi lượt duyệt một sự kiện, khoá theo mục nhật ký (`approvalId`), nên giao lại sự kiện không tạo thông báo trùng.
 * - Bước Tài chính không tính: người ghi sổ phiếu không "duyệt", và việc "đến lượt ghi sổ" của các kế toán còn lại đã được
 *   gỡ khi hồ sơ sang lượt mới hoặc kết thúc.
 * - Nội dung chỉ mang tiêu đề hồ sơ / đơn, tên bước và tên người duyệt; không chép dữ liệu của đơn.
 */
export function procedureApprovalNotRequiredEvents(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
): readonly ProcedureNotificationEvent[] {
  if (!prior) return [];
  const known = new Set(prior.activity.map((entry) => entry.id));
  const events: ProcedureNotificationEvent[] = [];
  for (const entry of instance.activity) {
    if (known.has(entry.id) || !RESOLVING_ACTIONS.includes(entry.action) || !entry.stepInstanceId) continue;
    if (entry.actorId === PROCEDURE_SYSTEM_ACTOR_ID) continue;
    const before = prior.steps.find((step) => step.id === entry.stepInstanceId);
    const step = instance.steps.find((candidate) => candidate.id === entry.stepInstanceId);
    const role = before?.currentRoleStage;
    if (!before || !step || !isApproverStage(role) || prior.currentStepId !== before.id) continue;
    if (isFinanceStep(step)) continue;
    // Pha vừa đóng: bước đã rời vị trí hoặc đã sang pha khác.
    const closed = instance.currentStepId !== step.id || step.currentRoleStage !== role || step.status === 'completed';
    if (!closed || requiresAllApprovers(step, role)) continue;
    const slots = stageSlots(step, role);
    if (slots.length < 2) continue;
    const decisions = (step.stageDecisions ?? []).filter((decision) => decision.role === role);
    const decided = new Set(decisions.flatMap((decision) => decision.slotIds));
    const remaining = slots.filter((slot) => !decided.has(slot.id));
    if (!remaining.length) continue;
    const byId = new Map(step.assignments.map((assignment) => [assignment.id, assignment]));
    const assigneeUserIds = new Set<string>();
    const assignments: { subjectType: string; subjectId: string; role: string }[] = [];
    for (const slot of remaining) {
      for (const assignmentId of slot.assignmentIds) {
        const assignment = byId.get(assignmentId);
        if (!assignment || !assignment.subjectId) continue;
        if (assignment.subjectType === 'everyone' || assignment.subjectType === 'initiator_manager') continue;
        if (assignment.subjectType === 'user') assigneeUserIds.add(assignment.subjectId);
        else assignments.push({ subjectType: assignment.subjectType, subjectId: assignment.subjectId, role });
      }
    }
    assigneeUserIds.delete(entry.actorId);
    if (!assigneeUserIds.size && !assignments.length) continue;
    events.push({
      type: PROCEDURE_APPROVAL_NOT_REQUIRED,
      aggregateType: 'procedure-instance',
      aggregateId: instance.id,
      payload: {
        instanceId: instance.id,
        instanceCode: instance.code,
        title: instance.title,
        ...(instance.sourceType ? { sourceType: instance.sourceType } : {}),
        stepInstanceId: step.id,
        stepName: step.name,
        role,
        approvalId: entry.id,
        actorName: entry.actorName,
        actorUserId: entry.actorId,
        assigneeUserIds: [...assigneeUserIds],
        assignments,
      },
    });
  }
  return events;
}

/** Vai đang đến lượt ở bước hiện tại; vắng khi hồ sơ không có bước đang chạy. */
function currentStage(instance: ProcedureInstance): string | undefined {
  return instance.steps.find((step) => step.id === instance.currentStepId)?.currentRoleStage ?? undefined;
}

/**
 * Người vừa duyệt / xác nhận phần của mình mà hồ sơ vẫn ở đúng lượt đó (còn chờ người khác cùng vai): báo để xoá thông báo
 * "đến lượt bạn" của RIÊNG những người này. Sang lượt mới thì `procedure.assignment.created` đã xoá thông báo của lượt cũ.
 */
export function procedureStepActedEvents(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
): readonly ProcedureNotificationEvent[] {
  if (!prior || prior.status !== 'running' || instance.status !== 'running' || turnChanged(prior, instance)) return [];
  const known = new Set(prior.activity.map((entry) => entry.id));
  const userIds = [
    ...new Set(
      instance.activity
        .filter((entry) => !known.has(entry.id) && (entry.action === 'approve' || entry.action === 'complete'))
        .map((entry) => entry.actorId)
        .filter((id): id is string => typeof id === 'string' && id !== '' && id !== PROCEDURE_SYSTEM_ACTOR_ID),
    ),
  ];
  if (userIds.length === 0) return [];
  return [
    {
      type: 'procedure.step.acted',
      aggregateType: 'procedure-instance',
      aggregateId: instance.id,
      payload: { instanceId: instance.id, userIds },
    },
  ];
}

/**
 * Hồ sơ vừa đến lượt một vai mới: sang bước khác, hoặc vẫn bước đó nhưng sang vai kế tiếp (vd Kế toán kiểm tra (R) xong
 * thì tới Kế toán trưởng duyệt (A)), hoặc bị trả / hoàn duyệt về đúng vai trước trong cùng bước.
 */
function turnChanged(prior: ProcedureInstance | undefined, instance: ProcedureInstance): boolean {
  if (!prior) return true;
  return prior.currentStepId !== instance.currentStepId || currentStage(prior) !== currentStage(instance);
}

/**
 * Hồ sơ nối tiếp vừa được hệ thống mở với người khởi tạo là người khởi tạo hồ sơ cha: bước đầu là vai S của chính người
 * đó, nhưng vai S không nằm trong người nhận thông thường (gán "Toàn bộ nhân viên" hay chức danh thì bị bỏ để không báo
 * cả công ty). Người đó không tự bấm mở hồ sơ nên phải được báo "Đến lượt bạn xử lý".
 */
function linkedInitiatorRecipient(
  prior: ProcedureInstance | undefined,
  instance: ProcedureInstance,
  step: ProcedureInstance['steps'][number] | undefined,
): string[] {
  if (prior || instance.sourceType !== PROCEDURE_LINKED_SOURCE_TYPE || step?.currentRoleStage !== 'S') return [];
  if (!instance.initiatedBy || instance.initiatedBy === PROCEDURE_SYSTEM_ACTOR_ID) return [];
  return [instance.initiatedBy];
}

export function procedureNotificationEvents(
  before: readonly ProcedureInstance[],
  after: readonly ProcedureInstance[],
): readonly ProcedureNotificationEvent[] {
  const previous = new Map(before.map((instance) => [instance.id, instance]));
  const events: ProcedureNotificationEvent[] = [];
  for (const instance of after) {
    const prior = previous.get(instance.id);
    events.push(...procedureMentionEvents(prior, instance));
    events.push(...procedureCommentDeletedEvents(prior, instance));
    events.push(...procedureStepProcessedEvents(prior, instance, previous));
    events.push(...procedureApprovalNotRequiredEvents(prior, instance));
    events.push(...procedureRelinkedEvents(prior, instance));
    events.push(...procedureSubtaskAssignmentEvents(prior, instance));
    events.push(...procedureStepActedEvents(prior, instance));
    // Báo người giữ vai đang đến lượt mỗi khi tới lượt vai mới, kể cả đổi vai trong cùng một bước.
    if (instance.status === 'running' && instance.currentStepId && turnChanged(prior, instance)) {
      const step = instance.steps.find(
        (candidate) => candidate.id === instance.currentStepId,
      );
      const assigneeUserIds = [
        ...new Set([...procedureStepRecipientUserIds(instance), ...linkedInitiatorRecipient(prior, instance, step)]),
      ];
      const assignments = procedureStepOrganizationAssignments(instance);
      const returned =
        prior && instance.activity.find((entry) => entry.action === 'return' && !prior.activity.some((known) => known.id === entry.id));
      if (step && (assigneeUserIds.length > 0 || assignments.length > 0)) {
        events.push({
          type: 'procedure.assignment.created',
          aggregateType: 'procedure-instance',
          aggregateId: instance.id,
          payload: {
            instanceId: instance.id,
            instanceCode: instance.code,
            stepInstanceId: step.id,
            title: `${instance.title} · ${step.name}`,
            assigneeUserIds,
            assignments,
            actorUserId: instance.activity[0]?.actorId,
            slaDueAt: step.slaDueAt,
            ...(returned
              ? {
                  kind: 'return',
                  caseTitle: instance.title,
                  currentStepName: step.name,
                  actorName: returned.actorName,
                  notifyReason: sharedReason(instance, previous, returned.comment),
                }
              : {}),
          },
        });
      }
    }

    if (prior?.status === 'running' && instance.status !== 'running') {
      events.push({
        type: 'procedure.instance.completed',
        aggregateType: 'procedure-instance',
        aggregateId: instance.id,
        payload: {
          instanceId: instance.id,
          instanceCode: instance.code,
          title: instance.title,
          status: instance.status,
          requesterUserId: instance.initiatedBy,
          recipientUserIds: instance.observerIds ?? [],
          sourceType: instance.sourceType,
          sourceId: instance.sourceId,
          completedAt: instance.completedAt,
          actorId: resolveFinalActorId(instance),
          // Thêm (additive): lý do từ chối/huỷ, người thực hiện và bước, để module nguồn (Bảo trì) hiện nguyên nhân.
          ...buildCompletionDetails(instance),
          ...(instance.status === 'rejected'
            ? { notifyReason: sharedReason(instance, previous, buildCompletionDetails(instance).reason) }
            : {}),
          // Hồ sơ bị thay do "Đổi quy trình": công việc được giữ, bên nhận không áp kết quả huỷ lên công việc.
          ...(instance.replacedByInstanceId ?? instance.deletion?.replacedByInstanceId
            ? { replacedByInstanceId: instance.replacedByInstanceId ?? instance.deletion?.replacedByInstanceId }
            : {}),
        },
      });
    }

    // Hồ sơ đã hoàn thành được mở lại về đang chạy (huỷ ghi sổ ở bước Tài chính): module liên kết (Workspace) đưa phần việc của
    // mình về "chưa xong". Không có thông báo cho người dùng: người giữ bước nhận "Đến lượt bạn xử lý" ở trên.
    if (prior?.status === 'completed' && instance.status === 'running') {
      const workItemId =
        instance.workspaceLink?.workItemId ??
        (instance.sourceType === 'workspace_work_item' ? instance.sourceId : undefined);
      const reopening = instance.activity.find((entry) => entry.action === 'withdraw' && !prior.activity.some((known) => known.id === entry.id));
      const reopened: ProcedureInstanceReopenedPayload = {
        instanceId: instance.id,
        instanceCode: instance.code,
        title: instance.title,
        definitionId: instance.definitionId,
        sourceType: instance.sourceType,
        sourceId: instance.sourceId,
        workItemId,
        projectId: instance.workspaceLink?.projectId,
        reason: reopening?.comment?.trim() || reopening?.summary || 'Hồ sơ được mở lại.',
        reopenedBy: reopening?.actorId ?? PROCEDURE_SYSTEM_ACTOR_ID,
        reopenedByName: reopening?.actorName,
      };
      events.push({
        type: PROCEDURE_INSTANCE_REOPENED,
        aggregateType: 'procedure-instance',
        aggregateId: instance.id,
        payload: { ...reopened },
      });
    }

    // Huỷ hiệu lực: module liên kết tự hoàn tác; người khởi tạo và người theo dõi được báo.
    if (prior?.status === 'completed' && instance.status === 'reversed' && instance.reversal) {
      const workItemId =
        instance.workspaceLink?.workItemId ??
        (instance.sourceType === 'workspace_work_item' ? instance.sourceId : undefined);
      const reversed: ProcedureInstanceReversedPayload = {
        instanceId: instance.id,
        instanceCode: instance.code,
        title: instance.title,
        definitionId: instance.definitionId,
        sourceType: instance.sourceType,
        sourceId: instance.sourceId,
        workItemId,
        projectId: instance.workspaceLink?.projectId,
        reason: instance.reversal.reason,
        reversedBy: instance.reversal.reversedBy,
        reversedByName: instance.reversal.reversedByName,
        adjustmentRequested: instance.reversal.adjustmentRequested,
      };
      events.push({
        type: PROCEDURE_INSTANCE_REVERSED,
        aggregateType: 'procedure-instance',
        aggregateId: instance.id,
        payload: {
          ...reversed,
          requesterUserId: instance.initiatedBy,
          recipientUserIds: instance.observerIds ?? [],
          actorUserId: instance.reversal.reversedBy,
        },
      });
      // Đơn HRM: HRM tự báo người gửi đơn kèm form đơn mới điền sẵn (đơn là của
      // HRM); Quy trình không mở hồ sơ điều chỉnh thay cho đơn.
      if (instance.reversal.adjustmentRequested && instance.sourceType !== 'hrm_request') {
        const s = submitters(instance);
        events.push({
          type: PROCEDURE_INSTANCE_ADJUSTMENT_REQUESTED,
          aggregateType: 'procedure-instance',
          aggregateId: instance.id,
          payload: {
            instanceId: instance.id,
            instanceCode: instance.code,
            title: `Cần lập hồ sơ điều chỉnh cho ${instance.code} · ${instance.title}`,
            definitionId: instance.definitionId,
            reason: instance.reversal.reason,
            assigneeUserIds: s.userIds,
            assignments: s.assignments,
            launchUrl: adjustmentLaunchUrl(instance.id),
            actorUserId: instance.reversal.reversedBy,
          },
        });
      }
    }
  }
  return events;
}
