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
  /** Chủ nhiệm (hoặc quản trị tenant / quản trị dự án, dù là thành viên vai khác) của dự án chưa lưu trữ: huỷ dự án, huỷ hiệu lực việc, chuyển chủ nhiệm. */
  readonly canOwn: boolean;
  /**
   * Server đã tính sẵn quyền huỷ/xoá dự án (`myCanCancel`, đã gồm quyền huỷ dự án của tenant) và dự án chưa lưu trữ;
   * `undefined` khi server cũ chưa trả — khi đó nơi gọi tự kết hợp `canOwn` với cờ quyền của tenant.
   */
  readonly canCancel?: boolean;
}

/**
 * Có phải người mang thẩm quyền chủ nhiệm không. Ưu tiên cờ do server tính (`myCanOwn`); server cũ chưa trả thì suy ra:
 * chủ nhiệm, không có vai (quản trị tenant ngoài dự án), hoặc giữ đủ mọi quyền dự án — dấu hiệu quản trị tenant / quản trị dự án
 * đang làm thành viên vai khác (server cấp đủ quyền cho họ).
 */
function holdsOwnerAuthority(
  project: Pick<ProjectSummary, 'myRole' | 'myCanOwn'> | undefined,
  granted: ReadonlySet<ProjectPermission>,
): boolean {
  if (project?.myCanOwn !== undefined) return project.myCanOwn;
  const role = project?.myRole;
  return !role || role === 'owner' || PROJECT_PERMISSIONS.every((permission) => granted.has(permission));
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
  project: Pick<ProjectSummary, 'myRole' | 'myPermissions' | 'archivedAt' | 'myCanOwn' | 'myCanCancel'> | undefined,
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
    canOwn: !archived && holdsOwnerAuthority(project, granted),
    canCancel: project?.myCanCancel === undefined ? undefined : !archived && project.myCanCancel,
  };
}

/**
 * Mục "Huỷ dự án" và "Xoá dự án" của menu dự án. "Huỷ dự án" luôn hiện, khoá khi không đủ quyền. "Xoá dự án" chỉ hiện với người
 * được huỷ/xoá; dự án chưa huỷ thì khoá kèm lý do để người dùng biết phải huỷ trước (server kiểm lại và chặn khi còn dữ liệu liên kết).
 */
export function projectLifecycleActions(
  canCancelProject: boolean,
  status: ProjectSummary['status'] | undefined,
): ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly danger: true;
  readonly disabled: boolean | string;
  readonly separatorBefore?: boolean;
}> {
  return [
    { id: 'cancel-project', label: 'Huỷ dự án', danger: true, disabled: !canCancelProject, separatorBefore: true },
    ...(canCancelProject
      ? [
          {
            id: 'delete-project',
            label: 'Xoá dự án',
            danger: true as const,
            disabled: status === 'cancelled' ? false : 'Hãy huỷ dự án trước',
          },
        ]
      : []),
  ];
}
