import type {
  ProcedureInstance,
  ProcedureWorkspaceProjectRef,
  ProcedureWorkspaceWorkItemDraft,
} from '@enterprise-platform/contracts-procedure-engine';

/**
 * Liên kết Quy trình ↔ Workspace đi hoàn toàn bằng sự kiện.
 *
 * Không module nào ghi vào dữ liệu của module kia: mỗi bên chỉ phát sự kiện
 * qua outbox của mình, và bên nhận tự kiểm quyền rồi tự ghi dữ liệu của mình.
 */

/** Quy trình → Workspace: hồ sơ vừa mở có gắn dự án, nhờ Workspace tạo công việc. */
export const WORKSPACE_LINK_REQUESTED_EVENT = 'procedure.instance.workspace_link_requested';
/** Quy trình → Workspace: đã mở hồ sơ cho một công việc "Theo quy trình". */
export const STARTED_FOR_WORK_ITEM_EVENT = 'procedure.instance.started_for_work_item';
/** Quy trình → Workspace: không mở được hồ sơ cho công việc (thiếu quyền, quy trình đổi…). */
export const WORK_ITEM_START_REJECTED_EVENT = 'procedure.instance.work_item_start_rejected';
/**
 * Quy trình → Workspace: đổi công việc liên kết của hồ sơ. Workspace tạo công việc mới ở dự án / công
 * việc cha đã chọn, chuyển tài liệu của công việc cũ sang, xoá công việc cũ, rồi trả `procedure_linked`
 * (hoặc `procedure_link_rejected`, khi đó Quy trình giữ nguyên liên kết cũ).
 */
export const WORKSPACE_RELINK_REQUESTED_EVENT = 'procedure.instance.workspace_relink_requested';
/** Quy trình → Workspace: hồ sơ bị xoá (xoá mềm); Workspace xoá công việc liên kết. */
export const INSTANCE_DELETED_EVENT = 'procedure.instance.deleted';
/**
 * Quy trình → Workspace: hồ sơ gắn dự án vừa có tệp đính kèm tải lên xong. Workspace tạo tài liệu trỏ
 * cùng tệp trong thư mục công việc của dự án.
 */
export const ATTACHMENT_ADDED_EVENT = 'procedure.instance.attachment_added';
/**
 * Quy trình → Workspace: hồ sơ nhiều dự án bỏ một dự án khỏi bảng phân bổ; Workspace xoá công việc của hồ sơ ở dự án đó
 * (công việc ở các dự án khác giữ nguyên).
 */
export const WORKSPACE_LINK_REMOVED_EVENT = 'procedure.instance.workspace_link_removed';

export interface WorkspaceLinkRemovedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly allocationKey: string;
  readonly projectId: string;
  /** Công việc cần xoá; vắng khi Workspace chưa kịp tạo (Workspace tự tra theo hồ sơ + dự án). */
  readonly workItemId?: string;
  readonly removedBy: string;
}

/** Workspace → Quy trình: công việc "Theo quy trình" vừa tạo, nhờ Quy trình mở hồ sơ. */
export const WORK_ITEM_PROCEDURE_REQUESTED = 'workspace.work_item.procedure_requested';
/** Workspace → Quy trình: đã tạo công việc cho hồ sơ, kèm mã công việc. */
export const WORK_ITEM_PROCEDURE_LINKED = 'workspace.work_item.procedure_linked';
/** Workspace → Quy trình: từ chối tạo công việc cho hồ sơ. */
export const WORK_ITEM_PROCEDURE_LINK_REJECTED = 'workspace.work_item.procedure_link_rejected';
/** Workspace → Quy trình: công việc gắn hồ sơ bị huỷ hiệu lực, nhờ huỷ hiệu lực hồ sơ theo. */
export const WORK_ITEM_REVERSED = 'workspace.work_item.reversed';
/** Workspace → Quy trình/HRM: đơn từ của dự án được yêu cầu huỷ hiệu lực. */
export const PROJECT_REQUEST_REVERSAL_REQUESTED = 'workspace.project_request.reversal_requested';
/**
 * Quy trình → mọi bên: không huỷ hiệu lực được hồ sơ theo yêu cầu của module
 * khác dù đã qua kiểm trước (vd vừa mở hồ sơ vật tư). Báo người yêu cầu đối soát.
 */
export const INSTANCE_REVERSAL_FAILED = 'procedure.instance.reversal_failed';
/** HRM → Quy trình: đơn chạy qua quy trình bị huỷ hiệu lực ngay trong HRM. */
export const HRM_REQUEST_REVERSED = 'hrm.request.reversed';

/** Workspace → Quy trình: việc ngoài dự án "Theo quy trình" vừa tạo, nhờ mở hồ sơ. */
export const STANDALONE_TASK_PROCEDURE_REQUESTED = 'workspace.standalone_task.procedure_requested';
/** Workspace → Quy trình: việc ngoài dự án bị huỷ hiệu lực, nhờ huỷ hiệu lực hồ sơ theo. */
export const STANDALONE_TASK_REVERSED = 'workspace.standalone_task.reversed';

export interface StandaloneTaskReversedPayload {
  readonly taskId: string;
  readonly taskCode: string;
  readonly instanceId: string;
  readonly reason: string;
  readonly reversedBy: string;
  readonly reversedByName?: string;
}

/** Quy trình → Workspace: đã mở hồ sơ cho việc ngoài dự án. */
export const STARTED_FOR_STANDALONE_TASK_EVENT = 'procedure.instance.started_for_standalone_task';
/** Quy trình → Workspace: không mở được hồ sơ cho việc ngoài dự án. */
export const STANDALONE_TASK_START_REJECTED_EVENT =
  'procedure.instance.standalone_task_start_rejected';

export interface StandaloneTaskProcedureRequestedPayload {
  readonly taskId: string;
  readonly taskCode: string;
  /** Tên việc; tên hồ sơ ghép thêm mã việc. */
  readonly title: string;
  readonly definitionId: string;
  readonly requestedBy: string;
  readonly requestedByName?: string;
  readonly requestedByIsTenantAdmin: boolean;
}

export interface StartedForStandaloneTaskPayload {
  readonly taskId: string;
  readonly instanceId: string;
  readonly instanceCode: string;
}

/** Khoá chống trùng của hồ sơ mở cho một việc ngoài dự án. */
export function standaloneTaskIdempotencyKey(taskId: string): string {
  return `workspace-standalone-task:${taskId}`;
}

export interface HrmRequestReversedPayload {
  readonly requestKind: string;
  readonly requestId: string;
  readonly instanceId: string;
  readonly reason: string;
  readonly reversedBy: string;
}

export interface ProjectRequestReversalRequestedPayload {
  readonly projectRequestId: string;
  readonly code: string;
  readonly projectId: string;
  readonly instanceId?: string;
  readonly reason: string;
  readonly createAdjustment: boolean;
  readonly requestedBy: string;
  readonly requestedByName?: string;
}

export interface WorkItemReversedPayload {
  readonly workItemId: string;
  readonly workItemCode: string;
  readonly projectId: string;
  /** Hồ sơ gắn công việc; vắng nghĩa là công việc thủ công, Quy trình bỏ qua. */
  readonly instanceId?: string;
  readonly reason: string;
  readonly createAdjustment: boolean;
  readonly reversedBy: string;
  readonly reversedByName?: string;
}

export interface WorkspaceLinkRequestedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly instanceStatus: string;
  readonly projectId: string;
  /** Tên người dùng nhập — Workspace dùng làm tên công việc. */
  readonly title: string;
  readonly requestedBy: string;
  /** Người yêu cầu là quản trị tenant, do Quy trình đã xác thực lúc nhận request. */
  readonly requestedByIsTenantAdmin: boolean;
  readonly workItem: ProcedureWorkspaceWorkItemDraft;
  /**
   * Hồ sơ nhiều dự án: dòng phân bổ của công việc này. Workspace chống trùng theo (hồ sơ, dự án) thay vì theo hồ sơ, và gửi lại
   * khoá này trong `procedure_linked` / `procedure_link_rejected`. Vắng ở hồ sơ một dự án.
   */
  readonly allocationKey?: string;
  /** Hồ sơ điều chỉnh: công việc mới nối về công việc đã huỷ hiệu lực này. */
  readonly adjustmentOfWorkItemId?: string;
  /**
   * Người submit khi đơn được tạo hộ (khác người yêu cầu). Chưa thuộc dự án thì Workspace thêm vào dự án,
   * dưới quyền của người yêu cầu.
   */
  readonly submitterUserId?: string;
}

export interface WorkspaceRelinkRequestedPayload extends WorkspaceLinkRequestedPayload {
  /** Công việc đang gắn hồ sơ; Workspace xoá nó sau khi đã chuyển tài liệu sang công việc mới. */
  readonly replacesWorkItemId: string;
}

export interface InstanceDeletedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  /** Công việc Workspace đang gắn hồ sơ; vắng khi chưa gắn xong. Workspace vẫn tra theo `instanceId`. */
  readonly workItemId?: string;
  readonly reason: string;
  readonly deletedBy: string;
  readonly deletedByName?: string;
}

export interface AttachmentAddedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly attachmentId: string;
  /** Khoá tệp trong kho; Workspace dùng lại, không tải lên lần nữa. */
  readonly objectKey: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly uploadedBy: string;
  /** Nguồn hiển thị của tệp: "Bước 2", "Bổ sung"… */
  readonly originLabel: string;
}

export interface WorkItemProcedureRequestedPayload {
  readonly workItemId: string;
  readonly workItemCode: string;
  readonly projectId: string;
  readonly projectCode: string;
  /** Tên dự án, để màn hồ sơ hiện hồ sơ thuộc dự án nào; vắng ở sự kiện cũ. */
  readonly projectName?: string;
  /** Tên công việc; tên hồ sơ ghép thêm mã dự án và mã công việc. */
  readonly title: string;
  readonly definitionId: string;
  /** Định danh riêng của lần yêu cầu này; vắng ở sự kiện cũ. */
  readonly requestId?: string;
  readonly requestedBy: string;
  readonly requestedByName?: string;
  readonly requestedByIsTenantAdmin: boolean;
}

export interface WorkItemProcedureLinkedPayload {
  readonly instanceId: string;
  /** Hồ sơ nhiều dự án: dòng phân bổ của công việc (gửi lại đúng khoá trong yêu cầu). */
  readonly allocationKey?: string;
  readonly workItemId: string;
  readonly workItemCode: string;
  readonly projectId: string;
  readonly projectCode: string;
  /** Tên dự án; vắng ở sự kiện cũ. */
  readonly projectName?: string;
}

export interface WorkItemProcedureLinkRejectedPayload {
  readonly instanceId: string;
  readonly allocationKey?: string;
  readonly reason: string;
}

/**
 * Tên hồ sơ gắn công việc: `[mã dự án]-[mã công việc]-[tên]`, ví dụ
 * `EVN-CV013-Mua cáp Anten`. Mã công việc bỏ gạch nối (mã cũ `CV-012` →
 * `CV012`). Cắt về 255 ký tự — giới hạn của cột tiêu đề hồ sơ.
 */
export function workspaceInstanceTitle(projectCode: string, itemCode: string, name: string): string {
  return [projectCode, itemCode.replace(/-/g, ''), name]
    .filter(Boolean)
    .join('-')
    .slice(0, 255);
}

/**
 * Tên gốc (người dùng đặt) của hồ sơ, bỏ phần `[mã dự án]-[mã công việc]-` mà `workspaceInstanceTitle` đã ghép
 * cho hồ sơ mở từ công việc Workspace. Chỉ bỏ khi tên bắt đầu đúng bằng mã dự án đã chụp; không khớp (hồ sơ cũ
 * không có dự án, tên đã bị sửa) thì giữ nguyên tên.
 */
export function workspaceInstanceBaseTitle(
  instance: Pick<ProcedureInstance, 'title' | 'sourceType' | 'workspaceProject'>,
): string {
  const projectCode = instance.workspaceProject?.projectCode;
  if (instance.sourceType !== 'workspace_work_item' || !projectCode) return instance.title;
  if (!instance.title.startsWith(`${projectCode}-`)) return instance.title;
  // Mã công việc trong tên đã bỏ gạch nối nên là một đoạn liền tới dấu gạch kế tiếp.
  const name = /^[^-]+-([\s\S]+)$/.exec(instance.title.slice(projectCode.length + 1))?.[1]?.trim();
  return name || instance.title;
}

/**
 * Dự án của công việc trong sự kiện "mở hồ sơ cho công việc", để lưu vào hồ sơ. Thiếu id hay mã dự án thì bỏ qua
 * (không đoán); tên dự án vắng ở sự kiện cũ. Cắt độ dài để dữ liệu ngoài không phình hồ sơ.
 */
export function workspaceProjectRef(
  request: Pick<WorkItemProcedureRequestedPayload, 'projectId' | 'projectCode' | 'projectName'>,
): ProcedureWorkspaceProjectRef | undefined {
  const projectId = typeof request.projectId === 'string' ? request.projectId.trim() : '';
  const projectCode = typeof request.projectCode === 'string' ? request.projectCode.trim() : '';
  if (!projectId || !projectCode) return undefined;
  const projectName = typeof request.projectName === 'string' ? request.projectName.trim().slice(0, 255) : '';
  return {
    projectId: projectId.slice(0, 64),
    projectCode: projectCode.slice(0, 64),
    ...(projectName ? { projectName } : {}),
  };
}

/**
 * Dự án hiện tại của công việc đang gắn hồ sơ: liên kết đã gắn (`workspaceLink` linked — hồ sơ mở tay gắn dự án hoặc
 * đã "Đổi công việc liên kết") đi trước dự án chụp lúc mở hồ sơ cho công việc (`workspaceProject`).
 */
export function currentWorkspaceProject(instance: ProcedureInstance): ProcedureWorkspaceProjectRef | undefined {
  const link = instance.workspaceLink;
  if (link?.status === 'linked' && link.projectId && link.projectCode) {
    return {
      projectId: link.projectId,
      projectCode: link.projectCode,
      ...(link.projectName ? { projectName: link.projectName } : {}),
    };
  }
  return instance.workspaceProject ? { ...instance.workspaceProject } : undefined;
}

/** Khoá chống trùng của hồ sơ mở cho một công việc Workspace. */
export function workItemIdempotencyKey(workItemId: string, requestId?: string): string {
  // Mỗi lần yêu cầu có `requestId` riêng: gỡ liên kết rồi gắn lại phải mở hồ sơ MỚI, không trả lại hồ sơ cũ
  // (Workspace sẽ chờ mãi vì hồ sơ cũ không phát lại sự kiện "đã mở"). Sự kiện giao lại cùng `requestId`
  // vẫn trùng khoá nên không mở thêm. Sự kiện cũ chưa có `requestId` giữ khoá cũ.
  return requestId ? `workspace-work-item:${workItemId}:${requestId}` : `workspace-work-item:${workItemId}`;
}

/** Khoá chống trùng của hồ sơ thay thế `oldInstanceId` khi "Đổi quy trình"; gọi lại trả đúng hồ sơ mới. */
export function workItemReplaceIdempotencyKey(workItemId: string, oldInstanceId: string): string {
  return `${workItemIdempotencyKey(workItemId)}:replace:${oldInstanceId}`;
}

/** Workspace → Quy trình (HTTP nội bộ): thay hồ sơ đang gắn công việc bằng hồ sơ của quy trình khác. */
export interface ReplaceWorkItemInstanceRequest {
  /** Hồ sơ Workspace đang thấy gắn với công việc; lệch với thực tế thì từ chối. */
  readonly expectedInstanceId: string;
  readonly definitionId: string;
  readonly requestedBy: string;
  readonly requestedByName?: string;
  readonly requestedByIsTenantAdmin: boolean;
  readonly workItemCode: string;
  readonly workItemTitle: string;
  readonly projectCode: string;
}

export type ReplaceWorkItemInstanceOutcome =
  | {
      readonly ok: true;
      readonly instance: {
        readonly id: string;
        readonly code: string;
        readonly title: string;
        readonly status: string;
        readonly definitionId: string;
      };
      readonly previous: { readonly id: string; readonly code: string };
    }
  | { readonly ok: false; readonly reason: string };

export interface StartedForWorkItemPayload {
  readonly workItemId: string;
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly title: string;
  readonly status: string;
}

export interface WorkItemStartRejectedPayload {
  readonly workItemId: string;
  readonly reason: string;
}

export interface WorkspaceLinkOutboxEvent {
  readonly type: string;
  readonly aggregateId: string;
  readonly payload:
    | WorkspaceLinkRequestedPayload
    | WorkspaceRelinkRequestedPayload
    | InstanceDeletedPayload
    | StartedForWorkItemPayload
    | StartedForStandaloneTaskPayload
    | WorkspaceLinkRemovedPayload;
}

/**
 * Sự kiện gửi Workspace sinh ra từ một lần đổi trạng thái, so trước/sau.
 *
 * - Hồ sơ vừa có yêu cầu gắn dự án (`pending` mới xuất hiện) → nhờ Workspace tạo công việc.
 * - Hồ sơ mới mở cho một công việc Workspace → báo Workspace lưu liên kết.
 * - Hồ sơ mới mở cho một việc ngoài dự án → báo Workspace lưu liên kết.
 */
export function workspaceLinkEvents(
  before: readonly ProcedureInstance[],
  after: readonly ProcedureInstance[],
): WorkspaceLinkOutboxEvent[] {
  const previous = new Map(before.map((instance) => [instance.id, instance]));
  const events: WorkspaceLinkOutboxEvent[] = [];
  for (const instance of after) {
    const prior = previous.get(instance.id);
    const link = instance.workspaceLink;
    // Hồ sơ bị thay do "Đổi quy trình": công việc được giữ, nên không báo Workspace xoá nó.
    if (
      instance.deletion &&
      !instance.deletion.replacedByInstanceId &&
      !prior?.deletion &&
      (link || instance.sourceType === 'workspace_work_item')
    ) {
      const workItemId =
        link?.status === 'linked'
          ? link.workItemId
          : link?.replacesWorkItemId ??
            (instance.sourceType === 'workspace_work_item' ? instance.sourceId : undefined);
      events.push({
        type: INSTANCE_DELETED_EVENT,
        aggregateId: instance.id,
        payload: {
          instanceId: instance.id,
          instanceCode: instance.code,
          ...(workItemId ? { workItemId } : {}),
          reason: instance.deletion.reason,
          deletedBy: instance.deletion.deletedBy,
          ...(instance.deletion.deletedByName ? { deletedByName: instance.deletion.deletedByName } : {}),
        },
      });
    }
    if (link?.status === 'pending' && prior?.workspaceLink?.status !== 'pending') {
      events.push({
        type: link.replacesWorkItemId ? WORKSPACE_RELINK_REQUESTED_EVENT : WORKSPACE_LINK_REQUESTED_EVENT,
        aggregateId: instance.id,
        payload: {
          // Công việc chính không mang khoá dòng: với Workspace nó vẫn là "công việc của hồ sơ" như hồ sơ một dự án.
          ...(link.replacesWorkItemId ? { replacesWorkItemId: link.replacesWorkItemId } : {}),
          instanceId: instance.id,
          instanceCode: instance.code,
          instanceStatus: instance.status,
          projectId: link.projectId,
          title: link.baseTitle,
          requestedBy: link.requestedBy,
          requestedByIsTenantAdmin: link.requestedByIsTenantAdmin === true,
          workItem: link.workItem,
          ...(link.adjustmentOfWorkItemId
            ? { adjustmentOfWorkItemId: link.adjustmentOfWorkItemId }
            : {}),
          ...(instance.initiatedBy !== link.requestedBy && !link.replacesWorkItemId
            ? { submitterUserId: instance.initiatedBy }
            : {}),
        },
      });
    }
    // Hồ sơ nhiều dự án: công việc ở các dự án phụ. Dòng mới (chưa có trong bản trước) → nhờ tạo; dòng vừa bị bỏ → nhờ gỡ.
    if (link && !instance.deletion) {
      const priorExtras = new Map((prior?.extraWorkspaceLinks ?? []).map((item) => [item.allocationKey, item]));
      for (const extra of instance.extraWorkspaceLinks ?? []) {
        const before = priorExtras.get(extra.allocationKey);
        if (!extra.removedAt && extra.status === 'pending' && (!before || before.removedAt)) {
          events.push({
            type: WORKSPACE_LINK_REQUESTED_EVENT,
            aggregateId: instance.id,
            payload: {
              instanceId: instance.id,
              instanceCode: instance.code,
              instanceStatus: instance.status,
              projectId: extra.projectId,
              title: link.baseTitle,
              requestedBy: extra.requestedBy,
              requestedByIsTenantAdmin: extra.requestedByIsTenantAdmin === true,
              // Công việc cha, người phụ trách và giờ ước lượng thuộc dự án chính; công việc ở dự án phụ chỉ mang loại, mô tả,
              // độ ưu tiên và lịch.
              workItem: {
                ...(link.workItem.itemType ? { itemType: link.workItem.itemType } : {}),
                ...(link.workItem.description ? { description: link.workItem.description } : {}),
                ...(link.workItem.priority ? { priority: link.workItem.priority } : {}),
                ...(link.workItem.plannedStart ? { plannedStart: link.workItem.plannedStart } : {}),
                ...(link.workItem.plannedEnd ? { plannedEnd: link.workItem.plannedEnd } : {}),
              },
              allocationKey: extra.allocationKey,
              ...(instance.initiatedBy !== extra.requestedBy ? { submitterUserId: instance.initiatedBy } : {}),
            },
          });
        }
        if (extra.removedAt && before && !before.removedAt) {
          events.push({
            type: WORKSPACE_LINK_REMOVED_EVENT,
            aggregateId: instance.id,
            payload: {
              instanceId: instance.id,
              instanceCode: instance.code,
              allocationKey: extra.allocationKey,
              projectId: extra.projectId,
              ...(extra.workItemId ? { workItemId: extra.workItemId } : {}),
              removedBy: extra.removedBy ?? extra.requestedBy,
            },
          });
        }
      }
    }
    if (!prior && instance.sourceType === 'workspace_standalone_task' && instance.sourceId) {
      events.push({
        type: STARTED_FOR_STANDALONE_TASK_EVENT,
        aggregateId: instance.id,
        payload: { taskId: instance.sourceId, instanceId: instance.id, instanceCode: instance.code },
      });
    }
    if (!prior && instance.sourceType === 'workspace_work_item' && instance.sourceId) {
      events.push({
        type: STARTED_FOR_WORK_ITEM_EVENT,
        aggregateId: instance.id,
        payload: {
          workItemId: instance.sourceId,
          instanceId: instance.id,
          instanceCode: instance.code,
          title: instance.title,
          status: instance.status,
        },
      });
    }
  }
  return events;
}
