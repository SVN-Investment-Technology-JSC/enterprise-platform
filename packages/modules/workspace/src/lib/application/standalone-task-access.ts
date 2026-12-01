import type { StandaloneTask, StandaloneTaskRole } from '@enterprise-platform/contracts-workspace';
import { standaloneTaskRoleOf } from '../domain/standalone-task.rules.js';
import { seesAllProjects } from './project.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/**
 * Vai của một người với Công việc khác: vai trực tiếp trên việc, hoặc `viewer` nếu người đó có mặt ở một việc bất kỳ
 * trong cùng cây; không liên quan thì rỗng.
 *
 * Đây là luật xem việc duy nhất: màn Công việc khác và tài liệu gắn việc cùng gọi hàm này. Bộ lọc SQL của danh sách
 * tài liệu (`taskDocumentVisibleSql` trong store) là bản viết lại của đúng luật này, phải sửa cùng nhau.
 */
export async function standaloneTaskRoleFor(
  store: WorkspaceStore,
  tenantId: string,
  task: StandaloneTask,
  userId: string,
): Promise<StandaloneTaskRole | undefined> {
  return (
    standaloneTaskRoleOf(task, userId) ??
    ((await store.standaloneTask.isTreeMember(tenantId, task.rootId, userId)) ? 'viewer' : undefined)
  );
}

/**
 * Thấy mọi tài liệu gắn Công việc khác: quản trị tenant, `workspace.project.admin` (như với tài liệu của mọi dự án)
 * và `workspace.manage` (người quản lý kho cấp đơn vị, nơi các tài liệu này nằm).
 *
 * Bản thân việc vẫn trả 404 cho họ nếu không liên quan; đây chỉ là quyền với tài liệu.
 */
export function seesAllTaskDocuments(
  actor: Pick<WorkspaceActor, 'isTenantAdmin' | 'canAdminProjects' | 'canManage'>,
): boolean {
  return seesAllProjects(actor) || actor.canManage;
}

/**
 * Người gọi được thấy tài liệu này, xét riêng theo Công việc khác.
 *
 * Tài liệu không gắn việc nào thì không bị hạn chế ở đây. Đã gắn thì phải xem được ít nhất một việc đã gắn, kể cả khi
 * tài liệu còn gắn nơi khác. Liên kết trỏ vào việc đã xoá coi như không xem được: thiếu dữ liệu thì đóng, không mở.
 */
export async function canSeeTaskDocument(
  store: WorkspaceStore,
  actor: WorkspaceActor,
  documentId: string,
): Promise<boolean> {
  if (seesAllTaskDocuments(actor)) return true;
  const links = await store.document.listLinks(actor.tenantId, documentId);
  const taskIds = links.filter((link) => link.entityType === 'standalone_task').map((link) => link.entityId);
  if (taskIds.length === 0) return true;
  for (const taskId of new Set(taskIds)) {
    const task = await store.standaloneTask.findById(actor.tenantId, taskId);
    if (task && (await standaloneTaskRoleFor(store, actor.tenantId, task, actor.userId))) return true;
  }
  return false;
}
