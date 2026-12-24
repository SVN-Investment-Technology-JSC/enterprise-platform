/* =========================================================================
   WORKSPACE — HỢP ĐỒNG CÔNG KHAI

   Một tệp phẳng, chia mục bằng banner, đúng quy ước của
   packages/contracts/inventory/src/lib/contracts-inventory.ts.

   Chỉ chứa kiểu và hằng số. KHÔNG chứa implementation.
   ========================================================================= */

/* =========================================================================
   MODULE
   ========================================================================= */

/** Khoá module, trùng với `module_registry_schema.modules.key`. */
export const WORKSPACE_MODULE_KEY = 'workspace';

/** Bốn quyền nền tảng của module. */
export const WORKSPACE_PERMISSIONS = [
  'workspace.read',
  'workspace.task.write',
  'workspace.document.write',
  'workspace.manage',
] as const;
export type WorkspacePermission = (typeof WORKSPACE_PERMISSIONS)[number];

/* =========================================================================
   VAI TRÒ TRONG DỰ ÁN

   Đây là nguồn phân quyền chi tiết của cả module. Quyền nền tảng ở trên chỉ
   quyết định ĐƯỢC LÀM LOẠI THAO TÁC GÌ; vai trò dự án quyết định ĐƯỢC LÀM
   TRÊN DỮ LIỆU NÀO.
   ========================================================================= */

/**
 * Bốn vai hệ thống. Tenant thêm được vai riêng (xem `ProjectRoleDefinition`),
 * nên `ProjectRole` là khoá vai bất kỳ chứ không bó trong bốn giá trị này.
 * `owner` luôn đặc biệt: mỗi dự án đúng một người, giữ mọi quyền.
 */
export const PROJECT_ROLES = ['owner', 'manager', 'member', 'viewer'] as const;
export type SystemProjectRole = (typeof PROJECT_ROLES)[number];
export type ProjectRole = string;

/** Những gì một vai trò được làm trong dự án. */
export const PROJECT_PERMISSIONS = [
  'project.view_all',
  'project.view_related',
  'project.update_all',
  'project.update_related',
  'work_item.cancel',
  'work_item.delete',
  'project.update_status',
  'project.manage_members',
] as const;
/**
 * Quyền TUỲ CHỌN của vai trò dự án: mặc định tắt ở mọi vai (kể cả chủ nhiệm), chỉ có khi quản trị tick vào vai.
 * Tách khỏi `PROJECT_PERMISSIONS` để chủ nhiệm ("giữ đủ quyền") và các dự án hiện có KHÔNG tự đổi hành vi.
 *
 * `work_item.view_all_items`: thành viên giữ vai này thấy MỌI công việc (mọi cấp, kể cả việc không giao cho mình) của dự án trong
 * "Công việc của tôi" (kèm nhãn "Không giao cho tôi"), mở xem chi tiết được và có mặt ở kênh trao đổi của chúng. Chỉ XEM: không
 * tự có quyền sửa, xoá hay đổi trạng thái.
 */
export const PROJECT_OPTIONAL_PERMISSIONS = ['work_item.view_all_items'] as const;
export type ProjectOptionalPermission = (typeof PROJECT_OPTIONAL_PERMISSIONS)[number];
/** Mọi quyền cấu hình được ở một vai trò dự án (nền + tuỳ chọn), theo thứ tự hiển thị. */
export const ALL_PROJECT_PERMISSIONS = [...PROJECT_PERMISSIONS, ...PROJECT_OPTIONAL_PERMISSIONS] as const;
export type ProjectPermission = (typeof ALL_PROJECT_PERMISSIONS)[number];

/** Nhãn tiếng Việt của từng quyền, dùng chung cho giao diện và thông báo lỗi. */
export const PROJECT_PERMISSION_LABELS: Readonly<Record<ProjectPermission, string>> = {
  'project.view_all': 'Xem toàn bộ dự án',
  'project.view_related': 'Xem dự án liên quan',
  'project.update_all': 'Cập nhật toàn bộ dự án',
  'project.update_related': 'Cập nhật dự án liên quan',
  'work_item.cancel': 'Có thể huỷ công việc',
  'work_item.delete': 'Có thể xoá công việc',
  'project.update_status': 'Có thể cập nhật trạng thái dự án',
  'project.manage_members': 'Quản lý thành viên dự án',
  'work_item.view_all_items': 'Xem tất cả công việc của dự án',
};

/** Quyền mặc định của bốn vai hệ thống, giữ đúng hành vi trước khi có cấu hình. */
export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<SystemProjectRole, readonly ProjectPermission[]>> = {
  owner: PROJECT_PERMISSIONS,
  manager: [
    'project.view_all',
    'project.view_related',
    'project.update_all',
    'project.update_related',
    'work_item.cancel',
    'project.update_status',
    'project.manage_members',
  ],
  member: ['project.view_all', 'project.view_related', 'project.update_related', 'work_item.cancel'],
  viewer: ['project.view_all', 'project.view_related'],
};

/** Vai trò trong dự án do tenant định nghĩa, dùng chung cho mọi dự án. */
export interface ProjectRoleDefinition {
  readonly key: ProjectRole;
  readonly name: string;
  readonly permissions: readonly ProjectPermission[];
  /** Vai hệ thống: không xoá được. */
  readonly isSystem: boolean;
  /** Chủ nhiệm: luôn giữ đủ quyền, không sửa được danh sách quyền. */
  readonly locked: boolean;
  /** Số người đang giữ vai này trong mọi dự án. */
  readonly memberCount: number;
  readonly sortOrder: number;
}

export interface ProjectRoleList {
  readonly items: readonly ProjectRoleDefinition[];
  /** Người gọi được thêm, sửa, xoá vai trò (quản trị tenant). */
  readonly canEdit: boolean;
}

export interface SaveProjectRoleRequest {
  readonly name: string;
  readonly permissions: readonly ProjectPermission[];
}

/* =========================================================================
   TRẠNG THÁI VÀ PHÂN LOẠI
   ========================================================================= */

export const PROJECT_STATUSES = [
  'planning',
  'active',
  'on_hold',
  'completed',
  'cancelled',
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/**
 * Trạng thái dự án mà các ô chọn "Dự án liên quan" (đơn từ, hồ sơ quy trình, phiếu tài chính, công việc mới...) chào mời:
 * chỉ dự án ĐANG THỰC HIỆN. Dự án hoàn thành, huỷ, tạm dừng hay mới lập kế hoạch không hiện trong ô chọn. Bản ghi đã gắn dự án
 * từ trước vẫn giữ nguyên liên kết. Bộ lọc và báo cáo vẫn xem được mọi trạng thái.
 */
export const SELECTABLE_PROJECT_STATUSES: readonly ProjectStatus[] = ['active'];

export function isSelectableProjectStatus(status: string | undefined | null): boolean {
  return (SELECTABLE_PROJECT_STATUSES as readonly string[]).includes(status ?? '');
}

export const WORK_ITEM_STATUSES = [
  'todo',
  'in_progress',
  'blocked',
  'review',
  'done',
  'cancelled',
] as const;
export type WorkItemStatus = (typeof WORK_ITEM_STATUSES)[number];

/** Hai trạng thái đóng. Việc đã đóng không tính vào tải công việc và không bị coi là quá hạn. */
export const CLOSED_WORK_ITEM_STATUSES: readonly WorkItemStatus[] = ['done', 'cancelled'];

/**
 * Chuyển trạng thái nào được phép, dùng chung cho server và giao diện.
 *
 * Bảng tường minh thay vì "cái gì cũng được": nhảy thẳng từ `todo` sang `done`
 * bỏ qua mốc bắt đầu thực tế, khiến báo cáo thời lượng vô nghĩa. `done` và
 * `cancelled` vẫn mở lại được — đóng nhầm là chuyện thường. Giao diện đọc
 * chung bảng này để chỉ đưa ra những bước hợp lệ, thay vì để người dùng chọn
 * rồi mới nhận lỗi từ server.
 */
export const WORK_ITEM_STATUS_TRANSITIONS: Readonly<
  Record<WorkItemStatus, readonly WorkItemStatus[]>
> = {
  todo: ['in_progress', 'blocked', 'cancelled'],
  in_progress: ['todo', 'blocked', 'review', 'done', 'cancelled'],
  blocked: ['todo', 'in_progress', 'cancelled'],
  review: ['in_progress', 'done', 'cancelled'],
  done: ['in_progress'],
  cancelled: ['todo'],
};

/** `true` khi được chuyển thẳng từ `from` sang `to` (cùng trạng thái coi là được). */
export function canTransitionWorkItem(from: WorkItemStatus, to: WorkItemStatus): boolean {
  return from === to || WORK_ITEM_STATUS_TRANSITIONS[from].includes(to);
}

/** Bốn mức có sẵn, từ thấp tới cao. Tenant thêm, đổi tên, đổi màu ở Cài đặt (`WorkspaceLabelSettings`). */
export const WORK_ITEM_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
/** Một mức có sẵn, hoặc khoá của mức tenant tự thêm ở Cài đặt. */
export type WorkItemPriority = (typeof WORK_ITEM_PRIORITIES)[number] | (string & {});
/** Mức mặc định khi tạo việc; không xoá được khỏi danh mục. */
export const DEFAULT_WORK_ITEM_PRIORITY = 'normal';

/**
 * Cách tính số điều kiện hoàn thành phải được xác nhận trước khi hoàn thành công việc.
 * `all`: đủ mọi điều kiện · `at_least`: đủ ít nhất `minRequired` điều kiện · `none`: không bắt buộc điều kiện nào.
 */
export const COMPLETION_RULES = ['all', 'at_least', 'none'] as const;
export type CompletionRule = (typeof COMPLETION_RULES)[number];

/** Số điều kiện tối đa của một công việc, và độ dài tối đa của một điều kiện. */
export const MAX_COMPLETION_CONDITIONS = 20;
export const MAX_COMPLETION_CONDITION_LENGTH = 300;

export interface WorkItemCompletionCondition {
  readonly id: string;
  readonly label: string;
}

/** Điều kiện công việc phải đạt trước khi hoàn thành. Công việc không có điều kiện thì hoàn thành chỉ cần xác nhận. */
export interface WorkItemCompletionPolicy {
  readonly rule: CompletionRule;
  /** Chỉ có khi `rule = 'at_least'`: số điều kiện tối thiểu, từ 1 đến số điều kiện. */
  readonly minRequired?: number;
  readonly conditions: readonly WorkItemCompletionCondition[];
}

/** Điều kiện khi tạo hoặc sửa; `id` có khi giữ lại điều kiện đã có, thiếu thì là điều kiện mới. */
export interface WorkItemCompletionInput {
  readonly rule: CompletionRule;
  readonly minRequired?: number;
  readonly conditions: readonly { readonly id?: string; readonly label: string }[];
}

/** Ảnh chụp những điều kiện đã xác nhận lúc hoàn thành, lưu ở nhật ký trạng thái. */
export interface WorkItemCompletionEvidence {
  readonly rule: CompletionRule;
  readonly minRequired?: number;
  readonly conditions: readonly {
    readonly id: string;
    readonly label: string;
    readonly confirmed: boolean;
  }[];
}

/**
 * Số điều kiện phải xác nhận để được hoàn thành. Dùng chung cho server (chặn thật) và
 * giao diện (bật nút), để hai bên không lệch luật.
 */
export function requiredConfirmations(policy: WorkItemCompletionPolicy | undefined): number {
  if (!policy || policy.conditions.length === 0) return 0;
  if (policy.rule === 'none') return 0;
  if (policy.rule === 'at_least') {
    return Math.min(Math.max(policy.minRequired ?? 1, 1), policy.conditions.length);
  }
  return policy.conditions.length;
}

/** `true` khi các điều kiện đã xác nhận đủ để hoàn thành công việc. */
export function completionSatisfied(
  policy: WorkItemCompletionPolicy | undefined,
  confirmedIds: Iterable<string>,
): boolean {
  if (!policy) return true;
  const known = new Set(policy.conditions.map((condition) => condition.id));
  let confirmed = 0;
  for (const id of new Set(confirmedIds)) if (known.has(id)) confirmed += 1;
  return confirmed >= requiredConfirmations(policy);
}

/**
 * `phase` chỉ chứa việc con, không gán người và không có giờ ước lượng.
 * `milestone` là mốc thời điểm, không hiện trên bảng Kanban.
 */
export const WORK_ITEM_TYPES = ['phase', 'task', 'milestone'] as const;
export type WorkItemType = (typeof WORK_ITEM_TYPES)[number];

/**
 * Cách thực hiện một công việc.
 *
 * `procedure` nghĩa là công việc được mở thành một hồ sơ bên module Quy trình.
 * Việc tạo hồ sơ đó do TRÌNH DUYỆT gọi, bằng chính phiên của người dùng —
 * server của Workspace không bao giờ ghi sang module khác.
 */
export const WORK_ITEM_EXECUTION_TYPES = ['manual', 'procedure'] as const;
export type WorkItemExecutionType = (typeof WORK_ITEM_EXECUTION_TYPES)[number];

/** Loại phụ thuộc. Chỉ `FS` chặn cứng việc hoàn thành; các loại còn lại chỉ cảnh báo lịch. */
export const DEPENDENCY_TYPES = ['FS', 'SS', 'FF', 'SF'] as const;
export type DependencyType = (typeof DEPENDENCY_TYPES)[number];

/* =========================================================================
   GIỚI HẠN CẤU TRÚC

   Khai báo một chỗ để tầng application, tầng giao diện và ràng buộc CHECK
   trong migration không bị lệch nhau.
   ========================================================================= */

/** Cây công việc tối đa 10 cấp. Cột `depth` trong CSDL chạy từ 0 tới 9. */
export const MAX_WORK_ITEM_DEPTH = 10;

/** Độ sâu tối đa của cây thư mục tài liệu. */
export const MAX_FOLDER_DEPTH = 5;

/** Khoảng tra cứu lịch và báo cáo tối đa, tính bằng ngày. */
export const MAX_QUERY_RANGE_DAYS = 366;

/* =========================================================================
   PHÂN TRANG DÙNG CHUNG
   ========================================================================= */

export const PAGE_SIZES = [15, 30, 45, 60] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export interface Paged<TItem> {
  readonly items: readonly TItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/* =========================================================================
   DỰ ÁN
   ========================================================================= */

/**
 * Cách tính tiến độ dự án, chọn lúc tạo dự án (bám 1Office). Tiến độ dự án luôn TỰ TÍNH từ các công việc gốc, không
 * nhập tay.
 *  · `avg_tasks`       bình quân % tiến độ các công việc gốc.
 *  · `weighted_days`   bình quân theo số ngày thực hiện dự kiến của từng công việc gốc.
 *  · `weighted_weight` bình quân theo tỷ trọng (`weight`) người dùng đặt cho từng công việc gốc.
 *  · `weighted_hours`  công thức cũ (trọng số là giờ ước lượng của các việc lá): chỉ còn cho dự án có sẵn từ trước,
 *                      không chọn được khi tạo dự án mới.
 */
export const PROJECT_PROGRESS_METHODS = [
  'avg_tasks',
  'weighted_days',
  'weighted_weight',
  'weighted_hours',
] as const;
export type ProjectProgressMethod = (typeof PROJECT_PROGRESS_METHODS)[number];

/** Các cách chọn được cho dự án mới (và để đổi). `weighted_hours` chỉ hiện khi dự án đang dùng nó. */
export const SELECTABLE_PROJECT_PROGRESS_METHODS = [
  'avg_tasks',
  'weighted_days',
  'weighted_weight',
] as const satisfies readonly ProjectProgressMethod[];

/** Mặc định của dự án mới khi tenant chưa chọn ở Cài đặt chung. */
export const DEFAULT_PROJECT_PROGRESS_METHOD: ProjectProgressMethod = 'avg_tasks';

/** Dự án có từ trước khi có lựa chọn này giữ công thức cũ, để số liệu không đổi. */
export const LEGACY_PROJECT_PROGRESS_METHOD: ProjectProgressMethod = 'weighted_hours';

/** Trần của `weight` (tỷ trọng) công việc; khớp cột NUMERIC(8,2). */
export const MAX_WORK_ITEM_WEIGHT = 100000;

/**
 * Giờ ước lượng tối đa của một công việc: cột `estimate_hours` là `NUMERIC(7,2)` nên chỉ chứa tới 99.999,99; lớn hơn là
 * Postgres báo tràn số (lỗi 500), nên chặn trước ở server và ở ô nhập.
 */
export const MAX_WORK_ITEM_ESTIMATE_HOURS = 99999.99;

export interface Project {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly status: ProjectStatus;
  readonly ownerUserId: string;
  readonly orgUnitId?: string;
  /** Con trỏ cũ (chữ tự do) tới mã khách hàng. Giữ lại để tương thích ngược. */
  readonly customerRef?: string;
  /** Khách hàng chủ quản của dự án (thực thể trong Workspace). */
  readonly customerId?: string;
  /**
   * Nhóm dự án (trước gọi là loại dự án): tên một nhóm trong danh mục
   * `ProjectGroup`; dùng để lọc và gom nhóm.
   */
  readonly projectType?: string;
  /** Nhãn của dự án (dùng chung danh mục nhãn với công việc); để lọc. */
  readonly tagIds?: readonly string[];
  /**
   * Thời điểm dự án được lưu trữ: tự gán khi dự án chuyển sang hoàn thành, xoá khi "Mở lưu trữ" (dự án về
   * đang chạy). Dự án lưu trữ không hiện ở danh sách dự án đang làm và thanh bên.
   */
  readonly archivedAt?: string;
  /**
   * Thời điểm dự án (đã huỷ) bị xoá mềm. Chỉ có mặt ở danh sách Thùng rác dự án và kết quả xoá/khôi phục: mọi API đọc khác
   * không bao giờ trả dự án đã xoá (404).
   */
  readonly deletedAt?: string;
  readonly deletedBy?: string;
  readonly deleteReason?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  /** Tiến độ thực tế: tự tính từ các công việc gốc theo `progressMethod`, không nhập tay được. */
  readonly progressPercent: number;
  /** Cách tính tiến độ của dự án. */
  readonly progressMethod: ProjectProgressMethod;
  /**
   * Tiến độ dự kiến theo tiến trình thời gian của dự án: tăng đều từ ngày bắt đầu đến ngày kết thúc dự án. Vắng khi
   * dự án chưa đủ hai ngày.
   */
  readonly expectedProgressPercent?: number;
  readonly metadata: Record<string, unknown>;
  /**
   * Nhóm báo cáo (lĩnh vực doanh thu, ví dụ Dịch vụ / Thí nghiệm / Bán hàng / O&M), khác nhóm dự án: chỉ dùng khi xuất
   * báo cáo, không hiện thành cột. Lưu trong `metadata.reportGroupId`; vắng hay `null` là chưa phân nhóm.
   */
  readonly reportGroupId?: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Một lý do chặn (hoặc cảnh báo) khi xoá dự án đã huỷ. */
export interface ProjectDeletionIssue {
  /** `finance` | `crm` | `procedure` | `inventory` | `contract` | `status`. */
  readonly key: string;
  readonly message: string;
  readonly count?: number;
}

/**
 * Kết quả kiểm tra điều kiện xoá dự án đã huỷ. `blockers` chặn xoá; `warnings` là phần module khác không trả lời nên không
 * kiểm được (không chặn).
 */
export interface ProjectDeletionCheck {
  readonly projectId: string;
  readonly code: string;
  readonly canDelete: boolean;
  readonly blockers: readonly ProjectDeletionIssue[];
  readonly warnings: readonly ProjectDeletionIssue[];
  /** Số công việc sẽ ẩn theo dự án (chỉ để nêu hậu quả trên hộp xác nhận). */
  readonly workItemCount: number;
  readonly memberCount: number;
  readonly documentCount: number;
}

/** Xoá mềm dự án đã huỷ: lý do bắt buộc, gõ lại đúng mã dự án để xác nhận. */
export interface DeleteProjectRequest {
  readonly reason: string;
  readonly confirmCode: string;
}

/** Dòng ở Thùng rác dự án (chỉ quản trị): dự án đã xoá mềm, kèm người xoá và lý do. */
export interface DeletedProjectSummary extends Project {
  readonly deletedAt: string;
  readonly deletedBy: string;
  readonly deleteReason: string;
  readonly totalItems: number;
}

/** Dòng trong bảng danh sách: thêm vài số liệu tổng hợp để khỏi gọi thêm API. */
export interface ProjectSummary extends Project {
  readonly totalItems: number;
  readonly closedItems: number;
  readonly overdueItems: number;
  /** Vai trò của người đang đăng nhập trong dự án này. */
  readonly myRole?: ProjectRole;
  /**
   * Quyền của người đang đăng nhập trong dự án này, theo vai trò của họ.
   * Quản trị tenant không phải thành viên nhận đủ quyền.
   */
  readonly myPermissions?: readonly ProjectPermission[];
  /**
   * Người gọi có thẩm quyền chủ nhiệm: là chủ nhiệm, hoặc quản trị tenant / quản trị dự án (dù là thành viên với vai khác).
   * Server tính; dùng để hiện "Chuyển chủ nhiệm" và huỷ hiệu lực việc. Vắng ở server cũ.
   */
  readonly myCanOwn?: boolean;
  /** `myCanOwn` cộng quyền huỷ dự án: hiện "Huỷ dự án" và "Xoá dự án". Vắng ở server cũ. */
  readonly myCanCancel?: boolean;
  /**
   * Chỉ có mặt khi người gọi được xem tài chính.
   *
   * Với `member` và `viewer`, trường này **vắng hẳn** khỏi payload — không
   * phải `null`, không phải bị che ở giao diện. Ẩn ở giao diện mà vẫn gửi số
   * xuống là để lộ nó cho bất kỳ ai mở tab Network.
   */
  readonly finance?: ProjectFinance;
  /**
   * Giá trị hợp đồng (trước VAT) để hiện ở danh sách dự án. Chỉ có mặt, như `finance`, khi người gọi được xem tài
   * chính dự án đó; không thì vắng hẳn. `null`: dự án chưa nhập hợp đồng.
   */
  readonly contractValue?: number | null;
  /** Đường mở dự án trong ERP, cho Trợ lý dẫn link; chỉ có ở danh sách. */
  readonly launchUrl?: string;
}

export interface ProjectMember {
  readonly id: string;
  readonly projectId: string;
  readonly userId: string;
  readonly role: ProjectRole;
  readonly joinedAt: string;
}

export interface CreateProjectRequest {
  /**
   * Bỏ qua: mã dự án do server sinh theo quy tắc ở Cài đặt (xem `project-code.ts`). Giữ trường để client cũ gửi
   * lên không bị lỗi.
   */
  readonly code?: string;
  readonly name: string;
  readonly description?: string;
  /** Phòng ban phụ trách: một đơn vị trên cây tổ chức, không liên quan tới thành viên dự án. */
  readonly orgUnitId?: string;
  readonly customerRef?: string;
  /** Khách hàng chủ quản (tuỳ chọn). */
  readonly customerId?: string;
  /** Tên một nhóm dự án có trong danh mục. */
  readonly projectType?: string;
  readonly tagIds?: readonly string[];
  readonly startDate?: string;
  readonly endDate?: string;
  /** Cách tính tiến độ dự án; bỏ trống thì theo cài đặt chung của tenant. */
  readonly progressMethod?: ProjectProgressMethod;
  /**
   * Tên các công việc tạo sẵn cùng dự án, theo thứ tự (mỗi tên là một công việc cấp gốc, chưa giao ai).
   * Vắng: theo cấu hình chung của tenant (bật thì tạo theo danh sách mẫu, tắt thì không tạo). `[]`: không tạo.
   */
  readonly initialTasks?: readonly string[];
}

/** Kết quả tạo công việc tạo sẵn kèm dự án mới. Việc nào lỗi thì dự án vẫn được tạo. */
export interface InitialTasksResult {
  readonly created: number;
  readonly failed: number;
}

/** Trả về của `POST /projects`: dự án mới, kèm kết quả tạo sẵn công việc khi có. */
export type ProjectCreatedResponse = Project & {
  readonly initialTasks?: InitialTasksResult;
  /** Có khi tenant cấu hình tự thêm phòng ban và có người được thêm. */
  readonly autoMembers?: { readonly added: number; readonly truncated: boolean };
};

/** Số công việc tối đa chép trong một lần nhân bản (dự án hoặc nhánh công việc). */
export const CLONE_MAX_WORK_ITEMS = 1000;

/**
 * `POST /projects/:id/clone`: nhân bản một dự án (kể cả dự án đã lưu trữ) thành dự án mới do người gọi làm chủ nhiệm.
 *
 * Chép: thông tin chung (mô tả, phòng ban, nhóm, nhãn, cách tính tiến độ), cây công việc (tên, mô tả, loại, ưu tiên, nhãn,
 * ngày dự kiến, tỷ trọng, cách tính tiến độ, đầu việc, điều kiện hoàn thành) và thành viên.
 * KHÔNG chép: mã (cấp mã mới), khách hàng và hợp đồng, tài liệu và thư mục, chat, lịch, chi phí, yêu cầu đã gửi, việc "Theo
 * quy trình" (thành việc thủ công), phương tiện, và mọi dữ liệu tiến hành (trạng thái, tiến độ, ngày thực tế, báo cáo, lịch sử).
 */
export interface CloneProjectRequest {
  /** Tên dự án mới; bỏ trống thì "<tên gốc> (bản sao)". */
  readonly name?: string;
  /** Ngày bắt đầu dự án mới (YYYY-MM-DD): mọi ngày của dự án và công việc dời theo đúng khoảng chênh. */
  readonly startDate?: string;
  /** Chép cây công việc; mặc định có. */
  readonly copyTasks?: boolean;
  /** Chép thành viên (chủ nhiệm cũ thành quản lý, người gọi là chủ nhiệm); mặc định có. */
  readonly copyMembers?: boolean;
  /** Giữ người phụ trách và người cùng thực hiện của công việc; mặc định không (để trống, tránh giao việc ồ ạt). */
  readonly keepAssignees?: boolean;
}

export interface CloneProjectResult {
  readonly project: Project;
  readonly tasks: { readonly created: number; readonly skipped: number; readonly failed: number };
  /** Có khi chép thành viên: `copied` là số người thêm vào (không tính người gọi); `failed` là không chép được. */
  readonly members?: { readonly copied: number; readonly failed: boolean };
}

/** `POST /work-items/:id/clone`: nhân bản một công việc (kèm việc con) ngay dưới cùng cha, cùng dự án. */
export interface CloneWorkItemRequest {
  /** Tên bản sao; bỏ trống thì "<tên gốc> (bản sao)". */
  readonly title?: string;
  /** Chép cả nhánh việc con; mặc định có. */
  readonly includeChildren?: boolean;
  /** Giữ người phụ trách và người cùng thực hiện; mặc định không. */
  readonly keepAssignees?: boolean;
  /** Dời ngày dự kiến theo số ngày (âm là lùi); bỏ trống là giữ nguyên. */
  readonly shiftDays?: number;
}

export interface CloneWorkItemResult {
  readonly item: WorkItem;
  readonly created: number;
  readonly skipped: number;
  readonly failed: number;
}

/** Giới hạn danh sách công việc tạo sẵn (mẫu của tenant và danh sách lúc tạo dự án). */
export const MAX_PROJECT_TEMPLATE_TASKS = 30;
export const MAX_PROJECT_TEMPLATE_TITLE_LENGTH = 200;
/** Mẫu gợi ý khi tenant chưa tự đặt. */
export const DEFAULT_PROJECT_TASK_TITLES: readonly string[] = [
  'Hợp đồng',
  'Triển khai',
  'Chi phí thực hiện',
  'Nghiệm thu hoàn thành',
];

/** Mã dự án không có mặt: đã tạo thì không đổi được. */
export interface UpdateProjectRequest {
  readonly name?: string;
  readonly description?: string;
  readonly status?: ProjectStatus;
  readonly ownerUserId?: string;
  /** Phòng ban phụ trách (đơn vị trên cây tổ chức); `null` là bỏ. */
  readonly orgUnitId?: string | null;
  readonly customerRef?: string;
  /** `null` gỡ khách hàng khỏi dự án. */
  readonly customerId?: string | null;
  /** `null` gỡ dự án khỏi nhóm. */
  readonly projectType?: string | null;
  /** Thay toàn bộ nhãn của dự án. */
  readonly tagIds?: readonly string[];
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  /** Đổi cách tính tiến độ; tiến độ dự án được tính lại ngay. */
  readonly progressMethod?: ProjectProgressMethod;
  /**
   * @deprecated Tiến độ dự án không còn nhập tay: server bỏ qua trường này (giữ để bản giao diện cũ gửi lên không
   * lỗi).
   */
  readonly manualProgressPercent?: number | null;
}

/** Một nhóm dự án trong danh mục, kèm số dự án người gọi thấy được thuộc nhóm đó. */
export interface ProjectTypeOption {
  readonly name: string;
  readonly count: number;
}

/** Nhóm dự án trong danh mục do tenant tự quản ở Cài đặt. */
export interface ProjectGroup {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
  /** Mã viết tắt, dùng cho token `{NHOM}` của quy tắc mã dự án. */
  readonly code?: string;
  /** Số dự án thuộc nhóm, tính trên cả tenant. */
  readonly projectCount: number;
}

export interface ProjectGroupList {
  readonly items: readonly ProjectGroup[];
  /** Người gọi được thêm, sửa, xoá nhóm (quản trị tenant). */
  readonly canEdit: boolean;
}

export interface SaveProjectGroupRequest {
  readonly name: string;
  /** Mã viết tắt; rỗng là bỏ mã. Bỏ trống trường thì giữ mã cũ khi sửa. */
  readonly code?: string;
}

/**
 * Một nhóm báo cáo của tenant (Cài đặt > Nhóm báo cáo). Ít nhóm hơn nhóm dự án và độc lập với nhóm dự án; mỗi dự án
 * được gán tối đa một nhóm để xuất báo cáo doanh thu theo lĩnh vực.
 */
export interface ProjectReportGroup {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
}

export interface ProjectReportGroupList {
  readonly items: readonly ProjectReportGroup[];
  /** Người gọi được thêm, sửa, xoá, sắp xếp nhóm (quản trị tenant). */
  readonly canEdit: boolean;
}

/** Thay cả danh sách nhóm báo cáo; dòng có `id` là nhóm cũ (giữ id để dự án đã gán không mất nhóm). */
export interface SaveProjectReportGroupsRequest {
  readonly items: readonly { readonly id?: string; readonly name: string }[];
}

/** Gán hay bỏ (`null`) nhóm báo cáo của một dự án. */
export interface SetProjectReportGroupRequest {
  readonly reportGroupId: string | null;
}

/** Số phòng ban tối đa trong cấu hình "Tự động thêm phòng ban vào dự án mới". */
export const AUTO_PROJECT_UNITS_MAX = 50;
/** Trần số người được tự thêm vào MỘT dự án mới; vượt thì cắt và ghi log cảnh báo. */
export const AUTO_PROJECT_MEMBERS_MAX = 300;
/** Từ ngưỡng này trở lên (số người thật sự được thêm) thì không gửi thông báo "được thêm vào dự án". */
export const AUTO_PROJECT_NOTIFY_MAX = 50;

/**
 * Một phòng ban tự động thêm vào dự án mới: mọi nhân sự đang hoạt động của phòng ban (kèm đơn vị con nếu
 * `includeChildren`) vào dự án với vai trò `projectRoleId` (khoá trong "Vai trò trong dự án" của tenant, không phải
 * `owner`).
 */
export interface AutoProjectUnit {
  readonly unitId: string;
  readonly projectRoleId: string;
  readonly includeChildren: boolean;
  /**
   * Người của phòng ban này KHÔNG tự thêm từ dòng này (bớt thành viên thừa). Vắng hoặc rỗng: thêm cả phòng ban. Người
   * bị loại vẫn được thêm nếu có trong danh sách nhân viên cụ thể hoặc thuộc một phòng ban khác không loại họ.
   */
  readonly excludedUserIds?: readonly string[];
}

/** Số người tối đa loại trừ cho MỘT phòng ban. */
export const AUTO_PROJECT_EXCLUDED_MAX = 500;
/** Số nhân viên cụ thể tối đa trong cấu hình tự thêm. */
export const AUTO_PROJECT_USERS_MAX = 300;

/**
 * Một nhân viên cụ thể tự thêm vào dự án mới (ngoài các phòng ban) với vai `projectRoleId` (không phải `owner`). Vai
 * cá nhân luôn thắng vai từ phòng ban; mỗi người chỉ xuất hiện một lần.
 */
export interface AutoProjectUser {
  readonly userId: string;
  readonly projectRoleId: string;
}

/** Số người tối đa trả về cho MỘT phòng ban trong xem trước (kèm `count` thật). */
export const AUTO_PROJECT_PREVIEW_LIST_MAX = 300;

/** Xem trước cấu hình đang soạn (chưa lưu). Chỉ quản trị gọi được vì có danh sách người. */
export interface AutoProjectUnitsPreviewRequest {
  readonly units: readonly AutoProjectUnit[];
  /** Nhân viên cụ thể đang soạn; vắng thì coi như rỗng. */
  readonly users?: readonly AutoProjectUser[];
}

export interface AutoProjectPreviewMember {
  readonly userId: string;
  readonly name: string;
  readonly positionTitle?: string;
  /** Đơn vị trực thuộc của người này (tên, nối bằng dấu phẩy). */
  readonly orgUnitName?: string;
  /** Các phòng ban KHÁC trong cấu hình mà người này cũng thuộc. */
  readonly alsoIn: readonly { readonly unitId: string; readonly name: string }[];
  /** Vai sẽ được áp thật: vai nhiều quyền hơn trong các phòng ban người này thuộc, hoà thì phòng ban đứng trước. */
  readonly effectiveRoleId: string;
  /** Phòng ban cho vai đó; vắng khi vai lấy từ danh sách nhân viên cụ thể. */
  readonly effectiveFromUnitId?: string;
  /** Vai lấy từ danh sách nhân viên cụ thể (thắng vai phòng ban). */
  readonly effectiveFromPersonal?: boolean;
  /** Bị cắt vì vượt trần số người mỗi dự án: sẽ KHÔNG được thêm. */
  readonly cut: boolean;
  /** Đã loại khỏi dòng phòng ban này: không được thêm từ dòng này (hiện mờ để hoàn tác). */
  readonly excluded?: boolean;
}

/** Một nhân viên cụ thể trong xem trước. */
export interface AutoProjectPreviewUser {
  readonly userId: string;
  readonly name: string;
  readonly positionTitle?: string;
  readonly orgUnitName?: string;
  readonly projectRoleId: string;
  /** false: bị bỏ qua khi tạo dự án (đã nghỉ, chưa có tài khoản hoặc vai đã bị xoá); xem `reason`. */
  readonly usable: boolean;
  readonly reason?: string;
  /** Bị cắt vì vượt trần số người mỗi dự án. */
  readonly cut: boolean;
  /** Cũng nằm trong các phòng ban đã cấu hình này (vai cá nhân thắng). */
  readonly alsoIn: readonly { readonly unitId: string; readonly name: string }[];
}

export interface AutoProjectPreviewUnit {
  readonly unitId: string;
  readonly name: string;
  readonly projectRoleId: string;
  readonly includeChildren: boolean;
  /** false: bị bỏ qua khi thực thi (ví dụ vai đã bị xoá). */
  readonly usable: boolean;
  /** Số người thật sự được thêm từ phòng ban (không tính người đã loại; có thể nhiều hơn `members`). */
  readonly count: number;
  /** Số người đã loại khỏi dòng này (hiện trong `members` với `excluded`). */
  readonly excludedCount?: number;
  readonly members: readonly AutoProjectPreviewMember[];
  readonly listTruncated: boolean;
}

export interface AutoProjectUnitsPreview {
  readonly units: readonly AutoProjectPreviewUnit[];
  /** Nhân viên cụ thể đang soạn (theo thứ tự gửi lên). */
  readonly users?: readonly AutoProjectPreviewUser[];
  /** Số người duy nhất (trước khi áp trần). */
  readonly uniqueTotal: number;
  /** Số người thật sự được thêm (sau trần). */
  readonly addedTotal: number;
  readonly truncated: boolean;
  readonly truncatedCount: number;
  /** Tên (tối đa 20) những người bị cắt. */
  readonly cutMembers: readonly { readonly userId: string; readonly name: string }[];
  readonly warnings: readonly string[];
  /** Không đọc được danh bạ tổ chức nên chưa xem trước được. */
  readonly degraded?: boolean;
}

/** Cài đặt đóng hồ sơ dự án (Cài đặt > Đóng hồ sơ dự án). */
export interface ProjectArchiveSettings {
  /** Tự đóng hồ sơ (đưa vào Lưu trữ) khi mọi công việc của dự án đã hoàn thành hoặc đã huỷ. */
  readonly autoArchive: boolean;
  /** Mở lưu trữ dự án đã Hoàn thành: về Đang chạy hay giữ nguyên trạng thái Hoàn thành. */
  readonly reopenProject: ReopenProjectPolicy;
  /** Trao đổi (chat) trong dự án đã lưu trữ: chặn hay vẫn cho nhắn. */
  readonly chatOnArchived: ChatOnArchivedPolicy;
  /** Tạo dự án mới thì tự tạo sẵn công việc theo danh sách mẫu bên dưới. */
  readonly defaultTasksEnabled: boolean;
  /** Danh sách công việc mẫu theo thứ tự; người tạo dự án thêm hoặc bớt được cho từng dự án. */
  readonly defaultTaskTitles: readonly string[];
  /** Cách tính tiến độ mặc định cho dự án mới (người tạo vẫn đổi được cho từng dự án). */
  readonly defaultProgressMethod: ProjectProgressMethod;
  /** Báo cáo tiến độ 100% thì công việc chuyển sang trạng thái này. */
  readonly progressReportCompleteStatus: ProgressReportCompleteStatus;
  /** Báo 100% bắt buộc ghi mô tả. */
  readonly progressReportRequireDescription: boolean;
  /** Báo tiến độ trên 0% cho việc đang Chưa làm thì tự chuyển sang Đang làm. */
  readonly progressReportStartsWork: boolean;
  /** Cách công việc phản ứng với hồ sơ Quy trình gắn kèm (Cài đặt > Liên kết Quy trình). */
  readonly procedureLink: ProcedureLinkSettings;
  /** Phòng ban tự thêm vào dự án mới (chụp lúc tạo, không theo dõi thay đổi sau này). Rỗng: không tự thêm. */
  readonly autoProjectUnits: readonly AutoProjectUnit[];
  /** Nhân viên cụ thể tự thêm (chỉ người sửa được cấu hình mới nhận danh sách; người khác nhận `[]` và xem `autoProjectUserCount`). */
  readonly autoProjectUsers: readonly AutoProjectUser[];
  readonly autoProjectUserCount: number;
  readonly canEdit: boolean;
}

export interface SaveProjectArchiveSettingsRequest {
  readonly autoArchive?: boolean;
  readonly reopenProject?: ReopenProjectPolicy;
  readonly chatOnArchived?: ChatOnArchivedPolicy;
  readonly defaultTasksEnabled?: boolean;
  readonly defaultTaskTitles?: readonly string[];
  readonly defaultProgressMethod?: ProjectProgressMethod;
  readonly progressReportCompleteStatus?: ProgressReportCompleteStatus;
  readonly progressReportRequireDescription?: boolean;
  readonly progressReportStartsWork?: boolean;
  /** Thay cả danh sách phòng ban tự thêm; gửi mảng rỗng để tắt. */
  readonly autoProjectUnits?: readonly AutoProjectUnit[];
  /** Thay cả danh sách nhân viên cụ thể tự thêm; gửi mảng rỗng để bỏ hết. */
  readonly autoProjectUsers?: readonly AutoProjectUser[];
  /** Gửi từng phần: trường vắng giữ giá trị hiện tại. */
  readonly procedureLink?: Partial<ProcedureLinkSettings>;
}

/** Dự án đã lưu trữ chỉ xem; riêng trao đổi do tenant chọn: `block` chặn nhắn, `allow` vẫn cho nhắn. Mặc định `block`. */
export const CHAT_ON_ARCHIVED_POLICIES = ['block', 'allow'] as const;
export type ChatOnArchivedPolicy = (typeof CHAT_ON_ARCHIVED_POLICIES)[number];
export const DEFAULT_CHAT_ON_ARCHIVED_POLICY: ChatOnArchivedPolicy = 'block';

/**
 * Ai được hoàn tác (mở lại) một công việc đã hoàn thành, do người tạo việc chọn:
 * `assignee` người phụ trách / cùng thực hiện và quản lý dự án · `manager` chỉ quản lý dự án ·
 * `none` không hoàn tác được (chỉ chủ nhiệm huỷ hiệu lực rồi lập việc điều chỉnh). Mặc định `assignee`.
 */
export const WORK_ITEM_REOPEN_POLICIES = ['assignee', 'manager', 'none'] as const;
export type WorkItemReopenPolicy = (typeof WORK_ITEM_REOPEN_POLICIES)[number];
export const DEFAULT_WORK_ITEM_REOPEN_POLICY: WorkItemReopenPolicy = 'assignee';

/**
 * Cài đặt của tenant khi mở lưu trữ một dự án đang `completed`: `reactivate` đưa dự án về Đang chạy,
 * `keep` chỉ bỏ dấu lưu trữ và giữ nguyên trạng thái Hoàn thành.
 */
export const REOPEN_PROJECT_POLICIES = ['reactivate', 'keep'] as const;
export type ReopenProjectPolicy = (typeof REOPEN_PROJECT_POLICIES)[number];
export const DEFAULT_REOPEN_PROJECT_POLICY: ReopenProjectPolicy = 'reactivate';

export interface SetProjectMembersRequest {
  readonly members: readonly { readonly userId: string; readonly role: ProjectRole }[];
}

/* =========================================================================
   KHÁCH HÀNG & HỢP ĐỒNG

   Khách hàng là chủ quản của dự án. Mỗi khách hàng có nhiều hợp đồng. Dự án
   trỏ tới khách hàng qua `customerId` (xem phần DỰ ÁN ở trên).
   ========================================================================= */

export interface Customer {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly note?: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /**
   * Id khách ở Bán hàng mà dòng này là bản sao (D1); vắng là khách tạo trong
   * Workspace, chưa gắn với Bán hàng.
   */
  readonly crmCustomerId?: string;
}

/** Dòng danh sách khách hàng, kèm vài số liệu tổng hợp để khỏi gọi thêm API. */
export interface CustomerSummary extends Customer {
  readonly contractCount: number;
  readonly projectCount: number;
}

export interface CreateCustomerRequest {
  readonly code: string;
  readonly name: string;
  readonly note?: string;
}

/** Mã khách hàng không đổi sau khi tạo. */
export interface UpdateCustomerRequest {
  readonly name?: string;
  readonly note?: string | null;
}

/**
 * Khách hàng Bán hàng để chọn ở form dự án khi tenant bật phân hệ crm (D1).
 * Workspace tra qua API nội bộ của Bán hàng; chọn một khách thì Workspace tạo
 * (hoặc gắn) bản sao cục bộ rồi dự án trỏ tới bản sao đó.
 */
export interface CrmCustomerOption {
  readonly crmCustomerId: string;
  readonly code: string;
  readonly name: string;
  readonly taxCode: string | null;
  /** Bản sao trong Workspace, nếu đã có. */
  readonly customerId?: string;
}

/** `GET /v1/crm-customers`: `enabled = false` khi tenant không bật Bán hàng (danh sách rỗng). */
export interface CrmCustomerSearchResult {
  readonly enabled: boolean;
  readonly items: readonly CrmCustomerOption[];
}

/**
 * `POST /v1/crm-customers/:crmCustomerId/link`. `customerId` (chỉ quản trị)
 * chỉ định khách Workspace có sẵn để gắn, dùng khi chuyển khách cũ sang Bán
 * hàng mà mã ở hai bên khác nhau; vắng thì gắn theo mã hoặc tạo bản sao mới.
 */
export interface LinkCrmCustomerRequest {
  readonly customerId?: string;
}

export const CONTRACT_STATUSES = ['draft', 'active', 'completed', 'cancelled'] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export interface Contract {
  readonly id: string;
  readonly customerId: string;
  readonly code: string;
  readonly name: string;
  readonly status: ContractStatus;
  /** Giá trị hợp đồng (VND). */
  readonly value?: number;
  readonly signedDate?: string;
  readonly note?: string;
  /** Dự án gắn với hợp đồng (tuỳ chọn). */
  readonly projectId?: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateContractRequest {
  readonly customerId: string;
  readonly code: string;
  readonly name: string;
  readonly status?: ContractStatus;
  readonly value?: number;
  readonly signedDate?: string;
  readonly note?: string;
  /** Dự án gắn với hợp đồng (tuỳ chọn). */
  readonly projectId?: string;
}

/** Mã hợp đồng và khách hàng chủ quản không đổi sau khi tạo. */
export interface UpdateContractRequest {
  readonly name?: string;
  readonly status?: ContractStatus;
  readonly value?: number | null;
  readonly signedDate?: string | null;
  readonly note?: string | null;
  /** `null` gỡ liên kết dự án khỏi hợp đồng. */
  readonly projectId?: string | null;
}

/* =========================================================================
   CÔNG VIỆC
   ========================================================================= */

export interface WorkItem {
  readonly id: string;
  readonly projectId: string;
  /** Lý do vướng mắc người thực hiện đã ghi; chỉ có khi `status` là `blocked`, rời trạng thái đó thì bị xoá. */
  readonly blockedReason?: string;
  readonly parentId?: string;
  readonly code: string;
  readonly title: string;
  readonly description?: string;
  readonly itemType: WorkItemType;
  readonly executionType: WorkItemExecutionType;
  readonly status: WorkItemStatus;
  readonly priority: WorkItemPriority;
  /** Người phụ trách chính: chịu trách nhiệm và nhận thông báo giao việc. */
  readonly assigneeUserId?: string;
  /**
   * Người cùng thực hiện, ngoài người phụ trách. Có mặt khi đọc cây hay chi
   * tiết công việc; các phản hồi ghi khác có thể vắng.
   */
  readonly participantUserIds?: readonly string[];
  /** Nhãn gắn vào công việc (id của `Tag`), cùng quy ước có mặt như trên. */
  readonly tagIds?: readonly string[];
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
  readonly actualStart?: string;
  readonly actualEnd?: string;
  readonly estimateHours?: number;
  /**
   * Tỷ trọng của công việc khi dự án tính tiến độ theo tỷ trọng công việc (`weighted_weight`). Chỉ công việc gốc có
   * tác dụng; vắng nghĩa là chưa đặt.
   */
  readonly weight?: number;
  /** Cách tính tiến độ của công việc; server luôn trả, vắng được hiểu là `manual`. */
  readonly progressMethod?: WorkItemProgressMethod;
  /** Khối lượng cần làm và đơn vị (cách `quantity`). */
  readonly quantityTarget?: number;
  readonly quantityUnit?: string;
  /** Khối lượng đã làm (0 khi chưa báo); server luôn trả. */
  readonly quantityDone?: number;
  /** Cách `child_weight`: chia đều tỷ trọng cho các việc con, bỏ qua `weight` của con. */
  readonly equalChildWeight?: boolean;
  /** Tiến độ dự kiến theo tiến trình thời gian (từ ngày bắt đầu đến hạn dự kiến); vắng khi thiếu ngày. */
  readonly expectedProgressPercent?: number;
  /** Tiến độ hiển thị: giá trị nhập tay nếu có, không thì giá trị tự tính. */
  readonly progressPercent: number;
  /** Tiến độ tự tính (việc cha: từ việc con; việc lá: theo trạng thái và lần nhập cũ). */
  readonly autoProgressPercent?: number;
  /** `true` khi `progressPercent` là giá trị người dùng nhập tay. */
  readonly progressManual?: boolean;
  readonly sortOrder: number;
  readonly depth: number;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Lần cuối trạng thái công việc đổi (lúc tạo nếu chưa đổi lần nào). */
  readonly statusChangedAt?: string;
  /**
   * Có khi công việc bị huỷ hiệu lực. Khi đó `status = 'cancelled'` và công
   * việc không mở lại được; cần điều chỉnh thì lập công việc mới.
   */
  readonly reversal?: WorkItemReversal;
  /** Công việc này là công việc điều chỉnh của một công việc đã huỷ hiệu lực. */
  readonly adjustmentOfId?: string;
  /** Điều kiện phải xác nhận trước khi hoàn thành; vắng khi công việc không đặt điều kiện. */
  readonly completion?: WorkItemCompletionPolicy;
  /** Ai được hoàn tác công việc sau khi hoàn thành. Vắng nghĩa là `assignee`. */
  readonly reopenPolicy?: WorkItemReopenPolicy;
}

/** Điều kiện lọc của `GET /v1/work-items`. */
export type WorkItemSearchState = 'open' | 'overdue' | 'blocked';

/** Một dòng của `GET /v1/work-items`: công việc kèm tên dự án và người phụ trách. */
export interface ProjectWorkItem extends WorkItem {
  readonly projectCode: string;
  readonly projectName: string;
  readonly assigneeName?: string;
}

export interface WorkItemReversal {
  readonly reversedAt: string;
  readonly reversedBy?: string;
  readonly reversedByName?: string;
  readonly reason: string;
  readonly adjustmentRequested: boolean;
}

/** Huỷ hiệu lực công việc đã hoàn thành (chủ nhiệm dự án hoặc quản trị). */
export interface ReverseWorkItemRequest {
  readonly reason: string;
  /**
   * Lập công việc điều chỉnh. Công việc theo quy trình: người giữ vai S nhận
   * thông báo lập hồ sơ mới; công việc thủ công: mở form tạo việc điền sẵn.
   */
  readonly createAdjustment: boolean;
}

/**
 * Cây được trả về dạng PHẲNG kèm `parentId` và `depth`.
 *
 * Client tự dựng cây từ danh sách phẳng. Trả về JSON lồng nhau sẽ phình rất
 * nhanh ở cây 10 cấp và khó cập nhật một node lẻ.
 */
export interface WorkItemTree {
  readonly items: readonly WorkItem[];
  /** Yêu cầu mở hồ sơ của các công việc "Theo quy trình", để cây hiện đang chờ / bị từ chối. */
  readonly procedureRequests?: readonly WorkItemProcedureRequest[];
}

/**
 * Yêu cầu Quy trình mở hồ sơ cho một công việc "Theo quy trình".
 *
 * Workspace không gọi sang Quy trình: nó ghi yêu cầu này và phát sự kiện, Quy
 * trình tự kiểm quyền rồi mở hồ sơ và báo lại kết quả.
 */
export interface WorkItemProcedureRequest {
  readonly workItemId: string;
  readonly definitionId: string;
  readonly status: 'pending' | 'started' | 'rejected';
  readonly instanceId?: string;
  readonly error?: string;
  readonly updatedAt: string;
}

/** Gửi lại yêu cầu mở hồ sơ (Thử lại), có thể với quy trình khác. */
export interface RequestWorkItemProcedureRequest {
  readonly definitionId: string;
}

/** Đổi quy trình của công việc đã có hồ sơ: xoá hồ sơ cũ, mở hồ sơ mới theo quy trình này. */
export interface ChangeWorkItemProcedureRequest {
  readonly definitionId: string;
}

/** Trạng thái một bước của hồ sơ quy trình (sao chép từ module Quy trình, không import chéo hợp đồng). */
export type ProcedureStepViewStatus =
  | 'pending'
  | 'active'
  | 'ready'
  | 'completed'
  | 'returned'
  | 'rejected'
  | 'cancelled'
  | 'skipped';

/** Một bước của hồ sơ quy trình, đủ để vẽ đường đi; không có bình luận hay giá trị thuộc tính của hồ sơ. */
export interface ProcedureStepView {
  readonly id: string;
  readonly name: string;
  /** Thứ tự trong định nghĩa quy trình; có rẽ nhánh thì số có thể nhảy cóc. */
  readonly order: number;
  readonly status: ProcedureStepViewStatus;
  /** Pha RACI đang xử lý ở bước này (S, R, E, C, A) nếu có. */
  readonly roleStage?: string | null;
  /** Người, chức danh hoặc đơn vị phụ trách; bước đã chốt thì là người đã quyết định thật. */
  readonly assigneeLabel: string;
  readonly slaHours?: number;
  readonly slaDueAt?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

/** Một nhánh của điểm rẽ: nhãn và các bước riêng của nhánh (id bước của hồ sơ, theo thứ tự chạy). */
export interface ProcedureBranchView {
  readonly id: string;
  readonly label: string;
  readonly isDefault: boolean;
  readonly stepIds: readonly string[];
}

/** Điểm rẽ nhánh đứng ngay sau bước `afterStepId` (id bước của hồ sơ). Không kèm giá trị thuộc tính đã dùng để quyết. */
export interface ProcedureGatewayView {
  readonly id: string;
  readonly name: string;
  readonly afterStepId: string;
  /** Nhánh đã được chọn; vắng khi hồ sơ chưa tới điểm rẽ này. */
  readonly chosenBranchId?: string;
  readonly branches: readonly ProcedureBranchView[];
}

/** Một dòng nhật ký hồ sơ đã lọc: bỏ bình luận, lý do và mã người dùng. */
export interface ProcedureStepEvent {
  readonly id: string;
  readonly action: string;
  readonly actorName: string;
  readonly createdAt: string;
  readonly stepId?: string;
}

/**
 * Các bước hồ sơ quy trình gắn với một công việc. Workspace đọc phía server rồi trả về đây,
 * nên ai xem được công việc thì xem được các bước, không cần là người tham gia hồ sơ.
 */
export interface WorkItemProcedureSteps {
  /** Công việc có gắn hồ sơ đã mở. */
  readonly linked: boolean;
  /** `false` khi đã gắn nhưng không đọc được module Quy trình lúc này (giao diện báo tạm thời). */
  readonly available: boolean;
  readonly instanceId?: string;
  readonly instanceCode?: string;
  /** running, completed, rejected, cancelled hoặc reversed. */
  readonly status?: string;
  readonly currentStepId?: string;
  readonly completedAt?: string;
  /** Tiến độ tính trên đường đi thực tế (bỏ nhánh không đi). */
  readonly progress?: { readonly completed: number; readonly total: number };
  readonly steps: readonly ProcedureStepView[];
  /** Các điểm rẽ nhánh của quy trình; rỗng hoặc vắng khi quy trình đi một đường. */
  readonly gateways?: readonly ProcedureGatewayView[];
  readonly events: readonly ProcedureStepEvent[];
}

export interface CreateWorkItemRequest {
  readonly projectId: string;
  readonly parentId?: string;
  readonly title: string;
  readonly description?: string;
  readonly itemType?: WorkItemType;
  readonly executionType?: WorkItemExecutionType;
  readonly priority?: WorkItemPriority;
  readonly assigneeUserId?: string;
  readonly participantUserIds?: readonly string[];
  readonly tagIds?: readonly string[];
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
  readonly estimateHours?: number;
  /** Tỷ trọng (xem `WorkItem.weight`); bỏ trống là chưa đặt. */
  readonly weight?: number | null;
  /** Cách tính tiến độ; bỏ trống là `manual`. */
  readonly progressMethod?: WorkItemProgressMethod;
  /** Bắt buộc và lớn hơn 0 khi `progressMethod` là `quantity`. */
  readonly quantityTarget?: number;
  readonly quantityUnit?: string;
  readonly equalChildWeight?: boolean;
  /** Đầu việc tạo sẵn (cách `checklist`), theo thứ tự. */
  readonly checklistTitles?: readonly string[];
  /**
   * Quy trình sẽ mở cho công việc "Theo quy trình". Workspace chỉ ghi yêu cầu
   * và phát sự kiện; hồ sơ do Quy trình tự mở rồi báo về.
   */
  readonly procedureDefinitionId?: string;
  /** Công việc điều chỉnh cho một công việc đã huỷ hiệu lực (cùng dự án). */
  readonly adjustmentOfId?: string;
  /** Phương tiện di chuyển; xe công ty được giữ chỗ trên Lịch xe của HRM. */
  readonly transport?: TransportInput | null;
  /** Điều kiện phải xác nhận trước khi hoàn thành; bỏ trống là không đặt điều kiện. */
  readonly completion?: WorkItemCompletionInput | null;
  /** Ai được hoàn tác công việc sau khi hoàn thành; bỏ trống là `assignee`. */
  readonly reopenPolicy?: WorkItemReopenPolicy;
  /**
   * Công việc cha đã hoàn thành: `true` mở lại cha (và các cha đã xong phía trên) về Đang làm rồi mới tạo;
   * bỏ trống thì từ chối với mã `PARENT_ITEM_DONE`.
   */
  readonly reopenParent?: boolean;
}

export interface UpdateWorkItemRequest {
  readonly title?: string;
  readonly description?: string;
  readonly priority?: WorkItemPriority;
  readonly assigneeUserId?: string | null;
  /** Thay toàn bộ danh sách người cùng thực hiện; `[]` gỡ hết. */
  readonly participantUserIds?: readonly string[];
  /** Thay toàn bộ nhãn của công việc; `[]` gỡ hết. */
  readonly tagIds?: readonly string[];
  readonly plannedStart?: string | null;
  readonly plannedEnd?: string | null;
  readonly estimateHours?: number | null;
  /** Tỷ trọng (xem `WorkItem.weight`); `null` bỏ tỷ trọng. */
  readonly weight?: number | null;
  /** Đổi cách tính tiến độ; tiến độ được tính lại theo cách mới. */
  readonly progressMethod?: WorkItemProgressMethod;
  readonly quantityTarget?: number | null;
  readonly quantityUnit?: string | null;
  readonly equalChildWeight?: boolean;
  readonly progressPercent?: number;
  /** Tiến độ nhập tay, được dùng thay giá trị tự tính; `null` quay về tự tính. */
  readonly manualProgressPercent?: number | null;
  /** Bỏ trống: giữ nguyên; `null`: bỏ phương tiện (trả xe nếu đang giữ). */
  readonly transport?: TransportInput | null;
  /** Bỏ trống: giữ nguyên; `null`: bỏ hết điều kiện; còn lại thay toàn bộ. */
  readonly completion?: WorkItemCompletionInput | null;
  /** Bỏ trống: giữ nguyên. Chỉ quản lý hoặc người tạo việc đổi được, và không đổi khi việc đã hoàn thành. */
  readonly reopenPolicy?: WorkItemReopenPolicy;
}

/** Độ dài tối đa của lý do vướng mắc. */
export const BLOCKED_REASON_MAX_LENGTH = 1000;

/**
 * Cách tính tiến độ của công việc (bám 1Office).
 *  · `manual`       theo % người làm tự báo (mặc định).
 *  · `quantity`     theo khối lượng đã làm trên khối lượng cần làm.
 *  · `checklist`    theo tỷ lệ đầu việc đã tích.
 *  · `child_weight` việc cha tính theo tỷ trọng của các việc con (hoặc chia đều).
 */
export const WORK_ITEM_PROGRESS_METHODS = ['manual', 'quantity', 'checklist', 'child_weight'] as const;
export type WorkItemProgressMethod = (typeof WORK_ITEM_PROGRESS_METHODS)[number];
export const DEFAULT_WORK_ITEM_PROGRESS_METHOD: WorkItemProgressMethod = 'manual';

/** Giới hạn khối lượng (khớp NUMERIC(14,2)), đơn vị, và đầu việc của một công việc. */
export const MAX_WORK_ITEM_QUANTITY = 999_999_999_999;
export const QUANTITY_UNIT_MAX_LENGTH = 30;
export const MAX_CHECKLIST_ITEMS = 50;
export const CHECKLIST_TITLE_MAX_LENGTH = 200;

/** Một đầu việc trong danh sách đầu việc của công việc. */
export interface WorkItemChecklistItem {
  readonly id: string;
  readonly workItemId: string;
  readonly title: string;
  readonly done: boolean;
  readonly doneAt?: string;
  readonly doneBy?: string;
  readonly sortOrder: number;
}

/** Một đầu việc của Công việc khác (việc ngoài dự án); cùng hình dạng với `WorkItemChecklistItem`, khoá theo `taskId`. */
export interface StandaloneTaskChecklistItem {
  readonly id: string;
  readonly taskId: string;
  readonly title: string;
  readonly done: boolean;
  readonly doneAt?: string;
  readonly doneBy?: string;
  readonly sortOrder: number;
}

/** Độ dài tối đa của mô tả trong một báo cáo tiến độ. */
export const PROGRESS_REPORT_DESCRIPTION_MAX_LENGTH = 2000;

/** Trạng thái công việc chuyển sang khi báo 100% (cài đặt chung). `review` là Chờ duyệt, người khác xác nhận hoàn thành. */
export const PROGRESS_REPORT_COMPLETE_STATUSES = ['done', 'review'] as const;
export type ProgressReportCompleteStatus = (typeof PROGRESS_REPORT_COMPLETE_STATUSES)[number];
export const DEFAULT_PROGRESS_REPORT_COMPLETE_STATUS: ProgressReportCompleteStatus = 'done';

/** Một lần báo cáo tiến độ của công việc; lịch sử, không phải nguồn tính tiến độ. */
export interface WorkItemProgressReport {
  readonly id: string;
  readonly workItemId: string;
  /** Ngày báo cáo `YYYY-MM-DD`. */
  readonly reportedOn: string;
  readonly reportedBy: string;
  readonly percent: number;
  /** Khối lượng đã làm tại lúc báo (cách `quantity`). */
  readonly quantityDone?: number;
  readonly description?: string;
  readonly createdAt: string;
}

/** Một lần báo cáo tiến độ của Công việc khác (việc ngoài dự án). */
export interface StandaloneTaskProgressReport {
  readonly id: string;
  readonly taskId: string;
  readonly reportedOn: string;
  readonly reportedBy: string;
  readonly percent: number;
  readonly description?: string;
  readonly createdAt: string;
}

export interface ReportWorkItemProgressRequest {
  /**
   * Số nguyên 0–100. Với việc tính theo khối lượng thì bỏ trống: server tính từ `quantityDone`.
   */
  readonly percent?: number;
  /** Khối lượng đã làm (tổng cộng, không phải phần thêm); chỉ cho việc tính theo khối lượng. */
  readonly quantityDone?: number;
  readonly description?: string;
  /** Ngày báo cáo `YYYY-MM-DD`, không sau hôm nay; bỏ trống là hôm nay. */
  readonly reportedOn?: string;
}

export interface ChangeWorkItemStatusRequest {
  readonly status: WorkItemStatus;
  /**
   * Với `status: 'blocked'` đây là LÝ DO VƯỚNG MẮC và bắt buộc (không rỗng, tối đa `BLOCKED_REASON_MAX_LENGTH`).
   * Việc đang `blocked` mà gửi lại `blocked` kèm `note` thì chỉ cập nhật lý do.
   */
  readonly note?: string;
  /** Id các điều kiện hoàn thành người dùng đã tích; chỉ xét khi chuyển sang `done`. */
  readonly confirmedConditionIds?: readonly string[];
}

/** Đổi cha và vị trí trong cây cùng lúc. */
export interface MoveWorkItemRequest {
  readonly parentId?: string | null;
  readonly sortOrder?: number;
  /**
   * Chuyển việc chưa xong vào cha đã hoàn thành: `true` là đồng ý mở lại cha (và các cha đã xong phía trên) về "Đang làm",
   * tính lại tiến độ và báo cho người thực hiện; vắng thì server từ chối bằng `PARENT_ITEM_DONE`.
   */
  readonly reopenParent?: boolean;
}

/* =========================================================================
   NHÃN VÀ MẪU LỌC
   ========================================================================= */

/** Nhãn dùng chung trong tenant, gắn được vào công việc. */
export interface Tag {
  readonly id: string;
  readonly name: string;
  /** Màu nền dạng `#rrggbb`; vắng thì giao diện tự chọn theo tên. */
  readonly color?: string;
  readonly isActive: boolean;
}

export interface CreateTagRequest {
  readonly name: string;
  readonly color?: string;
}

export interface UpdateTagRequest {
  readonly name?: string;
  readonly color?: string | null;
  readonly isActive?: boolean;
}

export const SAVED_FILTER_VIEWS = [
  'projects',
  'work_items',
  'documents',
  'calendar',
  'reports',
  /** Tab "Đơn từ" của dự án. */
  'project_requests',
] as const;
export type SavedFilterView = (typeof SAVED_FILTER_VIEWS)[number];

/**
 * Bộ lọc đã lưu ("Mẫu lọc"). `filter` là dữ liệu của chính màn hình dùng nó;
 * server chỉ lưu và trả lại, không diễn giải.
 */
export interface SavedFilter {
  readonly id: string;
  readonly viewKey: SavedFilterView;
  readonly name: string;
  readonly filter: Record<string, unknown>;
  /** Chia sẻ cho mọi thành viên dự án (`projectId`), không chỉ người lưu. */
  readonly isShared: boolean;
  readonly projectId?: string;
  readonly ownerUserId: string;
  readonly createdAt: string;
}

export interface CreateSavedFilterRequest {
  readonly viewKey: SavedFilterView;
  readonly name: string;
  readonly filter: Record<string, unknown>;
  readonly isShared?: boolean;
  readonly projectId?: string;
}

/* =========================================================================
   PHỤ THUỘC VÀ NHẬT KÝ
   ========================================================================= */

export interface WorkItemDependency {
  readonly id: string;
  readonly projectId: string;
  readonly predecessorId: string;
  readonly successorId: string;
  readonly dependencyType: DependencyType;
  readonly lagDays: number;
  readonly createdAt: string;
}

export interface AddDependencyRequest {
  readonly predecessorId: string;
  readonly dependencyType?: DependencyType;
  readonly lagDays?: number;
}

/** Các trường của công việc được ghi vào nhật ký sửa. */
export const WORK_ITEM_LOGGED_FIELDS = [
  'title',
  'description',
  'priority',
  'assigneeUserId',
  'participantUserIds',
  'tagIds',
  'plannedStart',
  'plannedEnd',
  'estimateHours',
  'weight',
  'progressMethod',
  'quantityTarget',
  'quantityUnit',
  'equalChildWeight',
  'progressPercent',
  'manualProgressPercent',
] as const;
export type WorkItemLoggedField = (typeof WORK_ITEM_LOGGED_FIELDS)[number];

/** Giá trị trước và sau của một trường; để thô (id người, id nhãn, ngày ISO), giao diện tự đổi ra chữ. */
export interface WorkItemFieldChange {
  readonly field: WorkItemLoggedField;
  readonly from: string | number | readonly string[] | null;
  readonly to: string | number | readonly string[] | null;
}

/**
 * Một dòng nhật ký của công việc: đổi trạng thái (`toStatus` có giá trị) hoặc sửa các trường (`changes` có giá trị).
 */
export interface WorkItemStatusHistoryEntry {
  readonly id: string;
  /** Rỗng với dòng ghi "đã xoá công việc": công việc đã bị gỡ nhưng vẫn giữ vết trong nhật ký dự án. */
  readonly workItemId?: string;
  readonly fromStatus?: WorkItemStatus;
  /** Vắng ở dòng sửa trường. */
  readonly toStatus?: WorkItemStatus;
  /** Chỉ có ở dòng sửa trường. */
  readonly changes?: readonly WorkItemFieldChange[];
  /** Điều kiện hoàn thành đã xác nhận, chỉ có ở dòng chuyển sang Hoàn thành của việc có đặt điều kiện. */
  readonly completionEvidence?: WorkItemCompletionEvidence;
  readonly note?: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

/* =========================================================================
   DTO CÒN LẠI

   Bổ sung theo giai đoạn: Báo cáo (P7) · Tài chính (P9).
   ========================================================================= */

/* =========================================================================
   LỊCH BIỂU (P2)
   ========================================================================= */

/** Họp · Sinh hoạt · Khác. Hạn công việc tự hiện trên lịch, không cần sự kiện riêng. */
export const EVENT_TYPES = ['meeting', 'activity', 'other'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_STATUSES = ['scheduled', 'cancelled'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const PARTICIPANT_RESPONSES = [
  'needs_action',
  'accepted',
  'declined',
  'tentative',
] as const;
export type ParticipantResponse = (typeof PARTICIPANT_RESPONSES)[number];

/** Tần suất lặp được hỗ trợ ở phiên bản này. Cột lưu chuỗi RRULE đúng chuẩn. */
export const RECURRENCE_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

/** Phạm vi khi sửa hoặc huỷ một buổi thuộc chuỗi lặp. */
export const RECURRENCE_SCOPES = ['single', 'following', 'all'] as const;
export type RecurrenceScope = (typeof RECURRENCE_SCOPES)[number];

/** Tối đa 100 người một sự kiện; danh sách dài hơn là dấu hiệu dùng sai công cụ. */
export const MAX_EVENT_PARTICIPANTS = 100;

export interface CalendarEvent {
  readonly id: string;
  readonly seriesId?: string;
  readonly projectId?: string;
  readonly workItemId?: string;
  readonly title: string;
  readonly description?: string;
  readonly location?: string;
  readonly eventType: EventType;
  readonly startAt: string;
  readonly endAt: string;
  readonly allDay: boolean;
  readonly timezone: string;
  readonly recurrenceRule?: string;
  readonly recurrenceUntil?: string;
  readonly recurrenceCount?: number;
  readonly orgUnitId?: string;
  readonly status: EventStatus;
  readonly organizerUserId: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Một lần xuất hiện đã khai triển trên lưới lịch.
 *
 * KHÔNG phải một dòng trong cơ sở dữ liệu: một chuỗi hằng tuần hai năm là một
 * dòng `calendar_events` nhưng hàng trăm `CalendarOccurrence`. Vì vậy khoá để
 * thao tác là cặp `eventId` + `occurrenceDate`, không phải một id riêng.
 */
export interface CalendarOccurrence {
  readonly eventId: string;
  readonly seriesId?: string;
  /** Ngày theo giờ địa phương của sự kiện, dạng `YYYY-MM-DD`. */
  readonly occurrenceDate: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly title: string;
  readonly eventType: EventType;
  readonly allDay: boolean;
  readonly timezone: string;
  readonly location?: string;
  readonly projectId?: string;
  readonly workItemId?: string;
  readonly organizerUserId: string;
  /** Lần xuất hiện này là bản thay thế của một ngoại lệ `moved`. */
  readonly isException: boolean;
  /** Sự kiện gốc có lặp hay không; quyết định hộp thoại có hỏi phạm vi sửa. */
  readonly isRecurring: boolean;
  /**
   * Có thì đây KHÔNG phải dòng của `calendar_events` mà là lịch công tác dựng từ một đơn công tác gắn dự án này:
   * chỉ xem, bấm vào mở đơn ở module nguồn. `eventId` lúc này là `trip:<id đơn>`, không dùng để sửa hay huỷ.
   */
  readonly businessTrip?: CalendarBusinessTrip;
}

/** Đơn công tác hiện trên lịch dự án. Đơn bị từ chối hay huỷ không hiện. */
export interface CalendarBusinessTrip {
  /** Id đơn gắn dự án trong Workspace (`project_requests.id`). */
  readonly requestId: string;
  /** DT001, DT002… */
  readonly code: string;
  readonly requesterUserId: string;
  readonly requesterName?: string;
  /** `PENDING`: chờ duyệt (hiện nhạt); `APPROVED`: đã duyệt. */
  readonly status: 'PENDING' | 'APPROVED';
  /** Loại đơn đã dịch sẵn bên nguồn, ví dụ "Đơn công tác". */
  readonly requestTypeLabel: string;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly submittedAt: string;
  readonly statusChangedAt?: string;
  /** Mã hồ sơ quy trình duyệt đơn, nếu đơn chạy qua quy trình. */
  readonly procedureInstanceCode?: string;
  /** Chi tiết đầy đủ của đơn để hiện trong hộp thoại, không phải mở module gốc. */
  readonly details?: readonly ProjectRequestDetail[];
}

export interface EventParticipant {
  readonly id: string;
  readonly eventId: string;
  readonly userId: string;
  readonly responseStatus: ParticipantResponse;
  readonly isOrganizer: boolean;
  readonly respondedAt?: string;
}

export interface CreateEventRequest {
  readonly projectId?: string;
  readonly workItemId?: string;
  readonly title: string;
  readonly description?: string;
  readonly location?: string;
  readonly eventType?: EventType;
  readonly startAt: string;
  readonly endAt: string;
  readonly allDay?: boolean;
  readonly timezone?: string;
  readonly recurrenceRule?: string;
  readonly recurrenceUntil?: string;
  readonly recurrenceCount?: number;
  readonly participantUserIds?: readonly string[];
  /** Chỉ cho sự kiện không lặp. */
  readonly transport?: TransportInput | null;
}

export interface UpdateEventRequest {
  readonly title?: string;
  readonly description?: string;
  readonly location?: string;
  readonly eventType?: EventType;
  readonly startAt?: string;
  readonly endAt?: string;
  readonly allDay?: boolean;
  readonly participantUserIds?: readonly string[];
  /** Bỏ trống: giữ nguyên; `null`: bỏ phương tiện. Chỉ cho sự kiện không lặp. */
  readonly transport?: TransportInput | null;
  /**
   * Buổi nào của chuỗi bị tác động.
   *
   * `single` tách riêng buổi đó thành sự kiện mới và ghi một dòng ngoại lệ;
   * `following` cắt chuỗi cũ trước buổi đó rồi sinh chuỗi mới từ buổi đó;
   * `all` sửa thẳng dòng gốc.
   */
  readonly scope?: RecurrenceScope;
  /** Bắt buộc khi `scope` là `single` hoặc `following`: buổi nào đang được sửa. */
  readonly occurrenceDate?: string;
}

export interface RespondToEventRequest {
  readonly responseStatus: ParticipantResponse;
}

/**
 * Kết quả đọc lịch trong một khoảng.
 *
 * Cảnh báo trùng lịch người không nằm ở đây — nó trả về khi ghi, trong
 * `EventMutationResponse.warnings`.
 */
export interface CalendarRangeResponse {
  readonly occurrences: readonly CalendarOccurrence[];
  readonly from: string;
  readonly to: string;
}

export interface SchedulingWarning {
  readonly code: 'PARTICIPANT_BUSY';
  readonly userId: string;
  readonly conflictingEventId: string;
  readonly message: string;
}

export interface EventMutationResponse {
  readonly event: CalendarEvent;
  readonly participants: readonly EventParticipant[];
  readonly warnings: readonly SchedulingWarning[];
}

/* =========================================================================
   CHAT THEO NODE (P4)
   ========================================================================= */

export const CHAT_ENTITY_TYPES = ['project', 'work_item'] as const;
export type ChatEntityType = (typeof CHAT_ENTITY_TYPES)[number];

/** Văn bản thuần, khớp ràng buộc CHECK của cột `body`. */
export const MAX_CHAT_BODY_LENGTH = 5000;

/** Số tài liệu tối đa đính kèm vào một tin chat. */
export const MAX_CHAT_ATTACHMENTS = 10;

/** Mọi tài liệu đính kèm của một tin, kể cả tin cũ chỉ có `attachmentDocumentId`. */
export function chatAttachmentIds(
  message: Pick<ChatMessage, 'attachmentDocumentId' | 'attachmentDocumentIds'>,
): readonly string[] {
  if (message.attachmentDocumentIds?.length) return message.attachmentDocumentIds;
  return message.attachmentDocumentId ? [message.attachmentDocumentId] : [];
}

/**
 * Trả lời tối đa hai cấp.
 *
 * Luồng sâu hơn hai cấp rất khó đọc trên một Drawer hẹp, và không có cách
 * hiển thị nào gọn cho nhánh cấp ba.
 */
export const MAX_CHAT_REPLY_DEPTH = 2;

/**
 * Cửa sổ sửa tin nhắn, tính bằng phút.
 *
 * Sửa được mãi mãi nghĩa là người khác đã đọc và phản hồi dựa trên một nội
 * dung có thể bị viết lại sau lưng họ.
 */
export const CHAT_EDIT_WINDOW_MINUTES = 15;

/**
 * Nhịp hỏi lại số tin chưa đọc.
 *
 * Tin mới đã được đẩy realtime (`workspace.chat.changed`); nhịp này chỉ còn là
 * lưới an toàn khi mất kết nối hoặc broker chậm.
 */
export const CHAT_UNREAD_POLL_MS = 30_000;

/**
 * Số tin mỗi trang khi mở luồng và mỗi lần cuộn lên xem tin cũ.
 *
 * Nhỏ có chủ đích: mở khung chỉ dựng ~10 tin nên hiện ngay, không giật; tin cũ nạp dần
 * khi cuộn lên (và tự nạp tiếp nếu 10 tin chưa lấp đầy khung).
 */
export const CHAT_PAGE_SIZE = 10;

/**
 * Trần số tin của một lần mở luồng "từ tin cần xem tới tin mới nhất" (đi từ thông báo nhắc tên).
 *
 * Lớn hơn `CHAT_PAGE_SIZE` có chủ đích: tin được nhắc có thể đã nằm dưới vài chục tin mới hơn, và một truy vấn
 * duy nhất rẻ hơn nhiều lần tải từng trang 10 tin. Vượt trần thì trả trang mới nhất như bình thường.
 */
export const CHAT_JUMP_MAX_MESSAGES = 300;

/** Số tin cũ hơn tin đích kèm theo khi mở từ thông báo, để người đọc thấy ngữ cảnh phía trên. */
export const CHAT_JUMP_CONTEXT_MESSAGES = 5;

/** Chỗ của một tin nhắn: node chứa nó, để mở đúng việc hoặc dự án rồi cuộn tới tin. */
export interface ChatMessageLocation {
  readonly messageId: string;
  readonly channelId: string;
  readonly entityType: ChatEntityType;
  readonly entityId: string;
  readonly projectId: string;
}

export interface ChatMessage {
  readonly id: string;
  readonly channelId: string;
  readonly parentId?: string;
  /** Rỗng khi tin đã bị xoá mềm; giao diện hiện "Tin nhắn đã thu hồi". */
  readonly body: string;
  readonly mentions: readonly string[];
  /** Tài liệu đầu tiên trong `attachmentDocumentIds`; giữ cho client cũ. */
  readonly attachmentDocumentId?: string;
  /** Mọi tài liệu đính kèm của tin (server luôn gửi; vắng ở dữ liệu cũ thì dùng `attachmentDocumentId`). */
  readonly attachmentDocumentIds?: readonly string[];
  readonly isEdited: boolean;
  readonly isDeleted: boolean;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /**
   * Tin được trích dẫn (Trả lời kiểu Zalo). Chỉ có ở luồng trao đổi một công việc (mở luồng, tìm tin, tin ghim) và khi
   * tenant đã chạy migration 0045; vắng nghĩa là tin không trích dẫn tin nào hoặc chưa có dữ liệu.
   */
  readonly replyTo?: ChatMessageQuote | null;
  /** Cảm xúc đã thả, gom theo loại; chỉ có ở luồng trao đổi một công việc, vắng nghĩa là chưa ai thả. */
  readonly reactions?: readonly ChatReactionSummary[];
}

/**
 * Cảm xúc thả vào một tin. Giữ ĐÚNG như `CHAT_REACTIONS` của chat nội bộ để hai bên dùng chung một bộ biểu tượng.
 */
/**
 * Thẻ `@all` trong trao đổi công việc: nhắc những người liên quan tới việc (người phụ trách, người cùng thực hiện; trao đổi
 * chung của dự án thì thành viên dự án), không phải toàn công ty. Giống chat nội bộ, tin mang id đặc biệt (UUID rỗng) trong
 * `mentions` kèm chữ `@all` trong nội dung; id lạ này bị client cũ bỏ qua. Người tắt thông báo kênh không bị làm phiền.
 */
export const CHAT_MENTION_ALL_ID = '00000000-0000-0000-0000-000000000000';
/** `@all` đứng riêng: đầu dòng hoặc sau khoảng trắng, theo sau là hết chữ, khoảng trắng hoặc dấu câu. */
export const CHAT_MENTION_ALL_PATTERN = /(^|\s)@all(?=$|[\s.,;:!?)\]])/i;

export const CHAT_MESSAGE_REACTIONS = ['like', 'love', 'haha', 'wow', 'sad', 'angry'] as const;
export type ChatMessageReaction = (typeof CHAT_MESSAGE_REACTIONS)[number];

export interface ChatReactionSummary {
  readonly reaction: ChatMessageReaction;
  /** Người đã thả, theo thứ tự thả. */
  readonly userIds: readonly string[];
}

/** Tin được trích dẫn, rút gọn để hiện dòng trích phía trên câu trả lời. */
export interface ChatMessageQuote {
  readonly id: string;
  readonly createdBy: string;
  /** Đầu nội dung tin gốc (tối đa 160 ký tự); rỗng khi tin gốc đã xoá. */
  readonly excerpt: string;
  readonly isDeleted: boolean;
  readonly hasAttachment: boolean;
}

/** Đặt (hoặc bỏ, `null`) cảm xúc của người gọi cho một tin: `PUT chat/messages/:id/reaction`. Mỗi người một cảm xúc. */
export interface ReactChatMessageRequest {
  readonly reaction: ChatMessageReaction | null;
}

/** Số tin ghim tối đa của một luồng trao đổi. */
export const MAX_CHAT_PINS = 5;

/** Số kết quả mỗi trang tìm tin trong một luồng (mới → cũ); độ dài từ khoá tối đa `CHAT_THREAD_SEARCH_MAX_LENGTH`. */
export const CHAT_THREAD_SEARCH_PAGE_SIZE = 20;
export const CHAT_THREAD_SEARCH_MAX_LENGTH = 100;

/** Kết quả tìm tin trong một luồng: mới → cũ; xin trang kế bằng `before` = id tin cuối danh sách. */
export interface ChatMessageSearchPage {
  readonly messages: readonly ChatMessage[];
  readonly hasMore: boolean;
}

/** Một tin đang được ghim ở đầu luồng. */
export interface ChatPinnedMessage {
  readonly message: ChatMessage;
  readonly pinnedBy: string;
  readonly pinnedAt: string;
}

/** Các tin ghim của một luồng, mới ghim trước. */
export interface ChatPinList {
  readonly pins: readonly ChatPinnedMessage[];
}

export interface ChatChannel {
  readonly id: string;
  readonly entityType: ChatEntityType;
  readonly entityId: string;
  readonly projectId: string;
  readonly lastMessageAt?: string;
}

/**
 * Luồng tin của một node.
 *
 * `channel` rỗng nghĩa là node chưa từng có ai nhắn: Drawer vẫn mở được, chỉ
 * là trống. Kênh được tạo lười khi gửi tin đầu tiên.
 */
export interface ChatThread {
  readonly channel?: ChatChannel;
  readonly messages: readonly ChatMessage[];
  /** Còn tin cũ hơn tin đầu danh sách; xin trang kế bằng `before` = id tin đầu. */
  readonly hasMore?: boolean;
  /**
   * Chỉ có khi xin theo `until`: `true` nếu danh sách bắt đầu đúng từ tin đó (giao diện cuộn tới nó), `false` nếu
   * không dùng được (tin không thuộc luồng này hoặc quá xa) và đây là trang mới nhất như bình thường.
   */
  readonly focusFound?: boolean;
  /**
   * Mỗi người đã đọc tới tin nào (chỉ có ở trang mới nhất). Dùng id tin chứ không
   * dùng thời điểm để so với tin mới nhất không bao giờ sai vì làm tròn mili giây.
   */
  readonly readers?: readonly ChatReader[];
  /** Tin đang ghim ở đầu luồng, mới ghim trước (chỉ có ở trang mới nhất, như `readers`). */
  readonly pins?: readonly ChatPinnedMessage[];
}

export interface ChatReader {
  readonly userId: string;
  /** Tin mới nhất người này đã đọc tới; vắng nếu mốc đọc cũ hơn mọi tin còn lại. */
  readonly messageId?: string;
}

/** Các cỡ trang người dùng chọn được ở màn "Trao đổi công việc"; phần tử đầu là mặc định. */
export const CHAT_FEED_PAGE_SIZES = [10, 20, 50] as const;
export const CHAT_FEED_PAGE_SIZE = CHAT_FEED_PAGE_SIZES[0];

/** Độ dài tối đa của từ khoá tìm kiếm ở màn "Trao đổi công việc". */
export const CHAT_FEED_SEARCH_MAX_LENGTH = 100;

/** Bộ lọc của danh sách công việc ở màn "Trao đổi công việc". */
export interface ProjectChatFeedQuery {
  /** Tìm theo mã, tiêu đề công việc hoặc nội dung tin nhắn (không phân biệt hoa thường). */
  readonly search?: string;
  /** Chỉ công việc đã có ít nhất một tin nhắn chưa thu hồi. */
  readonly onlyWithChat?: boolean;
}

/** Một công việc trong danh sách của màn "Trao đổi công việc": chỉ tóm tắt, tin nhắn lấy riêng khi chọn. */
export interface ProjectChatFeedItem {
  readonly workItemId: string;
  /** Tin mới nhất (chưa thu hồi); vắng nghĩa là công việc chưa có trao đổi nào. */
  readonly latestAt?: string;
  readonly latestBy?: string;
  /** Đầu nội dung tin mới nhất, để xem trước ngay trong danh sách. */
  readonly latestBody?: string;
  readonly messageCount: number;
}

/**
 * Một trang danh sách công việc của dự án (kể cả công việc lồng nhau): công việc có tin mới nhất
 * đứng trước, rồi tới công việc chưa có tin. Chỉ để đọc: không đánh dấu đã đọc và không gồm chat
 * chung của dự án.
 */
export interface ProjectChatFeedPage {
  readonly items: readonly ProjectChatFeedItem[];
  /** Tổng số công việc của dự án, để dựng thanh phân trang. */
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** Số tin mỗi lần xem trao đổi của một công việc ở màn này; tin cũ hơn lấy thêm bằng `before`. */
export const CHAT_FEED_THREAD_LIMIT = 30;

/** Trao đổi của một công việc, cũ → mới, chỉ để đọc (không đánh dấu đã đọc). */
export interface ProjectChatThread {
  readonly messages: readonly ChatMessage[];
  /** Còn tin cũ hơn: xin trang kế bằng `before` = id tin đầu danh sách. */
  readonly hasMore: boolean;
}

/** Số tin mỗi lần xem dòng thời gian của dự án; tin cũ hơn lấy thêm bằng `before`. */
export const CHAT_TIMELINE_PAGE_SIZE = 30;

/** Tin được trả lời, rút gọn để hiện dòng trích phía trên câu trả lời. */
export interface ChatTimelineParent {
  readonly id: string;
  readonly createdBy: string;
  /** Đầu nội dung tin gốc; rỗng khi tin gốc đã thu hồi. */
  readonly body: string;
  readonly isDeleted: boolean;
}

/**
 * Một tin trên dòng thời gian của dự án, kèm node chứa nó (công việc hoặc chat chung của dự án)
 * để giao diện dựng đường dẫn tới công việc đó.
 */
export interface ProjectChatTimelineItem {
  readonly message: ChatMessage;
  readonly entityType: ChatEntityType;
  /** Id công việc khi `entityType` là `work_item`; id dự án khi là `project`. */
  readonly entityId: string;
  readonly parent?: ChatTimelineParent;
}

/**
 * Tin của mọi công việc (và chat chung) trong dự án, xếp theo thời gian, chỉ để đọc: không đánh dấu đã đọc,
 * không gồm tin đã thu hồi. Trang đầu là tin mới nhất; mỗi trang xếp cũ → mới.
 */
export interface ProjectChatTimeline {
  readonly items: readonly ProjectChatTimelineItem[];
  /** Còn tin cũ hơn: xin trang kế bằng `before` = id tin đầu danh sách. */
  readonly hasMore: boolean;
}

/** Chữ thay cho id công việc trong bộ lọc `node`: chỉ chat chung của dự án. */
export const CHAT_TIMELINE_PROJECT_NODE = 'project';
export const CHAT_TIMELINE_MAX_QUERY_LENGTH = 200;
/** Số người hoặc số công việc tối đa trong một bộ lọc. */
export const CHAT_TIMELINE_MAX_FILTER_VALUES = 50;

/** Bộ lọc dòng thời gian: tất cả tuỳ chọn và cộng dồn (VÀ). Lọc ở server nên phân trang vẫn đúng. */
export interface ChatTimelineFilter {
  /** Từ khoá trong nội dung tin (không phân biệt hoa thường). */
  readonly q?: string;
  /** Chỉ tin của những người này (khớp một trong số họ). */
  readonly authors?: readonly string[];
  /** Id công việc, hoặc `CHAT_TIMELINE_PROJECT_NODE` cho chat chung của dự án; khớp một trong số đó. */
  readonly nodes?: readonly string[];
  /** Chỉ tin có nhắc tên người đang xem. */
  readonly mentionsMe?: boolean;
  /** Chỉ tin có đính kèm tài liệu. */
  readonly hasAttachment?: boolean;
  /** Từ thời điểm này (ISO, gồm mốc). */
  readonly from?: string;
  /** Đến trước thời điểm này (ISO, không gồm mốc). */
  readonly to?: string;
}

/**
 * Trả lời một tin ngay trên dòng thời gian. Kênh và node lấy từ chính tin được trả lời, nên câu trả lời
 * luôn nằm đúng trong trao đổi của công việc đó.
 */
export interface ReplyChatMessageRequest {
  readonly body: string;
  readonly mentions?: readonly string[];
}

/** Danh sách người nhận tín hiệu "đang nhập" của một node, không gồm người hỏi. */
export interface ChatTypingRecipients {
  readonly userIds: readonly string[];
}

export interface SendChatMessageRequest {
  readonly entityType: ChatEntityType;
  readonly entityId: string;
  readonly body: string;
  readonly parentId?: string;
  /**
   * Trả lời (trích dẫn) đúng tin này kiểu Zalo. Tin phải thuộc cùng luồng và chưa xoá. Máy chủ vẫn gắn tin vào luồng
   * trả lời của Workspace (`parentId` = tin gốc của tin được trích) và nhớ riêng tin được trích để hiện dòng trích.
   */
  readonly replyToId?: string;
  readonly mentions?: readonly string[];
  /** Một tài liệu (cách cũ); gộp với `attachmentDocumentIds`. */
  readonly attachmentDocumentId?: string;
  /** Các tài liệu đính kèm, tối đa `MAX_CHAT_ATTACHMENTS`. */
  readonly attachmentDocumentIds?: readonly string[];
}

export interface UpdateChatMessageRequest {
  readonly body: string;
  readonly mentions?: readonly string[];
}

/**
 * Kết quả gửi tin.
 *
 * `droppedMentions` là những id được nhắc nhưng không phải thành viên dự án.
 * Tin vẫn gửi đi — chặn cả tin chỉ vì gõ nhầm một cái tên là quá tay — nhưng
 * giao diện nói rõ ai đã bị bỏ, để người gửi không tưởng họ sẽ nhận thông báo.
 */
export interface SendChatMessageResponse {
  readonly message: ChatMessage;
  readonly droppedMentions: readonly string[];
}

/**
 * Số tin chưa đọc của cả cây, lấy trong MỘT lời gọi.
 *
 * `byNode` là số tin chưa đọc của riêng node đó; `rolledUp` đã cộng cả nhánh
 * con bên dưới. Cây tô chấm đỏ bằng `rolledUp` để một tin nhắn ở node sâu vẫn
 * nhìn thấy được khi nhánh đang thu gọn.
 */
/* ----------------------------- Hộp thư trao đổi công việc ----------------------------- */

/** Số kênh trả về mỗi trang của hộp thư trao đổi công việc (tab "Công việc" trong khung chat nội bộ). */
export const CHAT_INBOX_PAGE_SIZE = 30;

/**
 * Một trao đổi công việc có liên quan tới người xem, kèm đủ thông tin dự án và công việc để nhắn nhanh mà không phải vào trang
 * dự án. "Có liên quan" = người phụ trách, người cùng làm (đúng nhóm nhận thông báo tin nhắn công việc) hoặc được nhắc tên trong kênh.
 * Chỉ kênh công việc, không gồm kênh chung của dự án.
 */
export interface ChatInboxItem {
  readonly channelId: string;
  /** `project`: trao đổi CHUNG của dự án (không gắn việc nào). Thiếu = `work_item` (bản cũ). */
  readonly kind?: 'work_item' | 'project';
  /** Kênh công việc: id công việc. Kênh dự án (`kind: 'project'`): id DỰ ÁN (dùng cho các route `chat-inbox/:id/...`). */
  readonly workItemId: string;
  readonly workItemCode: string;
  readonly workItemTitle: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  /** Tin mới nhất của kênh (nội dung cắt tối đa 300 ký tự; rỗng khi đã thu hồi). */
  readonly lastMessage: {
    readonly id: string;
    readonly senderId: string;
    readonly body: string;
    readonly isDeleted: boolean;
    readonly hasAttachment: boolean;
    readonly createdAt: string;
    /** Tin có nhắc người xem (`@tên` hoặc `@all`): kênh đang tắt thông báo vẫn báo. Thiếu là false (máy chủ cũ). */
    readonly mentionsMe?: boolean;
  } | null;
  /** Thời điểm tin mới nhất; khoá sắp xếp (mới nhất trước) và phân trang. */
  readonly lastMessageAt: string;
  /** Số tin chưa đọc của người xem (không tính tin của chính mình, tin đã thu hồi). */
  readonly unread: number;
  /** Trong số chưa đọc, số tin nhắc tên người xem. */
  readonly unreadMentions: number;
  /** Tắt thông báo kênh này (vô thời hạn hoặc còn trong `mutedUntil`); kênh tắt chỉ tính các tin nhắc đích danh (`@tên`, `@all`) vào tổng chưa đọc và chỉ báo khi tin cuối nhắc người xem. */
  readonly muted: boolean;
  /** Tắt tạm thời đến thời điểm này (ISO); null khi tắt vô thời hạn hoặc không tắt. */
  readonly mutedUntil: string | null;
  /** Ghim lên đầu hộp thư: thời điểm ghim (ghim sau đứng trên); null là không ghim. */
  readonly pinnedAt: string | null;
  /** Người dùng tự đánh dấu chưa đọc kênh này. */
  readonly markedUnread: boolean;
  /** Tên gợi nhớ do chính người xem đặt cho cuộc trao đổi này (chỉ họ thấy); vắng hoặc null là chưa đặt. */
  readonly alias?: string | null;
}

/** Độ dài tối đa của tên gợi nhớ cuộc trao đổi công việc. */
export const CHAT_INBOX_ALIAS_MAX_LENGTH = 100;

/**
 * Tuỳ chọn riêng của người dùng cho một kênh trao đổi công việc (giống tuỳ chọn cuộc trò chuyện của chat nội bộ):
 * `PATCH /v1/chat-inbox/:workItemId/prefs`. Chỉ ghi phía mình. Kênh ẩn không hiện trong hộp thư cho tới khi có tin mới hơn thời
 * điểm ẩn.
 */
export interface UpdateChatInboxPrefsRequest {
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly mutedUntil?: string | null;
  readonly markedUnread?: boolean;
  readonly hidden?: boolean;
  /** Tên gợi nhớ riêng (≤ `CHAT_INBOX_ALIAS_MAX_LENGTH` ký tự); null hoặc rỗng là xoá. */
  readonly alias?: string | null;
}

/*
 * Xoá hội thoại công việc (phía mình): `POST /v1/chat-inbox/:workItemId/delete`, 204. Từ lúc này các tin cũ không còn hiện với riêng người
 * dùng (mốc xoá `cleared_at`) và kênh bị ẩn; người khác vẫn thấy đủ. Có tin mới thì kênh hiện lại, chỉ gồm tin sau mốc xoá.
 */

export interface ChatInboxPage {
  readonly items: readonly ChatInboxItem[];
  readonly hasMore: boolean;
  /** `lastMessageAt` của dòng cuối trang, truyền vào `before` để lấy trang kế; null khi hết. */
  readonly nextBefore: string | null;
  /** Chỉ có khi xin theo số trang (`page`): tổng số kênh khớp bộ lọc. */
  readonly total?: number;
  /** Trang thực trả về (1 là đầu); nếu xin trang quá cuối thì lùi về trang cuối. */
  readonly page?: number;
  readonly pageCount?: number;
  readonly pageSize?: number;
}

/**
 * Lọc nhanh hộp thư theo số trang: tất cả, chỉ kênh có tin chưa đọc (kể cả tự đánh dấu chưa đọc), hoặc có tin nhắc tên mình chưa đọc.
 * Truy vấn: `GET chat-inbox?page=1&limit=12&q=...&filter=unread&projectId=...` (chỉ THÊM; không có `page` thì phân trang theo mốc như cũ).
 */
export const CHAT_INBOX_FILTERS = ['all', 'unread', 'mentions'] as const;
export type ChatInboxFilter = (typeof CHAT_INBOX_FILTERS)[number];
export const CHAT_INBOX_SEARCH_MAX_LENGTH = 100;

/** Dự án có trao đổi trong hộp thư của người xem, cho ô lọc theo dự án (`GET chat-inbox/projects`). */
export interface ChatInboxProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/**
 * Hộp thư GOM THEO DỰ ÁN (tab "Dự án & Công việc" của khung chat): MỘT dòng cho mỗi dự án, các kênh của công việc con và "Trao đổi chung" nằm
 * trong dòng đó. `GET chat-inbox/groups?page=1&limit=20&q=...&filter=unread&projectId=...` (chỉ THÊM; `chat-inbox` cũ không đổi). Cùng phạm vi thành
 * viên dự án, cùng luật ẩn/xoá phía mình, cùng tìm kiếm/lọc với `chat-inbox?page=`: dự án chỉ có mặt khi có ít nhất một kênh khớp, và `items`/`general`
 * chỉ gồm kênh khớp. Phân trang theo DỰ ÁN (không theo kênh) nên kênh của một dự án không bị cắt đôi giữa hai trang.
 */
export interface ChatInboxGroup {
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  /** Tin mới nhất của mọi kênh trong dự án (khoá sắp xếp dự án), và kênh chứa tin đó để hiện "CV005: ...". */
  readonly lastMessageAt: string;
  readonly lastMessage: ChatInboxItem['lastMessage'];
  readonly lastChannel: {
    readonly kind: 'work_item' | 'project';
    readonly workItemId: string;
    readonly workItemCode: string;
    readonly workItemTitle: string;
  };
  /** Tổng chưa đọc: kênh bình thường tính hết số tin chưa đọc, kênh đang tắt thông báo chỉ tính tin nhắc đích danh (cùng luật chấm đỏ). */
  readonly unread: number;
  readonly unreadMentions: number;
  /** Có kênh được người dùng tự đánh dấu chưa đọc. */
  readonly markedUnread: boolean;
  /** Mọi kênh của dự án đều đang tắt thông báo. */
  readonly muted: boolean;
  /** Ghim mới nhất của một kênh trong dự án; dự án có kênh ghim đứng trên cùng. null là không ghim. */
  readonly pinnedAt: string | null;
  /** Số kênh khớp (công việc + chung). */
  readonly channelCount: number;
  /** Kênh "Trao đổi chung" của dự án (`kind: 'project'`), null nếu chưa có hoặc không khớp. */
  readonly general: ChatInboxItem | null;
  /** Kênh của các công việc, ghim trước rồi mới nhất trước. */
  readonly items: readonly ChatInboxItem[];
}

export interface ChatInboxGroupPage {
  readonly groups: readonly ChatInboxGroup[];
  readonly hasMore: boolean;
  /** Tổng số DỰ ÁN khớp, và tổng số kênh khớp. */
  readonly total: number;
  readonly channelTotal: number;
  readonly page: number;
  readonly pageCount: number;
  readonly pageSize: number;
}

/** Tổng chưa đọc của hộp thư: gộp vào chấm đỏ của biểu tượng chat nội bộ. */
export interface ChatInboxUnread {
  /** Tổng số tin chưa đọc ở mọi kênh công việc có liên quan. */
  readonly total: number;
  readonly mentions: number;
  /** Số kênh có tin chưa đọc. */
  readonly channels: number;
}

/**
 * Kết quả "Đánh dấu đã đọc tất cả" của hộp thư: số kênh (công việc và trao đổi chung của dự án) vừa chuyển từ chưa đọc, hoặc đang bị
 * "đánh dấu chưa đọc" đánh tay, sang đã đọc. 0 khi không còn gì để đánh dấu.
 */
export interface ChatInboxReadAll {
  readonly count: number;
}

export interface UnreadSummary {
  readonly byNode: Readonly<Record<string, number>>;
  readonly rolledUp: Readonly<Record<string, number>>;
  readonly total: number;
}

/* =========================================================================
   TÀI LIỆU (P5)
   ========================================================================= */

export const DOCUMENT_STATUSES = ['active', 'archived'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/**
 * Nơi một tài liệu được gắn vào.
 *
 * `standalone_task` là Công việc khác (việc ngoài dự án): tài liệu nằm ở kho cấp đơn vị và chỉ người xem được việc
 * đó (cùng quản trị Workspace) mới thấy. Hiện chỉ dữ liệu nhập tạo liên kết loại này; API gắn tài liệu từ chối nó.
 */
export const DOCUMENT_LINK_ENTITY_TYPES = ['project', 'work_item', 'calendar_event', 'standalone_task'] as const;
export type DocumentLinkEntityType = (typeof DOCUMENT_LINK_ENTITY_TYPES)[number];

/**
 * Tài liệu là **nội bộ** hay dành cho **khách hàng**.
 *
 * `internal` là mặc định — tài liệu cũ đọc ra đều là nội bộ. `customer` là hồ
 * sơ hướng ra ngoài (đề xuất, hợp đồng…): hiện trên trang Khách hàng của dự án
 * và tìm nhanh ra được. Chuyển qua lại bằng chuột phải trên tài liệu.
 */
export const DOCUMENT_AUDIENCES = ['internal', 'customer'] as const;
export type DocumentAudience = (typeof DOCUMENT_AUDIENCES)[number];

export const DOCUMENT_ACCESS_ACTIONS = [
  'view',
  'download',
  'upload',
  'lock',
  'unlock',
] as const;
export type DocumentAccessAction = (typeof DOCUMENT_ACCESS_ACTIONS)[number];

/** Trần dung lượng một tệp. Cùng con số với Inventory để người dùng khỏi đoán. */
export const DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;

/**
 * URL ký trước sống 300 giây.
 *
 * Đủ dài cho một lượt tải lên bình thường, đủ ngắn để một đường dẫn lọt ra
 * ngoài không còn dùng được bao lâu.
 */
export const PRESIGNED_URL_TTL_SECONDS = 300;

/** Kiểu tệp được chấp nhận. Danh sách trắng, không phải danh sách đen. */
export const ALLOWED_DOCUMENT_CONTENT_TYPES: readonly string[] = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/plain',
];

/**
 * Loại tệp xem trước được ngay trong trang. Server chỉ ký URL `preview` cho
 * các loại này; giao diện quyết định cách dựng theo loại và đuôi tệp:
 *
 * - PDF bằng trình xem của trình duyệt, ảnh hiện thẳng;
 * - Word (.docx) và Excel (.xlsx) dựng tại trình duyệt, tệp không rời hệ thống;
 * - CSV thành bảng, văn bản thuần (txt, log, md, json, xml) dạng chữ mono;
 * - video, âm thanh bằng trình phát của trình duyệt.
 *
 * `application/vnd.ms-excel` có ở đây vì Windows gắn nhãn này cho cả tệp
 * .csv; giao diện chỉ mở xem trước khi đuôi tệp là .csv hoặc .xlsx, còn Excel
 * đời cũ (.xls, định dạng nhị phân) vẫn phải tải xuống. Word đời cũ (.doc) và
 * PowerPoint cũng vậy.
 *
 * Không bao giờ thêm loại trình duyệt chạy được mã (text/html, image/svg+xml…):
 * URL ký sẵn mở `inline` trên tên miền của kho lưu trữ.
 *
 * Một số loại ở đây (markdown, json, xml, video, âm thanh) chưa nằm trong
 * `ALLOWED_DOCUMENT_CONTENT_TYPES` nên hiện chưa tải lên được; khung xem trước
 * đã sẵn cho chúng khi danh sách đó mở rộng.
 */
export const PREVIEWABLE_DOCUMENT_CONTENT_TYPES: readonly string[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/wav',
  'audio/ogg',
  'audio/webm',
];

export interface DocumentFolder {
  readonly id: string;
  /** Rỗng nghĩa là thư mục cấp đơn vị, không thuộc dự án nào. */
  readonly projectId?: string;
  readonly parentId?: string;
  readonly name: string;
  readonly depth: number;
  readonly isActive: boolean;
  readonly createdBy: string;
  readonly createdAt: string;
  /** Mã và tên dự án sở hữu thư mục (nối từ bảng dự án), để hiện đúng tên dự án mà không phải tải danh sách dự án. */
  readonly projectCode?: string;
  readonly projectName?: string;
}

/** Kích thước trang của màn Tài liệu: mặc định và trần. */
export const DOCUMENT_PAGE_SIZE_DEFAULT = 50;
export const DOCUMENT_PAGE_SIZE_MAX = 200;
/** Số nút con tối đa mỗi lần mở một nhánh của cây thư mục (còn nữa thì "Xem thêm"). */
export const FOLDER_TREE_PAGE_SIZE = 100;

/**
 * Một nút của cây thư mục/danh sách thư mục, nạp theo từng cấp.
 *
 * `kind: 'project'` là nhóm theo dự án: gom các thư mục cấp dự án (thư mục thuộc dự án mà cha không thuộc dự án nào) của
 * một dự án, mang đúng "mã · tên" dự án. Chỉ thấy khi người gọi là thành viên dự án (hoặc quản trị dự án/tenant).
 */
export interface DocumentFolderNode {
  readonly kind: 'folder' | 'project';
  /** Mã thư mục; với nhóm dự án là mã dự án. */
  readonly id: string;
  /** Tên thư mục; với nhóm dự án là "MÃ · Tên dự án". */
  readonly name: string;
  readonly projectId?: string;
  readonly projectCode?: string;
  readonly projectName?: string;
  readonly parentId?: string;
  readonly depth: number;
  /** Số thư mục con mà người gọi được thấy (nhóm dự án: số thư mục cấp dự án). */
  readonly childCount: number;
  /** Số tài liệu đang hoạt động mà người gọi được thấy: nằm trực tiếp trong thư mục (nhóm dự án: cả dự án). */
  readonly documentCount: number;
  /** Nhóm dự án chỉ có đúng một thư mục cấp dự án: mở thẳng thư mục đó. */
  readonly onlyFolderId?: string;
}

/** `GET /folders/tree`: một trang con của một nhánh. */
export interface DocumentFolderNodePage {
  readonly items: readonly DocumentFolderNode[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
}

/** Kết quả `GET /folders/search`: thư mục kèm đường dẫn đọc được ("Kho / Thư mục / …" hoặc "MÃ · Tên dự án / …"). */
export interface DocumentFolderHit extends DocumentFolder {
  readonly path: string;
}

/** Một cấp trên đường dẫn từ gốc tới vị trí đang mở. */
export interface DocumentLocationStep {
  readonly kind: 'folder' | 'project';
  readonly id: string;
  readonly name: string;
  readonly projectId?: string;
}

/**
 * `GET /documents/browse`: một trang của vị trí đang mở.
 *
 * Duyệt (không tìm/lọc): thư mục con đứng trước, rồi tài liệu; `total = foldersTotal + documentsTotal` và `offset/limit`
 * tính trên dãy ghép đó. Tìm/lọc: chỉ có tài liệu (`folders` rỗng, `foldersTotal = 0`).
 */
export interface DocumentBrowsePage {
  readonly folders: readonly DocumentFolderNode[];
  readonly documents: readonly DocumentSummary[];
  readonly foldersTotal: number;
  readonly documentsTotal: number;
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  /** Đường dẫn tới vị trí đang mở (rỗng ở gốc); chỉ gồm các cấp người gọi được thấy. */
  readonly path: readonly DocumentLocationStep[];
}

export interface DocumentVersion {
  readonly id: string;
  readonly documentId: string;
  readonly versionNo: number;
  readonly fileName: string;
  readonly contentType: string;
  /**
   * Rỗng nghĩa là **chưa tải lên xong**.
   *
   * Server không bao giờ được kho lưu trữ báo là upload đã hoàn tất, nên đây
   * là tín hiệu nhận biết duy nhất. Giao diện hiện nhãn "Chưa tải lên xong"
   * và tắt nút tải xuống.
   */
  readonly sizeBytes?: number;
  readonly checksum?: string;
  readonly changeNote?: string;
  readonly uploadedBy: string;
  readonly createdAt: string;
}

/** `storage_key` KHÔNG bao giờ lộ ra client — chỉ URL đã ký. */
export interface WorkspaceDocument {
  readonly id: string;
  readonly folderId: string;
  readonly projectId?: string;
  readonly name: string;
  readonly description?: string;
  readonly currentVersionId?: string;
  readonly status: DocumentStatus;
  /**
   * Nội bộ (mặc định) hay dành cho khách hàng.
   *
   * Server luôn trả về giá trị này; tài liệu tạo trước khi có cột đọc ra là
   * `internal`.
   */
  readonly audience: DocumentAudience;
  readonly lockedByUserId?: string;
  readonly lockedAt?: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Dòng trong bảng danh sách: kèm sẵn phiên bản hiện hành để khỏi gọi thêm. */
export interface DocumentSummary extends WorkspaceDocument {
  readonly currentVersion?: DocumentVersion;
  readonly versionCount: number;
  /**
   * Các thư mục **tham chiếu** tới tài liệu, ngoài thư mục gốc `folderId`.
   *
   * Mở một thư mục thì hiện cả tài liệu gốc ở đó lẫn tài liệu có id thư mục
   * đó trong danh sách này. Server cũ chưa có bảng tham chiếu thì vắng.
   */
  readonly refFolderIds?: readonly string[];
  /**
   * Công việc tài liệu đang gắn, để hiện cột "Gắn với" ngay trên danh sách mà
   * không phải mở từng tài liệu. Chỉ gồm công việc thuộc dự án người xem tham
   * gia. Server cũ chưa trả thì vắng.
   */
  readonly linkedWorkItems?: readonly DocumentLinkedWorkItem[];
  /** Tên thư mục gốc, tên dự án và đường mở tài liệu trong ERP, cho Trợ lý; chỉ có ở danh sách. */
  readonly folderName?: string;
  readonly projectName?: string;
  readonly launchUrl?: string;
}

export interface DocumentLinkedWorkItem {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly projectId: string;
}

export interface DocumentDetail extends WorkspaceDocument {
  readonly versions: readonly DocumentVersion[];
  readonly links: readonly DocumentLink[];
  /** Thư mục tham chiếu, ngoài thư mục gốc. Server cũ thì vắng. */
  readonly folderRefs?: readonly DocumentFolderRef[];
  /** Đường dẫn đọc được tới thư mục gốc ("Kho / Thư mục" hoặc "MÃ · Tên dự án / …"), để khỏi tải cả cây thư mục. */
  readonly folderPath?: string;
}

/** Tài liệu hiện thêm ở một thư mục khác thư mục gốc, không nhân bản tệp. */
export interface DocumentFolderRef {
  readonly id: string;
  readonly documentId: string;
  readonly folderId: string;
  readonly createdBy: string;
  readonly createdAt: string;
  /** Đường dẫn đọc được của thư mục tham chiếu (chỉ có khi người xem thấy được thư mục đó). */
  readonly path?: string;
}

export interface AddFolderRefRequest {
  readonly folderId: string;
}

export interface DocumentLink {
  readonly id: string;
  readonly documentId: string;
  readonly entityType: DocumentLinkEntityType;
  readonly entityId: string;
  readonly createdAt: string;
}

export interface DocumentAccessLogEntry {
  readonly id: string;
  readonly documentId: string;
  readonly versionId?: string;
  readonly action: DocumentAccessAction;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface CreateFolderRequest {
  readonly projectId?: string;
  readonly parentId?: string;
  readonly name: string;
}

/**
 * Đổi tên hoặc chuyển chỗ một thư mục.
 *
 * `parentId: null` là đưa về gốc; vắng hẳn là giữ nguyên chỗ. Phạm vi dự án
 * của thư mục không đổi khi chuyển.
 */
export interface UpdateFolderRequest {
  readonly name?: string;
  readonly parentId?: string | null;
}

/**
 * Yêu cầu dọn sẵn đường dẫn `<thư mục gốc>/<dự án>/<công việc>`.
 *
 * Người dùng chỉ chọn thư mục gốc; server tạo nốt các cấp còn thiếu và trả về
 * thư mục lá để tài liệu rơi vào đúng chỗ. Gọi lại nhiều lần cho cùng một công
 * việc thì vẫn ra đúng thư mục cũ.
 */
export interface EnsureFolderPathRequest {
  /**
   * Bỏ trống thì thư mục dự án nằm ngay cấp gốc của kho, thuộc riêng dự án.
   * Dùng khi tenant chưa dựng thư mục dùng chung nào — không vì thế mà khung
   * trao đổi mất lối tải tệp lên.
   */
  readonly rootFolderId?: string;
  readonly projectId: string;
  /** Bỏ trống thì dừng ở cấp dự án. */
  readonly workItemId?: string;
}

export interface CreateDocumentRequest {
  readonly folderId: string;
  readonly name: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly description?: string;
  readonly note?: string;
  /** Gắn ngay vào một công việc hoặc sự kiện khi tạo. */
  readonly linkTo?: {
    readonly entityType: DocumentLinkEntityType;
    readonly entityId: string;
  };
}

export interface CreateVersionRequest {
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  /** Bắt buộc từ phiên bản 2 trở đi. */
  readonly changeNote: string;
}

/**
 * Chặng 3: trình duyệt báo đã `PUT` xong lên kho.
 *
 * Tới lúc này `size_bytes` của phiên bản mới được ghi; trước đó nó rỗng, và
 * rỗng nghĩa là "chưa tải lên xong" — tải xuống bị chặn.
 */
export interface CompleteUploadRequest {
  readonly sizeBytes: number;
}

export interface LinkDocumentRequest {
  readonly entityType: DocumentLinkEntityType;
  readonly entityId: string;
}

/** Đổi phân loại nội bộ/khách hàng của một tài liệu. */
export interface UpdateDocumentAudienceRequest {
  readonly audience: DocumentAudience;
}

/**
 * Chặng 1 của luồng tải lên ba chặng.
 *
 * Chặng 2 là trình duyệt `PUT` thẳng tệp lên `uploadUrl`. **Không có chặng
 * 3** — server không được thông báo khi upload xong.
 */
export interface UploadTicket {
  readonly uploadUrl: string;
  readonly expiresInSeconds: number;
  readonly version: DocumentVersion;
}

export interface CreateDocumentResponse extends UploadTicket {
  readonly document: WorkspaceDocument;
}

export interface DownloadTicket {
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
  readonly fileName: string;
  readonly contentType: string;
}

/**
 * `download` tải tệp về; `preview` mở ngay trong trình duyệt để xem trước; `pdf` là bản PDF do máy chủ chuyển từ tệp Office đời cũ
 * (.doc, .xls, .ppt, .pptx, .odt, .ods, .odp, .rtf) để xem trước, kèm `fileName` đổi đuôi `.pdf` và `contentType` `application/pdf`.
 */
export type DownloadMode = 'download' | 'preview' | 'pdf';

/* =========================================================================
   CÔNG VIỆC CỦA TÔI (P6)

   Không có bảng dữ liệu riêng: đây là lớp truy vấn tổng hợp trên dữ liệu đã
   có. Mọi truy vấn lọc theo danh tính do guard gắn vào request — **không
   endpoint nào nhận `userId` từ client**, kể cả với `tenant-admin`.
   ========================================================================= */

/** Bốn con số ở đầu trang. */
export interface MyWorkCounters {
  readonly openItems: number;
  readonly overdueItems: number;
  readonly dueToday: number;
  readonly completedThisWeek: number;
}

/**
 * Nhóm theo hạn, không theo dự án.
 *
 * Người dùng mở màn này để biết "hôm nay làm gì", nên trục thời gian mới là
 * thứ đáng chia nhóm; dự án chỉ là nhãn trên từng dòng.
 */
export const MY_WORK_BUCKETS = ['overdue', 'today', 'this_week', 'later', 'no_due'] as const;
export type MyWorkBucket = (typeof MY_WORK_BUCKETS)[number];

export interface MyWorkItem {
  readonly item: WorkItem;
  readonly bucket: MyWorkBucket;
  readonly projectCode: string;
  readonly projectName: string;
  /**
   * `true` khi việc này KHÔNG giao cho tôi mà hiện vì vai trò của tôi trong dự án có quyền `work_item.view_all_items`. Vắng
   * (server cũ, hoặc việc của chính tôi) là việc của tôi. Việc loại này không tính vào số liệu và nhắc việc của tôi.
   */
  readonly notAssignedToMe?: boolean;
}

/** Sự kiện hôm nay mà tôi có mặt và chưa từ chối. */
export interface MyWorkEvent {
  readonly eventId: string;
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly allDay: boolean;
  readonly location?: string;
  readonly responseStatus: ParticipantResponse;
  readonly projectId?: string;
}

/** Một lượt có người nhắc tên tôi trong chat. */
export interface MyWorkMention {
  readonly messageId: string;
  readonly channelId: string;
  readonly entityType: ChatEntityType;
  readonly entityId: string;
  readonly projectId: string;
  readonly excerpt: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

/**
 * Con trỏ sang module khác, gắn trên công việc của tôi.
 *
 * Chỉ nhãn cache để hiển thị nhanh; **nguồn sự thật luôn là module gốc**.
 * `cachedStatus` không bao giờ được dùng làm căn cứ cho quyết định nghiệp vụ.
 */
export interface MyWorkExternalCard {
  readonly id: string;
  readonly workItemId: string;
  readonly workItemTitle: string;
  readonly moduleKey: string;
  readonly externalCode?: string;
  readonly launchUrl: string;
  readonly cachedLabel?: string;
  readonly cachedStatus?: string;
  readonly syncedAt?: string;
}

export interface MyWorkSummary {
  readonly counters: MyWorkCounters;
  readonly items: readonly MyWorkItem[];
  readonly todayEvents: readonly MyWorkEvent[];
  readonly pendingInvitations: readonly MyWorkEvent[];
  readonly mentions: readonly MyWorkMention[];
  readonly externalCards: readonly MyWorkExternalCard[];
  /**
   * Việc ngoài dự án: việc tôi đang thực hiện, cộng việc tôi giao đang chờ tôi
   * duyệt. Việc tôi thực hiện được tính vào `counters`.
   */
  readonly standaloneTasks: readonly MyWorkStandaloneTask[];
  /** Múi giờ dùng để cắt "hôm nay" và "tuần này". */
  readonly timezone: string;
  readonly today: string;
}

/* -------------------------------------------------------------------------
   "Công việc của tôi" theo trang

   `/my-work` trả MỌI việc một lượt nên trang dài vô tận khi có dự án nhiều việc. Ba endpoint dưới đây tách dữ liệu ra:
   · `overview`: số liệu, nhóm dự án (chỉ SỐ TỔNG HỢP từng nhóm, không có dòng việc), nhắc tên, thẻ module khác;
   · `projects/:projectId/items`: các dòng việc của MỘT nhóm, phân trang;
   · `standalone`: việc ngoài dự án, phân trang.
   Tổng hợp từng nhóm tính trên TOÀN BỘ việc khớp bộ lọc của nhóm (không chỉ trang đang xem).
   ------------------------------------------------------------------------- */

/** Cỡ trang chọn được ở bảng "Công việc của tôi". */
export const MY_WORK_PAGE_SIZES = [10, 20, 50] as const;
export const MY_WORK_DEFAULT_PAGE_SIZE = 20;

/** Cách xếp nhóm dự án và dòng việc: hạn (gấp trước), tên, mã, cập nhật gần nhất. */
export const MY_WORK_SORTS = ['due', 'name', 'code', 'updated'] as const;
export type MyWorkSortKey = (typeof MY_WORK_SORTS)[number];

/**
 * Trường mà ô tìm kiếm của trang "Công việc của tôi" tìm trong:
 * `code` (mã việc), `title` (tên việc), `description` (mô tả), `project` (mã và tên dự án; chỉ có ở việc trong dự án),
 * `people` (người giao, người cùng làm, người theo dõi; giao diện tra tên ra id và gửi kèm `personIds`).
 */
export const MY_WORK_SEARCH_FIELDS = ['code', 'title', 'description', 'project', 'people'] as const;
export type MyWorkSearchField = (typeof MY_WORK_SEARCH_FIELDS)[number];
/** Độ dài tối đa của chữ tìm; dài hơn thì server cắt bớt. */
export const MY_WORK_SEARCH_MAX_LENGTH = 100;

/** Điều kiện tìm kiếm; `q` rỗng nghĩa là không tìm. */
export interface MyWorkSearch {
  readonly q: string;
  /** Trường được tìm; rỗng hoặc vắng nghĩa là mọi trường. */
  readonly fields?: readonly MyWorkSearchField[];
  /** Id người có tên khớp `q` (giao diện tra danh bạ); chỉ dùng khi tìm theo `people`. */
  readonly personIds?: readonly string[];
}

/**
 * Ba số liệu đầu trang bấm được như ba tab; mỗi tab là một "tiêu điểm" của danh sách:
 * - `open`: việc tôi phải làm (như số "đang mở": không gồm việc ngoài dự án đang chờ tôi duyệt);
 * - `overdue`: chỉ việc quá hạn (cả việc dự án và việc ngoài dự án);
 * - `completed_week`: việc TÔI đã hoàn thành trong tuần này (cùng định nghĩa với `completedThisWeek`), chỉ có việc dự án.
 * Vắng là danh sách mặc định (mọi việc đang mở, nhóm theo hạn).
 */
export const MY_WORK_FOCUSES = ['open', 'overdue', 'completed_week'] as const;
export type MyWorkFocus = (typeof MY_WORK_FOCUSES)[number];

/** Bộ lọc của trang; vắng là không lọc. */
export interface MyWorkFilter {
  readonly status?: WorkItemStatus;
  readonly priority?: WorkItemPriority;
  readonly projectId?: string;
  readonly focus?: MyWorkFocus;
  readonly search?: MyWorkSearch;
}

/** Số việc của một nhóm theo bốn loại hiện trên dòng tóm tắt (quá hạn, chưa làm, đang làm, đã xong). */
export interface MyWorkGroupCounts {
  readonly overdue: number;
  readonly notStarted: number;
  readonly active: number;
  readonly finished: number;
}

/** Dòng tóm tắt của một dự án trong bảng. */
export interface MyWorkGroupSummary {
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  /** Số việc của tôi trong dự án khớp bộ lọc. */
  readonly total: number;
  readonly counts: MyWorkGroupCounts;
  /** Mức ưu tiên cao nhất trong các việc còn mở và số việc cùng mức đó. */
  readonly topPriority?: WorkItemPriority;
  readonly topPriorityCount: number;
  /** Hạn gần nhất (`plannedEnd`, YYYY-MM-DD) trong các việc còn mở. */
  readonly nextDue?: string;
  /** Tiến độ trung bình (%) của mọi việc khớp bộ lọc trong nhóm. */
  readonly progress: number;
}

/** Lựa chọn cho các ô lọc, rút từ MỌI việc của tôi (không phụ thuộc bộ lọc đang bật). */
export interface MyWorkFilterOptions {
  readonly statuses: readonly WorkItemStatus[];
  readonly priorities: readonly WorkItemPriority[];
  readonly projects: readonly { readonly id: string; readonly code: string; readonly name: string }[];
}

export interface MyWorkOverview {
  readonly counters: MyWorkCounters;
  readonly groups: readonly MyWorkGroupSummary[];
  /** Việc ngoài dự án của tôi (không lọc theo bộ lọc dự án/trạng thái/ưu tiên của bảng việc dự án). */
  readonly standalone: { readonly total: number; readonly counts: MyWorkGroupCounts };
  readonly filterOptions: MyWorkFilterOptions;
  readonly todayEvents: readonly MyWorkEvent[];
  readonly pendingInvitations: readonly MyWorkEvent[];
  readonly mentions: readonly MyWorkMention[];
  readonly externalCards: readonly MyWorkExternalCard[];
  readonly timezone: string;
  readonly today: string;
}

/**
 * Việc của chính người gọi theo dự án, rút gọn để màn Danh sách dự án đoán vai "Bạn thực hiện" và "Chờ bạn thực hiện"
 * mà không phải tải cả trang "Công việc của tôi". Chỉ tính việc còn mở (không `done`, không `cancelled`).
 */
export interface MyWorkProjectLoadEntry {
  readonly projectId: string;
  /** Số việc còn mở được giao cho tôi trong dự án. */
  readonly open: number;
  /** Trong đó số việc chưa bắt đầu (`todo`): việc đang chờ tôi làm. */
  readonly notStarted: number;
  /** Trong đó số việc quá hạn. */
  readonly overdue: number;
}

export interface MyWorkProjectLoad {
  readonly items: readonly MyWorkProjectLoadEntry[];
}

/** Một việc tôi đã xong, trong hay ngoài dự án. */
export interface MyWorkDoneRow {
  readonly code: string;
  readonly title: string;
  /** "Công việc khác" khi việc ngoài dự án. */
  readonly projectName: string;
  readonly dueDate?: string;
  readonly doneAt: string;
}

export interface MyWorkItemsPage {
  readonly items: readonly MyWorkItem[];
  /** Tổng số việc khớp bộ lọc của nhóm. */
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface MyWorkStandalonePage {
  readonly items: readonly MyWorkStandaloneTask[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/* =========================================================================
   BÁO CÁO (P7)

   Phạm vi áp **trong câu SQL**, không lọc sau khi lấy dữ liệu:
   · `member` và `viewer` — số liệu của chính mình, cộng tổng quan các dự án
     mình tham gia
   · `owner` và `manager` — toàn bộ dự án mình phụ trách, gồm mọi thành viên
   · `tenant-admin` — toàn bộ dự án trong tenant
   ========================================================================= */

/** Khoảng tra cứu tối đa của báo cáo, bằng đúng trần của lịch. */
export const MAX_REPORT_RANGE_DAYS = MAX_QUERY_RANGE_DAYS;

/**
 * Trần số dòng khi xuất Excel.
 *
 * Tệp sinh ở trình duyệt; vượt ngưỡng này thì tab treo trước khi tệp xong,
 * nên chặn sớm và yêu cầu thu hẹp bộ lọc vẫn hơn.
 */
export const MAX_EXPORT_ROWS = 50_000;

/** Khối "Của tôi" đứng đầu trang, bất kể vai trò. */
export interface MyReportBlock {
  readonly openItems: number;
  readonly overdueItems: number;
  readonly completedInPeriod: number;
}

/** Một dòng của báo cáo tiến độ dự án. */
export interface ProjectProgressRow {
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly status: ProjectStatus;
  readonly progressPercent: number;
  readonly totalItems: number;
  readonly closedItems: number;
  readonly overdueItems: number;
  readonly startDate?: string;
  readonly endDate?: string;
}

/** Một dòng của báo cáo tải công việc, theo người phụ trách. */
export interface WorkloadRow {
  readonly userId: string;
  readonly openItems: number;
  readonly overdueItems: number;
  readonly dueThisWeek: number;
  /** Tổng giờ ước lượng của việc đang mở; việc chưa ước lượng không cộng. */
  readonly estimatedHours: number;
}

/** Một dòng của báo cáo công việc quá hạn. */
export interface OverdueRow {
  readonly workItemId: string;
  readonly code: string;
  readonly title: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly assigneeUserId?: string;
  readonly plannedEnd: string;
  /** Số ngày đã trôi qua kể từ hạn, tính theo múi giờ tenant. */
  readonly daysLate: number;
  readonly status: WorkItemStatus;
}

export interface ReportScope {
  /** Vai trò cao nhất người gọi có trong phạm vi đang xem. */
  readonly level: 'self' | 'managed' | 'tenant';
  /** Số dự án nằm trong phạm vi. */
  readonly projectCount: number;
  /** Người gọi có được xem số tiền không; khối tài chính thuộc P9. */
  readonly canSeeFinance: boolean;
}

/**
 * Chỉ số chính của kỳ báo cáo, trong phạm vi và bộ lọc đang chọn.
 *
 * "Hoàn thành trong kỳ" tính theo ngày đóng thực tế (`actualEnd`) rơi vào kỳ; đúng hạn là xong không muộn hơn
 * `plannedEnd` (việc không đặt hạn tính là đúng hạn). `openItems` và `overdueItems` là ảnh chụp tại hôm nay, không
 * phụ thuộc kỳ.
 */
export interface ReportKpis {
  readonly createdItems: number;
  readonly completedItems: number;
  readonly completedOnTime: number;
  readonly completedLate: number;
  readonly openItems: number;
  readonly overdueItems: number;
  /** Tổng giờ ước lượng của việc hoàn thành trong kỳ. */
  readonly completedHours: number;
}

/** Cùng các chỉ số ấy ở kỳ liền trước, dài bằng kỳ đang xem, để so tăng / giảm. */
export interface ReportPreviousKpis {
  readonly createdItems: number;
  readonly completedItems: number;
  readonly completedOnTime: number;
  readonly completedLate: number;
  readonly from: string;
  readonly to: string;
}

/** Độ mịn của biểu đồ xu hướng: theo ngày khi kỳ ngắn, theo tuần / tháng khi kỳ dài. */
export type ReportGranularity = 'day' | 'week' | 'month';

/** Một cột của biểu đồ xu hướng. */
export interface ReportTrendBucket {
  /** Ngày đầu của cột, `YYYY-MM-DD` theo múi giờ tenant. */
  readonly start: string;
  readonly created: number;
  readonly completed: number;
  /** Việc có hạn rơi vào cột mà không xong đúng hạn (đã trễ, hoặc xong muộn). */
  readonly missedDeadline: number;
}

export interface ReportTrend {
  readonly granularity: ReportGranularity;
  readonly buckets: readonly ReportTrendBucket[];
}

/** Số việc theo một khoá (trạng thái, độ ưu tiên). */
export interface ReportCount {
  readonly key: string;
  readonly count: number;
}

/** Hiệu suất của một người phụ trách trong kỳ. */
export interface PerformanceRow {
  readonly userId: string;
  readonly completedItems: number;
  readonly completedOnTime: number;
  readonly completedLate: number;
  /** Số ngày trễ trung bình của các việc xong muộn; 0 khi không có. */
  readonly averageDaysLate: number;
  readonly completedHours: number;
  readonly openItems: number;
  readonly overdueItems: number;
}

/** Một dòng gom theo nhóm dự án hoặc theo nhãn dự án. */
export interface ReportGroupRow {
  /** Tên nhóm, hoặc id nhãn. Rỗng là "Chưa phân nhóm". */
  readonly key: string;
  readonly label: string;
  readonly color?: string;
  readonly projectCount: number;
  readonly totalItems: number;
  readonly closedItems: number;
  readonly openItems: number;
  readonly overdueItems: number;
  readonly completedInPeriod: number;
  /** Trung bình tiến độ các dự án trong nhóm. */
  readonly progressPercent: number;
}

/**
 * Bộ lọc báo cáo, ngoài kỳ và dự án. Nhóm và nhãn **thu hẹp** danh sách dự án trong phạm vi; người là người phụ
 * trách hoặc cùng làm. Mức `self` luôn bị kẹp về chính người gọi, bộ lọc người không mở rộng được.
 */
export interface ReportFilters {
  readonly projectIds?: readonly string[];
  readonly groups?: readonly string[];
  readonly tagIds?: readonly string[];
  readonly userId?: string;
}

/** Giá trị lọc nhóm cho dự án chưa thuộc nhóm nào (dòng có `key` rỗng của `byGroup`). */
export const REPORT_NO_GROUP = '__none__';

/** Loại danh sách mở ra khi bấm một con số trên báo cáo. */
export const REPORT_ITEM_KINDS = [
  'all',
  'open',
  'overdue',
  'dueThisWeek',
  'created',
  'completed',
  'completedOnTime',
  'completedLate',
  'missedDeadline',
] as const;
export type ReportItemKind = (typeof REPORT_ITEM_KINDS)[number];

/** Một việc trong danh sách chi tiết. */
export interface ReportItemRow {
  readonly workItemId: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly code: string;
  readonly title: string;
  readonly assigneeUserId?: string;
  readonly status: WorkItemStatus;
  readonly priority: WorkItemPriority;
  readonly plannedEnd?: string;
  readonly actualEnd?: string;
}

export interface ReportItemList {
  readonly items: readonly ReportItemRow[];
  /** Danh sách bị cắt ở trần số dòng. */
  readonly truncated: boolean;
}

export interface ReportBundle {
  readonly scope: ReportScope;
  readonly mine: MyReportBlock;
  readonly kpis: ReportKpis;
  readonly previous: ReportPreviousKpis;
  readonly trend: ReportTrend;
  readonly statusBreakdown: readonly ReportCount[];
  readonly priorityBreakdown: readonly ReportCount[];
  readonly performance: readonly PerformanceRow[];
  readonly byGroup: readonly ReportGroupRow[];
  readonly byTag: readonly ReportGroupRow[];
  /** Bộ lọc người đang áp (đã kẹp theo phạm vi). */
  readonly userId?: string;
  readonly projectProgress: readonly ProjectProgressRow[];
  readonly workload: readonly WorkloadRow[];
  readonly overdue: readonly OverdueRow[];
  /** Chỉ có mặt khi `scope.canSeeFinance`; vắng hẳn với mức `self`. */
  readonly finance?: FinanceSummaryBlock;
  readonly from: string;
  readonly to: string;
  readonly timezone: string;
  /** Thời điểm sinh số liệu; ghi kèm khi xuất Excel. */
  readonly generatedAt: string;
}

/* =========================================================================
   LIÊN MODULE (P8)

   "Workspace hiển thị, module gốc sở hữu." Workspace chỉ giữ con trỏ và một
   nhãn cache để hiển thị nhanh; nguồn sự thật luôn là module gốc.
   ========================================================================= */

export const EXTERNAL_MODULE_KEYS = [
  'procedure-engine',
  'maintenance',
  'inventory',
  'crm',
] as const;
export type ExternalModuleKey = (typeof EXTERNAL_MODULE_KEYS)[number];

/** Nhãn cache được coi là còn tươi trong ngần này giây. */
export const EXTERNAL_CACHE_TTL_SECONDS = 60;

/** Quá thời gian này thì bỏ cuộc gọi sang module khác và dùng nhãn cache. */
export const EXTERNAL_TIMEOUT_SECONDS = 3;

export interface ExternalReference {
  readonly id: string;
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  readonly projectId: string;
  readonly moduleKey: ExternalModuleKey;
  readonly externalId: string;
  readonly externalCode?: string;
  /** Đường dẫn mở hồ sơ ở module gốc; lấy từ chính module đó, không tự ghép. */
  readonly launchUrl: string;
  /** Bản sao để hiển thị, có thể cũ. KHÔNG dùng làm căn cứ nghiệp vụ. */
  readonly cachedLabel?: string;
  readonly cachedStatus?: string;
  readonly syncedAt?: string;
  readonly createdAt: string;
  /**
   * Hồ sơ quy trình nhiều dự án: khoá dòng phân bổ của công việc ở dự án phụ. Vắng ở công việc chính của hồ sơ và mọi liên kết
   * khác.
   */
  readonly allocationKey?: string;
}

export interface CreateExternalReferenceRequest {
  readonly moduleKey: ExternalModuleKey;
  readonly externalId: string;
  readonly externalCode?: string;
  readonly launchUrl: string;
  readonly cachedLabel?: string;
  readonly cachedStatus?: string;
}

/**
 * Danh sách con trỏ kèm cờ độ tươi.
 *
 * `degraded` bật khi không đọc được module gốc trong thời hạn: nhãn trả về là
 * bản cache cũ, và giao diện phải nói rõ điều đó thay vì im lặng hiện số liệu
 * có thể đã sai.
 */
export interface ExternalReferenceList {
  readonly items: readonly ExternalReference[];
  readonly degraded: boolean;
}

/* =========================================================================
   ĐỐI TƯỢNG LIÊN QUAN

   Người dùng gắn dự án hoặc công việc với hồ sơ ở module khác (báo giá, hợp đồng, phiếu thu...).
   Workspace chỉ lưu con trỏ và nhãn ngắn (mã + tên, không số tiền); thông tin đầy đủ đọc trực tiếp từ module gốc mỗi
   lần xem, dưới danh nghĩa người xem, nên module gốc quyết ai thấy gì. Hợp đồng giữa các module ở
   `contracts-integration` (`LinkableObject`...).
   Khác `ExternalReference`: đó là con trỏ hệ thống tới hồ sơ Quy trình của công việc, không phải liên kết người dùng thêm.

   Route (tiền tố /api/workspace):
     GET    /v1/related-objects/kinds                 → RelatedObjectKindList
     GET    /v1/related-objects/search?kind=&q=&f.<tham số>=  → RelatedObjectCandidateList (`f.*`: lọc của ô tham chiếu)
     GET    /v1/related-objects/preview?kind=&id=     → RelatedObjectPreview (404 nếu không xem được)
     GET    /v1/related-objects/by-object?kind=&objectId= → RelatedObjectPlacementList (dự án, công việc đang gắn hồ sơ)
     GET    /v1/projects/:id/related-objects          → RelatedObjectList (cả liên kết của dự án và của mọi công việc)
     GET    /v1/work-items/:id/related-objects        → RelatedObjectList
     POST   /v1/projects/:id/related-objects          ← CreateRelatedObjectRequest → RelatedObject
     POST   /v1/work-items/:id/related-objects        ← CreateRelatedObjectRequest → RelatedObject
     DELETE /v1/related-objects/:id                   → 204
     GET    /v1/related-objects/create-form?kind=     → RelatedObjectCreateForm (loại có `create`)
     POST   /v1/related-objects/create?kind=          ← RelatedObjectRecordCreateRequest → RelatedObjectPreview (201)
     GET    /v1/related-objects/create-preview?kind=&field=&value= → RelatedObjectCreatePreview (ô có `preview`)

   Tạo nhanh: Workspace chỉ chuyển tiếp form và giá trị tới module gốc dưới phiên của người dùng; module gốc kiểm dữ
   liệu và quyền như form của chính nó. Hồ sơ vừa tạo chưa gắn vào đâu: bên gọi gắn bằng POST .../related-objects như
   hồ sơ chọn sẵn.
   ========================================================================= */

/** Tối đa đối tượng liên quan trên một dự án hoặc một công việc. */
export const RELATED_OBJECT_MAX_PER_ENTITY = 20;

export type RelatedObjectFieldType = 'text' | 'money' | 'date';

export interface RelatedObjectField {
  readonly key: string;
  readonly label: string;
  /** `money`: số VND; `date`: `YYYY-MM-DD`; `text`: chuỗi; `null` khi trống. */
  readonly value: string | number | null;
  readonly type: RelatedObjectFieldType;
}

export interface RelatedObjectRef {
  readonly kind: string;
  readonly id: string;
  readonly code?: string;
  readonly label: string;
  /** Tên loại để hiển thị, ví dụ "Báo giá". */
  readonly kindLabel?: string;
}

/**
 * Vì sao không đọc được thông tin đầy đủ:
 *  - `module_unavailable`: công ty không còn dùng module đó (chưa cấp hoặc đã thu hồi);
 *  - `forbidden`: người xem không có quyền ở module gốc;
 *  - `not_found`: hồ sơ đã bị xoá hoặc người xem không thấy nó;
 *  - `unreachable`: module không trả lời kịp (nhãn có thể cũ).
 */
export type RelatedObjectUnavailableReason = 'module_unavailable' | 'forbidden' | 'not_found' | 'unreachable';

export interface RelatedObject {
  readonly id: string;
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  readonly projectId: string;
  /** Mã và tên công việc khi liên kết gắn ở công việc. */
  readonly entityLabel?: string;
  /** Khoá loại `<module>.<loại>`, ví dụ `crm.contract`. */
  readonly kind: string;
  readonly moduleKey: string;
  readonly objectId: string;
  readonly code?: string;
  /** Nhãn ngắn (mã + tên), luôn có, kể cả khi không đọc được module gốc. */
  readonly label: string;
  readonly status?: string;
  readonly launchUrl: string;
  readonly kindLabel?: string;
  readonly moduleLabel?: string;
  /** Thông tin đầy đủ đọc từ module gốc; rỗng khi `unavailableReason` có giá trị. */
  readonly fields: readonly RelatedObjectField[];
  readonly unavailableReason?: RelatedObjectUnavailableReason;
  /** Người xem gỡ được liên kết này (người đã thêm, hoặc quản lý dự án trở lên, dự án chưa lưu trữ). */
  readonly canRemove: boolean;
  readonly createdBy: string;
  readonly createdByName?: string;
  readonly createdAt: string;
}

export interface RelatedObjectList {
  readonly items: readonly RelatedObject[];
  /** Người xem thêm được liên kết (thành viên dự án trở lên, dự án chưa lưu trữ). */
  readonly canAdd: boolean;
  /** `true` khi có module không trả lời kịp nên một số dòng chỉ có nhãn đã lưu. */
  readonly degraded: boolean;
}

/** Một nơi đang gắn hồ sơ (tra ngược từ hồ sơ): dự án, hoặc công việc trong dự án. */
export interface RelatedObjectPlacement {
  /** Id của liên kết, dùng để gỡ. */
  readonly id: string;
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  /** Mã và tên công việc khi liên kết gắn ở công việc. */
  readonly entityLabel?: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly canRemove: boolean;
  readonly createdBy: string;
  readonly createdByName?: string;
  readonly createdAt: string;
}

/** Chỉ gồm dự án người xem vào được; dự án khác bị bỏ qua, không báo số lượng. */
export interface RelatedObjectPlacementList {
  readonly items: readonly RelatedObjectPlacement[];
}

export interface CreateRelatedObjectRequest {
  readonly kind: string;
  readonly objectId: string;
}

/** Loại đối tượng người dùng chọn được, gom từ các module công ty đang dùng mà người này vào được. */
export interface RelatedObjectKind {
  readonly key: string;
  readonly moduleKey: string;
  readonly moduleLabel: string;
  readonly label: string;
  /** Dùng được cho ô "Tạo từ" của form dự án mới (có thông tin điền sẵn). */
  readonly prefill: boolean;
  /** Người xem tạo nhanh được hồ sơ loại này ngay trong form (module gốc vẫn kiểm quyền khi tạo). Vắng là không. */
  readonly create?: boolean;
}

/** Kiểu ô của form tạo nhanh; nghĩa từng kiểu như `LinkableFormFieldType` ở `contracts-integration`. */
export type RelatedObjectFormFieldType = 'text' | 'textarea' | 'date' | 'money' | 'number' | 'select' | 'reference';

export interface RelatedObjectFormOption {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
}

/** Một tham số lọc của ô tham chiếu; nghĩa như `LinkableReferenceFilter` ở `contracts-integration`. */
export interface RelatedObjectReferenceFilter {
  readonly param: string;
  readonly fromField?: string;
  readonly value?: string;
}

export interface RelatedObjectFormField {
  readonly key: string;
  readonly label: string;
  readonly type: RelatedObjectFormFieldType;
  readonly required?: boolean;
  readonly hint?: string;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly min?: number;
  readonly max?: number;
  /** `select`: danh sách cố định. */
  readonly options?: readonly RelatedObjectFormOption[];
  /** `reference`: khoá loại cùng module, tìm qua `GET /v1/related-objects/search?kind=`. */
  readonly reference?: string;
  /**
   * `reference`: tham số lọc gửi kèm khi tìm (`f.<param>=<giá trị>`), lấy từ ô `fromField` của form hoặc giá trị cố
   * định. Ô nguồn đổi thì tìm lại và bỏ giá trị đang chọn của ô này.
   */
  readonly filters?: readonly RelatedObjectReferenceFilter[];
  /** Bắt buộc trừ khi ô có khoá này đã có giá trị. */
  readonly requiredUnless?: string;
  /** Có giá trị thì hỏi `GET /v1/related-objects/create-preview` và vẽ bảng xem trước dưới ô. */
  readonly preview?: boolean;
  /** Số cho `money`, `number`; chuỗi cho kiểu còn lại (ngày `YYYY-MM-DD`). */
  readonly defaultValue?: string | number;
  readonly defaultLabel?: string;
  /** Ô dài chiếm cả hàng. */
  readonly wide?: boolean;
}

/** Form tạo nhanh do module gốc mô tả. */
export interface RelatedObjectCreateForm {
  readonly kind: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly submitLabel?: string;
  readonly fields: readonly RelatedObjectFormField[];
}

/** Cột bảng xem trước: `money` số VND, `number` số, `text` chuỗi. */
export interface RelatedObjectPreviewColumn {
  readonly key: string;
  readonly label: string;
  readonly type: 'text' | 'number' | 'money';
}

/**
 * Bản xem trước chỉ đọc cho giá trị một ô có `preview` (ví dụ dòng hàng hợp đồng sẽ nhận từ báo giá); nghĩa như
 * `LinkableCreatePreview` ở `contracts-integration`. `fill`: điền các ô đang trống của form.
 */
export interface RelatedObjectCreatePreview {
  readonly field: string;
  readonly value: string;
  readonly title?: string;
  readonly note?: string;
  readonly columns: readonly RelatedObjectPreviewColumn[];
  readonly rows: readonly Readonly<Record<string, string | number | null>>[];
  readonly fill?: Readonly<Record<string, { readonly value: string | number; readonly label?: string }>>;
}

export interface RelatedObjectRecordCreateRequest {
  /** Giá trị theo `key` của từng ô: chuỗi, số, hoặc `null` khi trống. */
  readonly values: Readonly<Record<string, string | number | null>>;
  /** Đã đọc cảnh báo của lần gửi trước (`RELATED_OBJECT_CONFIRM_REQUIRED`) và vẫn muốn tạo. */
  readonly confirm?: boolean;
}

/**
 * Mã lỗi 409 khi module gốc cần người dùng xác nhận (ví dụ trùng mã số thuế). Thân lỗi có `warnings: string[]`;
 * gửi lại với `confirm: true`. Cùng giá trị với `LINKABLE_CONFIRM_REQUIRED` của `contracts-integration`.
 */
export const RELATED_OBJECT_CONFIRM_REQUIRED = 'LINKABLE_CONFIRM_REQUIRED';

/** Mã lỗi khi module gốc từ chối dữ liệu tạo nhanh (thiếu ô, sai định dạng, không có quyền); `message` hiện thẳng. */
export const RELATED_OBJECT_CREATE_REJECTED = 'RELATED_OBJECT_CREATE_REJECTED';

export interface RelatedObjectKindList {
  readonly kinds: readonly RelatedObjectKind[];
}

export interface RelatedObjectCandidate {
  readonly kind: string;
  readonly id: string;
  readonly code?: string;
  readonly label: string;
  readonly status?: string;
  /** Dòng phụ để phân biệt, ví dụ tên khách hàng. */
  readonly hint?: string;
}

export interface RelatedObjectCandidateList {
  readonly items: readonly RelatedObjectCandidate[];
}

/** Gợi ý điền sẵn form dự án mới; chỉ các khoá Workspace hiểu. Ngày `YYYY-MM-DD`, tiền số VND. */
export interface RelatedObjectPrefill {
  readonly title?: string;
  readonly description?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly contractValue?: number;
  /** Id khách ở Bán hàng; gắn vào dự án qua `POST /v1/crm-customers/:crmCustomerId/link` sẵn có. */
  readonly crmCustomerId?: string;
}

/** Xem trước một hồ sơ trước khi gắn (dùng cho ô "Tạo từ" và gợi ý gắn cả chuỗi). */
export interface RelatedObjectPreview {
  readonly kind: string;
  readonly id: string;
  readonly code?: string;
  readonly label: string;
  readonly status?: string;
  readonly launchUrl: string;
  readonly kindLabel?: string;
  readonly moduleLabel?: string;
  readonly fields: readonly RelatedObjectField[];
  /** Hồ sơ phía trước trong chuỗi (hợp đồng → báo giá → cơ hội), để gợi ý gắn luôn. */
  readonly upstream: readonly RelatedObjectRef[];
  readonly prefill?: RelatedObjectPrefill;
}

/* =========================================================================
   TÀI CHÍNH (P9)

   Đơn vị VND. Chưa hỗ trợ đa tiền tệ. Chỉ `owner`, `manager` và quản trị viên
   tenant được thấy và sửa — `member` và `viewer` không nhận được bất kỳ con
   số tiền nào, kể cả trong payload của các endpoint khác.
   ========================================================================= */

/** Số liệu tài chính của một dự án, đã tính sẵn các giá trị dẫn xuất. */
export interface ProjectFinance {
  readonly projectId: string;
  readonly contractValue: number | null;
  readonly budget: number | null;
  readonly committedCost: number;
  readonly forecastCostOverride: number | null;
  readonly actualCost: number;
  /**
   * Dự toán còn phải chi: tổng `max(dự toán − thực tế, 0)` của các công việc
   * CHƯA đóng.
   */
  readonly remainingEstimate: number;
  readonly forecastCost: number;
  readonly forecastOverridden: boolean;
  readonly profit: number | null;
  /** Phần trăm, một chữ số thập phân. Rỗng khi chưa có giá trị hợp đồng. */
  readonly profitMargin: number | null;
  /** Ngân sách trừ dự kiến; âm nghĩa là sẽ vượt ngân sách. */
  readonly budgetVariance: number | null;
  /** Chi phí từng công việc, để bảng chi tiết và form công việc dùng lại. */
  readonly items: readonly WorkItemCost[];
}

export interface WorkItemCost {
  readonly workItemId: string;
  readonly code: string;
  readonly title: string;
  readonly status: WorkItemStatus;
  readonly estimatedCost: number | null;
  readonly actualCost: number;
}

/** `null` xoá giá trị đã nhập; bỏ trống trường nghĩa là không đụng tới. */
export interface UpdateProjectFinanceRequest {
  readonly contractValue?: number | null;
  readonly budget?: number | null;
  readonly committedCost?: number;
  readonly forecastCostOverride?: number | null;
}

/**
 * Chỉ còn chi phí DỰ TOÁN. Chi phí thực tế không sửa thẳng được nữa — mỗi
 * lượt phát sinh ghi thành một dòng sổ qua `POST /work-items/:id/cost-entries`.
 */
export interface UpdateWorkItemCostRequest {
  readonly estimatedCost?: number | null;
}

/** Một dòng sổ ghi chi phí thực tế. Chỉ ghi thêm, không sửa, không xoá. */
export interface CostEntry {
  readonly id: string;
  readonly workItemId: string;
  readonly projectId: string;
  /** Âm nghĩa là dòng điều chỉnh. */
  readonly amount: number;
  readonly note: string;
  readonly createdBy: string;
  readonly createdAt: string;
  /** Kèm sẵn để hiện lịch sử theo dự án mà không phải tra thêm. */
  readonly workItemCode: string;
  readonly workItemTitle: string;
}

export interface CreateCostEntryRequest {
  readonly amount: number;
  readonly note: string;
}

export interface CostEntryList {
  readonly items: readonly CostEntry[];
}

/** Số dòng sổ tối đa mỗi lần đọc. */
export const COST_ENTRY_PAGE_SIZE = 200;
/** Lý do ghi chi phí tối đa 500 ký tự — khớp `VARCHAR(500)` ở `0007`. */
export const MAX_COST_NOTE_LENGTH = 500;

/** Khối tổng hợp tài chính ở trang Báo cáo. */
export interface FinanceSummaryBlock {
  readonly projectCount: number;
  readonly contractValue: number;
  readonly budget: number;
  readonly actualCost: number;
  readonly forecastCost: number;
  readonly profit: number;
  /** Có trọng số theo giá trị hợp đồng, không phải trung bình cộng các tỉ lệ. */
  readonly profitMargin: number | null;
}

/* =========================================================================
   DANH BẠ TỔ CHỨC (P11)

   Người trong tổ chức của tenant, đọc từ organization context của Tenant
   Core. Dùng để thêm thành viên dự án, mời người tham dự sự kiện và hiện tên
   thật thay cho userId. Chỉ là danh bạ: KHÔNG mang quyền hay vai trò.
   ========================================================================= */

export interface DirectoryPerson {
  readonly userId: string;
  readonly displayName: string;
  readonly email?: string;
  /** Tên các đơn vị người này thuộc về, nối sẵn để hiện trên một dòng. */
  readonly unitNames: readonly string[];
  readonly positionName?: string;
  /**
   * Id các node cơ cấu người này được bổ nhiệm vào — thường là **chức danh**,
   * và id đơn vị cha của chúng.
   *
   * Dùng để đối chiếu với phân vai của module Quy trình: ở đó một vai được gán
   * cho user, cho chức danh hoặc cho đơn vị, và `subjectId` chính là id node
   * trong cùng cây cơ cấu này. Có id thì Workspace mới biết trước quy trình nào
   * người dùng được phép khởi tạo, thay vì để họ bấm rồi nhận 403.
   */
  readonly orgNodeIds?: readonly string[];
}

/**
 * Người đã nghỉ (tài khoản bị khoá, còn liên kết hồ sơ nhân viên). Chỉ để hiện tên theo id trên dữ
 * liệu cũ; không bao giờ vào ô chọn người, danh sách mời hay kiểm tra người lạ.
 */
export interface DirectoryFormerPerson {
  readonly userId: string;
  readonly displayName: string;
}

/** Một node của cây cơ cấu tổ chức: đơn vị hoặc chức danh. */
export interface DirectoryOrgNode {
  readonly id: string;
  readonly name: string;
  readonly parentId?: string;
  readonly kind: 'unit' | 'position';
}

export interface DirectoryResponse {
  readonly people: readonly DirectoryPerson[];
  /** Người đã nghỉ, chỉ để tra tên; tách khỏi `people`. Có thể vắng ở bản cũ. */
  readonly formerPeople?: readonly DirectoryFormerPerson[];
  /**
   * Cây cơ cấu tổ chức, trả phẳng kèm `parentId`. Dùng để thêm người theo
   * đơn vị hay chức danh. Có thể vắng ở bản cũ hoặc khi không đọc được.
   */
  readonly orgNodes?: readonly DirectoryOrgNode[];
  /** Không đọc được Tenant Core; danh sách có thể rỗng hoặc cũ. */
  readonly degraded: boolean;
}

/** Danh bạ đổi rất chậm; đọc lại sau mỗi phút là đủ. */
export const DIRECTORY_CACHE_TTL_SECONDS = 60;
export const DIRECTORY_TIMEOUT_SECONDS = 3;

/* =========================================================================
   ĐỌC NỘI BỘ (P11)

   Cho module khác (Quy trình, Bảo trì…) hiện nhãn của công việc / dự án mà
   hồ sơ của họ đang trỏ tới. Gọi service-to-service bằng `x-service-token`
   cộng `x-tenant-id`; **không bao giờ** kèm số liệu tài chính, mô tả hay danh
   sách thành viên — bên gọi không mang danh tính người dùng nên không có cách
   kiểm vai trò dự án.
   ========================================================================= */

export interface InternalWorkItemSummary {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly itemType: WorkItemType;
  readonly executionType: WorkItemExecutionType;
  readonly status: WorkItemStatus;
  readonly priority: WorkItemPriority;
  readonly assigneeUserId?: string;
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
  readonly progressPercent: number;
  readonly project: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly status: ProjectStatus;
  };
  /** Đường dẫn mở module Workspace; bên gọi dùng làm link "Mở trong Workspace". */
  readonly launchUrl: string;
}

export interface InternalProjectSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly ownerUserId: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly progressPercent: number;
  readonly totalItems: number;
  readonly closedItems: number;
  readonly overdueItems: number;
  readonly launchUrl: string;
}

/** Dự án để module khác cho chọn (ví dụ hạch toán thu chi của Tài chính): chỉ nhãn và trạng thái. */
export interface InternalProjectOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: ProjectStatus;
}

export interface InternalProjectOptionList {
  readonly items: readonly InternalProjectOption[];
  /** Có dự án khớp nhiều hơn số trả về (trần mỗi lần). */
  readonly truncated: boolean;
}

/** Công việc của một dự án để module khác cho chọn; đã loại công việc bị huỷ hiệu lực. */
export interface InternalWorkItemOption {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly status: WorkItemStatus;
  readonly depth: number;
}

/**
 * Trần số dự án trả về mỗi lần tra cứu danh sách nội bộ. Mỗi dòng chỉ là mã, tên, trạng thái nên 500 dòng vẫn nhẹ; module
 * gọi lọc phía máy khách trong ô chọn (không có tìm kiếm từng phím), nên trần phải đủ rộng cho mọi tổ chức thực tế.
 */
export const INTERNAL_PROJECT_OPTION_LIMIT = 500;

/** Trùng `launch_url` của module trong danh mục Platform (xem `apps/migrator`). */
export const WORKSPACE_LAUNCH_URL = '/modules/workspace';

/* =========================================================================
   ĐƠN TỪ CỦA DỰ ÁN

   Đơn do module khác gửi kèm dự án (hiện là đơn công tác của HRM). Workspace
   nhận qua sự kiện, tự sinh mã DTxxx và chỉ đọc — không sửa đơn ở đây.
   ========================================================================= */

export const PROJECT_REQUEST_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'REVERSED',
] as const;
export type ProjectRequestStatus = (typeof PROJECT_REQUEST_STATUSES)[number];

/** Một dòng chi tiết của đơn: module nguồn dịch sẵn nhãn và giá trị, Workspace chỉ hiển thị. */
export interface ProjectRequestDetail {
  readonly label: string;
  readonly value: string;
}

export interface ProjectRequest {
  readonly id: string;
  readonly projectId: string;
  /** DT001, DT002… theo từng dự án. */
  readonly code: string;
  readonly sourceModule: string;
  readonly sourceKind: string;
  readonly sourceId: string;
  /** Loại đơn đã dịch sẵn bên nguồn, ví dụ "Đơn công tác". */
  readonly requestTypeLabel: string;
  readonly requesterUserId: string;
  readonly requesterName?: string;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly status: ProjectRequestStatus;
  readonly procedureInstanceId?: string;
  readonly procedureInstanceCode?: string;
  /** Đường mở đơn ở module gốc. */
  readonly launchUrl?: string;
  readonly submittedAt: string;
  readonly statusChangedAt?: string;
  /**
   * Đơn tự hiện ở dự án vì rơi vào thời gian một đơn công tác của dự án này
   * (người gửi không chọn dự án). Mã DT của đơn công tác đó, nếu có.
   */
  readonly linkedViaKind?: string;
  readonly linkedViaCode?: string;
  /** Lý do module nguồn báo kèm trạng thái (hiện có khi huỷ hiệu lực). */
  readonly statusNote?: string;
  /** Yêu cầu huỷ hiệu lực đã gửi từ dự án, chờ module nguồn xử lý. */
  readonly reversalRequest?: ProjectRequestReversalRequest;
  /** Chi tiết đầy đủ của đơn (đơn công tác: hình thức, địa điểm, thời gian, lý do, phương tiện, phụ phí…). */
  readonly details?: readonly ProjectRequestDetail[];
}

export interface ProjectRequestReversalRequest {
  readonly requestedAt: string;
  readonly requestedBy?: string;
  readonly requestedByName?: string;
  readonly reason: string;
  readonly adjustmentRequested: boolean;
  /** Module nguồn từ chối huỷ sau khi đã kiểm trước (vd vừa chốt kỳ lương). */
  readonly error?: string;
}

/** Huỷ hiệu lực đơn từ đã duyệt — chủ nhiệm dự án, người duyệt đơn hoặc quản trị. */
export interface ReverseProjectRequestRequest {
  readonly reason: string;
  /** Người gửi đơn nhận thông báo kèm form đơn mới điền sẵn ở module nguồn. */
  readonly createAdjustment: boolean;
}

/**
 * Workspace → module nguồn: nhờ huỷ hiệu lực đơn. Có `instanceId` thì Quy
 * trình huỷ hồ sơ (rồi tự lan sang HRM); không thì HRM huỷ trực tiếp.
 */
export const WORKSPACE_PROJECT_REQUEST_REVERSAL_REQUESTED =
  'workspace.project_request.reversal_requested';

export interface ProjectRequestReversalRequestedPayload {
  readonly projectRequestId: string;
  readonly code: string;
  readonly projectId: string;
  readonly sourceModule: string;
  readonly requestKind: string;
  readonly requestId: string;
  readonly instanceId?: string;
  readonly reason: string;
  readonly createAdjustment: boolean;
  readonly requestedBy: string;
  readonly requestedByName?: string;
}

export interface ProjectRequestList {
  readonly items: readonly ProjectRequest[];
}

/** Sự kiện Workspace phát lại cho module gửi đơn. */
export const WORKSPACE_PROJECT_REQUEST_REGISTERED = 'workspace.project_request.registered';
export const WORKSPACE_PROJECT_REQUEST_REJECTED = 'workspace.project_request.rejected';

/** Payload `workspace.project_request.registered`. */
export interface ProjectRequestRegisteredPayload {
  readonly sourceKind: string;
  readonly sourceId: string;
  readonly projectRequestId: string;
  readonly code: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
}

/** Payload `workspace.project_request.rejected`: dự án không nhận đơn này. */
export interface ProjectRequestRejectedPayload {
  readonly sourceKind: string;
  readonly sourceId: string;
  readonly projectId: string;
  readonly reason: string;
}

/* =========================================================================
   THỨ TỰ ƯU TIÊN TÍNH CÔNG

   Ngày trùng nhiều đơn chỉ tính theo đơn có ưu tiên cao nhất. Ví dụ công tác
   ngày 1–3, nghỉ phép ngày 2 → 1,5 / 0 / 1,5. Dùng chung toàn tenant.
   ========================================================================= */

/** Loại đơn có trong bảng ưu tiên, khớp `sourceKind` của đơn từ. */
export const WORKDAY_RULE_KINDS = ['leave', 'business_trip'] as const;
export type WorkdayRuleKind = (typeof WORKDAY_RULE_KINDS)[number];

export interface WorkdayRule {
  readonly kind: WorkdayRuleKind;
  readonly label: string;
  /** 1 là ưu tiên cao nhất. */
  readonly rank: number;
  /** Số công mỗi ngày đơn này thắng. */
  readonly units: number;
}

export interface WorkdayRuleSet {
  /** Theo thứ tự ưu tiên, cao nhất trước. */
  readonly rules: readonly WorkdayRule[];
  /** Công của ngày không có đơn nào. */
  readonly normalUnits: number;
  readonly updatedAt?: string;
  /** Người đang xem được sửa (quản trị). */
  readonly canEdit: boolean;
}

export interface UpdateWorkdayRulesRequest {
  /** Thứ tự mới, cao nhất trước; phải đủ mọi loại trong `WORKDAY_RULE_KINDS`. */
  readonly order: readonly WorkdayRuleKind[];
  readonly units: Readonly<Record<WorkdayRuleKind, number>>;
  readonly normalUnits: number;
}

/** Công mỗi ngày nằm trong [0, 10], tối đa hai chữ số thập phân. */
export const MAX_WORKDAY_UNITS = 10;

// ---- Phương tiện di chuyển (xe công ty đặt trên Lịch xe của HRM) ----

export type TransportMode = 'COMPANY_VEHICLE' | 'EXTERNAL';
/** Nguồn có thể kèm phương tiện: công việc hoặc lịch họp. */
export type TransportSourceType = 'WORK_ITEM' | 'CALENDAR_EVENT';
/** NONE: tự sắp xếp, không đặt xe · REQUESTED: đã gửi HRM · CONFIRMED: HRM đã giữ xe · CONFLICT: xe đã có người đặt trước. */
export type TransportStatus = 'NONE' | 'REQUESTED' | 'CONFIRMED' | 'CONFLICT';

export interface TransportInput {
  readonly mode: TransportMode;
  /** Phương tiện ngoài: taxi hoặc xe ngoài, máy bay, xe cá nhân... */
  readonly detail?: string | null;
  /** Xe công ty: xe và tài xế còn trống trong khung giờ. */
  readonly vehicleId?: string;
  readonly driverId?: string;
  readonly startAt?: string;
  readonly endAt?: string;
  readonly destination?: string | null;
}

export interface SourceTransport {
  readonly sourceType: TransportSourceType;
  readonly sourceId: string;
  readonly mode: TransportMode;
  readonly detail: string | null;
  readonly vehicleId: string | null;
  readonly driverId: string | null;
  readonly startAt: string | null;
  readonly endAt: string | null;
  readonly destination: string | null;
  readonly status: TransportStatus;
  /** Lý do khi `CONFLICT`. */
  readonly statusReason: string | null;
}

export interface FleetBusySlotView {
  readonly startAt: string;
  readonly endAt: string;
  readonly sourceLabel: string | null;
}
export interface FleetAvailabilityView {
  readonly vehicles: readonly {
    readonly id: string;
    readonly plateNo: string;
    readonly name: string;
    readonly seats: number;
    readonly busy: readonly FleetBusySlotView[];
  }[];
  readonly drivers: readonly {
    readonly id: string;
    readonly employeeName: string | null;
    readonly busy: readonly FleetBusySlotView[];
  }[];
}

/* =========================================================================
   CÔNG VIỆC NGOÀI DỰ ÁN (giao việc lẻ)

   Một người giao việc cho bất kỳ ai trong tenant, không cần dự án. Dùng
   chung trạng thái và mức ưu tiên với công việc trong dự án. Không có trong
   trang Báo cáo.

   - Việc gốc: người thực hiện chỉ đưa tới `review`, bước `done` do người giao.
   - Việc con (lồng tối đa `MAX_WORK_ITEM_DEPTH` cấp): không cần duyệt, người
     thực hiện tự hoàn thành. Người giao và người phụ trách của việc cha được
     tạo việc con. Việc cha không đóng được khi còn việc con đang mở; tiến độ
     việc cha tính từ việc con.
   - Theo quy trình: module Quy trình mở hồ sơ; hồ sơ hoàn tất thì việc gốc
     tự sang `review` (việc con tự `done`). Khi hồ sơ còn chạy, không ai đưa
     việc tới `review`/`done` bằng tay.
   ========================================================================= */

/**
 * Vai của một người trên việc giao lẻ, nhìn từ phía người đang xem.
 *
 * `viewer`: không giữ vai trực tiếp trên việc này nhưng giữ vai ở một việc
 * khác cùng cây (việc cha, việc con) — được xem để nắm bối cảnh, không thao tác.
 */
export const STANDALONE_TASK_ROLES = [
  'assigner',
  'assignee',
  'participant',
  'follower',
  'viewer',
] as const;
export type StandaloneTaskRole = (typeof STANDALONE_TASK_ROLES)[number];

/** Ba ngăn của trang danh sách. */
export const STANDALONE_TASK_SCOPES = ['assigned_to_me', 'assigned_by_me', 'following'] as const;
export type StandaloneTaskScope = (typeof STANDALONE_TASK_SCOPES)[number];
/**
 * Ngăn của danh sách: ba ngăn theo vai của chính mình, cộng `branch` — việc do người trong nhánh được cấp (phạm vi xem
 * theo nhánh, khu vực `workspace.task`) giao, phụ trách hoặc thực hiện; chỉ xem. Ngăn `branch` chỉ hiện khi máy chủ báo
 * `branchAvailable`.
 */
export type StandaloneTaskListScope = StandaloneTaskScope | 'branch';

/**
 * Người thao tác "hệ thống" trong nhật ký việc giao lẻ — các bước tự động theo
 * hồ sơ quy trình. Cột `created_by` là uuid nên dùng một uuid cố định.
 */
export const STANDALONE_TASK_SYSTEM_ACTOR_ID = '00000000-0000-4000-8000-000000000004';

export const STANDALONE_TASK_EXECUTION_TYPES = ['manual', 'procedure'] as const;
export type StandaloneTaskExecutionType = (typeof STANDALONE_TASK_EXECUTION_TYPES)[number];

/**
 * Trạng thái hồ sơ quy trình gắn với việc, đi theo sự kiện từ module Quy trình.
 * `start_rejected`: Quy trình không mở được hồ sơ (thiếu vai S, quy trình đổi…).
 */
export const STANDALONE_TASK_PROCEDURE_STATUSES = [
  'pending',
  'started',
  'start_rejected',
  'completed',
  'rejected',
  'cancelled',
] as const;
export type StandaloneTaskProcedureStatus = (typeof STANDALONE_TASK_PROCEDURE_STATUSES)[number];

/**
 * Chuyển trạng thái của việc gốc, chưa xét ai bấm.
 *
 * Khác bảng của công việc dự án ở một chỗ: `in_progress` không đi thẳng sang
 * `done` — kết quả phải qua `review` để người giao duyệt. Ngoại lệ tự giao
 * cho chính mình xử lý trong `allowedStandaloneTaskTransitions`.
 */
export const STANDALONE_TASK_STATUS_TRANSITIONS: Readonly<
  Record<WorkItemStatus, readonly WorkItemStatus[]>
> = {
  todo: ['in_progress', 'blocked', 'cancelled'],
  in_progress: ['todo', 'blocked', 'review', 'cancelled'],
  blocked: ['todo', 'in_progress', 'cancelled'],
  review: ['in_progress', 'done', 'cancelled'],
  done: ['in_progress'],
  cancelled: ['todo'],
};

/** Người thực hiện việc gốc: chỉ tới `review`, và rút lại từ `review`. */
const EXECUTOR_TRANSITIONS: Readonly<Record<WorkItemStatus, readonly WorkItemStatus[]>> = {
  todo: ['in_progress', 'blocked'],
  in_progress: ['todo', 'blocked', 'review'],
  blocked: ['todo', 'in_progress'],
  review: ['in_progress'],
  done: [],
  cancelled: [],
};

/** Người giao việc con: không có bước duyệt, `in_progress` đi thẳng sang `done`. */
const CHILD_ASSIGNER_TRANSITIONS: Readonly<Record<WorkItemStatus, readonly WorkItemStatus[]>> = {
  todo: ['in_progress', 'blocked', 'cancelled'],
  in_progress: ['todo', 'blocked', 'done', 'cancelled'],
  blocked: ['todo', 'in_progress', 'cancelled'],
  review: ['in_progress', 'done', 'cancelled'],
  done: ['in_progress'],
  cancelled: ['todo'],
};

/** Người thực hiện việc con: tự hoàn thành và tự mở lại; huỷ vẫn là của người giao. */
const CHILD_EXECUTOR_TRANSITIONS: Readonly<Record<WorkItemStatus, readonly WorkItemStatus[]>> = {
  todo: ['in_progress', 'blocked'],
  in_progress: ['todo', 'blocked', 'done'],
  blocked: ['todo', 'in_progress'],
  review: ['in_progress', 'done'],
  done: ['in_progress'],
  cancelled: [],
};

/** Hồ sơ quy trình còn đang chạy (hoặc đang chờ mở): kết quả chưa có. */
export function standaloneTaskProcedureRunning(
  task: Pick<StandaloneTask, 'executionType' | 'procedure'>,
): boolean {
  return (
    task.executionType === 'procedure' &&
    (task.procedure?.status === 'pending' || task.procedure?.status === 'started')
  );
}

/**
 * Các trạng thái kế tiếp mà người đang xem được chuyển tới.
 *
 * Dùng chung cho server (kiểm quyền) và giao diện (chỉ hiện nút hợp lệ):
 * - việc gốc: người giao mọi bước; người thực hiện chỉ tới `review`; tự giao
 *   cho chính mình thì được `in_progress` → `done`;
 * - việc con: không có bước duyệt; người thực hiện tự `done`, chỉ người giao huỷ;
 * - người theo dõi và người xem qua cây: không bước nào;
 * - còn việc con đang mở: không đóng (`review`/`done`/`cancelled`) được;
 * - hồ sơ quy trình còn chạy: không ai đưa tới `review`/`done` bằng tay.
 */
export function allowedStandaloneTaskTransitions(
  task: Pick<
    StandaloneTask,
    | 'status'
    | 'createdBy'
    | 'assigneeUserId'
    | 'parentId'
    | 'openChildCount'
    | 'executionType'
    | 'procedure'
    | 'reversal'
  >,
  role: StandaloneTaskRole,
): readonly WorkItemStatus[] {
  // Đã huỷ hiệu lực là trạng thái cuối: không mở lại được.
  if (task.reversal) return [];
  const isChild = Boolean(task.parentId);
  let next: readonly WorkItemStatus[];
  if (role === 'assigner') {
    if (isChild) next = CHILD_ASSIGNER_TRANSITIONS[task.status];
    else {
      const base = STANDALONE_TASK_STATUS_TRANSITIONS[task.status];
      const selfAssigned = task.assigneeUserId === task.createdBy;
      next = selfAssigned && task.status === 'in_progress' ? [...base, 'done'] : base;
    }
  } else if (role === 'assignee' || role === 'participant') {
    next = isChild ? CHILD_EXECUTOR_TRANSITIONS[task.status] : EXECUTOR_TRANSITIONS[task.status];
  } else {
    return [];
  }
  const closing: readonly WorkItemStatus[] = ['review', 'done', 'cancelled'];
  if ((task.openChildCount ?? 0) > 0) next = next.filter((status) => !closing.includes(status));
  if (standaloneTaskProcedureRunning(task)) {
    next = next.filter((status) => status !== 'review' && status !== 'done');
  }
  return next;
}

/**
 * Việc đã hoàn thành bị huỷ hiệu lực. Khi đó `status = 'cancelled'`, việc
 * không mở lại và không xoá được.
 */
export interface StandaloneTaskReversal {
  readonly reversedAt: string;
  readonly reversedBy: string;
  readonly reversedByName?: string;
  readonly reason: string;
  /** Người huỷ có yêu cầu lập công việc điều chỉnh. */
  readonly adjustmentRequested: boolean;
}

/**
 * Huỷ hiệu lực việc đã hoàn thành (người giao).
 *
 * `createAdjustment` chỉ ghi nhận yêu cầu; việc điều chỉnh do người giao tạo
 * ngay sau đó bằng form điền sẵn (`CreateStandaloneTaskRequest.adjustmentOfId`).
 */
export interface ReverseStandaloneTaskRequest {
  readonly reason: string;
  readonly createAdjustment?: boolean;
}

/** Việc điều chỉnh của một việc đã huỷ hiệu lực, kèm trạng thái để hiện liên kết. */
export interface StandaloneTaskAdjustmentRef extends StandaloneTaskRef {
  readonly status: WorkItemStatus;
}

/** Hồ sơ quy trình gắn với việc. */
export interface StandaloneTaskProcedure {
  readonly definitionId: string;
  readonly status: StandaloneTaskProcedureStatus;
  readonly instanceId?: string;
  readonly instanceCode?: string;
  /** Lý do Quy trình không mở được hồ sơ. */
  readonly error?: string;
}

export interface StandaloneTask {
  readonly id: string;
  /** Lý do vướng mắc người thực hiện đã ghi; chỉ có khi `status` là `blocked`, rời trạng thái đó thì bị xoá. */
  readonly blockedReason?: string;
  /** `GV001`, đánh số chung toàn tenant (việc con cũng có mã riêng). */
  readonly code: string;
  readonly title: string;
  readonly description?: string;
  readonly status: WorkItemStatus;
  readonly priority: WorkItemPriority;
  /** Việc cha; vắng là việc gốc. */
  readonly parentId?: string;
  /** Việc gốc của cây; việc gốc trỏ về chính nó. */
  readonly rootId: string;
  /** 0 là việc gốc. */
  readonly depth: number;
  /** Số việc con trực tiếp, và số việc con trực tiếp chưa đóng. */
  readonly childCount: number;
  readonly openChildCount: number;
  readonly executionType: StandaloneTaskExecutionType;
  readonly procedure?: StandaloneTaskProcedure;
  /** Có khi việc đã bị huỷ hiệu lực. */
  readonly reversal?: StandaloneTaskReversal;
  /** Việc này là việc điều chỉnh của việc đã huỷ hiệu lực này. */
  readonly adjustmentOfId?: string;
  /** Người phụ trách chính; luôn có. */
  readonly assigneeUserId: string;
  readonly participantUserIds: readonly string[];
  readonly followerUserIds: readonly string[];
  readonly plannedStart?: string;
  /** Hạn hoàn thành (`YYYY-MM-DD`). */
  readonly dueDate?: string;
  readonly actualStart?: string;
  readonly actualEnd?: string;
  /** Tiến độ hiển thị: giá trị nhập tay nếu có, không thì giá trị tự tính. */
  readonly progressPercent: number;
  /** Tiến độ tự tính (có việc con: trung bình các việc con chưa huỷ), kể cả khi đang có giá trị nhập tay. */
  readonly autoProgressPercent?: number;
  /** `true` khi `progressPercent` là giá trị người dùng nhập tay. */
  readonly progressManual?: boolean;
  /** Người giao. */
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly statusChangedAt: string;
}

/** Mã và tên của một việc, cho đường dẫn việc cha và nhãn "Thuộc …". */
export interface StandaloneTaskRef {
  readonly id: string;
  readonly code: string;
  readonly title: string;
}

/** Một dòng trong danh sách, kèm vai của người đang xem để giao diện khỏi tự suy. */
export interface StandaloneTaskListItem {
  readonly task: StandaloneTask;
  readonly myRole: StandaloneTaskRole;
  /** Việc cha trực tiếp, khi đây là việc con. */
  readonly parent?: StandaloneTaskRef;
}

export interface StandaloneTaskList {
  readonly items: readonly StandaloneTaskListItem[];
  /** Người xem có phạm vi xem Công việc ngoài dự án theo nhánh: hiện ngăn "Trong nhánh". */
  readonly branchAvailable?: boolean;
}

/** Các trường của việc ngoài dự án được ghi vào nhật ký sửa. */
export const STANDALONE_TASK_LOGGED_FIELDS = [
  'title',
  'description',
  'priority',
  'assigneeUserId',
  'participantUserIds',
  'followerUserIds',
  'plannedStart',
  'dueDate',
  'progressPercent',
  'manualProgressPercent',
] as const;
export type StandaloneTaskLoggedField = (typeof STANDALONE_TASK_LOGGED_FIELDS)[number];

export interface StandaloneTaskFieldChange {
  readonly field: StandaloneTaskLoggedField;
  readonly from: string | number | readonly string[] | null;
  readonly to: string | number | readonly string[] | null;
}

/** Một dòng nhật ký: đổi trạng thái (`toStatus` có giá trị) hoặc sửa các trường (`changes` có giá trị). */
export interface StandaloneTaskHistoryEntry {
  readonly id: string;
  readonly fromStatus?: WorkItemStatus;
  /** Vắng ở dòng sửa trường. */
  readonly toStatus?: WorkItemStatus;
  /** Chỉ có ở dòng sửa trường. */
  readonly changes?: readonly StandaloneTaskFieldChange[];
  readonly note?: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface StandaloneTaskDetail {
  readonly task: StandaloneTask;
  readonly myRole: StandaloneTaskRole;
  /** Trạng thái người đang xem được chuyển tới, đã xét vai. */
  readonly allowedStatuses: readonly WorkItemStatus[];
  /** Người đang xem được thêm việc con (người giao hoặc người phụ trách, việc chưa đóng). */
  readonly canAddChild: boolean;
  /** Người đang xem được huỷ hiệu lực việc này (người giao, việc đã hoàn thành). */
  readonly canReverse: boolean;
  /**
   * Người đang xem được lập việc điều chỉnh: người giao, việc đã huỷ hiệu lực,
   * chưa có việc điều chỉnh nào còn hiệu lực.
   */
  readonly canCreateAdjustment: boolean;
  /** Việc gốc đã huỷ hiệu lực, khi đây là việc điều chỉnh. */
  readonly adjustmentOf?: StandaloneTaskRef;
  /** Các việc điều chỉnh của việc này (kể cả đã huỷ), cũ trước. */
  readonly adjustments: readonly StandaloneTaskAdjustmentRef[];
  /** Từ việc gốc xuống việc cha trực tiếp. */
  readonly ancestors: readonly StandaloneTaskRef[];
  /** Việc con trực tiếp. */
  readonly children: readonly StandaloneTask[];
  readonly history: readonly StandaloneTaskHistoryEntry[];
}

export interface CreateStandaloneTaskRequest {
  readonly title: string;
  readonly description?: string;
  readonly priority?: WorkItemPriority;
  readonly assigneeUserId: string;
  readonly participantUserIds?: readonly string[];
  readonly followerUserIds?: readonly string[];
  readonly plannedStart?: string;
  readonly dueDate?: string;
  /** Tạo làm việc con của việc này. */
  readonly parentId?: string;
  readonly executionType?: StandaloneTaskExecutionType;
  /** Bắt buộc khi `executionType = 'procedure'`. */
  readonly procedureDefinitionId?: string;
  /**
   * Lập làm việc điều chỉnh của việc đã huỷ hiệu lực này. Việc điều chỉnh là
   * việc gốc (không đi cùng `parentId`); chỉ người giao của việc cũ được lập.
   */
  readonly adjustmentOfId?: string;
}

/**
 * Sửa việc giao lẻ.
 *
 * Người giao sửa được mọi trường. Người thực hiện chỉ được gửi
 * `progressPercent`; gửi trường khác bị từ chối. Cách thực hiện (thủ công hay
 * theo quy trình) không đổi được sau khi tạo.
 */
export interface UpdateStandaloneTaskRequest {
  readonly title?: string;
  readonly description?: string | null;
  readonly priority?: WorkItemPriority;
  readonly assigneeUserId?: string;
  readonly participantUserIds?: readonly string[];
  readonly followerUserIds?: readonly string[];
  readonly plannedStart?: string | null;
  readonly dueDate?: string | null;
  readonly progressPercent?: number;
  /** Tiến độ nhập tay, được dùng thay giá trị tự tính; `null` quay về tự tính. */
  readonly manualProgressPercent?: number | null;
}

/**
 * Đổi trạng thái. `note` bắt buộc khi người giao trả lại (`review` →
 * `in_progress`) hoặc huỷ.
 */
export interface ChangeStandaloneTaskStatusRequest {
  readonly status: WorkItemStatus;
  /** Như `ChangeWorkItemStatusRequest.note`: với `blocked` là lý do vướng mắc, bắt buộc. */
  readonly note?: string;
}

/** Việc giao lẻ trên trang "Công việc của tôi". */
export interface MyWorkStandaloneTask {
  readonly task: StandaloneTask;
  readonly bucket: MyWorkBucket;
  readonly myRole: StandaloneTaskRole;
  /** Tôi là người giao và việc đang chờ tôi duyệt. */
  readonly awaitingMyApproval: boolean;
}

/* =========================================================================
   NHÃN VÀ MÀU CỦA TRẠNG THÁI, ƯU TIÊN (Cài đặt > Trạng thái và ưu tiên)
   ========================================================================= */

/** Một giá trị trong danh mục: khoá lưu trong dữ liệu, tên hiển thị và màu (`#rrggbb`). */
export interface WorkspaceLabelOption {
  readonly key: string;
  readonly label: string;
  readonly color: string;
}

/**
 * Tên và màu của trạng thái công việc, trạng thái dự án và mức ưu tiên.
 *
 * Trạng thái gắn với logic (duyệt, đóng việc, báo cáo) nên giữ nguyên bộ khoá, chỉ đổi tên, màu và thứ tự hiển thị.
 * Mức ưu tiên thì thêm, bớt được; thứ tự trong mảng là từ thấp tới cao.
 */
export interface WorkspaceLabelSettings {
  readonly workItemStatuses: readonly WorkspaceLabelOption[];
  readonly projectStatuses: readonly WorkspaceLabelOption[];
  readonly priorities: readonly WorkspaceLabelOption[];
}

export interface WorkspaceLabelSettingsView extends WorkspaceLabelSettings {
  readonly canEdit: boolean;
}

/** Mức ưu tiên gửi lên khi lưu: `key` vắng là mức mới, server tự cấp khoá. */
export interface SaveWorkspaceLabelSettingsRequest {
  readonly workItemStatuses: readonly WorkspaceLabelOption[];
  readonly projectStatuses: readonly WorkspaceLabelOption[];
  readonly priorities: readonly (Omit<WorkspaceLabelOption, 'key'> & { readonly key?: string })[];
}

export const DEFAULT_WORKSPACE_LABEL_SETTINGS: WorkspaceLabelSettings = {
  workItemStatuses: [
    { key: 'todo', label: 'Chưa làm', color: '#4b5563' },
    { key: 'in_progress', label: 'Đang làm', color: '#1d4ed8' },
    { key: 'blocked', label: 'Vướng mắc', color: '#b91c1c' },
    { key: 'review', label: 'Chờ duyệt', color: '#92400e' },
    { key: 'done', label: 'Hoàn thành', color: '#047857' },
    { key: 'cancelled', label: 'Đã huỷ', color: '#6b7280' },
  ],
  projectStatuses: [
    { key: 'planning', label: 'Lập kế hoạch', color: '#4b5563' },
    { key: 'active', label: 'Đang chạy', color: '#1d4ed8' },
    { key: 'on_hold', label: 'Tạm dừng', color: '#92400e' },
    { key: 'completed', label: 'Hoàn thành', color: '#047857' },
    { key: 'cancelled', label: 'Đã huỷ', color: '#6b7280' },
  ],
  priorities: [
    { key: 'low', label: 'Thấp', color: '#475569' },
    { key: 'normal', label: 'Bình thường', color: '#1d4ed8' },
    { key: 'high', label: 'Cao', color: '#9a3412' },
    { key: 'urgent', label: 'Khẩn cấp', color: '#991b1b' },
  ],
};

/** Khi hồ sơ Quy trình hoàn tất, công việc trong dự án: giữ nguyên, chỉ đặt 100%, chuyển Chờ duyệt, hoặc Hoàn thành. */
export const PROCEDURE_LINK_ON_COMPLETED_WORK_ITEM = ['none', 'progress100', 'review', 'done'] as const;
export type ProcedureLinkOnCompletedWorkItem = (typeof PROCEDURE_LINK_ON_COMPLETED_WORK_ITEM)[number];

/** `respect`: việc con còn mở, tiền nhiệm FS, điều kiện hoàn thành chặn việc tự chuyển trạng thái; `force`: bỏ qua FS và điều kiện (vẫn không đóng việc còn con mở). */
export const PROCEDURE_LINK_COMPLETED_GUARDS = ['respect', 'force'] as const;
export type ProcedureLinkCompletedGuards = (typeof PROCEDURE_LINK_COMPLETED_GUARDS)[number];

/** Khi hồ sơ hoàn tất, Công việc khác (việc ngoài dự án). `review_root_done_child` là cách hiện hành. */
export const PROCEDURE_LINK_ON_COMPLETED_STANDALONE = [
  'review_root_done_child',
  'always_review',
  'always_done',
  'none',
] as const;
export type ProcedureLinkOnCompletedStandalone = (typeof PROCEDURE_LINK_ON_COMPLETED_STANDALONE)[number];

/** Trạng thái đích khi hồ sơ bị từ chối hoặc huỷ (áp cho việc trong dự án và Công việc khác). */
export const PROCEDURE_LINK_ON_ENDED = ['none', 'blocked', 'todo', 'cancelled'] as const;
export type ProcedureLinkOnEnded = (typeof PROCEDURE_LINK_ON_ENDED)[number];

export const PROCEDURE_LINK_ON_REVERSED = ['cascade', 'none'] as const;
export type ProcedureLinkOnReversed = (typeof PROCEDURE_LINK_ON_REVERSED)[number];

/** Khi hồ sơ bị xoá: xoá công việc gắn hồ sơ (hiện hành), chỉ gỡ liên kết giữ công việc, hoặc huỷ công việc. */
export const PROCEDURE_LINK_ON_INSTANCE_DELETED = ['delete_item', 'unlink_keep', 'cancel_item'] as const;
export type ProcedureLinkOnInstanceDeleted = (typeof PROCEDURE_LINK_ON_INSTANCE_DELETED)[number];

export const PROCEDURE_LINK_ON_STARTED = ['none', 'in_progress'] as const;
export type ProcedureLinkOnStarted = (typeof PROCEDURE_LINK_ON_STARTED)[number];

export const PROCEDURE_LINK_PROGRESS_PULL = ['on_open', 'off'] as const;
export type ProcedureLinkProgressPull = (typeof PROCEDURE_LINK_PROGRESS_PULL)[number];

export const PROCEDURE_LINK_PROGRESS_PULL_CLOSED_ITEMS = ['skip', 'overwrite'] as const;
export type ProcedureLinkProgressPullClosedItems = (typeof PROCEDURE_LINK_PROGRESS_PULL_CLOSED_ITEMS)[number];

export const PROCEDURE_LINK_PROGRESS_PULL_DIRECTION = ['two_way', 'increase_only'] as const;
export type ProcedureLinkProgressPullDirection = (typeof PROCEDURE_LINK_PROGRESS_PULL_DIRECTION)[number];

export const PROCEDURE_LINK_MANUAL_PROGRESS = ['allow', 'block'] as const;
export type ProcedureLinkManualProgress = (typeof PROCEDURE_LINK_MANUAL_PROGRESS)[number];

export const PROCEDURE_LINK_STATUS_GATES = ['any', 'open_only'] as const;
export type ProcedureLinkStatusGate = (typeof PROCEDURE_LINK_STATUS_GATES)[number];

/**
 * Khi mọi công việc con của một công việc cha đã xong: cha tự chuyển Hoàn thành (`done`, như trước đây), tự chuyển
 * Chờ duyệt (`review`) để người có quyền duyệt, hoặc không tự đổi (`none`: người dùng hay hồ sơ quy trình đóng).
 */
export const PROCEDURE_LINK_ON_ALL_CHILDREN_DONE = ['done', 'review', 'none'] as const;
export type ProcedureLinkOnAllChildrenDone = (typeof PROCEDURE_LINK_ON_ALL_CHILDREN_DONE)[number];

/**
 * Công việc cha có hồ sơ Quy trình riêng: `no_wait` thì công việc con xong là công việc cha tự đóng như mọi công việc cha khác; `wait` thì chờ
 * hồ sơ của cha hoàn tất rồi mới đóng (cần cả hai: việc con xong và hồ sơ hoàn tất). Cha không có hồ sơ không bị ảnh
 * hưởng; không có tác dụng khi `onAllChildrenDone` là `none`.
 */
export const PROCEDURE_LINK_PARENT_WAITS_FOR_PROCEDURE = ['no_wait', 'wait'] as const;
export type ProcedureLinkParentWaitsForProcedure = (typeof PROCEDURE_LINK_PARENT_WAITS_FOR_PROCEDURE)[number];

/**
 * Chỉ có nghĩa khi công việc cha chờ hồ sơ (`parentWaitsForProcedure = wait`) và tự đóng (`onAllChildrenDone` khác
 * `none`). Hồ sơ của cha kết thúc mà không hoàn tất (bị từ chối hoặc bị hủy): `keep_waiting` thì cha vẫn bị chặn;
 * `stop_waiting` thì thôi chờ, cha đóng như cha không có hồ sơ. Ngoài hai điều kiện trên, máy chủ bỏ qua giá trị này.
 */
export const PROCEDURE_LINK_PARENT_PROCEDURE_ENDED = ['keep_waiting', 'stop_waiting'] as const;
export type ProcedureLinkParentProcedureEnded = (typeof PROCEDURE_LINK_PARENT_PROCEDURE_ENDED)[number];

/**
 * Cài đặt do module Quy trình thực thi (qua route nội bộ `internal/procedure-link-settings`), chỉ áp cho hồ sơ gắn Workspace.
 * Module Quy trình khai báo bản sao cục bộ của các bảng này (không import gói này); sửa ở đây phải sửa
 * `workspace-link-settings.ts` của procedure-engine, spec bên đó đối chiếu hai bảng.
 */
export const PROCEDURE_LINK_ENGINE_CHANGE_ELIGIBILITY = ['untouched', 'no_step_handled', 'never'] as const;
export type ProcedureLinkEngineChangeEligibility = (typeof PROCEDURE_LINK_ENGINE_CHANGE_ELIGIBILITY)[number];

export const PROCEDURE_LINK_ENGINE_CHANGE_WHO = ['creator_approver_admin', 'approver_admin', 'admin_only'] as const;
export type ProcedureLinkEngineChangeWho = (typeof PROCEDURE_LINK_ENGINE_CHANGE_WHO)[number];

export const PROCEDURE_LINK_ENGINE_OLD_INSTANCE_FATE = ['delete', 'cancel_keep'] as const;
export type ProcedureLinkEngineOldInstanceFate = (typeof PROCEDURE_LINK_ENGINE_OLD_INSTANCE_FATE)[number];

export const PROCEDURE_LINK_ENGINE_REVERSE_WHO = ['admin_only', 'admin_or_approver'] as const;
export type ProcedureLinkEngineReverseWho = (typeof PROCEDURE_LINK_ENGINE_REVERSE_WHO)[number];

export const PROCEDURE_LINK_ENGINE_REVERSE_STATUSES = ['completed_or_rejected', 'completed_only'] as const;
export type ProcedureLinkEngineReverseStatuses = (typeof PROCEDURE_LINK_ENGINE_REVERSE_STATUSES)[number];

export const PROCEDURE_LINK_ENGINE_DELETE_LINKED_WHO = [
  'initiator_approver_admin',
  'approver_admin',
  'admin_only',
] as const;
export type ProcedureLinkEngineDeleteLinkedWho = (typeof PROCEDURE_LINK_ENGINE_DELETE_LINKED_WHO)[number];

export const PROCEDURE_LINK_ENGINE_ATTACHMENT_MIRROR = ['all', 'final_step_only', 'none'] as const;
export type ProcedureLinkEngineAttachmentMirror = (typeof PROCEDURE_LINK_ENGINE_ATTACHMENT_MIRROR)[number];

export const PROCEDURE_LINK_ENGINE_START_WITHOUT_ORG_CHART = ['block', 'allow_if_role_matches'] as const;
export type ProcedureLinkEngineStartWithoutOrgChart = (typeof PROCEDURE_LINK_ENGINE_START_WITHOUT_ORG_CHART)[number];

export const PROCEDURE_LINK_ENGINE_REASON_REQUIRED = ['required', 'optional'] as const;
export type ProcedureLinkEngineReasonRequired = (typeof PROCEDURE_LINK_ENGINE_REASON_REQUIRED)[number];

/** Khoá cài đặt do module Quy trình thực thi; route nội bộ chỉ trả đúng các khoá này. */
export const PROCEDURE_ENGINE_SETTING_KEYS = [
  'engineChangeEligibility',
  'engineChangeWho',
  'engineChangeOldInstanceFate',
  'engineReverseWho',
  'engineReverseStatuses',
  'engineDeleteLinkedWho',
  'engineAttachmentMirror',
  'engineStartWithoutOrgChart',
  'engineReasonRequired',
] as const;
export type ProcedureEngineSettingKey = (typeof PROCEDURE_ENGINE_SETTING_KEYS)[number];

/** Cài đặt liên kết giữa công việc và hồ sơ Quy trình, lưu theo tenant. */
export interface ProcedureLinkSettings {
  readonly onCompletedWorkItem: ProcedureLinkOnCompletedWorkItem;
  readonly completedGuards: ProcedureLinkCompletedGuards;
  readonly onCompletedStandalone: ProcedureLinkOnCompletedStandalone;
  readonly onRejected: ProcedureLinkOnEnded;
  readonly onCancelled: ProcedureLinkOnEnded;
  readonly onReversed: ProcedureLinkOnReversed;
  readonly onInstanceDeleted: ProcedureLinkOnInstanceDeleted;
  readonly onStarted: ProcedureLinkOnStarted;
  readonly progressPull: ProcedureLinkProgressPull;
  readonly progressPullClosedItems: ProcedureLinkProgressPullClosedItems;
  readonly progressPullDirection: ProcedureLinkProgressPullDirection;
  readonly manualProgressWhenLinked: ProcedureLinkManualProgress;
  readonly startProcedureStatusGate: ProcedureLinkStatusGate;
  readonly changeProcedureStatusGate: ProcedureLinkStatusGate;
  readonly onAllChildrenDone: ProcedureLinkOnAllChildrenDone;
  readonly parentWaitsForProcedure: ProcedureLinkParentWaitsForProcedure;
  readonly parentProcedureEnded: ProcedureLinkParentProcedureEnded;
  readonly engineChangeEligibility: ProcedureLinkEngineChangeEligibility;
  readonly engineChangeWho: ProcedureLinkEngineChangeWho;
  readonly engineChangeOldInstanceFate: ProcedureLinkEngineOldInstanceFate;
  readonly engineReverseWho: ProcedureLinkEngineReverseWho;
  readonly engineReverseStatuses: ProcedureLinkEngineReverseStatuses;
  readonly engineDeleteLinkedWho: ProcedureLinkEngineDeleteLinkedWho;
  readonly engineAttachmentMirror: ProcedureLinkEngineAttachmentMirror;
  readonly engineStartWithoutOrgChart: ProcedureLinkEngineStartWithoutOrgChart;
  readonly engineReasonRequired: ProcedureLinkEngineReasonRequired;
}

/** Phần cài đặt module Quy trình đọc qua `GET /v1/internal/procedure-link-settings`. */
export type ProcedureEngineSettings = Pick<ProcedureLinkSettings, ProcedureEngineSettingKey>;

/** Mặc định giữ cách chạy hiện hành, trừ `progressPullClosedItems: skip` (sửa lỗi 100% về 0%). */
export const DEFAULT_PROCEDURE_LINK_SETTINGS: ProcedureLinkSettings = {
  onCompletedWorkItem: 'none',
  completedGuards: 'respect',
  onCompletedStandalone: 'review_root_done_child',
  onRejected: 'none',
  onCancelled: 'none',
  onReversed: 'cascade',
  onInstanceDeleted: 'delete_item',
  onStarted: 'none',
  progressPull: 'on_open',
  progressPullClosedItems: 'skip',
  progressPullDirection: 'two_way',
  manualProgressWhenLinked: 'allow',
  startProcedureStatusGate: 'any',
  changeProcedureStatusGate: 'any',
  onAllChildrenDone: 'done',
  parentWaitsForProcedure: 'no_wait',
  parentProcedureEnded: 'keep_waiting',
  engineChangeEligibility: 'untouched',
  engineChangeWho: 'creator_approver_admin',
  engineChangeOldInstanceFate: 'delete',
  engineReverseWho: 'admin_only',
  engineReverseStatuses: 'completed_or_rejected',
  engineDeleteLinkedWho: 'initiator_approver_admin',
  engineAttachmentMirror: 'all',
  engineStartWithoutOrgChart: 'block',
  engineReasonRequired: 'required',
};

/** Từng trường cài đặt liên kết Quy trình và các giá trị hợp lệ; dùng chung để kiểm tra ở server. */
export const PROCEDURE_LINK_OPTIONS: { readonly [K in keyof ProcedureLinkSettings]: readonly string[] } = {
  onCompletedWorkItem: PROCEDURE_LINK_ON_COMPLETED_WORK_ITEM,
  completedGuards: PROCEDURE_LINK_COMPLETED_GUARDS,
  onCompletedStandalone: PROCEDURE_LINK_ON_COMPLETED_STANDALONE,
  onRejected: PROCEDURE_LINK_ON_ENDED,
  onCancelled: PROCEDURE_LINK_ON_ENDED,
  onReversed: PROCEDURE_LINK_ON_REVERSED,
  onInstanceDeleted: PROCEDURE_LINK_ON_INSTANCE_DELETED,
  onStarted: PROCEDURE_LINK_ON_STARTED,
  progressPull: PROCEDURE_LINK_PROGRESS_PULL,
  progressPullClosedItems: PROCEDURE_LINK_PROGRESS_PULL_CLOSED_ITEMS,
  progressPullDirection: PROCEDURE_LINK_PROGRESS_PULL_DIRECTION,
  manualProgressWhenLinked: PROCEDURE_LINK_MANUAL_PROGRESS,
  startProcedureStatusGate: PROCEDURE_LINK_STATUS_GATES,
  changeProcedureStatusGate: PROCEDURE_LINK_STATUS_GATES,
  onAllChildrenDone: PROCEDURE_LINK_ON_ALL_CHILDREN_DONE,
  parentWaitsForProcedure: PROCEDURE_LINK_PARENT_WAITS_FOR_PROCEDURE,
  parentProcedureEnded: PROCEDURE_LINK_PARENT_PROCEDURE_ENDED,
  engineChangeEligibility: PROCEDURE_LINK_ENGINE_CHANGE_ELIGIBILITY,
  engineChangeWho: PROCEDURE_LINK_ENGINE_CHANGE_WHO,
  engineChangeOldInstanceFate: PROCEDURE_LINK_ENGINE_OLD_INSTANCE_FATE,
  engineReverseWho: PROCEDURE_LINK_ENGINE_REVERSE_WHO,
  engineReverseStatuses: PROCEDURE_LINK_ENGINE_REVERSE_STATUSES,
  engineDeleteLinkedWho: PROCEDURE_LINK_ENGINE_DELETE_LINKED_WHO,
  engineAttachmentMirror: PROCEDURE_LINK_ENGINE_ATTACHMENT_MIRROR,
  engineStartWithoutOrgChart: PROCEDURE_LINK_ENGINE_START_WITHOUT_ORG_CHART,
  engineReasonRequired: PROCEDURE_LINK_ENGINE_REASON_REQUIRED,
};

/**
 * Phát khi một tin trong trao đổi công việc/dự án bị xoá: thông báo chuông ("bạn được nhắc", "có tin mới") đã phát vì tin
 * đó cũng biến mất. Chỉ mang định danh, không mang nội dung tin.
 */
export const WORKSPACE_CHAT_MESSAGE_DELETED_EVENT = 'workspace.chat-message.deleted';

export interface WorkspaceChatMessageDeletedPayload {
  readonly messageId: string;
  readonly threadId: string;
  readonly actorUserId: string;
}
