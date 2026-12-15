/**
 * Phạm vi xem dự án theo nhánh sơ đồ tổ chức (cấp ở màn Phân quyền, loại dữ liệu "Dự án và công việc").
 *
 * Người có phạm vi được XEM (vai `viewer`, thấy mọi công việc) các dự án do một đơn vị trong nhánh phụ trách; dự án chưa
 * gắn đơn vị thì xét đơn vị của chủ nhiệm. Không được sửa gì.
 */
export interface ProjectBranchScope {
  /** Đơn vị trong nhánh, đã gồm đơn vị con. */
  readonly unitIds: readonly string[];
  /** Tài khoản thuộc nhánh (để xét chủ nhiệm của dự án chưa gắn đơn vị). */
  readonly userIds: readonly string[];
}

export interface ProjectDataScopeReader {
  /** `null` khi người này không có phạm vi nhánh cho dự án (hoặc không đọc được: đóng lại, không mở rộng). */
  projectScope(tenantId: string, userId: string): Promise<ProjectBranchScope | null>;
  /**
   * Phạm vi nhánh cho Công việc ngoài dự án (khu vực `workspace.task`): việc do người trong nhánh giao, phụ trách hoặc
   * thực hiện. `null` khi không có (hoặc không đọc được). Vắng (test) = không có.
   */
  taskScope?(tenantId: string, userId: string): Promise<ProjectBranchScope | null>;
}

/** Quyền của người xem dự án theo nhánh: chỉ xem, thấy mọi công việc. */
export const BRANCH_VIEW_PERMISSIONS = ['project.view_all', 'project.view_related', 'work_item.view_all_items'] as const;

/** Dự án thuộc nhánh: đơn vị phụ trách nằm trong nhánh; chưa gắn đơn vị thì chủ nhiệm thuộc nhánh. */
export function projectInBranch(
  project: { readonly orgUnitId?: string | null; readonly ownerUserId: string },
  scope: ProjectBranchScope,
): boolean {
  if (project.orgUnitId) return scope.unitIds.includes(project.orgUnitId);
  return scope.userIds.some((id) => id.toLowerCase() === project.ownerUserId.toLowerCase());
}
