import {
  PROCEDURE_STAGE_ORDER,
  PROCEDURE_SYSTEM_ACTOR_ID,
  isProcedureHistoryInstance,
  type ProcedureInstance,
  type ProcedureRaciAssignment,
  type ProcedureRaciRole,
  type ProcedureRuntimeAction,
  type ProcedureRuntimeAuthorization,
} from '@enterprise-platform/contracts-procedure-engine';
import { approvedSlotIds, openSlots, requiresAllApprovers, stageSlots } from './procedure-approval.js';
import { isFinanceStepWaiting } from './procedure-finance-step.js';
import { editableAttributeKeys, findWithdrawPlan, returnTargetStepIds } from './procedure-runtime-flow.js';

export interface ProcedureActor {
  tenantId: string;
  userId: string;
  membershipId: string;
  displayName: string;
  /** Can design and publish definitions, and see the process matrix. */
  canDesign: boolean;
  canDeleteDefinitions?: boolean;
  canPublish: boolean;
  canCreateInstances: boolean;
  /**
   * Tạo hồ sơ HỘ người khác (`procedure.instance.create_on_behalf`): hồ sơ ghi người kia làm người khởi tạo. Vắng thì
   * không chặn (lời gọi nội bộ, test); guard luôn đặt giá trị thật. `override` vẫn tạo hộ được.
   */
  canCreateOnBehalf?: boolean;
  canExportInstances?: boolean;
  canReadAllInstances?: boolean;
  canReverseInstances?: boolean;
  canDeleteInstances?: boolean;
  canReadSensitive?: boolean;
  /**
   * Xem giá vốn, lợi nhuận, biên (`crm.quote.cost.read`) trên hồ sơ do Bán hàng mở (thuộc tính điều kiện duyệt, dòng thông tin
   * nguồn). Vắng thì không che (lời gọi nội bộ, test); guard luôn đặt giá trị thật.
   */
  canReadCost?: boolean;
  /**
   * Can act on any step regardless of RACI assignment. Deliberately separate
   * from the ability to act at all: if every actor were an override, the RACI
   * assignments would never constrain anyone.
   */
  isOverride: boolean;
  organizationUnitIds: readonly string[];
  positionIds: readonly string[];
  /**
   * Org units of the tenant, keyed by id. Present when the caller can supply the
   * organization snapshot; escalation is skipped when absent.
   */
  orgUnits?: ReadonlyMap<string, ProcedureOrgUnit>;
  /**
   * Phạm vi xem theo nhánh sơ đồ tổ chức (khu vực `procedure.instance`, cấp ở màn Phân quyền của Platform): người gọi được
   * XEM hồ sơ do người trong nhánh khởi tạo hoặc đang xử lý. Chỉ mở quyền đọc (`canViewProcedureInstance`), không đổi
   * `isProcedureParticipant` nên mọi lệnh ghi, trao đổi, bổ sung tài liệu vẫn như cũ. Vắng = không có phạm vi.
   */
  branchScope?: ProcedureBranchScope;
}

/** Nhánh được xem: đơn vị (đã gồm đơn vị con) và tài khoản người dùng thuộc nhánh. */
export interface ProcedureBranchScope {
  readonly unitIds: ReadonlySet<string>;
  readonly userIds: ReadonlySet<string>;
}

export interface ProcedureOrgUnit {
  readonly parentId?: string;
  /** False when the unit has no head, which is what triggers escalation. */
  readonly hasHead: boolean;
  /** 'unit' là đơn vị, 'position' là chức danh. Người chỉ gắn được vào 'position'. */
  readonly category?: 'unit' | 'position';
  /**
   * Node chức danh phụ trách nằm ngay dưới đơn vị này.
   *
   * Gán một vai cho đơn vị nghĩa là giao cho người giữ chức danh này. Không thể
   * khớp trực tiếp bằng id đơn vị: người được bổ nhiệm vào node chức danh chứ
   * không phải vào node đơn vị, nên `organizationUnitIds` của họ không bao giờ
   * chứa id đơn vị.
   */
  readonly headPositionIds?: readonly string[];
  /**
   * Mọi node chức danh nằm dưới đơn vị này, kể cả cấp sâu.
   *
   * Chỉ vai S dùng tới: gán S cho một đơn vị nghĩa là ai trong đơn vị cũng khởi
   * tạo được hồ sơ, khác với các vai còn lại vốn dồn về trưởng đơn vị.
   */
  readonly memberPositionIds?: readonly string[];
}

/**
 * Những id thật sự đại diện cho một chủ thể được gán.
 *
 * Gán vào chức danh thì chính nó. Gán vào đơn vị thì tuỳ vai:
 *  - S: mọi thành viên trong đơn vị, vì ai cũng có thể là người khởi tạo.
 *  - Còn lại: chức danh phụ trách đơn vị, vì đó là người chịu trách nhiệm.
 */
function actingSubjectIds(
  subjectId: string,
  units: ReadonlyMap<string, ProcedureOrgUnit> | undefined,
  role: ProcedureRaciRole,
): readonly string[] {
  const unit = units?.get(subjectId);
  if (!unit || unit.category !== 'unit') return [subjectId];
  const targets = role === 'S' ? unit.memberPositionIds ?? [] : unit.headPositionIds ?? [];
  return targets.length > 0 ? [subjectId, ...targets] : [subjectId];
}

/**
 * Walks up from a unit that has no head until it finds one that does.
 *
 * A step assigned to a headless unit would otherwise be unactionable, so
 * responsibility rises to the nearest ancestor that actually has a head.
 * Returns the original id when the unit has a head, or when no ancestor does.
 */
export function resolveEscalatedUnitId(
  unitId: string,
  units: ReadonlyMap<string, ProcedureOrgUnit>,
): string {
  const seen = new Set<string>([unitId]);
  let currentId = unitId;

  while (true) {
    const unit = units.get(currentId);
    if (!unit || unit.hasHead) return currentId;

    const parentId = unit.parentId;
    // Stop at the root, and guard against a cycle in the stored hierarchy.
    if (!parentId || seen.has(parentId)) return currentId;

    seen.add(parentId);
    currentId = parentId;
  }
}

/** Phân công này có cho phép `actor` KHỞI TẠO quy trình (vai S) hay không. */
export function canStartWithAssignment(
  assignment: ProcedureRaciAssignment,
  actor: ProcedureActor,
): boolean {
  if (assignment.role !== 'S') return false;
  return assignment.subjectType === 'everyone' || matchesProcedureAssignment(assignment, actor);
}

export function matchesProcedureAssignment(
  assignment: ProcedureRaciAssignment,
  actor: ProcedureActor,
): boolean {
  if (assignment.subjectType === 'user') return assignment.subjectId === actor.userId;
  // "Toàn bộ nhân viên" chỉ cho phép khởi tạo (xem `canStartWithAssignment`); không cấp quyền
  // đọc hay hành động trên hồ sơ của người khác nên không bao giờ khớp ở đây.
  if (assignment.subjectType === 'everyone') return false;
  if (assignment.subjectType === 'organization_unit') {
    // Gán cho đơn vị thì mặc định giao cho trưởng đơn vị đó; gán thẳng cho một
    // chức danh thì khớp chính chức danh ấy.
    const acting = actingSubjectIds(assignment.subjectId, actor.orgUnits, assignment.role);
    if (acting.some((id) => actor.organizationUnitIds.includes(id))) return true;
    // Escalation: the assigned unit has no head, so its nearest headed ancestor
    // answers for it.
    if (!actor.orgUnits) return false;
    const escalated = resolveEscalatedUnitId(assignment.subjectId, actor.orgUnits);
    if (escalated === assignment.subjectId) return false;
    return actingSubjectIds(escalated, actor.orgUnits, assignment.role).some((id) =>
      actor.organizationUnitIds.includes(id),
    );
  }
  return actor.positionIds.includes(assignment.subjectId);
}

/** True when the actor only matches because responsibility escalated to them. */
export function matchesByEscalation(
  assignment: ProcedureRaciAssignment,
  actor: ProcedureActor,
): boolean {
  if (assignment.subjectType !== 'organization_unit' || !actor.orgUnits) return false;
  // Khớp qua trưởng đơn vị là định tuyến bình thường, không phải leo trách nhiệm.
  const acting = actingSubjectIds(assignment.subjectId, actor.orgUnits, assignment.role);
  if (acting.some((id) => actor.organizationUnitIds.includes(id))) return false;
  const escalated = resolveEscalatedUnitId(assignment.subjectId, actor.orgUnits);
  if (escalated === assignment.subjectId) return false;
  return actingSubjectIds(escalated, actor.orgUnits, assignment.role).some((id) =>
    actor.organizationUnitIds.includes(id),
  );
}

export function runtimeStages(
  assignments: ProcedureRaciAssignment[],
): ProcedureRaciRole[] {
  return PROCEDURE_STAGE_ORDER.filter((role) =>
    assignments.some((assignment) => assignment.role === role),
  );
}

/**
 * Trao đổi của hồ sơ còn mở khi hồ sơ đang chạy HOẶC đã có kết quả (hoàn thành, từ chối): làm xong không có nghĩa là hết cần nói chuyện.
 * Đóng khi hồ sơ bị huỷ hoặc bị huỷ hiệu lực (`reversed`): đó là bản ghi kiểm toán.
 */
export function procedureCommentsOpen(status: string): boolean {
  return status === 'running' || status === 'completed' || status === 'rejected';
}

/**
 * Người này có mặt trong hồ sơ hay không.
 *
 * Rộng hơn hẳn quyền hành động: giữ vai trò ở BẤT KỲ bước nào (kể cả I), được uỷ
 * quyền, được giao đầu việc E(x), là người khởi tạo, hoặc là quản trị override.
 * Đây là ranh giới của "được đọc" — dòng trao đổi và tệp đính kèm của hồ sơ chỉ
 * người trong hồ sơ mới xem được, quản trị thấy mọi hồ sơ nên đương nhiên thấy.
 *
 * Dùng chung cho getWorkspace, đọc feed và liệt kê tệp, để ba nơi không trôi
 * khỏi nhau — một hồ sơ đã hiện ra trong danh sách thì tệp của nó cũng phải mở.
 *
 * Phân công vai S không tính: S chỉ là tập người ĐƯỢC PHÉP khởi tạo (có thể là cả phòng ban
 * hoặc "Toàn bộ nhân viên"). Người khởi tạo thật đã được tính qua `initiatedBy`; nếu tính cả S
 * thì đơn cá nhân lộ ra cho mọi thành viên các đơn vị được gán ở bước đầu.
 */
export function isProcedureParticipant(
  instance: ProcedureInstance,
  actor: ProcedureActor,
): boolean {
  // Đơn đã xoá biến mất với mọi người, kể cả quản trị: đây là cửa chung của mọi lần đọc đơn.
  if (instance.deletion) return false;
  if (actor.isOverride || actor.canReadAllInstances === true) return true;
  if (instance.initiatedBy === actor.userId) return true;
  // Người bị bỏ pha theo ngoại lệ (assignment đã chuyển khỏi `assignments`, bản gốc ở `exceptionOriginalAssignments`)
  // vẫn thấy hồ sơ, chỉ không còn việc phải làm.
  if (
    instance.steps.some((step) =>
      [...step.assignments, ...(step.exceptionOriginalAssignments ?? [])].some(
        (assignment) => assignment.role !== 'S' && matchesProcedureAssignment(assignment, actor),
      ),
    )
  ) {
    return true;
  }
  if ((instance.delegations ?? []).some((item) => item.delegatedTo === actor.userId)) return true;
  return (instance.subtasks ?? []).some((subtask) => subtask.assigneeId === actor.userId);
}

/**
 * Hồ sơ thuộc phạm vi xem theo nhánh của người gọi: người khởi tạo thuộc nhánh, hoặc hồ sơ đang chạy mà phần việc ở bước
 * đang mở (vai R/A, kể cả người được uỷ quyền và người được giao đầu việc còn mở) nằm ở người, đơn vị hay chức danh trong
 * nhánh. Hồ sơ đã xoá không bao giờ thuộc phạm vi.
 */
export function isInProcedureBranchScope(instance: ProcedureInstance, actor: ProcedureActor): boolean {
  const scope = actor.branchScope;
  if (!scope || instance.deletion) return false;
  if (scope.userIds.has(instance.initiatedBy)) return true;
  if (instance.status !== 'running') return false;
  const open = instance.steps.filter((step) => step.status === 'active' || step.status === 'ready');
  if (!open.length) return false;
  const inBranch = (assignment: ProcedureRaciAssignment) => {
    if (assignment.role !== 'R' && assignment.role !== 'A') return false;
    if (assignment.subjectType === 'user') return scope.userIds.has(assignment.subjectId);
    if (assignment.subjectType === 'organization_unit') return scope.unitIds.has(assignment.subjectId);
    if (assignment.subjectType === 'position') {
      const parent = actor.orgUnits?.get(assignment.subjectId)?.parentId;
      return !!parent && scope.unitIds.has(parent);
    }
    return false;
  };
  if (open.some((step) => step.assignments.some(inBranch))) return true;
  const openIds = new Set(open.map((step) => step.id));
  if ((instance.subtasks ?? []).some(
    (subtask) =>
      !!subtask.stepInstanceId &&
      openIds.has(subtask.stepInstanceId) &&
      (subtask.status === 'open' || subtask.status === 'in_progress') &&
      !!subtask.assigneeId &&
      scope.userIds.has(subtask.assigneeId),
  ))
    return true;
  return (instance.delegations ?? []).some((delegation) => scope.userIds.has(delegation.delegatedTo));
}

/**
 * Được XEM hồ sơ (danh sách, chi tiết, dòng trao đổi, tài liệu): người tham gia, hoặc hồ sơ thuộc phạm vi nhánh. Chỉ dùng
 * ở lối đọc; lối ghi vẫn dùng `isProcedureParticipant`.
 */
export function canViewProcedureInstance(instance: ProcedureInstance, actor: ProcedureActor): boolean {
  return isProcedureParticipant(instance, actor) || isInProcedureBranchScope(instance, actor);
}

/**
 * Người này giữ `role` ở BẤT KỲ bước nào của đơn — trực tiếp qua phân công (chức danh, đơn vị qua
 * trưởng đơn vị, leo thang) hoặc được uỷ quyền vai đó. Khác `myRoles` (chỉ bước hiện tại): quyền gắn
 * với cả đơn như xoá đơn.
 *
 * Phân công "quản lý của người khởi tạo" chỉ thành chức danh cụ thể khi bước đó đã tới, nên trước đó
 * chưa khớp ai.
 */
export function holdsProcedureRole(
  instance: ProcedureInstance,
  actor: ProcedureActor,
  role: ProcedureRaciRole,
): boolean {
  if (
    instance.steps.some((step) =>
      step.assignments.some(
        (assignment) => assignment.role === role && matchesProcedureAssignment(assignment, actor),
      ),
    )
  ) {
    return true;
  }
  return (instance.delegations ?? []).some(
    (delegation) => delegation.delegatedTo === actor.userId && delegation.roles.includes(role),
  );
}

/** Trạng thái còn xoá được đơn: chưa hoàn thành. Đơn đã hoàn thành dùng "Huỷ hiệu lực". */
const DELETABLE_STATUSES: readonly ProcedureInstance['status'][] = ['running', 'cancelled', 'rejected'];

/** Đơn còn được bổ sung tài liệu: đang chạy, hoặc đã hoàn thành (bổ sung chứng từ sau). */
const SUPPLEMENTABLE_STATUSES: readonly ProcedureInstance['status'][] = ['running', 'completed'];

/** Công việc Workspace đang gắn với đơn; rỗng khi đơn không gắn dự án hoặc liên kết chưa xong. */
export function linkedWorkItemId(instance: ProcedureInstance): string | undefined {
  if (instance.workspaceLink?.status === 'linked') return instance.workspaceLink.workItemId;
  if (instance.sourceType === 'workspace_work_item') return instance.sourceId;
  return undefined;
}

/**
 * Đơn đã có lượt duyệt ở nút C hoặc nút A (hành động "approve", kể cả quản trị duyệt thay). Tính cả lượt
 * duyệt đã bị trả về sau đó: chỉ cần một nút C/A đã pass là đơn không còn là bản nháp của người submit.
 */
export function hasProcedureApproval(instance: ProcedureInstance): boolean {
  return instance.activity.some((entry) => entry.action === 'approve');
}

/**
 * Hồ sơ gắn Workspace (mở cho công việc, việc ngoài dự án hoặc đã có liên kết dự án). Các cài đặt `engine*` của
 * nhóm "Công việc gắn quy trình" chỉ áp cho loại hồ sơ này; hồ sơ nguồn khác giữ luật cũ.
 */
export function isWorkspaceLinkedInstance(
  instance: Pick<ProcedureInstance, 'sourceType' | 'workspaceLink'>,
): boolean {
  return (
    !!instance.workspaceLink ||
    instance.sourceType === 'workspace_work_item' ||
    instance.sourceType === 'workspace_standalone_task'
  );
}

/** Ai được xoá hồ sơ gắn công việc (cài đặt `engineDeleteLinkedWho`). */
export type ProcedureDeleteLinkedMode = 'initiator_approver_admin' | 'approver_admin' | 'admin_only';

/**
 * Xoá đơn, khi đơn chưa hoàn thành và chưa bị xoá:
 *  - người giữ vai A của đơn, hoặc quản trị — lúc nào cũng được;
 *  - người submit (người khởi tạo) — chỉ trước khi nút C hay nút A đầu tiên pass.
 *
 * `mode` chỉ có hiệu lực với hồ sơ gắn Workspace: `approver_admin` bỏ quyền của người submit,
 * `admin_only` bỏ cả quyền của người giữ vai A.
 */
export function canDeleteProcedureInstance(
  instance: ProcedureInstance,
  actor: ProcedureActor,
  mode: ProcedureDeleteLinkedMode = 'initiator_approver_admin',
): boolean {
  if (instance.deletion || !DELETABLE_STATUSES.includes(instance.status)) return false;
  const effective = isWorkspaceLinkedInstance(instance) ? mode : 'initiator_approver_admin';
  if (actor.canDeleteInstances === true || (actor.canDeleteInstances === undefined && actor.isOverride)) return true;
  if (effective === 'admin_only') return false;
  if (holdsProcedureRole(instance, actor, 'A')) return true;
  if (effective === 'approver_admin') return false;
  return instance.initiatedBy === actor.userId && !hasProcedureApproval(instance);
}

/**
 * Người tham gia đơn trừ người xem. "Người xem" là người chỉ có mặt nhờ vai I (hoặc chỉ thuộc tập được
 * phép khởi tạo S); ai giữ vai khác ở bất kỳ bước nào, là người khởi tạo / người tạo hộ, được uỷ quyền,
 * được giao đầu việc hay là quản trị thì tính. Dùng chung cho bổ sung tài liệu và đổi dự án / công việc.
 */
export function isProcedureContributor(
  instance: ProcedureInstance,
  actor: ProcedureActor,
): boolean {
  if (actor.isOverride || instance.initiatedBy === actor.userId) return true;
  if (instance.createdOnBehalfBy?.userId === actor.userId) return true;
  if (
    instance.steps.some((step) =>
      step.assignments.some(
        (assignment) =>
          assignment.role !== 'S' &&
          assignment.role !== 'I' &&
          matchesProcedureAssignment(assignment, actor),
      ),
    )
  ) {
    return true;
  }
  if ((instance.delegations ?? []).some((item) => item.delegatedTo === actor.userId)) return true;
  return (instance.subtasks ?? []).some((subtask) => subtask.assigneeId === actor.userId);
}

/**
 * Đổi dự án / công việc liên kết: mọi người tham gia đơn trừ người chỉ xem (`isProcedureContributor`). Đơn
 * phải đang gắn một công việc — gắn dự án từ Quy trình, hoặc mở từ công việc "Theo quy trình" bên Workspace —
 * không đang chờ Workspace trả lời, chưa bị xoá và chưa bị huỷ hiệu lực. Workspace vẫn kiểm người yêu cầu là
 * thành viên dự án mới.
 */
export function canRelinkProcedureWorkspace(
  instance: ProcedureInstance,
  actor: ProcedureActor,
): boolean {
  if (instance.deletion || instance.status === 'reversed') return false;
  if (instance.workspaceLink?.status === 'pending' || !linkedWorkItemId(instance)) return false;
  return isProcedureContributor(instance, actor);
}

/** Bổ sung tài liệu: mọi người có liên quan đến đơn (kể cả người theo dõi và người có quyền xem toàn bộ hồ sơ), khi đơn còn nhận tài liệu. */
export function canSupplementProcedureInstance(
  instance: ProcedureInstance,
  actor: ProcedureActor,
): boolean {
  if (instance.deletion || !SUPPLEMENTABLE_STATUSES.includes(instance.status)) return false;
  return isProcedureParticipant(instance, actor);
}

/** Thông tin về tệp đủ để xét quyền xoá; tách khỏi dòng DB để domain không biết cột. */
export interface ProcedureAttachmentRef {
  readonly uploadedBy: string;
  /** Tệp là bằng chứng của một đầu việc E(x). */
  readonly subtaskId?: string | null;
}

export type ProcedureAttachmentDeleteVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: 'forbidden' | 'conflict'; readonly message: string };

/**
 * Xoá (mềm) một tài liệu đính kèm của hồ sơ.
 *
 * - Hồ sơ đã xoá, hoặc là hồ sơ lịch sử 1Office chỉ xem: không ai xoá được tệp.
 * - Quản trị quy trình (`isOverride`): xoá được mọi tệp ở mọi trạng thái hồ sơ, kể cả tệp hệ thống và bằng chứng đầu
 *   việc đã xong.
 * - Hồ sơ không còn chạy (hoàn thành, huỷ, từ chối, huỷ hiệu lực): chỉ quản trị.
 * - Hồ sơ đang chạy: mọi người có liên quan đến hồ sơ xoá được mọi tệp của hồ sơ (không chỉ người tải lên): người khởi tạo
 *   (hoặc người tạo hộ), người giữ vai bất kỳ ở bất kỳ bước nào (kể cả theo dõi), người được uỷ quyền, người được giao đầu việc
 *   và người đang có phần việc ở bước hiện tại, cùng người có quyền xem hồ sơ (kể cả xem toàn bộ hồ sơ).
 * - Hai tệp không thuộc nhóm trên dù là người của hồ sơ: tệp hệ thống sinh (bảng kê) và bằng chứng của đầu việc đã hoàn
 *   thành (xoá sẽ làm đầu việc "xong" mà không còn bằng chứng); chỉ quản trị xoá.
 * - Tệp gắn bước đã hoàn thành thì KHÔNG khoá: tải nhầm vào bước cũ vẫn sửa được. Dấu vết nằm ở nhật ký hồ sơ.
 */
export function evaluateProcedureAttachmentDelete(
  instance: ProcedureInstance,
  actor: ProcedureActor,
  attachment: ProcedureAttachmentRef,
): ProcedureAttachmentDeleteVerdict {
  if (instance.deletion || isProcedureHistoryInstance(instance)) {
    return { allowed: false, code: 'forbidden', message: 'Không xoá được tài liệu của hồ sơ này.' };
  }
  if (actor.isOverride) return { allowed: true };
  if (instance.status !== 'running') {
    return {
      allowed: false,
      code: 'forbidden',
      message: 'Hồ sơ đã kết thúc: chỉ quản trị quy trình mới xoá được tài liệu.',
    };
  }
  if (attachment.uploadedBy === PROCEDURE_SYSTEM_ACTOR_ID) {
    return {
      allowed: false,
      code: 'forbidden',
      message: 'Tệp do hệ thống tạo (bảng kê…): chỉ quản trị quy trình mới xoá được.',
    };
  }
  const evidenceFor = attachment.subtaskId
    ? (instance.subtasks ?? []).find((subtask) => subtask.id === attachment.subtaskId)
    : undefined;
  if (evidenceFor?.status === 'completed') {
    return {
      allowed: false,
      code: 'conflict',
      message: 'Tệp là bằng chứng của đầu việc đã hoàn thành: chỉ quản trị quy trình mới xoá được.',
    };
  }
  // Mọi người có mặt trong hồ sơ đều xoá được mọi tệp (không chỉ người tải lên): người khởi tạo, người tạo hộ, người giữ vai ở bất
  // kỳ bước nào (kể cả I theo dõi), người được uỷ quyền, người được giao đầu việc, người đang có phần việc ở bước hiện tại, và
  // người có quyền xem hồ sơ (kể cả quyền xem toàn bộ hồ sơ): ai xem được hồ sơ thì xoá và bổ sung được tài liệu của nó.
  const involved =
    instance.createdOnBehalfBy?.userId === actor.userId ||
    isProcedureParticipant(instance, actor) ||
    canActOnCurrentStep(instance, actor);
  if (attachment.uploadedBy === actor.userId || involved) return { allowed: true };
  return {
    allowed: false,
    code: 'forbidden',
    message: 'Chỉ người có liên quan đến hồ sơ (người khởi tạo, người xử lý, người duyệt, người theo dõi) mới xoá được tài liệu.',
  };
}

/** Người có phần việc ở bước hiện tại: cùng điều kiện được đính kèm tệp vào bước (xem `ProcedureAttachmentService.create`). */
function canActOnCurrentStep(instance: ProcedureInstance, actor: ProcedureActor): boolean {
  const authorization = deriveProcedureAuthorization(instance, actor);
  return authorization.canManageSubtasks || authorization.availableActions.length > 0;
}

/**
 * Suất người duyệt của pha `role` ở `step` mà người này giữ: khớp trực tiếp một phân công của suất (người, chức danh,
 * đơn vị qua trưởng đơn vị, leo thang), hoặc được uỷ quyền vai đó. Uỷ quyền nhận suất giao đích danh người uỷ quyền;
 * không xác định được thì nhận suất đầu tiên còn chờ duyệt.
 */
export function actorStageSlotIds(
  instance: ProcedureInstance,
  step: ProcedureInstance['steps'][number],
  role: ProcedureRaciRole,
  actor: ProcedureActor,
): string[] {
  const slots = stageSlots(step, role);
  if (!slots.length) return [];
  const byId = new Map(step.assignments.map((assignment) => [assignment.id, assignment]));
  const holds = (slot: (typeof slots)[number], test: (assignment: ProcedureRaciAssignment) => boolean) =>
    slot.assignmentIds.some((id) => {
      const assignment = byId.get(id);
      return assignment ? test(assignment) : false;
    });
  const direct = slots.filter((slot) => holds(slot, (assignment) => matchesProcedureAssignment(assignment, actor)));
  if (direct.length) return direct.map((slot) => slot.id);
  const delegations = (instance.delegations ?? []).filter(
    (delegation) =>
      delegation.delegatedTo === actor.userId &&
      (!delegation.stepInstanceId || delegation.stepInstanceId === step.id) &&
      delegation.roles.includes(role),
  );
  if (!delegations.length) return [];
  const named = slots.filter((slot) =>
    holds(
      slot,
      (assignment) =>
        assignment.subjectType === 'user' && delegations.some((delegation) => delegation.delegatedBy === assignment.subjectId),
    ),
  );
  if (named.length) return named.map((slot) => slot.id);
  // Người được uỷ quyền đã duyệt ở pha này thì giữ đúng suất đã nhận, không nhận thêm suất khác.
  const taken = (step.stageDecisions ?? [])
    .filter((decision) => decision.role === role && decision.userId === actor.userId && decision.decision === 'approved')
    .flatMap((decision) => decision.slotIds);
  if (taken.length) return [...new Set(taken)];
  const open = openSlots(step, role);
  return [(open[0] ?? slots[0]).id];
}

/**
 * Pha hiện tại cần tất cả người duyệt và mọi suất người này giữ đều đã được duyệt: phần của họ đã xong, đang chờ người
 * khác. Người không giữ suất nào (chỉ là quản trị can thiệp) không tính.
 */
export function hasFinishedOwnApproval(instance: ProcedureInstance, actor: ProcedureActor): boolean {
  if (instance.status !== 'running') return false;
  const current = instance.steps.find((step) => step.id === instance.currentStepId);
  const stage = current?.currentRoleStage;
  if (!current || !stage || !requiresAllApprovers(current, stage)) return false;
  const mine = actorStageSlotIds(instance, current, stage, actor);
  if (!mine.length) return false;
  const approved = approvedSlotIds(current, stage);
  return mine.every((id) => approved.has(id));
}

/** Vai làm việc trong một bước: S là người nộp đơn (đơn của chính họ), I chỉ theo dõi, nên không tính. */
const STEP_WORK_ROLES: readonly ProcedureRaciRole[] = ['R', 'E', 'C', 'A'];

/**
 * Phần của người này ở bước hiện tại (`currentStepPart`), chỉ để hiển thị danh sách "Hồ sơ cần bạn xử lý".
 *
 * Cả bước là một nhóm cùng làm: người R làm xong vẫn thấy hồ sơ (đã xong phần mình, chờ A), người A thấy trước khi tới
 * lượt. Không đổi quyền thao tác. Người chỉ có đầu việc E(x) tính là tới lượt khi còn đầu việc chưa xong.
 */
function currentStepPartOf(
  instance: ProcedureInstance,
  current: ProcedureInstance['steps'][number] | undefined,
  myRoles: readonly ProcedureRaciRole[],
  userId: string,
): Pick<ProcedureRuntimeAuthorization, 'currentStepPart'> {
  if (instance.status !== 'running' || !current) return {};
  if (current.status !== 'active' && current.status !== 'ready') return {};
  const stage = current.currentRoleStage ?? null;
  const stages = runtimeStages(current.assignments);
  // Vai được uỷ quyền cho cả hồ sơ mà bước này không có thì không phải phần việc ở bước này.
  const workRoles = myRoles.filter((role) => STEP_WORK_ROLES.includes(role) && stages.includes(role));
  const mySubtasks = (instance.subtasks ?? []).filter(
    (subtask) => subtask.stepInstanceId === current.id && subtask.assigneeId === userId,
  );
  if (!workRoles.length && !mySubtasks.length) return {};
  const openSubtask = mySubtasks.some(
    (subtask) => subtask.status !== 'completed' && subtask.status !== 'cancelled',
  );
  if ((stage && workRoles.includes(stage)) || openSubtask) return { currentStepPart: 'act' };
  // Vai của người này đứng sau pha hiện tại trong bước thì chưa tới lượt; đứng trước thì phần của họ đã xong.
  const stageIndex = stage ? stages.indexOf(stage) : -1;
  const upcoming = workRoles.some((role) => stages.indexOf(role) > stageIndex);
  return { currentStepPart: upcoming ? 'upcoming' : 'done' };
}

export function deriveProcedureAuthorization(
  instance: ProcedureInstance,
  actor: ProcedureActor,
  deleteLinkedMode: ProcedureDeleteLinkedMode = 'initiator_approver_admin',
): ProcedureRuntimeAuthorization {
  const currentIndex = instance.steps.findIndex(
    (step) => step.id === instance.currentStepId,
  );
  const current = currentIndex >= 0 ? instance.steps[currentIndex] : undefined;
  const stage = current?.currentRoleStage ?? null;
  const matchingRoles = new Set<ProcedureRaciRole>();
  let escalated = false;
  for (const assignment of current?.assignments ?? []) {
    // Vai S (người khởi tạo) của hồ sơ đã tạo chỉ dành riêng cho CHÍNH NGƯỜI KHỞI TẠO hồ sơ này;
    // bất kỳ người nào khác (dù có cùng chức danh, phòng ban hay phân công khởi tạo) đều không được
    // thao tác trên hồ sơ của người khác.
    if (assignment.role === 'S') {
      if (
        instance.initiatedBy === actor.userId &&
        (assignment.subjectType === 'everyone' || matchesProcedureAssignment(assignment, actor))
      ) {
        matchingRoles.add('S');
      }
      continue;
    }
    if (matchesProcedureAssignment(assignment, actor)) {
      matchingRoles.add(assignment.role);
      if (matchesByEscalation(assignment, actor)) escalated = true;
    }
  }

  // Roles handed over by someone who held them. Scoped to a step when the
  // delegation names one, otherwise it covers the whole instance.
  const directRoleCount = matchingRoles.size;
  for (const delegation of instance.delegations ?? []) {
    if (delegation.delegatedTo !== actor.userId) continue;
    if (delegation.stepInstanceId && delegation.stepInstanceId !== current?.id) continue;
    for (const role of delegation.roles) matchingRoles.add(role);
  }
  const delegated = matchingRoles.size > directRoleCount;
  const myRoles = [...matchingRoles];
  const actions = new Set<ProcedureRuntimeAction>();
  const isActive = current?.status === 'active';
  const isReady = current?.status === 'ready';
  // Trả về chỉ tới bước trên ĐƯỜNG ĐÃ ĐI, không theo vị trí trong mảng bước: khi
  // có nhánh, bước đứng trước theo thứ tự có thể là bước của nhánh không đi.
  const returnTargets = current ? returnTargetStepIds(instance) : [];
  const canReturn = returnTargets.length > 0;

  if (instance.status === 'running' && actor.isOverride && current) {
    actions.add('comment');
    actions.add('cancel');
    actions.add('reject');
    if (canReturn) actions.add('return');
    if (isReady) actions.add('approve');
    if (isActive) actions.add('complete');
  } else if (
    instance.status === 'running' &&
    current &&
    stage &&
    myRoles.includes(stage)
  ) {
    switch (stage) {
      case 'S':
      case 'R':
      case 'E':
        actions.add('comment');
        actions.add('complete');
        break;
      case 'C':
        actions.add('comment');
        actions.add('approve');
        if (canReturn) actions.add('return');
        break;
      case 'A':
        actions.add('comment');
        actions.add('approve');
        actions.add('reject');
        if (canReturn) actions.add('return');
        break;
      case 'I':
        break;
    }
  }

  // Bước Tài chính đang chờ: bước chỉ đóng khi Tài chính báo đã ghi sổ. Không ai —
  // kể cả quản trị override — được hoàn thành/duyệt bằng tay, nếu không hồ sơ sẽ
  // hoàn tất mà tiền chưa được ghi sổ. Trả về, huỷ, trao đổi vẫn giữ nguyên.
  if (isFinanceStepWaiting(current)) {
    actions.delete('complete');
    actions.delete('approve');
  }

  // Pha "tất cả phải duyệt": người đã duyệt xong phần mình chỉ còn trao đổi, chờ những người duyệt còn lại. Quản trị
  // can thiệp vẫn giữ thao tác (duyệt lần nữa là duyệt thay các suất còn lại).
  const ownApprovalDone = hasFinishedOwnApproval(instance, actor);
  if (ownApprovalDone && !actor.isOverride) {
    for (const action of ['approve', 'complete', 'reject', 'return'] as const) actions.delete(action);
  }

  // Đầu việc của chính người này ở bước hiện tại. Người được vai trò E phân công
  // không giữ vai trò RACI nào, nên đây là đường duy nhất để họ thấy phần việc
  // của mình và được phép đánh dấu xong.
  const withdrawPlan = findWithdrawPlan(instance, actor.userId);
  const mySubtaskIds = (instance.subtasks ?? [])
    .filter(
      (subtask) =>
        subtask.stepInstanceId === current?.id && subtask.assigneeId === actor.userId,
    )
    .map((subtask) => subtask.id);

  return {
    myRoles,
    currentRoleStage: stage,
    availableActions: [...actions],
    canManageSubtasks:
      actor.isOverride || (stage === 'E' && myRoles.includes('E')),
    isOverride: actor.isOverride,
    isDelegated: delegated,
    isEscalated: escalated,
    mySubtaskIds,
    canReadFeed: canViewProcedureInstance(instance, actor),
    // Trao đổi còn mở sau khi hồ sơ hoàn thành hoặc bị từ chối (người trong hồ sơ trao đổi tiếp được); chỉ khoá khi huỷ hoặc huỷ hiệu lực.
    canComment: procedureCommentsOpen(instance.status) && isProcedureParticipant(instance, actor),
    // Nhập thuộc tính là một phần của việc làm bước, nên đi cùng quyền hành động
    // ở pha hiện tại chứ không mở cho mọi người trong hồ sơ.
    editableAttributeKeys:
      actions.has('complete') || actions.has('approve') ? editableAttributeKeys(instance) : [],
    returnTargetStepIds: actions.has('return') ? returnTargets : [],
    // Hoàn duyệt không phụ thuộc vai ở pha hiện tại: người vừa duyệt đã rời pha đó.
    ...(withdrawPlan
      ? { canWithdraw: true, withdrawStepName: withdrawPlan.stepName, withdrawStepId: withdrawPlan.stepId }
      : {}),
    ...(ownApprovalDone ? { currentStepPart: 'done' as const } : currentStepPartOf(instance, current, myRoles, actor.userId)),
    canDelete: canDeleteProcedureInstance(instance, actor, deleteLinkedMode),
    canRelinkWorkspace: canRelinkProcedureWorkspace(instance, actor),
    canSupplement: canSupplementProcedureInstance(instance, actor),
  };
}

/**
 * Quyền trên hồ sơ lịch sử chuyển từ 1Office: chỉ đọc, với mọi người kể cả quản trị can thiệp. Không thao tác, không
 * trao đổi, không xoá, không huỷ hiệu lực, không bổ sung tài liệu: hồ sơ không nằm trong máy chạy quy trình nên không
 * lệnh ghi nào tìm thấy nó.
 */
export function historyReadOnlyAuthorization(): ProcedureRuntimeAuthorization {
  return {
    myRoles: [],
    currentRoleStage: null,
    availableActions: [],
    canManageSubtasks: false,
    isOverride: false,
    isDelegated: false,
    isEscalated: false,
    mySubtaskIds: [],
    canReadFeed: true,
    canComment: false,
    editableAttributeKeys: [],
    returnTargetStepIds: [],
    canDelete: false,
    canRelinkWorkspace: false,
    canSupplement: false,
  };
}

export interface FinanceStepActorCheck {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly viaDelegation?: boolean;
  readonly viaEscalation?: boolean;
  /** Chặn chỉ vì không được giao bước (xem `ProcedureFinanceStepCanActResponse.notAssigned`). */
  readonly notAssigned?: boolean;
}

/**
 * Người này có được ghi sổ / trả hồ sơ ở bước Tài chính không — đúng luật dùng cho
 * mọi bước khác: khớp phân công R (chức danh, đơn vị qua trưởng đơn vị, leo thang)
 * hoặc được uỷ quyền vai R cho bước này. Gọi vào lúc người đó thao tác, với chức
 * danh hiện tại của họ, nên người vừa bổ nhiệm được, người vừa chuyển đi thì không.
 */
export function evaluateFinanceStepActor(
  instance: ProcedureInstance,
  stepInstanceId: string,
  activation: number,
  actor: ProcedureActor,
): FinanceStepActorCheck {
  if (instance.status !== 'running') return { allowed: false, reason: 'Hồ sơ đã kết thúc.' };
  const step = instance.steps.find((candidate) => candidate.id === stepInstanceId);
  if (!step || !step.integration || step.integration.module !== 'finance') {
    return { allowed: false, reason: 'Không phải bước Tài chính của hồ sơ.' };
  }
  if (instance.currentStepId !== step.id || !isFinanceStepWaiting(step)) {
    return { allowed: false, reason: 'Bước Tài chính không còn ở lượt xử lý.' };
  }
  if (step.financeVoucher?.activation !== activation) {
    return { allowed: false, reason: 'Yêu cầu thuộc một lần kích hoạt cũ của bước.' };
  }
  let escalated = false;
  const direct = step.assignments.some((assignment) => {
    if (assignment.role !== 'R' || !matchesProcedureAssignment(assignment, actor)) return false;
    escalated = escalated || matchesByEscalation(assignment, actor);
    return true;
  });
  if (direct) return { allowed: true, ...(escalated ? { viaEscalation: true } : {}) };
  const delegated = (instance.delegations ?? []).some(
    (delegation) =>
      delegation.delegatedTo === actor.userId &&
      (!delegation.stepInstanceId || delegation.stepInstanceId === step.id) &&
      delegation.roles.includes('R'),
  );
  if (delegated) return { allowed: true, viaDelegation: true };
  return { allowed: false, notAssigned: true, reason: 'Người này không phụ trách bước Tài chính của hồ sơ.' };
}
