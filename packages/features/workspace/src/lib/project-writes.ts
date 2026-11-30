import type {
  CreateWorkItemRequest,
  UpdateProjectRequest,
  UpdateWorkItemRequest,
  WorkItem,
} from '@enterprise-platform/contracts-workspace';
import { mergeNewProjectMembers } from './project-tree.model';
import * as api from './workspace-api';

/**
 * Các bước ghi dùng chung cho trang chi tiết dự án và khung xem nhanh dự án, để hai nơi ghi cùng một cách.
 * Lỗi ném ra để form đang mở tự hiện ngay tại chỗ.
 */

/**
 * Thêm người ngoài dự án vào dự án (vai "member") trước khi giao việc, để server chấp nhận họ làm người phụ trách / cùng
 * làm. Không có ai thì không gọi gì.
 */
export async function addMembersBeforeAssign(
  projectId: string,
  addMemberUserIds: readonly string[] | undefined,
): Promise<void> {
  if (!addMemberUserIds || addMemberUserIds.length === 0) return;
  const existing = await api.listMembers(projectId);
  await api.setMembers(projectId, {
    members: mergeNewProjectMembers(
      existing.items,
      addMemberUserIds.map((userId) => ({ userId, role: 'member' as const })),
    ),
  });
}

/**
 * Tạo công việc trong dự án; chọn "Theo quy trình" thì gửi kèm quy trình — Workspace ghi yêu cầu và phát sự kiện, hồ sơ
 * do Quy trình tự mở rồi báo về.
 */
export async function createProjectWorkItem(
  projectId: string,
  input: Omit<CreateWorkItemRequest, 'projectId'>,
  procedureDefinitionId?: string,
  addMemberUserIds?: readonly string[],
): Promise<WorkItem> {
  await addMembersBeforeAssign(projectId, addMemberUserIds);
  return api.createWorkItem({ ...input, projectId, procedureDefinitionId });
}

/** Sửa công việc; người phụ trách mới ngoài dự án được thêm vào dự án trước, như khi tạo. */
export async function updateProjectWorkItem(
  projectId: string,
  workItemId: string,
  input: UpdateWorkItemRequest,
  addMemberUserIds?: readonly string[],
): Promise<void> {
  await addMembersBeforeAssign(projectId, addMemberUserIds);
  await api.updateWorkItem(workItemId, input);
}

/** Lưu form sửa dự án: thông tin chung, rồi giá trị hợp đồng (đi đường tài chính riêng) khi form có gửi. */
export async function saveProjectEdit(
  projectId: string,
  input: UpdateProjectRequest,
  contractValue?: number | null,
): Promise<void> {
  await api.updateProject(projectId, input);
  if (contractValue !== undefined) {
    await api.updateProjectFinance(projectId, { contractValue });
  }
}
