import type {
  InventoryApprovalProcedureState,
  InventoryApprovalState,
  InventoryApprovalSubject,
  PurchaseApprovalSettings,
} from '@enterprise-platform/contracts-inventory';
import { INVENTORY_APPROVAL_SUBJECT_SETTINGS } from '@enterprise-platform/contracts-inventory';
import { InventoryError } from '../domain/inventory.error.js';
import { INVENTORY_SETTINGS_DEFAULTS, normalizeInventorySetting } from './inventory-settings.js';
import type { InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { InventoryOrganizationPort } from './organization.port.js';
import type { ProcedureApprovalPort, ProcedureApprovalStatus } from './procedure-approval.port.js';
import type { PurchaseApprovalContext } from './purchasing-store.port.js';

/** Phần của một đối tượng cần duyệt (đơn mua, đề xuất vật tư) mà luồng duyệt cần biết. */
export interface ApprovalSubjectRef {
  readonly id: string;
  /** Trạng thái hiện tại; chỉ `PENDING_APPROVAL` mới duyệt được. */
  readonly status: string;
  readonly createdBy: string | null;
}

/** Kết quả đối soát một hồ sơ Quy trình đang chờ. */
export interface ProcedureOutcome {
  readonly id: string;
  readonly instanceId: string;
  /** `CANCELLED`: hồ sơ bị huỷ hoặc huỷ hiệu lực ở Quy trình, đối tượng về lại trạng thái chưa gửi duyệt. */
  readonly outcome: 'APPROVED' | 'REJECTED' | 'CANCELLED';
}

/** Tên đối tượng trong thông báo lỗi. */
const NOUN: Readonly<Record<InventoryApprovalSubject, { readonly cap: string; readonly low: string }>> = {
  'purchase-order': { cap: 'Đơn', low: 'đơn' },
  'material-proposal': { cap: 'Đề xuất', low: 'đề xuất' },
};

/**
 * Luồng duyệt dùng chung của Kho cho đơn mua và đề xuất vật tư (bản sao riêng theo mẫu duyệt đơn từ của HRM): chính sách
 * theo từng loại việc, suất duyệt theo chức danh hoặc đích danh (một người hay tất cả), duyệt theo Quy trình.
 */
export class ApprovalEngine {
  constructor(
    private readonly inventory: Pick<InventoryStore, 'settings'>,
    /** Sơ đồ tổ chức để biết ai giữ chức danh duyệt; không đọc được thì từ chối (503), không cho qua. */
    private readonly organization?: InventoryOrganizationPort,
    private readonly procedures?: ProcedureApprovalPort,
  ) {}

  async policy(tenantId: string, subject: InventoryApprovalSubject): Promise<PurchaseApprovalSettings> {
    const key = INVENTORY_APPROVAL_SUBJECT_SETTINGS[subject];
    const stored = await this.inventory.settings.get(tenantId, key);
    return stored ? normalizeInventorySetting(key, stored.value) : INVENTORY_SETTINGS_DEFAULTS[key];
  }

  /** Các suất duyệt mà chính sách đòi đủ khi duyệt song song; 'ANY' khi một người duyệt là đủ. */
  completesOn(policy: PurchaseApprovalSettings): 'ANY' | string[] {
    if (policy.requirement !== 'ALL') return 'ANY';
    if (policy.mode === 'POSITION') return ['P', 'F'];
    if (policy.mode === 'USERS') return policy.userIds.map((id) => `U:${id}`);
    return 'ANY';
  }

  /** Chức danh người dùng đang giữ; chỉ cần khi cách duyệt là theo chức danh. Lỗi sơ đồ tổ chức -> 503. */
  async heldPositions(actor: InventoryActor, policy: PurchaseApprovalSettings): Promise<readonly string[]> {
    if (policy.mode !== 'POSITION') return [];
    return this.organizationCall((organization) => organization.heldPositionIds(actor.tenantId, actor.userId));
  }

  private async organizationCall<TValue>(call: (organization: InventoryOrganizationPort) => Promise<TValue>): Promise<TValue> {
    const organization = this.organization;
    if (!organization) {
      throw new InventoryError('ORGANIZATION_UNAVAILABLE', 'Chưa kết nối sơ đồ tổ chức để xác định người duyệt.', 503);
    }
    try {
      return await call(organization);
    } catch (error) {
      if (error instanceof InventoryError) throw error;
      throw new InventoryError('ORGANIZATION_UNAVAILABLE', 'Không đọc được sơ đồ tổ chức để xác định người duyệt.', 503);
    }
  }

  isOwner(actor: InventoryActor, subject: ApprovalSubjectRef, context: PurchaseApprovalContext | undefined): boolean {
    return subject.createdBy === actor.userId || context?.submittedBy === actor.userId;
  }

  /**
   * Suất duyệt người này điền được ở vòng hiện tại, hoặc lý do không được. Suất của người được chỉ định ('P', 'F',
   * 'U:<id>') ưu tiên suất còn trống; người có quyền quản lý Kho không được chỉ định duyệt thay bằng suất 'OVERRIDE'
   * (hoàn tất duyệt ngay). Cách duyệt theo Quy trình không duyệt ở Kho: người duyệt làm ở Quy trình.
   */
  evaluate(
    actor: InventoryActor,
    subjectKind: InventoryApprovalSubject,
    subject: ApprovalSubjectRef,
    context: PurchaseApprovalContext | undefined,
    policy: PurchaseApprovalSettings,
    held: readonly string[],
  ): { slot: string } | { reason: string } {
    const noun = NOUN[subjectKind];
    if (subject.status !== 'PENDING_APPROVAL') return { reason: `${noun.cap} không ở trạng thái Chờ duyệt.` };
    if (policy.mode === 'PROCEDURE' || context?.procedureInstanceId) {
      return { reason: `${noun.cap} này duyệt theo quy trình: người duyệt thực hiện ở Quy trình.` };
    }
    if (!(actor.canApproveDocuments ?? actor.canManage)) return { reason: 'Bạn không có quyền duyệt.' };
    const records = context?.records ?? [];
    if (records.some((record) => record.userId === actor.userId)) return { reason: `Bạn đã quyết định ${noun.low} này.` };
    if (!policy.allowSelfApproval && this.isOwner(actor, subject, context)) {
      return { reason: `Người lập ${noun.low} không được tự duyệt ${noun.low} của mình.` };
    }
    const taken = new Set(records.map((record) => record.slot));
    const mine: string[] = [];
    if (policy.mode === 'POSITION') {
      if (policy.positionId && held.includes(policy.positionId)) mine.push('P');
      if (policy.fallbackPositionId && held.includes(policy.fallbackPositionId)) mine.push('F');
    } else if (policy.mode === 'USERS' && policy.userIds.includes(actor.userId)) {
      mine.push(`U:${actor.userId}`);
    }
    const free = mine.find((slot) => !taken.has(slot));
    if (free) return { slot: free };
    if (mine.length > 0) return { reason: 'Suất duyệt của bạn đã có người quyết định.' };
    if (actor.canManage) return { slot: 'OVERRIDE' };
    return { reason: `${noun.cap} này chỉ người duyệt được chỉ định mới duyệt được.` };
  }

  /** Chức danh: tên từ sơ đồ tổ chức (rỗng nếu không đọc được); người đích danh: mã người dùng để giao diện tự dịch ra tên. */
  async approverLabels(tenantId: string, policy: PurchaseApprovalSettings): Promise<string[]> {
    if (policy.mode === 'USERS') return [...policy.userIds];
    if (policy.mode === 'PROCEDURE') {
      if (!policy.procedureDefinitionId || !this.procedures) return [];
      try {
        const definition = await this.procedures.publishedDefinition(tenantId, policy.procedureDefinitionId);
        return definition?.name ? [`Quy trình ${definition.name}`] : [];
      } catch {
        return [];
      }
    }
    if (policy.mode !== 'POSITION' || !this.organization) return [];
    try {
      const positions = await this.organization.positions(tenantId);
      return [policy.positionId, policy.fallbackPositionId]
        .filter((id): id is string => Boolean(id))
        .map((id) => positions.find((position) => position.id === id)?.name ?? '')
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * Điền tình trạng duyệt (theo người đang xem) cho các đối tượng đang Chờ duyệt, Bị từ chối hoặc đã có quyết định hay
   * hồ sơ Quy trình. Đối tượng khác không có `approval`.
   */
  async states(
    actor: InventoryActor,
    subjectKind: InventoryApprovalSubject,
    subjects: readonly ApprovalSubjectRef[],
    contexts: ReadonlyMap<string, PurchaseApprovalContext>,
  ): Promise<Map<string, InventoryApprovalState>> {
    const result = new Map<string, InventoryApprovalState>();
    const wanted = subjects.filter(
      (subject) =>
        subject.status === 'PENDING_APPROVAL' ||
        subject.status === 'REJECTED' ||
        (contexts.get(subject.id)?.records.length ?? 0) > 0 ||
        Boolean(contexts.get(subject.id)?.procedureInstanceId),
    );
    if (!wanted.length) return result;
    const policy = await this.policy(actor.tenantId, subjectKind);
    const held = wanted.some((subject) => subject.status === 'PENDING_APPROVAL') ? await this.heldPositions(actor, policy) : [];
    const labels = await this.approverLabels(actor.tenantId, policy);
    const procedureStates = await this.procedureStates(
      actor,
      wanted.map((subject) => ({ subject, context: contexts.get(subject.id) })),
    );
    for (const subject of wanted) {
      const context = contexts.get(subject.id);
      const pending = subject.status === 'PENDING_APPROVAL';
      const procedure = procedureStates.get(subject.id);
      const viaProcedure = policy.mode === 'PROCEDURE' || Boolean(context?.procedureInstanceId);
      result.set(subject.id, {
        mode: context?.procedureInstanceId ? 'PROCEDURE' : policy.mode,
        requirement: policy.requirement,
        approverLabels: labels,
        approvals: (context?.records ?? []).map((record) => ({
          userId: record.userId,
          decision: record.decision,
          decidedAt: record.decidedAt,
          note: record.note,
        })),
        canApprove: pending && !viaProcedure && !('reason' in this.evaluate(actor, subjectKind, subject, context, policy, held)),
        canWithdraw:
          pending && (actor.canWriteTransactions ?? actor.canManage) && (this.isOwner(actor, subject, context) || actor.canManage),
        ...(procedure ? { procedure } : {}),
      });
    }
    return result;
  }

  private async procedureStates(
    actor: InventoryActor,
    items: readonly { subject: ApprovalSubjectRef; context: PurchaseApprovalContext | undefined }[],
  ): Promise<Map<string, InventoryApprovalProcedureState>> {
    const result = new Map<string, InventoryApprovalProcedureState>();
    const withInstance = items.filter((item) => item.context?.procedureInstanceId);
    if (!withInstance.length) return result;
    const instanceIds = withInstance.map((item) => String(item.context?.procedureInstanceId));
    let statuses = new Map<string, ProcedureApprovalStatus>();
    let actionable = new Set<string>();
    let failed = !this.procedures;
    if (this.procedures) {
      try {
        statuses = new Map((await this.procedures.statuses(actor.tenantId, instanceIds)).map((entry) => [entry.instanceId, entry]));
        const pendingIds = withInstance.filter((item) => item.subject.status === 'PENDING_APPROVAL').map((item) => String(item.context?.procedureInstanceId));
        actionable = new Set(await this.procedures.actionable(actor.tenantId, actor.userId, pendingIds));
      } catch {
        failed = true;
      }
    }
    for (const { subject, context } of withInstance) {
      const instanceId = String(context?.procedureInstanceId);
      const status = statuses.get(instanceId);
      result.set(subject.id, {
        instanceId,
        instanceCode: status?.instanceCode ?? context?.procedureInstanceCode ?? null,
        status: status?.status ?? '',
        currentStepName: status?.currentStepName ?? null,
        currentAssigneeName: status?.currentAssigneeName ?? null,
        actionable: actionable.has(instanceId),
        ...(failed ? { unavailable: true } : {}),
      });
    }
    return result;
  }

  // ------------------------------------------------------------------ Quy trình

  requireProcedures(): ProcedureApprovalPort {
    if (!this.procedures) {
      throw new InventoryError('PROCEDURE_UNAVAILABLE', 'Chưa kết nối Quy trình nên chưa duyệt theo quy trình được.', 503);
    }
    return this.procedures;
  }

  /** Mở hồ sơ duyệt ở Quy trình; cùng khoá chống lặp thì Quy trình trả lại hồ sơ cũ. */
  startProcedure(
    tenantId: string,
    policy: PurchaseApprovalSettings,
    request: {
      readonly subject: InventoryApprovalSubject;
      readonly sourceType: string;
      readonly sourceId: string;
      readonly round: number;
      readonly title: string;
      readonly initiatedBy: string;
      readonly summary?: { readonly title?: string; readonly items: readonly { label: string; value: string }[]; readonly url?: string; readonly urlLabel?: string };
    },
  ): Promise<{ id: string; code: string | null }> {
    if (!policy.procedureDefinitionId) {
      throw new InventoryError('VALIDATION', 'Chưa chọn quy trình duyệt trong Cài đặt Kho.', 409);
    }
    return this.requireProcedures().start(tenantId, {
      definitionId: policy.procedureDefinitionId,
      title: request.title,
      sourceType: request.sourceType,
      sourceId: request.sourceId,
      idempotencyKey: `inventory:${request.subject}:${request.sourceId}:${request.round}`,
      initiatedBy: request.initiatedBy,
      ...(request.summary ? { sourceSummary: request.summary } : {}),
    });
  }

  /** Huỷ hồ sơ Quy trình đang chạy (thu hồi, huỷ đối tượng). Hồ sơ đã kết thúc khác thì ném 409. */
  async cancelProcedure(tenantId: string, instanceId: string, actorUserId: string, reason: string): Promise<void> {
    const outcome = await this.requireProcedures().cancel(tenantId, instanceId, { reason, actorUserId });
    if (outcome === 'finished') {
      throw new InventoryError('PROCEDURE_FINISHED', 'Hồ sơ duyệt ở Quy trình đã kết thúc nên không thu hồi được. Tải lại để xem kết quả.', 409);
    }
  }

  /**
   * Đối soát các hồ sơ Quy trình đang chờ: Hoàn thành là Đã duyệt, Từ chối là Bị từ chối, Huỷ hoặc huỷ hiệu lực là về lại
   * chưa gửi. Hồ sơ còn chạy hoặc không hỏi được thì bỏ qua (lần đọc sau sẽ đối soát lại).
   */
  async reconcile(tenantId: string, pending: readonly { id: string; instanceId: string }[]): Promise<ProcedureOutcome[]> {
    if (!pending.length || !this.procedures) return [];
    let statuses: ProcedureApprovalStatus[];
    try {
      statuses = await this.procedures.statuses(tenantId, pending.map((item) => item.instanceId));
    } catch {
      return [];
    }
    const byInstance = new Map(statuses.map((entry) => [entry.instanceId, entry.status]));
    const outcomes: ProcedureOutcome[] = [];
    for (const item of pending) {
      const status = byInstance.get(item.instanceId);
      const outcome = status === 'completed' ? 'APPROVED' : status === 'rejected' ? 'REJECTED' : status === 'cancelled' || status === 'reversed' ? 'CANCELLED' : undefined;
      if (outcome) outcomes.push({ id: item.id, instanceId: item.instanceId, outcome });
    }
    return outcomes;
  }
}
