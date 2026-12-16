import {
  PROCEDURE_ATTACHMENT_ADDED,
  PROCEDURE_INSTANCE_DELETED,
  PROCEDURE_WORKSPACE_RELINK_REQUESTED,
  type ProcedureAttachmentAddedPayload,
  type ProcedureInstanceDeletedPayload,
  type ProcedureRelinkRequestedPayload,
  PROCEDURE_INSTANCE_COMPLETED,
  PROCEDURE_INSTANCE_REOPENED,
  PROCEDURE_INSTANCE_REVERSED,
  PROCEDURE_STANDALONE_TASK_START_REJECTED,
  PROCEDURE_STARTED_FOR_STANDALONE_TASK,
  STANDALONE_TASK_PROCEDURE_SOURCE,
  type ProcedureInstanceCompletedPayload,
  type ProcedureStandaloneTaskStartRejectedPayload,
  type ProcedureStartedForStandaloneTaskPayload,
  PROCEDURE_STARTED_FOR_WORK_ITEM,
  PROCEDURE_WORK_ITEM_START_REJECTED,
  PROCEDURE_WORKSPACE_LINK_REQUESTED,
  PROCEDURE_WORKSPACE_LINK_REMOVED,
  type ProcedureWorkspaceLinkRemovedPayload,
  WORK_ITEM_PROCEDURE_LINKED,
  WORK_ITEM_PROCEDURE_LINK_REJECTED,
  type ProcedureInstanceReopenedPayload,
  type ProcedureInstanceReversedPayload,
  type ProcedureLinkRequestedPayload,
  type ProcedureStartedForWorkItemPayload,
  type ProcedureWorkItemStartRejectedPayload,
} from '../domain/workspace-procedure-link.js';
import type { ExternalReference } from '@enterprise-platform/contracts-workspace';
import { timezoneOf, todayKey } from '../domain/tenant-time.js';
import {
  NameConflictError,
  ProjectArchivedError,
  WorkspaceError,
  WorkspaceSchemaNotReadyError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import type { ProcedureOutcomeKind } from '../domain/procedure-outcome.rules.js';
import { loadProcedureLinkSettings, parentProcedureWaitRules } from './procedure-link-settings.js';
import type { DocumentService } from './document.service.js';
import type { FinanceService } from './finance.service.js';
import type { ProjectService } from './project.service.js';
import type { WorkItemDeletionService } from './work-item-deletion.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';
import type { WorkItemService } from './work-item.service.js';

/** Sự kiện từ module Quy trình mà Workspace xử lý. */
export const WORKSPACE_PROCEDURE_EVENT_TYPES = [
  PROCEDURE_WORKSPACE_LINK_REQUESTED,
  PROCEDURE_STARTED_FOR_WORK_ITEM,
  PROCEDURE_WORK_ITEM_START_REJECTED,
  PROCEDURE_INSTANCE_REVERSED,
  // Hồ sơ đã hoàn tất được mở lại (huỷ ghi sổ phiếu Tài chính): công việc gắn hồ sơ về chưa xong.
  PROCEDURE_INSTANCE_REOPENED,
  // Công việc ngoài dự án theo quy trình.
  PROCEDURE_STARTED_FOR_STANDALONE_TASK,
  PROCEDURE_STANDALONE_TASK_START_REJECTED,
  PROCEDURE_INSTANCE_COMPLETED,
  // Đổi công việc liên kết, xoá hồ sơ, tệp mới của hồ sơ gắn dự án.
  PROCEDURE_WORKSPACE_RELINK_REQUESTED,
  PROCEDURE_INSTANCE_DELETED,
  PROCEDURE_ATTACHMENT_ADDED,
  // Hồ sơ nhiều dự án bỏ một dự án phụ: gỡ công việc của hồ sơ ở dự án đó.
  PROCEDURE_WORKSPACE_LINK_REMOVED,
] as const;

/**
 * Người thay mặt khi Quy trình đã quyết định thay người dùng (đưa tệp vào dự án, xoá / đổi công việc gắn
 * hồ sơ): quyền đã được Quy trình kiểm, Workspace chỉ ghi dữ liệu của mình.
 */
function systemActor(tenantId: string, userId: string): WorkspaceActor {
  return {
    tenantId,
    userId,
    displayName: userId,
    isTenantAdmin: true,
    canManage: false,
    canWriteTasks: true,
    canWriteDocuments: true,
    canDeleteDocuments: false,
  };
}

/** "Bản vẽ.pdf" → "Bản vẽ (HS-001).pdf": giữ đuôi tệp khi thêm hậu tố. */
function withSuffix(name: string, suffix: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${suffix})${name.slice(dot)}` : `${name} (${suffix})`;
}

/**
 * Xử lý sự kiện của Quy trình bên phía Workspace.
 *
 * Mọi thao tác ghi đi qua service của chính Workspace, dưới danh nghĩa người
 * yêu cầu, nên luật vai trò dự án (thành viên mới tạo được việc, giao việc
 * người khác cần quản lý, chi phí cần quyền tài chính) giữ nguyên như khi họ
 * tự thao tác trên giao diện. Lỗi nghiệp vụ được báo lại Quy trình bằng sự
 * kiện; lỗi hạ tầng ném ra để worker xử lý lại sự kiện.
 */
export class WorkspaceProcedureEvents {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly workItems: WorkItemService,
    private readonly finance: FinanceService,
    /** Đưa tệp của hồ sơ vào thư mục công việc; vắng (test) thì bỏ qua sự kiện tệp. */
    private readonly documents?: DocumentService,
    /** Xoá công việc gắn hồ sơ khi hồ sơ bị xoá hoặc đổi công việc liên kết. */
    private readonly deletion?: WorkItemDeletionService,
    /** Thêm người submit của đơn tạo hộ vào dự án, theo đúng luật quản lý thành viên. */
    private readonly projects?: ProjectService,
  ) {}

  /**
   * Mọi công việc trỏ tới một hồ sơ: công việc chính, và công việc ở các dự án phụ của hồ sơ nhiều dự án. Kho cũ (test) không có
   * `listByExternalId` thì chỉ có công việc chính.
   */
  private async instanceReferences(tenantId: string, instanceId: string): Promise<readonly ExternalReference[]> {
    const references = this.store.externalRef as WorkspaceStore['externalRef'] | undefined;
    if (!references) return [];
    if (references.listByExternalId) {
      return (await references.listByExternalId(tenantId, 'procedure-engine', instanceId)).filter((item) => item.entityType === 'work_item');
    }
    const primary = await references.findByExternalId?.(tenantId, 'procedure-engine', instanceId);
    return primary ? [primary] : [];
  }

  /** Công việc ở các dự án phụ của hồ sơ nhiều dự án (không gồm công việc chính). */
  private async extraReferences(tenantId: string, instanceId: string): Promise<readonly ExternalReference[]> {
    return (await this.instanceReferences(tenantId, instanceId)).filter((item) => Boolean(item.allocationKey));
  }

  async handle(tenantId: string, type: string, payload: unknown): Promise<void> {
    if (type === PROCEDURE_WORKSPACE_LINK_REMOVED) {
      await this.onLinkRemoved(tenantId, payload as ProcedureWorkspaceLinkRemovedPayload);
      return;
    }
    if (type === PROCEDURE_ATTACHMENT_ADDED) {
      await this.onAttachmentAdded(tenantId, payload as ProcedureAttachmentAddedPayload);
    } else if (type === PROCEDURE_INSTANCE_DELETED) {
      await this.onInstanceDeleted(tenantId, payload as ProcedureInstanceDeletedPayload);
    } else if (type === PROCEDURE_WORKSPACE_RELINK_REQUESTED) {
      await this.onRelinkRequested(tenantId, payload as ProcedureRelinkRequestedPayload);
    } else if (type === PROCEDURE_WORKSPACE_LINK_REQUESTED) {
      await this.onLinkRequested(tenantId, payload as ProcedureLinkRequestedPayload);
    } else if (type === PROCEDURE_STARTED_FOR_WORK_ITEM) {
      const started = payload as ProcedureStartedForWorkItemPayload;
      await this.store.procedureRequest.markStarted(tenantId, started);
      await this.applyToWorkItem(tenantId, started.workItemId, 'started', started.instanceCode);
    } else if (type === PROCEDURE_INSTANCE_REVERSED) {
      // Hồ sơ gắn công việc bị huỷ hiệu lực → công việc huỷ hiệu lực theo.
      const reversed = payload as ProcedureInstanceReversedPayload;
      if ((await loadProcedureLinkSettings(this.store, tenantId)).onReversed === 'none') return;
      if (reversed.sourceType === STANDALONE_TASK_PROCEDURE_SOURCE) {
        await this.reverseStandaloneTask(tenantId, reversed);
        return;
      }
      // Hồ sơ nhiều dự án: công việc ở các dự án phụ huỷ hiệu lực cùng công việc chính.
      const extras = (await this.extraReferences(tenantId, reversed.instanceId)).map((item) => item.entityId);
      const targets = [...new Set([...(reversed.workItemId ? [reversed.workItemId] : []), ...extras])];
      for (const workItemId of targets) {
        await this.workItems.reverseForProcedure(tenantId, workItemId, {
          instanceCode: reversed.instanceCode,
          reason: reversed.reason,
          reversedBy: reversed.reversedBy,
          reversedByName: reversed.reversedByName,
          adjustmentRequested: reversed.adjustmentRequested,
        });
      }
    } else if (type === PROCEDURE_INSTANCE_REOPENED) {
      await this.onInstanceReopened(tenantId, payload as ProcedureInstanceReopenedPayload);
    } else if (type === PROCEDURE_WORK_ITEM_START_REJECTED) {
      const rejected = payload as ProcedureWorkItemStartRejectedPayload;
      await this.store.procedureRequest.markRejected(tenantId, rejected.workItemId, rejected.reason);
    } else if (type === PROCEDURE_STARTED_FOR_STANDALONE_TASK) {
      const started = payload as ProcedureStartedForStandaloneTaskPayload;
      await this.store.standaloneTask.markProcedureStarted(
        tenantId,
        started.taskId,
        started.instanceId,
        started.instanceCode,
      );
      // Cài đặt "Khi hồ sơ bắt đầu chạy" áp cho cả việc ngoài dự án (sự kiện đến lại thì store không làm gì thêm).
      if ((await loadProcedureLinkSettings(this.store, tenantId)).onStarted === 'in_progress') {
        await this.store.standaloneTask.applyProcedureStarted(
          tenantId,
          started.taskId,
          started.instanceCode,
          todayKey(timezoneOf(tenantId)),
        );
      }
    } else if (type === PROCEDURE_STANDALONE_TASK_START_REJECTED) {
      const rejected = payload as ProcedureStandaloneTaskStartRejectedPayload;
      await this.store.standaloneTask.markProcedureStartRejected(
        tenantId,
        rejected.taskId,
        rejected.reason,
      );
    } else if (type === PROCEDURE_INSTANCE_COMPLETED) {
      // Sự kiện chung cho mọi hồ sơ; chỉ hồ sơ mở cho việc ngoài dự án là của Workspace.
      const completed = payload as ProcedureInstanceCompletedPayload;
      if (!completed?.instanceId) return;
      // Hồ sơ bị thay do "Đổi quy trình": công việc đang gắn hồ sơ mới, kết quả huỷ của hồ sơ cũ không áp.
      if (completed.replacedByInstanceId) return;
      const outcome =
        completed.status === 'completed'
          ? 'completed'
          : completed.status === 'rejected'
            ? 'rejected'
            : completed.status === 'cancelled'
              ? 'cancelled'
              : undefined;
      if (!outcome) return;
      if (completed.sourceType === STANDALONE_TASK_PROCEDURE_SOURCE) {
        await this.store.standaloneTask.applyProcedureOutcome(
          tenantId,
          completed.instanceId,
          outcome,
          completed.instanceCode,
          todayKey(timezoneOf(tenantId)),
          await loadProcedureLinkSettings(this.store, tenantId),
        );
        return;
      }
      // Hồ sơ gắn công việc trong dự án: payload không mang mã công việc nên tìm qua liên kết ngoài.
      // Hồ sơ nhiều dự án: mọi công việc của hồ sơ (dự án chính và các dự án phụ) đi cùng kết quả.
      const references = await this.instanceReferences(tenantId, completed.instanceId);
      if (!references.length) return;
      const reevaluate =
        outcome === 'completed' ||
        parentProcedureWaitRules(await loadProcedureLinkSettings(this.store, tenantId)).stopWaitingWhenProcedureFailed;
      for (const reference of references) {
        // Ghi trạng thái kết thúc lên liên kết ngoài trước khi đánh giá lại: luật "cha chờ hồ sơ" coi
        // `cached_status = completed` là hồ sơ đã hoàn tất, và giá trị này lấy từ chính sự kiện này (không phải từ lần
        // đồng bộ nhãn). Hồ sơ bị từ chối / huỷ cũng được ghi (rejected / cancelled) nhưng không tính là hoàn tất.
        await this.store.externalRef.refreshCache(tenantId, [{ id: reference.id, cachedStatus: completed.status }]);
        await this.applyToWorkItem(tenantId, reference.entityId, outcome, completed.instanceCode);
        // Hoàn tất luôn đánh giá lại (cha đang chờ có thể đóng được); từ chối / hủy chỉ khi cài đặt cho cha thôi chờ.
        // Đánh giá lại là idempotent: giao lại sự kiện không đổi thêm gì.
        if (reevaluate) await this.reevaluateParents(tenantId, reference.entityId);
      }
    }
  }

  /**
   * Hồ sơ đã hoàn tất được mở lại (kế toán huỷ ghi sổ phiếu): công việc gắn hồ sơ về "chưa xong" cho tới khi hồ sơ hoàn tất lần nữa
   * (khi đó `procedure.instance.completed` đưa công việc về Hoàn thành như lần đầu). Việc ngoài dự án: Quy trình không cho huỷ ghi sổ
   * với loại hồ sơ này (chưa có đường mở lại bên kho việc ngoài dự án) nên bỏ qua an toàn. Giao lại sự kiện không đổi thêm gì.
   */
  private async onInstanceReopened(tenantId: string, reopened: ProcedureInstanceReopenedPayload): Promise<void> {
    if (!reopened?.instanceId) return;
    if (reopened.sourceType === STANDALONE_TASK_PROCEDURE_SOURCE) return;
    const reference = await this.store.externalRef.findByExternalId(tenantId, 'procedure-engine', reopened.instanceId);
    const workItemId = reference?.entityType === 'work_item' ? reference.entityId : reopened.workItemId;
    if (!workItemId) return;
    // Liên kết ngoài về "đang chạy": luật "cha chờ hồ sơ" không còn coi hồ sơ là hoàn tất cho tới khi hoàn tất lại.
    if (reference?.entityType === 'work_item') {
      await this.store.externalRef.refreshCache(tenantId, [{ id: reference.id, cachedStatus: 'running' }]);
    }
    try {
      await this.workItems.reopenForProcedure(tenantId, workItemId, {
        instanceCode: reopened.instanceCode,
        reason: reopened.reason,
      });
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error instanceof WorkspaceSchemaNotReadyError) throw error;
    }
    // Hồ sơ nhiều dự án: công việc ở các dự án phụ cũng về "chưa xong".
    for (const extra of await this.extraReferences(tenantId, reopened.instanceId)) {
      await this.store.externalRef.refreshCache(tenantId, [{ id: extra.id, cachedStatus: 'running' }]);
      try {
        await this.workItems.reopenForProcedure(tenantId, extra.entityId, { instanceCode: reopened.instanceCode, reason: reopened.reason });
      } catch (error) {
        if (!(error instanceof WorkspaceError) || error instanceof WorkspaceSchemaNotReadyError) throw error;
      }
    }
  }

  /** Đánh giá lại việc cha chờ hồ sơ; lỗi nghiệp vụ không làm kẹt hàng chờ, lỗi hạ tầng thì ném để thử lại. */
  private async reevaluateParents(tenantId: string, workItemId: string): Promise<void> {
    try {
      await this.workItems.reevaluateAfterProcedureCompleted(tenantId, workItemId);
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error instanceof WorkspaceSchemaNotReadyError) throw error;
    }
  }

  /** Đổi công việc theo cài đặt liên kết; lỗi nghiệp vụ không được làm kẹt hàng chờ sự kiện, lỗi hạ tầng thì ném để thử lại. */
  private async applyToWorkItem(
    tenantId: string,
    workItemId: string | undefined,
    kind: ProcedureOutcomeKind,
    instanceCode: string,
  ): Promise<void> {
    if (!workItemId) return;
    try {
      await this.workItems.applyProcedureOutcome(tenantId, workItemId, kind, { instanceCode });
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error instanceof WorkspaceSchemaNotReadyError) throw error;
    }
  }

  /**
   * Hồ sơ của việc ngoài dự án bị huỷ hiệu lực bên Quy trình → việc huỷ hiệu
   * lực theo. Quyết định đã do Quy trình đưa ra nên không kiểm vai; không nhờ
   * Quy trình huỷ lại hồ sơ (tránh vòng lặp). Việc đã huỷ hiệu lực thì thôi.
   */
  private async reverseStandaloneTask(
    tenantId: string,
    reversed: ProcedureInstanceReversedPayload,
  ): Promise<void> {
    const task = await this.store.standaloneTask.findByProcedureInstance(
      tenantId,
      reversed.instanceId,
    );
    if (!task || task.reversal) return;
    await this.store.standaloneTask.reverse(tenantId, task.id, {
      reversedBy: reversed.reversedBy,
      reversedByName: reversed.reversedByName,
      reason: `Hồ sơ ${reversed.instanceCode} bị huỷ hiệu lực: ${reversed.reason}`.slice(0, 1000),
      today: todayKey(timezoneOf(tenantId)),
      notifyProcedure: false,
      // Quy trình yêu cầu điều chỉnh: ghi nhận để người giao lập việc điều chỉnh.
      adjustmentRequested: reversed.adjustmentRequested === true,
    });
  }

  /**
   * Hồ sơ điều chỉnh gắn dự án: công việc mới nối về công việc đã huỷ hiệu lực,
   * nếu công việc đó còn hợp lệ (cùng dự án, đã huỷ hiệu lực). Không thì bỏ
   * qua liên kết, công việc mới vẫn được tạo.
   */
  private async adjustmentTarget(
    tenantId: string,
    request: ProcedureLinkRequestedPayload,
  ): Promise<string | undefined> {
    if (!request.adjustmentOfWorkItemId) return undefined;
    const original = await this.store.workItem.findById(tenantId, request.adjustmentOfWorkItemId);
    if (!original || original.projectId !== request.projectId || !original.reversal) return undefined;
    const open = (await this.store.workItem.listByProject(tenantId, original.projectId)).some(
      (node) => node.adjustmentOfId === original.id && node.status !== 'cancelled',
    );
    return open ? undefined : original.id;
  }

  /** Hồ sơ vừa mở có gắn dự án: tạo công việc "Theo quy trình" rồi báo mã về. */
  private async onLinkRequested(tenantId: string, request: ProcedureLinkRequestedPayload): Promise<void> {
    // Sự kiện đến lại (worker xử lý lại): công việc đã có thì chỉ báo lại mã. Công việc ở dự án phụ (hồ sơ nhiều dự án) chống
    // trùng theo khoá dòng; công việc chính theo hồ sơ như cũ.
    const existing = request.allocationKey
      ? (await this.extraReferences(tenantId, request.instanceId)).find((item) => item.allocationKey === request.allocationKey)
      : await this.store.externalRef.findByExternalId(tenantId, 'procedure-engine', request.instanceId);
    if (existing) {
      const [item, project] = await Promise.all([
        this.store.workItem.findById(tenantId, existing.entityId),
        this.store.project.findById(tenantId, existing.projectId),
      ]);
      if (item && project) {
        await this.store.integration.emit(tenantId, {
          type: WORK_ITEM_PROCEDURE_LINKED,
          aggregateType: 'workspace-work-item',
          aggregateId: item.id,
          payload: {
            instanceId: request.instanceId,
            ...(request.allocationKey ? { allocationKey: request.allocationKey } : {}),
            workItemId: item.id,
            workItemCode: item.code,
            projectId: project.id,
            projectCode: project.code,
            projectName: project.name,
          },
        });
      }
      return;
    }

    const actor: WorkspaceActor = {
      tenantId,
      userId: request.requestedBy,
      displayName: request.requestedBy,
      isTenantAdmin: request.requestedByIsTenantAdmin === true,
      canManage: false,
      canWriteTasks: true,
      canWriteDocuments: false,
      canDeleteDocuments: false,
    };
    const draft = request.workItem ?? {};
    try {
      await this.addSubmitterToProject(actor, request);
      const item = await this.workItems.create(
        actor,
        {
          projectId: request.projectId,
          parentId: draft.parentId,
          title: request.title,
          description: draft.description,
          itemType: draft.itemType === 'milestone' ? 'milestone' : 'task',
          executionType: 'procedure',
          priority: draft.priority,
          assigneeUserId: draft.assigneeUserId,
          plannedStart: draft.plannedStart,
          plannedEnd: draft.plannedEnd,
          estimateHours: draft.estimateHours,
          adjustmentOfId: await this.adjustmentTarget(tenantId, request),
        },
        {
          instanceId: request.instanceId,
          instanceCode: request.instanceCode,
          instanceStatus: request.instanceStatus,
          ...(request.allocationKey ? { allocationKey: request.allocationKey } : {}),
        },
      );
      await this.applyToWorkItem(tenantId, item.id, 'started', request.instanceCode);
      if (draft.estimatedCost !== undefined) {
        // Chi phí ghi qua đúng luật tài chính; người không có quyền thì bỏ qua
        // phần chi phí, công việc và liên kết vẫn giữ.
        await this.finance
          .updateItemCost(actor, item.id, { estimatedCost: draft.estimatedCost })
          .catch((error: unknown) => {
            if (!(error instanceof WorkspaceError)) throw error;
          });
      }
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error instanceof WorkspaceSchemaNotReadyError) {
        throw error;
      }
      await this.store.integration.emit(tenantId, {
        type: WORK_ITEM_PROCEDURE_LINK_REJECTED,
        aggregateType: 'procedure-instance',
        aggregateId: request.instanceId,
        payload: {
          instanceId: request.instanceId,
          reason: error.message,
          ...(request.allocationKey ? { allocationKey: request.allocationKey } : {}),
        },
      });
    }
  }

  /**
   * Hồ sơ nhiều dự án bỏ một dự án phụ: xoá công việc của hồ sơ ở dự án đó (tài liệu đã đưa vào dự án vẫn ở thư mục dự án). Công
   * việc chính và công việc ở dự án khác giữ nguyên. Không tìm thấy (đã gỡ, chưa kịp tạo) thì thôi.
   */
  private async onLinkRemoved(tenantId: string, removed: ProcedureWorkspaceLinkRemovedPayload): Promise<void> {
    if (!removed?.instanceId || !removed.allocationKey) return;
    const reference = (await this.extraReferences(tenantId, removed.instanceId)).find(
      (item) => item.allocationKey === removed.allocationKey || (removed.workItemId && item.entityId === removed.workItemId),
    );
    if (!reference) return;
    if (this.deletion) {
      await this.deletion.removeForProcedure(tenantId, reference.entityId, {
        instanceId: removed.instanceId,
        removedBy: removed.removedBy,
        note: `Xoá vì hồ sơ ${removed.instanceCode} đã bỏ dự án này khỏi bảng phân bổ`,
      });
      return;
    }
    await this.store.externalRef.remove(tenantId, reference.id);
    await this.store.procedureRequest.revertToManual(tenantId, reference.entityId);
  }

  /**
   * Đơn tạo hộ: người submit chưa thuộc dự án thì thêm vào (vai thành viên) trước khi tạo công việc. Thêm
   * dưới quyền của người yêu cầu, nên người không có quyền quản lý thành viên dự án nhận lỗi rõ ràng và
   * Quy trình ghi liên kết bị từ chối.
   */
  private async addSubmitterToProject(
    actor: WorkspaceActor,
    request: ProcedureLinkRequestedPayload,
  ): Promise<void> {
    const submitter = request.submitterUserId;
    if (!submitter || !this.projects) return;
    const members = await this.store.member.list(actor.tenantId, request.projectId);
    if (members.some((member) => member.userId === submitter)) return;
    await this.projects.setMembers(actor, request.projectId, {
      members: [
        ...members.map((member) => ({ userId: member.userId, role: member.role })),
        { userId: submitter, role: 'member' },
      ],
    });
  }

  /**
   * Hồ sơ gắn dự án có tệp mới: tạo tài liệu trong thư mục `<dự án>/<công việc>` trỏ đúng tệp đó (không
   * tải lên lại) và gắn vào công việc. Hồ sơ chưa gắn xong công việc (Workspace chưa xử lý yêu cầu liên
   * kết) thì ném lỗi để worker thử lại sau. Nhận trùng thì bỏ qua theo khoá tệp.
   */
  private async onAttachmentAdded(
    tenantId: string,
    file: ProcedureAttachmentAddedPayload,
  ): Promise<void> {
    if (!this.documents) return;
    const reference = await this.store.externalRef.findByExternalId(
      tenantId,
      'procedure-engine',
      file.instanceId,
    );
    if (!reference || reference.entityType !== 'work_item') {
      throw new Error(`Hồ sơ ${file.instanceCode} chưa gắn công việc; thử lại sau.`);
    }
    if (await this.store.document.findByStorageKey(tenantId, file.objectKey)) return;

    const actor = systemActor(tenantId, file.uploadedBy);
    const folder = await this.documents
      .ensurePath(actor, {
        projectId: reference.projectId,
        workItemId: reference.entityId,
      })
      .catch((error: unknown) => {
        // Dự án đã lưu trữ chỉ xem: không lưu thêm tài liệu vào đó. Lỗi này không khỏi khi thử lại, nên ghi nhận sự
        // kiện đã xử lý thay vì để nó dồn vào hàng chờ lỗi; tệp vẫn nằm ở hồ sơ Quy trình.
        if (error instanceof ProjectArchivedError) return undefined;
        throw error;
      });
    if (!folder) return;
    const names = [file.fileName, withSuffix(file.fileName, file.instanceCode), withSuffix(file.fileName, file.attachmentId.slice(0, 8))];
    for (const [index, name] of names.entries()) {
      try {
        const { document } = await this.store.document.create(tenantId, file.uploadedBy, {
          folderId: folder.id,
          projectId: reference.projectId,
          name: name.slice(0, 255),
          description: `Từ hồ sơ ${file.instanceCode} · ${file.originLabel}`,
          storageKey: file.objectKey,
          fileName: file.fileName,
          contentType: file.contentType,
          sizeBytes: file.sizeBytes > 0 ? file.sizeBytes : 0,
          changeNote: `Tải lên ở hồ sơ ${file.instanceCode} (${file.originLabel})`,
        });
        await this.store.document.addLink(tenantId, file.uploadedBy, {
          documentId: document.id,
          entityType: 'work_item',
          entityId: reference.entityId,
        });
        return;
      } catch (error) {
        // Trùng tên trong thư mục: thử tên kèm mã hồ sơ, rồi kèm mã tệp.
        if (!(error instanceof NameConflictError) || index === names.length - 1) throw error;
      }
    }
  }

  /** Hồ sơ bị xoá: xoá công việc gắn hồ sơ. Tài liệu đã đưa vào dự án vẫn nằm trong thư mục dự án. */
  private async onInstanceDeleted(
    tenantId: string,
    deleted: ProcedureInstanceDeletedPayload,
  ): Promise<void> {
    if (!this.deletion) return;
    const reference = await this.store.externalRef.findByExternalId(
      tenantId,
      'procedure-engine',
      deleted.instanceId,
    );
    const workItemId = reference?.entityType === 'work_item' ? reference.entityId : deleted.workItemId;
    if (!workItemId) return;
    const mode = (await loadProcedureLinkSettings(this.store, tenantId)).onInstanceDeleted;
    if (mode !== 'delete_item') {
      // Giữ công việc: gỡ liên kết với hồ sơ đã xoá (không để liên kết treo); `cancel_item` thì huỷ thêm công việc.
      if (reference?.entityType === 'work_item') await this.store.externalRef.remove(tenantId, reference.id);
      // Không còn hồ sơ nào: công việc thôi là việc chạy theo quy trình, để "Nhập tay tiến độ" không còn bị chặn.
      await this.store.procedureRequest.revertToManual(tenantId, workItemId);
      if (mode === 'cancel_item') {
        await this.applyToWorkItem(tenantId, workItemId, 'deleted', deleted.instanceCode);
      }
      await this.onExtrasDeleted(tenantId, deleted, mode);
      return;
    }
    await this.deletion.removeForProcedure(tenantId, workItemId, {
      instanceId: deleted.instanceId,
      removedBy: deleted.deletedBy,
      note: `Xoá vì hồ sơ ${deleted.instanceCode} bị xoá (${deleted.reason})`,
    });
    await this.onExtrasDeleted(tenantId, deleted, 'delete_item');
  }

  /** Hồ sơ nhiều dự án bị xoá: công việc ở các dự án phụ theo cùng cài đặt với công việc chính. */
  private async onExtrasDeleted(
    tenantId: string,
    deleted: ProcedureInstanceDeletedPayload,
    mode: string,
  ): Promise<void> {
    for (const extra of await this.extraReferences(tenantId, deleted.instanceId)) {
      if (mode === 'delete_item' && this.deletion) {
        await this.deletion.removeForProcedure(tenantId, extra.entityId, {
          instanceId: deleted.instanceId,
          removedBy: deleted.deletedBy,
          note: `Xoá vì hồ sơ ${deleted.instanceCode} bị xoá (${deleted.reason})`,
        });
        continue;
      }
      await this.store.externalRef.remove(tenantId, extra.id);
      await this.store.procedureRequest.revertToManual(tenantId, extra.entityId);
      if (mode === 'cancel_item') await this.applyToWorkItem(tenantId, extra.entityId, 'deleted', deleted.instanceCode);
    }
  }

  /**
   * Đổi công việc liên kết của hồ sơ.
   *
   * Người yêu cầu phải là thành viên dự án mới (hoặc quản trị tenant). Công việc mới chép thông tin của
   * công việc cũ, đặt dưới công việc cha đã chọn; người phụ trách / cùng làm chỉ giữ người là thành viên
   * dự án mới. Sau đó tài liệu của công việc cũ chuyển sang, công việc cũ bị xoá, rồi báo mã mới về Quy
   * trình. Lỗi nghiệp vụ trước khi tạo công việc mới → báo từ chối (Quy trình giữ liên kết cũ); lỗi sau
   * đó ném ra để worker chạy lại — các bước sau đều chạy lại được.
   *
   * Công việc cũ có thể là công việc "Theo quy trình" đã mở ra hồ sơ (hồ sơ nguồn `workspace_work_item`): đi cùng
   * đường, yêu cầu mở quy trình của nó bị xoá theo công việc, con trỏ hồ sơ chuyển sang công việc mới.
   */
  private async onRelinkRequested(
    tenantId: string,
    request: ProcedureRelinkRequestedPayload,
  ): Promise<void> {
    if (!this.documents || !this.deletion) return;
    const existing = await this.store.externalRef.findByExternalId(
      tenantId,
      'procedure-engine',
      request.instanceId,
    );
    // Lần chạy lại: công việc mới đã có, chỉ làm nốt các bước sau.
    if (existing && existing.entityType === 'work_item' && existing.entityId !== request.replacesWorkItemId) {
      const created = await this.store.workItem.findById(tenantId, existing.entityId);
      if (created) {
        await this.finishRelink(tenantId, request, created.id);
        return;
      }
    }

    let createdId: string;
    try {
      createdId = await this.createRelinkTarget(tenantId, request);
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error instanceof WorkspaceSchemaNotReadyError) {
        throw error;
      }
      await this.store.integration.emit(tenantId, {
        type: WORK_ITEM_PROCEDURE_LINK_REJECTED,
        aggregateType: 'procedure-instance',
        aggregateId: request.instanceId,
        payload: { instanceId: request.instanceId, reason: error.message },
      });
      return;
    }
    await this.finishRelink(tenantId, request, createdId);
  }

  private async createRelinkTarget(
    tenantId: string,
    request: ProcedureRelinkRequestedPayload,
  ): Promise<string> {
    const project = await this.store.project.findById(tenantId, request.projectId);
    if (!project) throw new WorkspaceValidationError('Không tìm thấy dự án mới.');
    // Không xét trạng thái dự án; chỉ dự án đã lưu trữ là chỉ xem.
    if (project.archivedAt) {
      throw new WorkspaceValidationError(`Dự án ${project.code} đã lưu trữ, không gắn đơn được.`);
    }
    if (!request.requestedByIsTenantAdmin) {
      const role = await this.store.member.roleOf(tenantId, project.id, request.requestedBy);
      if (!role) {
        throw new WorkspaceValidationError(
          `Người yêu cầu không phải thành viên dự án ${project.code}; hãy nhờ chủ nhiệm thêm vào dự án trước.`,
        );
      }
    }
    const old = await this.store.workItem.findById(tenantId, request.replacesWorkItemId);
    if (old) {
      // Đổi liên kết xoá công việc cũ kèm cả nhánh con: còn việc con thì từ chối, để không mất việc con (người dùng tự chuyển
      // hay xoá việc con trước). Từ chối thì Quy trình khôi phục liên kết cũ nguyên vẹn.
      const children = (await this.store.workItem.listByProject(tenantId, old.projectId)).filter(
        (node) => node.parentId === old.id,
      );
      if (children.length > 0) {
        throw new WorkspaceValidationError(
          `Công việc ${old.code} đang có ${children.length} việc con; hãy chuyển hoặc xoá các việc con trước rồi mới đổi dự án / công việc cho hồ sơ.`,
        );
      }
    }
    const parentId = request.workItem?.parentId;
    if (old && parentId && old.projectId === project.id) {
      // Không đặt công việc mới dưới chính công việc cũ hay nhánh con của nó (nhánh đó sẽ bị xoá).
      const all = await this.store.workItem.listByProject(tenantId, project.id);
      const doomed = new Set([old.id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const node of all) {
          if (node.parentId && doomed.has(node.parentId) && !doomed.has(node.id)) {
            doomed.add(node.id);
            grew = true;
          }
        }
      }
      if (doomed.has(parentId)) {
        throw new WorkspaceValidationError(
          'Công việc cha không được là công việc đang liên kết hay việc con của nó.',
        );
      }
    }
    const members = new Set(
      (await this.store.member.list(tenantId, project.id)).map((member) => member.userId),
    );
    const keep = (userId?: string | null) => (userId && members.has(userId) ? userId : undefined);
    const item = await this.workItems.create(
      systemActor(tenantId, request.requestedBy),
      {
        projectId: project.id,
        parentId,
        title: old?.title ?? request.title,
        description: old?.description,
        itemType: old?.itemType === 'milestone' ? 'milestone' : 'task',
        executionType: 'procedure',
        priority: old?.priority,
        assigneeUserId: keep(old?.assigneeUserId),
        participantUserIds: (old?.participantUserIds ?? []).filter((userId) => members.has(userId)),
        tagIds: old?.tagIds ? [...old.tagIds] : undefined,
        plannedStart: old?.plannedStart,
        plannedEnd: old?.plannedEnd,
        estimateHours: old?.estimateHours ?? undefined,
      },
      {
        instanceId: request.instanceId,
        instanceCode: request.instanceCode,
        instanceStatus: request.instanceStatus,
      },
    );
    return item.id;
  }

  /** Chuyển tài liệu, xoá công việc cũ, báo mã mới. Mỗi bước chạy lại được. */
  private async finishRelink(
    tenantId: string,
    request: ProcedureRelinkRequestedPayload,
    createdId: string,
  ): Promise<void> {
    const documents = this.documents as DocumentService;
    const deletion = this.deletion as WorkItemDeletionService;
    const created = await this.store.workItem.findById(tenantId, createdId);
    const project = created ? await this.store.project.findById(tenantId, created.projectId) : undefined;
    if (!created || !project) return;
    const actor = systemActor(tenantId, request.requestedBy);

    const old = await this.store.workItem.findById(tenantId, request.replacesWorkItemId);
    if (old) {
      const oldFolder = await this.workItemFolder(tenantId, old);
      const documentIds = await this.store.document.idsForWorkItem(tenantId, old.id, oldFolder?.id);
      if (documentIds.length > 0) {
        const target = await documents.ensurePath(actor, { projectId: project.id, workItemId: created.id });
        await this.store.document.moveToWorkItem(tenantId, {
          documentIds,
          fromWorkItemId: old.id,
          toWorkItemId: created.id,
          toProjectId: project.id,
          toFolderId: target.id,
          actorUserId: request.requestedBy,
        });
      }
      // Thư mục riêng của công việc cũ đã rỗng thì gỡ khỏi cây.
      if (oldFolder) {
        const hasChildren = (await this.store.document.listFolders(tenantId, old.projectId)).some(
          (folder) => folder.parentId === oldFolder.id,
        );
        if (!hasChildren && (await this.store.document.countActiveDocuments(tenantId, oldFolder.id)) === 0) {
          await this.store.document.deactivateFolder(tenantId, oldFolder.id);
        }
      }
      await deletion.removeForProcedure(tenantId, old.id, {
        instanceId: request.instanceId,
        removedBy: request.requestedBy,
        note: `Đổi công việc liên kết của hồ sơ ${request.instanceCode} sang ${project.code}-${created.code}`,
      });
    }

    await this.applyToWorkItem(tenantId, created.id, 'started', request.instanceCode);
    await this.store.integration.emit(tenantId, {
      type: WORK_ITEM_PROCEDURE_LINKED,
      aggregateType: 'workspace-work-item',
      aggregateId: created.id,
      payload: {
        instanceId: request.instanceId,
        workItemId: created.id,
        workItemCode: created.code,
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
      },
    });
  }

  /** Thư mục riêng `<mã dự án · tên>/<mã việc · tên>` mà `ensurePath` đã dựng cho công việc, nếu có. */
  private async workItemFolder(
    tenantId: string,
    item: { readonly projectId: string; readonly code: string; readonly title: string },
  ) {
    const project = await this.store.project.findById(tenantId, item.projectId);
    if (!project) return undefined;
    const folders = await this.store.document.listFolders(tenantId, item.projectId);
    const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();
    const projectFolder = folders.find(
      (folder) => folder.projectId === item.projectId && !folder.parentId && same(folder.name, `${project.code} · ${project.name}`),
    );
    if (!projectFolder) return undefined;
    return folders.find(
      (folder) => folder.parentId === projectFolder.id && same(folder.name, `${item.code} · ${item.title}`),
    );
  }
}
