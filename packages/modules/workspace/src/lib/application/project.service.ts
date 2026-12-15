import {
  BRANCH_VIEW_PERMISSIONS,
  projectInBranch,
  type ProjectBranchScope,
  type ProjectDataScopeReader,
} from './project-data-scope.port.js';
import { Logger } from '@nestjs/common';
import {
  AUTO_PROJECT_NOTIFY_MAX,
  type AutoProjectUnit,
  type AutoProjectUnitsPreview,
  type AutoProjectUser,
  CLOSED_WORK_ITEM_STATUSES,
  DEFAULT_CHAT_ON_ARCHIVED_POLICY,
  DEFAULT_PROJECT_TASK_TITLES,
  DEFAULT_REOPEN_PROJECT_POLICY,
  DEFAULT_ROLE_PERMISSIONS,
  isSelectableProjectStatus,
  WORKSPACE_CODE_MAX_LENGTH,
  WORKSPACE_LAUNCH_URL,
  PROJECT_PERMISSION_LABELS,
  ALL_PROJECT_PERMISSIONS,
  PROJECT_OPTIONAL_PERMISSIONS,
  PROJECT_PERMISSIONS,
  PROJECT_ROLES,
  PROJECT_STATUSES,
  CHAT_ON_ARCHIVED_POLICIES,
  REOPEN_PROJECT_POLICIES,
  SELECTABLE_PROJECT_PROGRESS_METHODS,
  DEFAULT_PROJECT_PROGRESS_METHOD,
  PROGRESS_REPORT_COMPLETE_STATUSES,
  PROCEDURE_LINK_OPTIONS,
  type ProcedureLinkSettings,
  type ProjectProgressMethod,
  type ChatOnArchivedPolicy,
  type CreateProjectRequest,
  type Paged,
  type Project,
  type ProjectArchiveSettings,
  type ProjectMember,
  type ProjectPermission,
  type ProjectRole,
  type ProjectStatus,
  type ProjectSummary,
  type ProjectTypeOption,
  type ReopenProjectPolicy,
  type SaveProjectArchiveSettingsRequest,
  type SetProjectMembersRequest,
  type SystemProjectRole,
  type UpdateProjectRequest,
  type WorkItemStatus,
} from '@enterprise-platform/contracts-workspace';
import { recordWorkspaceAudit } from './workspace-audit.js';
import {
  ProjectArchivedError,
  ProjectCodeConflictError,
  ProjectForbiddenError,
  ProjectHasOpenWorkItemsError,
  ProjectNotFoundError,
  ProjectPermissionForbiddenError,
  ProjectRoleForbiddenError,
  WorkspaceActionForbiddenError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import { projectProgress } from '../domain/progress.rules.js';
import { cleanTaskTitles } from '../domain/project-template.rules.js';
import { timezoneOf, todayKey } from '../domain/tenant-time.js';
import type { DirectoryService } from './directory.service.js';
import {
  PROGRESS_REPORT_KEY,
  loadProgressReportSettings,
  type ProgressReportSettings,
} from './progress-report-settings.js';
import {
  PROCEDURE_LINK_FIELD_LABELS,
  PROCEDURE_LINK_KEY,
  loadProcedureLinkSettings,
} from './procedure-link-settings.js';
import type { ProjectCodeService } from './project-code.service.js';
import type { ProjectGroupService } from './project-group.service.js';
import {
  AUTO_PROJECT_UNITS_KEY,
  cleanAutoProjectUnits,
  cleanAutoProjectUsers,
  loadAutoProjectConfig,
  planAutoMembers,
  previewAutoMembers,
} from './project-auto-units.js';
import type { ProjectRoleService } from './project-role.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';
import type { TenantLimitsGate } from './tenant-limits.port.js';

const logger = new Logger('ProjectService');
const DEFAULT_PAGE_SIZE = 30;
/**
 * Trần số dòng mỗi trang của `GET /projects` (khớp `PROJECT_LIST_MAX_PAGE_SIZE` ở workspace-api.ts phía trình duyệt).
 * Màn "Dự án" cần đủ mọi dự án người dùng thấy (lọc, gom nhóm ở trình duyệt): trang lớn để 1000 dự án chỉ còn vài
 * lượt gọi; vẫn có trần để một request không kéo cả bảng. Vai trò, số liệu, giá trị HĐ đều lấy theo lô nên chi phí mỗi
 * trang gần như không tăng theo số dòng.
 */
export const MAX_PAGE_SIZE = 500;

/** Khoá của tuỳ chọn "tự đóng hồ sơ" trong `workspace_settings`. Mặc định tắt. */
const AUTO_ARCHIVE_KEY = 'project_auto_archive';
/** Khoá cách xử lý dự án đã Hoàn thành khi có công việc được hoàn tác. Mặc định `reactivate`. */
const REOPEN_PROJECT_KEY = 'project_reopen_policy';
/** Khoá cách xử lý trao đổi (chat) của dự án đã lưu trữ. Mặc định `block`. */
const CHAT_ARCHIVED_KEY = 'project_chat_on_archived';
/** Khoá mẫu công việc tạo sẵn khi tạo dự án: `{ enabled, titles }`. Mặc định tắt, kèm mẫu gợi ý. */
const DEFAULT_TASKS_KEY = 'project_default_tasks';
const DEFAULT_PROGRESS_METHOD_KEY = 'project_default_progress_method';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ngữ cảnh truy cập một dự án: vai trò thật trong dự án, kèm cờ override của
 * quản trị viên tenant.
 */
export interface ProjectAccess {
  readonly project: Project;
  /** Rỗng khi người gọi là tenant-admin mà không phải thành viên dự án. */
  readonly role?: ProjectRole;
  readonly isTenantAdmin: boolean;
  /** Có `workspace.project.admin`: bỏ hàng rào thành viên như quản trị tenant, nhưng chỉ trong dự án. */
  readonly canAdminProjects?: boolean;
  /**
   * Quyền của vai trò, đọc từ cấu hình vai trò của tenant. Vắng thì dùng quyền
   * mặc định của vai hệ thống.
   */
  readonly permissions?: readonly ProjectPermission[];
}

/** Phần của `ProjectAccess` quyết định quyền. */
type AccessGrant = Pick<
  ProjectAccess,
  'role' | 'isTenantAdmin' | 'canAdminProjects' | 'permissions'
>;

/** Bỏ hàng rào thành viên dự án: quản trị tenant hoặc người giữ `workspace.project.admin`. */
export function seesAllProjects(
  who: { readonly isTenantAdmin: boolean; readonly canAdminProjects?: boolean },
): boolean {
  return who.isTenantAdmin || who.canAdminProjects === true;
}

/**
 * Dự án đã lưu trữ chỉ xem. Gọi ngay sau khi kiểm quyền ở mọi đường ghi vào dự án (công việc, tài liệu, lịch,
 * thành viên, tài chính...). Chỉ `archive` / `unarchive` đứng ngoài luật này.
 */
export function assertProjectWritable(project: Pick<Project, 'code' | 'archivedAt'>): void {
  if (project.archivedAt) throw new ProjectArchivedError(project.code);
}

/** Quyền thật của thành viên (không tính cờ quản trị tenant). */
export function permissionsOf(access: AccessGrant): ReadonlySet<ProjectPermission> {
  if (!access.role) return new Set();
  // Chủ nhiệm luôn đủ quyền nền; quyền tuỳ chọn (mặc định tắt) chỉ có khi vai chủ nhiệm đã được tick.
  if (access.role === 'owner') {
    return new Set<ProjectPermission>([
      ...PROJECT_PERMISSIONS,
      ...(access.permissions ?? []).filter((permission) => PROJECT_OPTIONAL_PERMISSIONS.includes(permission as never)),
    ]);
  }
  if (access.permissions) return new Set(access.permissions);
  const defaults = DEFAULT_ROLE_PERMISSIONS[access.role as SystemProjectRole] as
    | readonly ProjectPermission[]
    | undefined;
  return new Set(defaults ?? []);
}

/** Người gọi có quyền này trong dự án không. Quản trị tenant và người giữ `workspace.project.admin` luôn có. */
export function hasProjectPermission(access: AccessGrant, permission: ProjectPermission): boolean {
  if (seesAllProjects(access)) return true;
  return permissionsOf(access).has(permission);
}

/**
 * Thấy MỌI công việc của dự án (không chỉ phần liên quan đến mình): quyền `project.view_all` hoặc quyền tuỳ chọn
 * `work_item.view_all_items`. Chỉ tính quyền THẬT của vai (quản trị tenant đã được `hasProjectPermission` cho qua ở nhánh đầu).
 */
export function canViewAllWorkItems(access: AccessGrant): boolean {
  return (
    hasProjectPermission(access, 'project.view_all') || permissionsOf(access).has('work_item.view_all_items')
  );
}

/** Như `hasProjectPermission` nhưng ném lỗi thay vì trả về boolean. */
export function requireProjectPermission(
  access: ProjectAccess,
  permission: ProjectPermission,
): void {
  if (!hasProjectPermission(access, permission)) {
    throw new ProjectPermissionForbiddenError(PROJECT_PERMISSION_LABELS[permission]);
  }
}

/** Danh sách quyền gửi xuống giao diện. */
export function effectivePermissions(access: AccessGrant): ProjectPermission[] {
  if (seesAllProjects(access)) return [...PROJECT_PERMISSIONS];
  const granted = permissionsOf(access);
  return ALL_PROJECT_PERMISSIONS.filter((permission) => granted.has(permission));
}

/**
 * Được viết vào kênh trao đổi của dự án (nhắn, trả lời, thả cảm xúc, ghim): từ vai `member` trở lên, HOẶC giữ quyền tuỳ chọn
 * `work_item.view_all_items` ("đã được xem hết thì được trao đổi"). Người ngoài dự án và `viewer` thuần xem vẫn không viết được.
 */
export function requireChatWriter(access: ProjectAccess): void {
  if (permissionsOf(access).has('work_item.view_all_items') && !seesAllProjects(access) && access.role) return;
  requireProjectRole(access, 'member');
}

/**
 * Người gọi có ít nhất mức thẩm quyền `minimum` trong dự án hay không.
 *
 * Vai trò do tenant tự định nghĩa nên mức thẩm quyền suy ra từ quyền của vai:
 * - `viewer`: là thành viên;
 * - `member`: được cập nhật (toàn bộ hoặc phần liên quan);
 * - `manager`: được cập nhật toàn bộ dự án;
 * - `owner`: là chủ nhiệm.
 *
 * Để ngoài lớp để `WorkItemService` dùng lại mà không phải phụ thuộc vào
 * instance của `ProjectService`.
 */
export function hasProjectRole(access: ProjectAccess, minimum: SystemProjectRole): boolean {
  if (seesAllProjects(access)) return true;
  if (!access.role) return false;
  const granted = permissionsOf(access);
  switch (minimum) {
    case 'viewer':
      return true;
    case 'member':
      return granted.has('project.update_all') || granted.has('project.update_related');
    case 'manager':
      return granted.has('project.update_all');
    case 'owner':
      return access.role === 'owner';
    default:
      return false;
  }
}

/**
 * Năng lực cấp chủ nhiệm của người gọi, tính cùng luật với `requireProjectRole(access, 'owner')` và với điều kiện huỷ /
 * xoá dự án, để giao diện không phải đoán từ vai trò (quản trị làm thành viên vai khác vẫn được).
 * - `myCanOwn`: chủ nhiệm, hoặc quản trị tenant / quản trị dự án; mở "Chuyển chủ nhiệm" và huỷ hiệu lực việc.
 * - `myCanCancel`: `myCanOwn` cộng quyền huỷ dự án; mở "Huỷ dự án" và "Xoá dự án".
 */
export function ownerCapabilities(
  actor: { readonly isTenantAdmin: boolean; readonly canAdminProjects?: boolean; readonly canCancelProjects?: boolean },
  role: ProjectRole | undefined,
): { readonly myCanOwn: boolean; readonly myCanCancel: boolean } {
  const myCanOwn = seesAllProjects(actor) || role === 'owner';
  return { myCanOwn, myCanCancel: myCanOwn && (actor.isTenantAdmin || actor.canCancelProjects === true) };
}

/** Như `hasProjectRole` nhưng ném lỗi thay vì trả về boolean. */
export function requireProjectRole(access: ProjectAccess, minimum: SystemProjectRole): void {
  if (!hasProjectRole(access, minimum)) throw new ProjectRoleForbiddenError(minimum);
}

export class ProjectService {
  /**
   * `directory` để trống thì bỏ qua bước đối chiếu danh bạ — dùng trong test
   * chỉ quan tâm quy tắc vai trò.
   */
  constructor(
    private readonly store: WorkspaceStore,
    private readonly directory?: DirectoryService,
    /** Để trống thì dùng quyền mặc định của bốn vai hệ thống (test). */
    private readonly roles?: ProjectRoleService,
    /** Danh mục nhóm dự án. Để trống thì nhận tên nhóm tự do (test). */
    private readonly groups?: ProjectGroupService,
    /** Quy tắc sinh mã dự án. Để trống thì dùng mã người gọi gửi lên (test). */
    private readonly codes?: ProjectCodeService,
    /** Hạn mức theo gói (`projects_total`, `projects_month`), hỏi Platform trước khi ghi. Để trống thì không chặn (test, worker). */
    private readonly tenantLimits?: TenantLimitsGate,
    /** Phạm vi xem dự án theo nhánh sơ đồ tổ chức. Để trống thì không có (test, worker). */
    private readonly dataScopes?: ProjectDataScopeReader,
  ) {}

  /** Phạm vi nhánh của người gọi; không hỏi khi người gọi đã thấy mọi dự án. */
  async branchOf(actor: WorkspaceActor): Promise<ProjectBranchScope | null> {
    if (seesAllProjects(actor) || !this.dataScopes) return null;
    return this.dataScopes.projectScope(actor.tenantId, actor.userId);
  }

  /**
   * Hỏi hạn mức dự án TRƯỚC khi ghi. `projects_total` đếm dự án chưa xoá, chưa huỷ; `projects_month` đếm dự án tạo trong
   * tháng (kể cả đã xoá). Tạo dự án mới tính cả hai; đưa một dự án đã huỷ/đã xoá trở lại chỉ tính `projects_total`.
   */
  private async assertProjectLimits(tenantId: string, resources: readonly ('projects_total' | 'projects_month')[]): Promise<void> {
    for (const resourceKey of resources) await this.tenantLimits?.assertWithinLimit(tenantId, resourceKey);
  }

  /** Khôi phục từ Thùng rác: dự án đang bị huỷ thì không chiếm thêm suất `projects_total` (chưa từng được đếm). */
  async assertCanRestore(tenantId: string, project: Pick<Project, 'status'>): Promise<void> {
    if (project.status !== 'cancelled') await this.assertProjectLimits(tenantId, ['projects_total']);
  }

  /**
   * Phân giải quyền truy cập một dự án; dùng chung cho mọi endpoint chạm vào
   * dự án đó.
   *
   * Không phải thành viên và không phải quản trị viên thì nhận `403`, KHÔNG
   * phải `404`: dự án có thật, chỉ là không được xem. Ngược lại dự án không
   * tồn tại thì `404` — hai tình huống khác nhau, đừng trộn.
   */
  async access(actor: WorkspaceActor, projectId: string): Promise<ProjectAccess> {
    const project = await this.store.project.findById(actor.tenantId, projectId);
    if (!project) throw new ProjectNotFoundError(projectId);

    const role = await this.store.member.roleOf(actor.tenantId, projectId, actor.userId);
    if (!role && !seesAllProjects(actor)) {
      // Không là thành viên nhưng dự án thuộc nhánh được cấp: chỉ xem (vai viewer, thấy mọi công việc).
      const branch = await this.branchOf(actor);
      if (!branch || !projectInBranch(project, branch)) throw new ProjectForbiddenError();
      return {
        project,
        role: 'viewer',
        isTenantAdmin: actor.isTenantAdmin,
        canAdminProjects: false,
        permissions: [...BRANCH_VIEW_PERMISSIONS],
      };
    }

    const permissions =
      role && this.roles ? await this.roles.permissionsOf(actor.tenantId, role) : undefined;
    return {
      project,
      role,
      isTenantAdmin: actor.isTenantAdmin,
      canAdminProjects: actor.canAdminProjects === true,
      permissions,
    };
  }

  async list(
    actor: WorkspaceActor,
    query: {
      readonly search?: string;
      readonly status?: string;
      readonly projectType?: string;
      /** `only` | `exclude`; giá trị khác hoặc vắng là mọi dự án. */
      readonly archived?: string;
      readonly page?: number | string;
      readonly pageSize?: number | string;
    },
  ): Promise<Paged<ProjectSummary>> {
    const page = Math.max(Math.trunc(Number(query.page) || 1), 1);
    const pageSize = Math.min(
      Math.max(Math.trunc(Number(query.pageSize) || DEFAULT_PAGE_SIZE), 1),
      MAX_PAGE_SIZE,
    );

    const branch = await this.branchOf(actor);
    const { items, total } = await this.store.project.list(actor.tenantId, {
      // Quản trị viên tenant và người giữ `workspace.project.admin` bỏ hàng rào thành viên, thấy toàn bộ dự án.
      userId: seesAllProjects(actor) ? undefined : actor.userId,
      branch: branch ?? undefined,
      search: query.search?.trim() || undefined,
      status: parseStatus(query.status),
      projectType: query.projectType?.trim() || undefined,
      archived:
        query.archived === 'only' || query.archived === 'exclude' ? query.archived : undefined,
      page,
      pageSize,
    });

    // Số liệu tổng hợp và vai trò lấy theo lô cho cả trang, không lặp từng dòng; hai truy vấn độc lập nên chạy song song.
    const ids = items.map((project) => project.id);
    const today = todayKey(timezoneOf(actor.tenantId));
    const [rollups, myRoles] = await Promise.all([
      this.store.project.rollup(actor.tenantId, ids, today),
      this.rolesOf(actor, ids),
    ]);
    // Dự án chỉ thấy nhờ phạm vi nhánh: vai viewer, chỉ xem.
    if (branch)
      for (const project of items)
        if (!myRoles.has(project.id) && projectInBranch(project, branch))
          myRoles.set(project.id, { role: 'viewer', permissions: [...BRANCH_VIEW_PERMISSIONS] });
    const byProject = new Map(rollups.map((entry) => [entry.projectId, entry]));

    return {
      items: items.map((project) => ({
        ...project,
        totalItems: byProject.get(project.id)?.totalItems ?? 0,
        closedItems: byProject.get(project.id)?.closedItems ?? 0,
        overdueItems: byProject.get(project.id)?.overdueItems ?? 0,
        myRole: myRoles.get(project.id)?.role,
        myPermissions: myRoles.get(project.id)?.permissions,
        ...ownerCapabilities(actor, myRoles.get(project.id)?.role),
        launchUrl: `${WORKSPACE_LAUNCH_URL}?project=${project.id}#projects`,
      })),
      total,
      page,
      pageSize,
    };
  }

  /** Nhóm dự án trong danh mục, kèm số dự án người gọi thấy được mỗi nhóm. */
  async types(actor: WorkspaceActor): Promise<readonly ProjectTypeOption[]> {
    return this.store.project.types(
      actor.tenantId,
      seesAllProjects(actor) ? undefined : actor.userId,
    );
  }

  async detail(actor: WorkspaceActor, projectId: string): Promise<ProjectSummary> {
    const access = await this.access(actor, projectId);
    const [rollup] = await this.store.project.rollup(
      actor.tenantId,
      [projectId],
      todayKey(timezoneOf(actor.tenantId)),
    );
    return {
      ...access.project,
      totalItems: rollup?.totalItems ?? 0,
      closedItems: rollup?.closedItems ?? 0,
      overdueItems: rollup?.overdueItems ?? 0,
      myRole: access.role,
      myPermissions: effectivePermissions(access),
      ...ownerCapabilities(actor, access.role),
    };
  }

  async create(actor: WorkspaceActor, input: CreateProjectRequest): Promise<Project> {
    // Quyền tạo dự án riêng với quyền ghi công việc nói chung (`workspace.project.create`). Cờ vắng (lời gọi nội bộ, test)
    // thì không chặn; guard luôn đặt giá trị thật.
    if (!actor.isTenantAdmin && actor.canCreateProjects === false) {
      throw new WorkspaceActionForbiddenError('Bạn không có quyền tạo dự án.');
    }
    const name = requireText(input.name, 'Tên dự án', 180);
    assertDateOrder(input.startDate, input.endDate);
    const projectType = (await this.resolveGroup(actor, input.projectType)) ?? undefined;
    const orgUnitId = (await this.requireOrgUnit(actor, input.orgUnitId)) ?? undefined;
    const tagIds = await this.requireActiveTags(actor, input.tagIds);
    await this.assertProjectLimits(actor.tenantId, ['projects_total', 'projects_month']);

    // Mã do server sinh theo quy tắc ở Cài đặt; mã người gọi gửi lên bị bỏ qua. Số được cấp trong transaction tạo
    // dự án (xem store), nên không cần kiểm trùng trước.
    const progressMethod = await this.resolveCreateProgressMethod(actor.tenantId, input.progressMethod);
    if (this.codes) {
      const codeParts = await this.codes.partsFor(actor.tenantId, projectType);
      return this.store.project.create(actor.tenantId, actor.userId, {
        ...input,
        code: undefined,
        codeParts,
        progressMethod,
        name,
        projectType,
        orgUnitId,
        tagIds,
      });
    }

    const code = String(input.code ?? '').trim();
    if (!code) throw new WorkspaceValidationError('Mã dự án không được để trống.');
    if (code.length > WORKSPACE_CODE_MAX_LENGTH) {
      throw new WorkspaceValidationError(`Mã dự án dài tối đa ${WORKSPACE_CODE_MAX_LENGTH} ký tự.`);
    }
    // Kiểm tra trước để trả mã lỗi rõ ràng; UNIQUE trên cột `code` vẫn là chốt
    // chặn thật khi hai request vào cùng lúc.
    const existing = await this.store.project.findByCode(actor.tenantId, code);
    if (existing) throw new ProjectCodeConflictError(code);

    return this.store.project.create(actor.tenantId, actor.userId, {
      ...input,
      code,
      progressMethod,
      name,
      projectType,
      orgUnitId,
      tagIds,
    });
  }

  async update(
    actor: WorkspaceActor,
    projectId: string,
    input: UpdateProjectRequest,
  ): Promise<Project> {
    const access = await this.access(actor, projectId);
    assertProjectWritable(access.project);
    // Đổi trạng thái là quyền riêng; sửa các trường khác cần cập nhật toàn bộ dự án.
    const touchesOther = Object.entries(input ?? {}).some(
      ([key, value]) => key !== 'status' && value !== undefined,
    );
    if (input.status !== undefined) requireProjectPermission(access, 'project.update_status');
    if (touchesOther || input.status === undefined) requireProjectRole(access, 'manager');

    const patch: UpdateProjectRequest = { ...input };
    if (input.name !== undefined) {
      Object.assign(patch, { name: requireText(input.name, 'Tên dự án', 180) });
    }
    if (input.projectType !== undefined) {
      Object.assign(patch, { projectType: await this.resolveGroup(actor, input.projectType) });
    }
    if (input.orgUnitId !== undefined) {
      Object.assign(patch, { orgUnitId: await this.requireOrgUnit(actor, input.orgUnitId) });
    }
    if (input.tagIds !== undefined) {
      Object.assign(patch, { tagIds: await this.requireActiveTags(actor, input.tagIds) });
    }
    // Tiến độ dự án tự tính, không nhập tay nữa: bỏ giá trị bản giao diện cũ có thể còn gửi lên.
    delete (patch as { manualProgressPercent?: unknown }).manualProgressPercent;
    const changesMethod =
      input.progressMethod !== undefined && input.progressMethod !== access.project.progressMethod;
    if (input.progressMethod !== undefined) {
      const allowed =
        (SELECTABLE_PROJECT_PROGRESS_METHODS as readonly string[]).includes(input.progressMethod) ||
        input.progressMethod === access.project.progressMethod;
      if (!allowed) throw new WorkspaceValidationError('Cách tính tiến độ dự án không hợp lệ.');
    }
    if (input.status !== undefined && !parseStatus(input.status)) {
      throw new WorkspaceValidationError(`Trạng thái dự án "${input.status}" không hợp lệ.`);
    }
    // Đưa dự án đã huỷ về trạng thái làm việc là thêm một dự án đang có: tính vào `projects_total`.
    if (access.project.status === 'cancelled' && input.status !== undefined && input.status !== 'cancelled') {
      await this.assertProjectLimits(actor.tenantId, ['projects_total']);
    }
    // Đóng hồ sơ (chốt sổ) là bước một chiều: chặn khi dự án còn công việc chưa
    // đóng, kẻo tiến độ và báo cáo không còn khớp thực tế. Chỉ kiểm khi đang
    // CHUYỂN sang `completed` — sửa dự án đã hoàn thành (vd đổi mô tả) không kích.
    if (input.status === 'completed' && access.project.status !== 'completed') {
      const openItems = await this.store.workItem.openItemCount(actor.tenantId, projectId);
      if (openItems > 0) throw new ProjectHasOpenWorkItemsError();
    }
    // Đổi chủ nhiệm là thay người chịu trách nhiệm cuối cùng: chỉ chủ nhiệm
    // hiện tại hoặc quản trị viên tenant được làm.
    if (input.ownerUserId !== undefined) requireProjectRole(access, 'owner');

    assertDateOrder(
      input.startDate === undefined ? access.project.startDate : input.startDate,
      input.endDate === undefined ? access.project.endDate : input.endDate,
    );

    const updated = await this.store.project.update(actor.tenantId, projectId, patch, actor.userId);
    if (!changesMethod) return updated;
    // Đổi cách tính thì tính lại ngay, kẻo thanh tiến độ giữ số của cách cũ cho tới lần sửa công việc kế tiếp.
    const rows = await this.store.workItem.progressRows(actor.tenantId, projectId);
    const percent = projectProgress(
      rows.map((row) => ({ ...row, manualPercent: row.manualPercent })),
      updated.progressMethod,
    );
    await this.store.project.updateProgress(actor.tenantId, projectId, percent);
    return { ...updated, progressPercent: percent };
  }

  /** Cách tính của dự án mới: người tạo chọn thì theo đó (chỉ trong các cách chọn được), không thì theo cài đặt chung. */
  private async resolveCreateProgressMethod(
    tenantId: string,
    requested: unknown,
  ): Promise<ProjectProgressMethod> {
    if (requested === undefined || requested === null || requested === '') {
      return this.defaultProgressMethod(tenantId);
    }
    if (!(SELECTABLE_PROJECT_PROGRESS_METHODS as readonly string[]).includes(String(requested))) {
      throw new WorkspaceValidationError('Cách tính tiến độ dự án không hợp lệ.');
    }
    return requested as ProjectProgressMethod;
  }

  /** Cài đặt liên kết công việc với hồ sơ Quy trình; chưa cấu hình hay giá trị hỏng thì dùng mặc định. */
  procedureLinkSettings(tenantId: string): Promise<ProcedureLinkSettings> {
    return loadProcedureLinkSettings(this.store, tenantId);
  }

  /** Cài đặt báo cáo tiến độ công việc; chưa cấu hình hay giá trị hỏng thì dùng mặc định. */
  progressReportSettings(tenantId: string): Promise<ProgressReportSettings> {
    return loadProgressReportSettings(this.store, tenantId);
  }

  /** Cách tính tiến độ mặc định của tenant; chưa cấu hình hay giá trị hỏng thì dùng mặc định của hệ thống. */
  async defaultProgressMethod(tenantId: string): Promise<ProjectProgressMethod> {
    const value = (await this.store.settings.get(tenantId, DEFAULT_PROGRESS_METHOD_KEY)) as
      | { method?: unknown }
      | undefined;
    const method = String(value?.method ?? '');
    return (SELECTABLE_PROJECT_PROGRESS_METHODS as readonly string[]).includes(method)
      ? (method as ProjectProgressMethod)
      : DEFAULT_PROJECT_PROGRESS_METHOD;
  }

  /**
   * Phòng ban phụ trách phải là một đơn vị trên cây tổ chức (không phải chức danh). Rỗng là bỏ. Danh bạ không đọc
   * được thì không chặn.
   */
  private async requireOrgUnit(actor: WorkspaceActor, value: unknown): Promise<string | null> {
    const id = String(value ?? '').trim();
    if (!id) return null;
    if (!UUID.test(id)) throw new WorkspaceValidationError('Phòng ban phụ trách không hợp lệ.');
    const known = await this.directory?.isOrgUnit(actor.tenantId, id);
    if (known === false) {
      throw new WorkspaceValidationError('Phòng ban phụ trách không có trong cây tổ chức.');
    }
    return id;
  }

  /** Nhóm của dự án phải có trong danh mục; `null` là gỡ khỏi nhóm. */
  private async resolveGroup(actor: WorkspaceActor, value: unknown): Promise<string | null> {
    return this.groups ? this.groups.resolve(actor.tenantId, value) : cleanType(value);
  }

  /** Chỉ gắn được nhãn đang dùng; id lạ hay nhãn đã ẩn bị từ chối. */
  private async requireActiveTags(
    actor: WorkspaceActor,
    tagIds: readonly string[] | undefined,
  ): Promise<string[]> {
    const ids = [...new Set((tagIds ?? []).map(String))];
    if (ids.length === 0) return [];
    if (ids.some((id) => !UUID.test(id))) {
      throw new WorkspaceValidationError('Có nhãn không tồn tại hoặc đã ngừng dùng.');
    }
    const tags = await this.store.tag.findByIds(actor.tenantId, ids);
    const active = new Set(tags.filter((tag) => tag.isActive).map((tag) => tag.id));
    if (ids.some((id) => !active.has(id))) {
      throw new WorkspaceValidationError('Có nhãn không tồn tại hoặc đã ngừng dùng.');
    }
    return ids;
  }

  /**
   * Mở lưu trữ: dự án đã hoàn thành về lại "Đang chạy" để thêm công việc; dấu lưu trữ tự bỏ theo trạng
   * thái. Cùng quyền với đổi trạng thái dự án.
   */
  /**
   * Đóng hồ sơ thủ công: đưa dự án vào Lưu trữ, GIỮ NGUYÊN trạng thái. Đóng được cả khi còn công việc chưa xong —
   * người có quyền tự quyết; tự đóng khi mọi việc đã xong là tuỳ chọn riêng ở Cài đặt (`autoArchiveIfDone`).
   */
  async archive(actor: WorkspaceActor, projectId: string): Promise<Project> {
    const access = await this.access(actor, projectId);
    requireProjectPermission(access, 'project.update_status');
    if (access.project.archivedAt) {
      throw new WorkspaceValidationError('Dự án này đã nằm trong lưu trữ.');
    }
    return this.store.project.setArchived(actor.tenantId, projectId, true);
  }

  /** Cài đặt đóng hồ sơ: ai cũng đọc được, quản trị (canManage hoặc quản trị tenant) sửa. */
  async archiveSettings(actor: WorkspaceActor): Promise<ProjectArchiveSettings> {
    const canEdit = actor.canManage || actor.isTenantAdmin;
    const auto = await loadAutoProjectConfig(this.store, actor.tenantId);
    return {
      autoArchive: await this.autoArchiveEnabled(actor.tenantId),
      reopenProject: await this.reopenProjectPolicy(actor.tenantId),
      chatOnArchived: await this.chatOnArchivedPolicy(actor.tenantId),
      ...(await this.defaultTaskSettings(actor.tenantId)),
      defaultProgressMethod: await this.defaultProgressMethod(actor.tenantId),
      ...progressReportSettingsView(await this.progressReportSettings(actor.tenantId)),
      procedureLink: await this.procedureLinkSettings(actor.tenantId),
      // Người xem thường chỉ cần biết sẽ tự thêm phòng ban nào và bao nhiêu người cụ thể: danh sách người và người bị loại chỉ trả cho người sửa được.
      autoProjectUnits: canEdit
        ? auto.units
        : auto.units.map(({ unitId, projectRoleId, includeChildren }) => ({ unitId, projectRoleId, includeChildren })),
      autoProjectUsers: canEdit ? auto.users : [],
      autoProjectUserCount: auto.users.length,
      canEdit,
    };
  }

  /** Lưu từng phần: trường nào gửi lên thì đổi, trường vắng giữ nguyên. */
  async saveArchiveSettings(
    actor: WorkspaceActor,
    input: SaveProjectArchiveSettingsRequest,
  ): Promise<ProjectArchiveSettings> {
    if (!(actor.canManage || actor.isTenantAdmin)) throw new ProjectForbiddenError();
    if (
      input?.autoArchive === undefined &&
      input?.reopenProject === undefined &&
      input?.chatOnArchived === undefined &&
      input?.defaultTasksEnabled === undefined &&
      input?.defaultTaskTitles === undefined &&
      input?.defaultProgressMethod === undefined &&
      input?.progressReportCompleteStatus === undefined &&
      input?.progressReportRequireDescription === undefined &&
      input?.progressReportStartsWork === undefined &&
      input?.autoProjectUnits === undefined &&
      input?.autoProjectUsers === undefined &&
      input?.procedureLink === undefined
    ) {
      throw new WorkspaceValidationError('Không có cài đặt nào để lưu.');
    }
    if (input.autoArchive !== undefined) {
      if (typeof input.autoArchive !== 'boolean') {
        throw new WorkspaceValidationError('Chọn Có hoặc Không cho "Tự đóng hồ sơ".');
      }
      await this.store.settings.set(
        actor.tenantId,
        AUTO_ARCHIVE_KEY,
        { enabled: input.autoArchive },
        actor.userId,
      );
    }
    if (input.reopenProject !== undefined) {
      if (!(REOPEN_PROJECT_POLICIES as readonly string[]).includes(input.reopenProject)) {
        throw new WorkspaceValidationError('Chọn cách xử lý dự án khi công việc được hoàn tác.');
      }
      await this.store.settings.set(
        actor.tenantId,
        REOPEN_PROJECT_KEY,
        { policy: input.reopenProject },
        actor.userId,
      );
    }
    if (input.chatOnArchived !== undefined) {
      if (!(CHAT_ON_ARCHIVED_POLICIES as readonly string[]).includes(input.chatOnArchived)) {
        throw new WorkspaceValidationError('Chọn chặn hay cho nhắn trong dự án đã lưu trữ.');
      }
      await this.store.settings.set(
        actor.tenantId,
        CHAT_ARCHIVED_KEY,
        { policy: input.chatOnArchived },
        actor.userId,
      );
    }
    if (
      input.progressReportCompleteStatus !== undefined ||
      input.progressReportRequireDescription !== undefined ||
      input.progressReportStartsWork !== undefined
    ) {
      if (
        input.progressReportCompleteStatus !== undefined &&
        !(PROGRESS_REPORT_COMPLETE_STATUSES as readonly string[]).includes(input.progressReportCompleteStatus)
      ) {
        throw new WorkspaceValidationError('Chọn trạng thái công việc chuyển sang khi báo hoàn thành.');
      }
      for (const [flag, label] of [
        [input.progressReportRequireDescription, 'Bắt buộc mô tả khi báo hoàn thành'],
        [input.progressReportStartsWork, 'Tự chuyển sang Đang làm khi báo tiến độ'],
      ] as const) {
        if (flag !== undefined && typeof flag !== 'boolean') {
          throw new WorkspaceValidationError(`Chọn Bật hoặc Tắt cho "${label}".`);
        }
      }
      const current = await this.progressReportSettings(actor.tenantId);
      await this.store.settings.set(
        actor.tenantId,
        PROGRESS_REPORT_KEY,
        {
          completeStatus: input.progressReportCompleteStatus ?? current.completeStatus,
          requireDescription: input.progressReportRequireDescription ?? current.requireDescription,
          startsWork: input.progressReportStartsWork ?? current.startsWork,
        },
        actor.userId,
      );
    }
    if (input.procedureLink !== undefined) {
      const patch = input.procedureLink as Record<string, unknown> | null;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new WorkspaceValidationError('Cài đặt liên kết Quy trình không hợp lệ.');
      }
      const changes: Record<string, string> = {};
      for (const [field, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        const options = (PROCEDURE_LINK_OPTIONS as Record<string, readonly string[]>)[field];
        if (!options) throw new WorkspaceValidationError(`Cài đặt liên kết Quy trình không có mục "${field}".`);
        if (typeof value !== 'string' || !options.includes(value)) {
          throw new WorkspaceValidationError(
            `Chọn giá trị hợp lệ cho "${PROCEDURE_LINK_FIELD_LABELS[field as keyof ProcedureLinkSettings]}".`,
          );
        }
        changes[field] = value;
      }
      const current = await this.procedureLinkSettings(actor.tenantId);
      // Các cài đặt `engine*` quyết định ai được huỷ hiệu lực, xoá, đổi quy trình hồ sơ bên Quy trình. Người giữ
      // `workspace.manage` hoặc `procedure.definition.manage` (hoặc quản trị tenant) đổi được như trước; cờ
      // `canManageProcedureLink` do guard tính. Chỉ chặn khi giá trị THẬT SỰ đổi (gửi lại giá trị cũ thì qua).
      const engineChanged = Object.entries(changes).some(
        ([field, value]) => field.startsWith('engine') && current[field as keyof ProcedureLinkSettings] !== value,
      );
      if (engineChanged && !actor.isTenantAdmin && actor.canManageProcedureLink === false) {
        throw new WorkspaceActionForbiddenError(
          'Đổi người được huỷ hiệu lực, xoá hay đổi quy trình của hồ sơ cần quyền quản trị Workspace hoặc thiết kế quy trình.',
        );
      }
      await this.store.settings.set(
        actor.tenantId,
        PROCEDURE_LINK_KEY,
        { ...current, ...changes },
        actor.userId,
      );
    }
    if (input.autoProjectUnits !== undefined || input.autoProjectUsers !== undefined) {
      const current = await loadAutoProjectConfig(this.store, actor.tenantId);
      const units = input.autoProjectUnits === undefined ? current.units : cleanAutoProjectUnits(input.autoProjectUnits);
      const users = input.autoProjectUsers === undefined ? current.users : cleanAutoProjectUsers(input.autoProjectUsers);
      if (input.autoProjectUnits !== undefined) await this.assertAutoUnitsExist(actor.tenantId, units);
      if (input.autoProjectUsers !== undefined) await this.assertAutoUsersValid(actor.tenantId, users, current.users);
      await this.store.settings.set(
        actor.tenantId,
        AUTO_PROJECT_UNITS_KEY,
        { units, ...(users.length > 0 ? { users } : {}) },
        actor.userId,
      );
    }
    if (input.defaultProgressMethod !== undefined) {
      if (!(SELECTABLE_PROJECT_PROGRESS_METHODS as readonly string[]).includes(input.defaultProgressMethod)) {
        throw new WorkspaceValidationError('Chọn cách tính tiến độ mặc định cho dự án mới.');
      }
      await this.store.settings.set(
        actor.tenantId,
        DEFAULT_PROGRESS_METHOD_KEY,
        { method: input.defaultProgressMethod },
        actor.userId,
      );
    }
    if (input.defaultTasksEnabled !== undefined || input.defaultTaskTitles !== undefined) {
      if (input.defaultTasksEnabled !== undefined && typeof input.defaultTasksEnabled !== 'boolean') {
        throw new WorkspaceValidationError('Chọn Bật hoặc Tắt cho "Tạo sẵn công việc khi tạo dự án".');
      }
      const current = await this.defaultTaskSettings(actor.tenantId);
      await this.store.settings.set(
        actor.tenantId,
        DEFAULT_TASKS_KEY,
        {
          enabled: input.defaultTasksEnabled ?? current.defaultTasksEnabled,
          titles:
            input.defaultTaskTitles === undefined ? [...current.defaultTaskTitles] : cleanTaskTitles(input.defaultTaskTitles),
        },
        actor.userId,
      );
    }
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'settings.archive.save',
      entityType: 'settings',
      entityId: 'project-archive-settings',
      summary: { input },
    });
    return this.archiveSettings(actor);
  }

  /** Phòng ban phải có trong cây tổ chức (khi đọc được danh bạ) và vai phải có trong "Vai trò trong dự án" của tenant. */
  private async assertAutoUnitsExist(tenantId: string, units: readonly AutoProjectUnit[]): Promise<void> {
    for (const unit of units) {
      const known = await this.directory?.isOrgUnit(tenantId, unit.unitId);
      if (known === false) throw new WorkspaceValidationError('Có phòng ban không còn trong cây tổ chức.');
      const roleOk = this.roles
        ? await this.roles.exists(tenantId, unit.projectRoleId)
        : (PROJECT_ROLES as readonly string[]).includes(unit.projectRoleId);
      if (!roleOk) throw new WorkspaceValidationError(`Vai trò "${unit.projectRoleId}" không hợp lệ.`);
    }
  }

  /**
   * Nhân viên cụ thể: vai phải có trong "Vai trò trong dự án" của tenant, người phải còn trong danh bạ (đang làm việc, có
   * tài khoản). Chỉ kiểm người MỚI thêm vào danh sách (người đã lưu từ trước mà nay đã nghỉ không chặn việc lưu thay đổi
   * khác; khi tạo dự án họ bị bỏ qua). Danh bạ không đọc được thì không chặn, như với phòng ban.
   */
  private async assertAutoUsersValid(
    tenantId: string,
    users: readonly AutoProjectUser[],
    saved: readonly AutoProjectUser[],
  ): Promise<void> {
    for (const user of users) {
      const roleOk = this.roles
        ? await this.roles.exists(tenantId, user.projectRoleId)
        : (PROJECT_ROLES as readonly string[]).includes(user.projectRoleId);
      if (!roleOk) throw new WorkspaceValidationError(`Vai trò "${user.projectRoleId}" không hợp lệ.`);
    }
    const known = new Set(saved.map((user) => user.userId));
    const fresh = users.map((user) => user.userId).filter((userId) => !known.has(userId));
    const unknown = await this.directory?.unknownUserIds(tenantId, fresh);
    if (unknown && unknown.length > 0) {
      throw new WorkspaceValidationError(
        'Có nhân viên không còn làm việc hoặc chưa có tài khoản nên không thể tự thêm vào dự án.',
      );
    }
  }

  /**
   * Phần dùng chung của thực thi và xem trước: bỏ phòng ban có vai đã xoá (hoặc là chủ nhiệm), chấm điểm vai theo số quyền.
   * `skipped` là lý do bỏ qua theo phòng ban.
   */
  private async resolveAutoUnitRoles(
    tenantId: string,
    configured: readonly AutoProjectUnit[],
    configuredUsers: readonly AutoProjectUser[] = [],
  ): Promise<{
    units: AutoProjectUnit[];
    users: AutoProjectUser[];
    weights: Map<string, number>;
    skipped: Map<string, string>;
    skippedUsers: Map<string, string>;
  }> {
    const units: AutoProjectUnit[] = [];
    const users: AutoProjectUser[] = [];
    const weights = new Map<string, number>();
    const skipped = new Map<string, string>();
    const skippedUsers = new Map<string, string>();
    const roleOk = async (role: string) =>
      role !== 'owner' &&
      (this.roles ? await this.roles.exists(tenantId, role) : (PROJECT_ROLES as readonly string[]).includes(role));
    for (const unit of configured) {
      if (!(await roleOk(unit.projectRoleId))) {
        logger.warn(`Bỏ qua phòng ban ${unit.unitId}: vai trò "${unit.projectRoleId}" không còn.`);
        skipped.set(unit.unitId, `vai trò "${unit.projectRoleId}" không còn hoặc không được dùng.`);
        continue;
      }
      units.push(unit);
      weights.set(
        unit.projectRoleId,
        this.roles ? (await this.roles.permissionsOf(tenantId, unit.projectRoleId)).length : 0,
      );
    }
    for (const user of configuredUsers) {
      if (!(await roleOk(user.projectRoleId))) {
        logger.warn(`Bỏ qua nhân viên ${user.userId}: vai trò "${user.projectRoleId}" không còn.`);
        skippedUsers.set(user.userId, `vai trò "${user.projectRoleId}" không còn hoặc không được dùng`);
        continue;
      }
      users.push(user);
    }
    return { units, users, weights, skipped, skippedUsers };
  }

  /**
   * Xem trước CHỈ ĐỌC cấu hình đang soạn (chưa lưu): ai sẽ được tự thêm, với vai nào. Dùng đúng `resolveAutoUnitRoles` và
   * `previewAutoMembers` (cùng `selectAutoMembers` với `applyAutoUnits`). Có danh sách người nên chỉ quản trị được xem.
   */
  async previewAutoUnits(actor: WorkspaceActor, input: unknown): Promise<AutoProjectUnitsPreview> {
    if (!(actor.canManage || actor.isTenantAdmin)) throw new ProjectForbiddenError();
    const body = input as { units?: unknown; users?: unknown } | undefined;
    const configured = cleanAutoProjectUnits(body?.units);
    const configuredUsers = body?.users === undefined ? [] : cleanAutoProjectUsers(body.users);
    if (configured.length === 0 && configuredUsers.length === 0) {
      return { units: [], uniqueTotal: 0, addedTotal: 0, truncated: false, truncatedCount: 0, cutMembers: [], warnings: [] };
    }
    const snapshot = this.directory ? await this.directory.list(actor) : undefined;
    if (!snapshot || snapshot.degraded || !snapshot.orgNodes) {
      return {
        units: [],
        uniqueTotal: 0,
        addedTotal: 0,
        truncated: false,
        truncatedCount: 0,
        cutMembers: [],
        warnings: ['Không đọc được danh bạ tổ chức lúc này nên chưa xem trước được.'],
        degraded: true,
      };
    }
    const { weights, skipped, skippedUsers } = await this.resolveAutoUnitRoles(
      actor.tenantId,
      configured,
      configuredUsers,
    );
    return previewAutoMembers(snapshot, configured, {
      rank: (role) => weights.get(role) ?? 0,
      unusable: skipped,
      users: configuredUsers,
      unusableUsers: skippedUsers,
    });
  }

  /**
   * Dự án vừa tạo: thêm nhân sự đang hoạt động của các phòng ban đã cấu hình (trừ người đã loại khỏi từng dòng) và các
   * nhân viên cụ thể (ảnh chụp lúc này, không theo dõi thay đổi phòng ban sau đó). Mỗi người một lần; vai cá nhân thắng vai
   * phòng ban. Không thêm trùng và không đổi vai người đã có (chủ nhiệm giữ nguyên). Trần
   * `AUTO_PROJECT_MEMBERS_MAX` người; thông báo "được thêm vào dự án" chỉ gửi khi không vượt `AUTO_PROJECT_NOTIFY_MAX`.
   * Chưa cấu hình thì không làm gì. Lỗi (danh bạ, DB) được nuốt và ghi log: không bao giờ làm hỏng việc tạo dự án.
   */
  async applyAutoUnits(
    actor: WorkspaceActor,
    project: Pick<Project, 'id' | 'code' | 'name'>,
  ): Promise<{ readonly added: number; readonly truncated: boolean } | undefined> {
    try {
      const config = await loadAutoProjectConfig(this.store, actor.tenantId);
      if ((config.units.length === 0 && config.users.length === 0) || !this.directory) return undefined;
      const snapshot = await this.directory.list(actor);
      if (snapshot.degraded || !snapshot.orgNodes) {
        logger.warn(`Không đọc được danh bạ tổ chức: bỏ qua tự thêm phòng ban cho dự án ${project.code}.`);
        return undefined;
      }
      const { units, users, weights } = await this.resolveAutoUnitRoles(actor.tenantId, config.units, config.users);
      const plan = planAutoMembers(snapshot, units, {
        skipUserIds: new Set([actor.userId]),
        rank: (role) => weights.get(role) ?? 0,
        users,
      });
      if (plan.truncated > 0) {
        logger.warn(
          `Dự án ${project.code}: phòng ban tự thêm có thêm ${plan.truncated} người vượt trần, đã cắt bớt.`,
        );
      }
      if (plan.members.length === 0) return undefined;
      const added = await this.store.member.addMissing(
        actor.tenantId,
        project.id,
        actor.userId,
        plan.members.map((member) => ({ userId: member.userId, role: member.role as ProjectRole })),
        plan.members.length <= AUTO_PROJECT_NOTIFY_MAX ? { code: project.code, name: project.name } : undefined,
      );
      return added.length > 0 ? { added: added.length, truncated: plan.truncated > 0 } : undefined;
    } catch (error) {
      logger.error(
        `Tự thêm phòng ban vào dự án ${project.code} lỗi: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  /** Mẫu công việc tạo sẵn của tenant: tắt và mẫu gợi ý khi chưa cấu hình. */
  async defaultTaskSettings(
    tenantId: string,
  ): Promise<{ defaultTasksEnabled: boolean; defaultTaskTitles: readonly string[] }> {
    const value = (await this.store.settings.get(tenantId, DEFAULT_TASKS_KEY)) as
      | { enabled?: unknown; titles?: unknown }
      | undefined;
    let titles: readonly string[] = DEFAULT_PROJECT_TASK_TITLES;
    if (Array.isArray(value?.titles)) {
      try {
        titles = cleanTaskTitles(value?.titles);
      } catch {
        // Giá trị lưu hỏng thì quay về mẫu gợi ý, không để cả màn tạo dự án lỗi.
        titles = DEFAULT_PROJECT_TASK_TITLES;
      }
    }
    return { defaultTasksEnabled: value?.enabled === true, defaultTaskTitles: titles };
  }

  /** Như `access` nhưng từ chối khi dự án đã lưu trữ: dùng cho mọi đường ghi. */
  async writableAccess(actor: WorkspaceActor, projectId: string): Promise<ProjectAccess> {
    const access = await this.access(actor, projectId);
    assertProjectWritable(access.project);
    return access;
  }

  /**
   * Nhắn tin trong dự án đã lưu trữ: tenant chọn chặn hay vẫn cho. Dự án chưa lưu trữ luôn qua.
   */
  async requireChatOpen(tenantId: string, project: Pick<Project, 'code' | 'archivedAt'>): Promise<void> {
    if (!project.archivedAt) return;
    if ((await this.chatOnArchivedPolicy(tenantId)) === 'allow') return;
    throw new ProjectArchivedError(project.code);
  }

  private async chatOnArchivedPolicy(tenantId: string): Promise<ChatOnArchivedPolicy> {
    const value = (await this.store.settings.get(tenantId, CHAT_ARCHIVED_KEY)) as { policy?: unknown } | undefined;
    return (CHAT_ON_ARCHIVED_POLICIES as readonly unknown[]).includes(value?.policy)
      ? (value?.policy as ChatOnArchivedPolicy)
      : DEFAULT_CHAT_ON_ARCHIVED_POLICY;
  }

  /**
   * Một công việc đã hoàn thành vừa được hoàn tác (hoặc mở lại để thêm việc con). Dự án đang `completed` thì về
   * `active` nếu tenant chọn `reactivate` — chuyển trạng thái tự bỏ dấu lưu trữ do hoàn thành; chọn `keep` thì giữ
   * nguyên trạng thái. Dự án ở trạng thái khác không bị đụng tới.
   */
  async onItemReopened(tenantId: string, actorUserId: string, projectId: string): Promise<void> {
    const project = await this.store.project.findById(tenantId, projectId);
    if (!project || project.status !== 'completed') return;
    if ((await this.reopenProjectPolicy(tenantId)) !== 'reactivate') return;
    await this.store.project.update(tenantId, projectId, { status: 'active' }, actorUserId);
  }

  private async reopenProjectPolicy(tenantId: string): Promise<ReopenProjectPolicy> {
    const value = (await this.store.settings.get(tenantId, REOPEN_PROJECT_KEY)) as { policy?: unknown } | undefined;
    return (REOPEN_PROJECT_POLICIES as readonly unknown[]).includes(value?.policy)
      ? (value?.policy as ReopenProjectPolicy)
      : DEFAULT_REOPEN_PROJECT_POLICY;
  }

  /**
   * Tự đóng hồ sơ khi mọi công việc của dự án đã hoàn thành hoặc đã huỷ, nếu tenant bật tuỳ chọn này. Gọi sau mỗi
   * lần tính lại tiến độ, với trạng thái hiện tại của mọi công việc. Dự án chưa có công việc, đã lưu trữ hay đã
   * huỷ thì không đụng tới; trạng thái dự án giữ nguyên.
   */
  async autoArchiveIfDone(
    tenantId: string,
    projectId: string,
    statuses: readonly string[],
  ): Promise<void> {
    if (statuses.length === 0) return;
    if (statuses.some((status) => !CLOSED_WORK_ITEM_STATUSES.includes(status as WorkItemStatus))) return;
    if (!(await this.autoArchiveEnabled(tenantId))) return;
    const project = await this.store.project.findById(tenantId, projectId);
    if (!project || project.archivedAt || project.status === 'cancelled') return;
    await this.store.project.setArchived(tenantId, projectId, true);
  }

  private async autoArchiveEnabled(tenantId: string): Promise<boolean> {
    const value = (await this.store.settings.get(tenantId, AUTO_ARCHIVE_KEY)) as { enabled?: unknown } | undefined;
    return value?.enabled === true;
  }

  /**
   * Mở lưu trữ: dự án về danh sách đang làm và được sửa lại. Dự án đã Hoàn thành thì về "Đang chạy" hoặc giữ
   * trạng thái Hoàn thành, theo cài đặt của tenant; dự án đóng hồ sơ thủ công thì giữ nguyên trạng thái của nó.
   */
  async unarchive(actor: WorkspaceActor, projectId: string): Promise<Project> {
    const access = await this.access(actor, projectId);
    requireProjectPermission(access, 'project.update_status');
    if (!access.project.archivedAt) {
      throw new WorkspaceValidationError('Dự án này không nằm trong lưu trữ.');
    }
    if (access.project.status === 'completed' && (await this.reopenProjectPolicy(actor.tenantId)) === 'reactivate') {
      return this.store.project.update(actor.tenantId, projectId, { status: 'active' }, actor.userId);
    }
    return this.store.project.setArchived(actor.tenantId, projectId, false);
  }

  /** Huỷ dự án: chuyển trạng thái, không xoá dòng. Lịch sử phải giữ lại. */
  async cancel(actor: WorkspaceActor, projectId: string): Promise<Project> {
    if (!actor.isTenantAdmin && actor.canCancelProjects !== true) {
      throw new ProjectPermissionForbiddenError('Huỷ dự án');
    }
    const access = await this.access(actor, projectId);
    requireProjectRole(access, 'owner');
    assertProjectWritable(access.project);
    return this.store.project.update(actor.tenantId, projectId, { status: 'cancelled' }, actor.userId);
  }

  async members(actor: WorkspaceActor, projectId: string): Promise<readonly ProjectMember[]> {
    await this.access(actor, projectId);
    return this.store.member.list(actor.tenantId, projectId);
  }

  async setMembers(
    actor: WorkspaceActor,
    projectId: string,
    input: SetProjectMembersRequest,
  ): Promise<readonly ProjectMember[]> {
    const access = await this.access(actor, projectId);
    requireProjectPermission(access, 'project.manage_members');
    assertProjectWritable(access.project);

    const members = input.members ?? [];
    // Không có chủ nhiệm thì không ai huỷ hay đổi chủ được dự án nữa; nhiều
    // chủ nhiệm thì không rõ ai chịu trách nhiệm.
    const owners = members.filter((member) => member.role === 'owner');
    if (owners.length !== 1) {
      throw new WorkspaceValidationError('Dự án phải có đúng một chủ nhiệm.');
    }
    const unique = new Set(members.map((member) => member.userId));
    if (unique.size !== members.length) {
      throw new WorkspaceValidationError('Một người chỉ được xuất hiện một lần trong danh sách.');
    }
    for (const member of members) {
      const known = this.roles
        ? await this.roles.exists(actor.tenantId, member.role)
        : (PROJECT_ROLES as readonly string[]).includes(member.role);
      if (!known) {
        throw new WorkspaceValidationError(`Vai trò "${member.role}" không hợp lệ.`);
      }
    }

    const current = await this.store.member.list(actor.tenantId, projectId);

    // Đổi người giữ vai chủ nhiệm qua danh sách thành viên cũng là đổi chủ nhiệm: cùng luật với `update` (chỉ chủ
    // nhiệm hiện tại, quản trị tenant hoặc quản trị dự án), kẻo quản lý dự án tự gán mình làm chủ nhiệm.
    const currentOwners = new Set(
      current.filter((member) => member.role === 'owner').map((member) => member.userId),
    );
    if (currentOwners.size > 0 && !currentOwners.has(owners[0].userId)) {
      requireProjectRole(access, 'owner');
    }

    // Người mới thêm phải có trong tổ chức. Chỉ kiểm người MỚI: một thành
    // viên cũ đã rời tổ chức vẫn giữ được trong danh sách cho tới khi bàn
    // giao xong việc của họ.
    const existing = new Set(current.map((member) => member.userId));
    const added = members.map((member) => member.userId).filter((userId) => !existing.has(userId));
    const unknown = await this.directory?.unknownUserIds(actor.tenantId, added);
    if (unknown && unknown.length > 0) {
      throw new WorkspaceValidationError(
        `Không tìm thấy ${unknown.length} người trong tổ chức. Hãy chọn người từ danh bạ.`,
      );
    }

    // Gỡ người vẫn đang gánh việc chưa đóng sẽ để lại công việc không có chủ.
    const removed = current
      .filter((member) => !unique.has(member.userId))
      .map((member) => member.userId);
    if (removed.length > 0) {
      const open = await this.store.member.openItemCounts(actor.tenantId, projectId, removed);
      const blocked = [...open.values()].filter((count) => count > 0).length;
      if (blocked > 0) {
        throw new WorkspaceValidationError(
          `Không thể gỡ ${blocked} thành viên vẫn còn công việc chưa đóng. ` +
            'Hãy chuyển giao công việc của họ trước.',
        );
      }
    }

    const saved = await this.store.member.replaceAll(actor.tenantId, projectId, actor.userId, members);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'project.members.set',
      entityType: 'project',
      entityId: projectId,
      summary: {
        before: current.map((member) => ({ userId: member.userId, role: member.role })),
        after: members.map((member) => ({ userId: member.userId, role: member.role })),
        ownerChanged: !currentOwners.has(owners[0].userId),
      },
    });
    return saved;
  }

  /**
   * Danh sách dự án để CHỌN (vd ô "Dự án" khi mở hay đổi dự án cho hồ sơ Quy trình): chỉ dự án ĐANG THỰC HIỆN và chưa lưu
   * trữ (xem `SELECTABLE_PROJECT_STATUSES`); kèm mã, tên, trạng thái, vai và quyền của người gọi.
   * Cùng phạm vi thấy như danh sách dự án (quản trị thấy mọi dự án, người khác chỉ dự án mình là thành viên) nhưng chỉ một câu
   * SQL, không tính thống kê, và quyền tính theo từng loại vai thay vì từng dự án, nên nhanh hơn nhiều so với lật từng trang.
   */
  async openOptions(actor: WorkspaceActor): Promise<
    ReadonlyArray<{
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly status: ProjectStatus;
      readonly myRole?: ProjectRole;
      readonly myPermissions: ProjectPermission[];
    }>
  > {
    const rows = (await this.store.project.openOptions(actor.tenantId, actor.userId, !seesAllProjects(actor))).filter((row) =>
      isSelectableProjectStatus(row.status),
    );
    const byRole = new Map<string, ProjectPermission[]>();
    const permissionsFor = async (role: ProjectRole | undefined) => {
      const key = role ?? '';
      let found = byRole.get(key);
      if (!found) {
        const permissions = role && this.roles ? await this.roles.permissionsOf(actor.tenantId, role) : undefined;
        found = effectivePermissions({
          role,
          isTenantAdmin: actor.isTenantAdmin,
          canAdminProjects: actor.canAdminProjects,
          permissions,
        });
        byRole.set(key, found);
      }
      return found;
    };
    const result = [];
    for (const row of rows) {
      result.push({
        id: row.id,
        code: row.code,
        name: row.name,
        status: row.status,
        ...(row.role ? { myRole: row.role } : {}),
        myPermissions: await permissionsFor(row.role),
      });
    }
    return result;
  }

  /**
   * Vai trò và quyền của người gọi trong nhiều dự án cùng lúc: MỘT truy vấn vai cho cả lô (trước đây mỗi dự án một
   * `roleOf`, 60 truy vấn mỗi trang dồn vào pool 10 kết nối), quyền tính một lần cho mỗi vai khác nhau.
   */
  private async rolesOf(
    actor: WorkspaceActor,
    projectIds: readonly string[],
  ): Promise<Map<string, { role?: ProjectRole; permissions: ProjectPermission[] }>> {
    const roles = new Map<string, { role?: ProjectRole; permissions: ProjectPermission[] }>();
    if (projectIds.length === 0) return roles;
    const held = await this.store.member.rolesIn(actor.tenantId, actor.userId, projectIds);
    const byRole = new Map<ProjectRole | undefined, ProjectPermission[]>();
    const permissionsFor = async (role: ProjectRole | undefined) => {
      const known = byRole.get(role);
      if (known) return known;
      const permissions =
        role && this.roles ? await this.roles.permissionsOf(actor.tenantId, role) : undefined;
      const effective = effectivePermissions({
        role,
        isTenantAdmin: actor.isTenantAdmin,
        canAdminProjects: actor.canAdminProjects,
        permissions,
      });
      byRole.set(role, effective);
      return effective;
    };
    for (const projectId of projectIds) {
      const role = held.get(projectId);
      if (!role && !seesAllProjects(actor)) continue;
      roles.set(projectId, { role, permissions: await permissionsFor(role) });
    }
    return roles;
  }
}

function parseStatus(value: unknown): ProjectStatus | undefined {
  if (!value) return undefined;
  const text = String(value);
  return (PROJECT_STATUSES as readonly string[]).includes(text)
    ? (text as ProjectStatus)
    : undefined;
}

function requireText(value: unknown, label: string, maxLength: number): string {
  const text = String(value ?? '').trim();
  if (!text) throw new WorkspaceValidationError(`${label} không được để trống.`);
  if (text.length > maxLength) {
    throw new WorkspaceValidationError(`${label} không được dài quá ${maxLength} ký tự.`);
  }
  return text;
}

/** Ngày ở dạng `YYYY-MM-DD` nên so sánh chuỗi là đủ và đúng. */
function assertDateOrder(start?: string | null, end?: string | null): void {
  if (start && end && start > end) {
    throw new WorkspaceValidationError('Ngày kết thúc phải sau ngày bắt đầu.');
  }
}

/** Loại dự án là chữ tự do; rỗng nghĩa là gỡ loại. */
function cleanType(value: unknown): string | null {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return null;
  if (text.length > 80) {
    throw new WorkspaceValidationError('Nhóm dự án không được dài quá 80 ký tự.');
  }
  return text;
}

function progressReportSettingsView(settings: ProgressReportSettings) {
  return {
    progressReportCompleteStatus: settings.completeStatus,
    progressReportRequireDescription: settings.requireDescription,
    progressReportStartsWork: settings.startsWork,
  };
}
