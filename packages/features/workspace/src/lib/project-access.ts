import {
  DEFAULT_ROLE_PERMISSIONS,
  PROJECT_PERMISSIONS,
  type ProjectPermission,
  type ProjectRole,
  type ProjectSummary,
  type SystemProjectRole,
} from '@enterprise-platform/contracts-workspace';

/** Những gì người đang xem làm được với một dự án, suy từ vai trò và quyền server trả về. */
export interface ProjectAccess {
  /** Vai trò trong dự án; rỗng chỉ xảy ra với quản trị viên tenant (người ngoài đã nhận 403 từ lời gọi chi tiết). */
  readonly role?: ProjectRole;
  readonly archived: boolean;
  /** Quyền được cấp, chưa tính lưu trữ. */
  readonly granted: ReadonlySet<ProjectPermission>;
  /** Quyền đang có hiệu lực: dự án đã lưu trữ chỉ xem nên không còn quyền ghi nào. */
  readonly permissions: ReadonlySet<ProjectPermission>;
  readonly canUnarchive: boolean;
  readonly canWrite: boolean;
  readonly canManage: boolean;
  readonly canCancelItem: boolean;
  readonly canDeleteItem: boolean;
  readonly canChangeStatus: boolean;
  readonly canManageMembers: boolean;
  /** Chủ nhiệm (hoặc quản trị tenant) của dự án chưa lưu trữ: huỷ dự án, huỷ hiệu lực việc, chuyển chủ nhiệm. */
  readonly canOwn: boolean;
}

/**
 * Quyền đã cấp theo vai. Server bản cũ chưa trả `myPermissions` thì dùng quyền mặc định của vai hệ thống; chưa có dự án
 * (đang tải) hay không có vai (quản trị tenant) thì coi như đủ quyền, server vẫn kiểm lại.
 */
export function grantedProjectPermissions(
  myPermissions: readonly ProjectPermission[] | undefined,
  role: ProjectRole | undefined,
): ReadonlySet<ProjectPermission> {
  const given =
    myPermissions ??
    (role
      ? ((DEFAULT_ROLE_PERMISSIONS[role as SystemProjectRole] as readonly ProjectPermission[] | undefined) ?? [])
      : PROJECT_PERMISSIONS);
  return new Set(given);
}

/** Các cờ quyền của trang dự án và khung xem nhanh; `granted` truyền sẵn được để giữ nguyên tham chiếu giữa các lần vẽ. */
export function projectAccess(
  project: Pick<ProjectSummary, 'myRole' | 'myPermissions' | 'archivedAt'> | undefined,
  granted: ReadonlySet<ProjectPermission> = grantedProjectPermissions(project?.myPermissions, project?.myRole),
): ProjectAccess {
  const role = project?.myRole;
  const archived = Boolean(project?.archivedAt);
  const permissions: ReadonlySet<ProjectPermission> = archived ? new Set<ProjectPermission>() : granted;
  return {
    role,
    archived,
    granted,
    permissions,
    canUnarchive: archived && granted.has('project.update_status'),
    canWrite: permissions.has('project.update_all') || permissions.has('project.update_related'),
    canManage: permissions.has('project.update_all'),
    canCancelItem: permissions.has('work_item.cancel'),
    // Xoá hẳn cần giữ vai có quyền xoá trong dự án — quản trị tenant không đi tắt.
    canDeleteItem: Boolean(role) && permissions.has('work_item.delete'),
    canChangeStatus: permissions.has('project.update_status'),
    canManageMembers: permissions.has('project.manage_members'),
    canOwn: (role === 'owner' || !role) && !archived,
  };
}
