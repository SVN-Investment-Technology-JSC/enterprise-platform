import { Inject, Injectable } from '@nestjs/common';
import { WORKSPACE_STORE, type WorkspaceStore } from './workspace-store.port.js';

/**
 * Danh tính người gọi, do `WorkspaceAccessGuard` gắn vào request sau khi
 * access-decision của Platform Core trả về.
 *
 * Tầng application KHÔNG tự đọc JWT và KHÔNG tự quyết định quyền nền tảng —
 * nó chỉ nhận kết quả đã được xác minh.
 */
/**
 * Phạm vi dữ liệu để XEM (chỉ đọc) dự án mình không tham gia: người nằm trong phạm vi (cấp dưới, phòng ban...) và đơn
 * vị trong phạm vi. Do guard tính từ quyền `workspace.project.view_scope` và sơ đồ tổ chức; module không đọc sơ đồ.
 */
export interface ProjectViewScope {
  readonly userIds: ReadonlySet<string>;
  readonly unitIds: ReadonlySet<string>;
}

export interface WorkspaceActor {
  readonly tenantId: string;
  readonly userId: string;
  readonly displayName: string;
  /**
   * Người này là quản trị viên của tenant.
   *
   * Đây là cờ override toàn tenant, đọc từ `system_role` trong
   * `principal.roles`. Áp dụng cho mọi màn hình TRỪ nhóm "Công việc của tôi",
   * nơi ai cũng chỉ thấy việc của chính mình.
   */
  readonly isTenantAdmin: boolean;
  /**
   * Chỉ có khi người này được cấp `workspace.project.view_scope`. Gọi lười (đọc sơ đồ tổ chức) và phải an toàn khi lỗi:
   * không đọc được thì trả phạm vi rỗng, không nới thêm.
   */
  readonly resolveProjectViewScope?: () => Promise<ProjectViewScope>;
  readonly canManage: boolean;
  readonly canWriteTasks: boolean;
  readonly canCancelProjects?: boolean;
  readonly canDeleteWorkItems?: boolean;
  readonly canReverseWorkItems?: boolean;
  readonly canWriteDocuments: boolean;
  /**
   * Được xoá tài liệu và thư mục.
   *
   * Tách hẳn khỏi quyền ghi: soạn và tải tài liệu lên là việc thường ngày, còn
   * dọn kho là thao tác không có đường lùi. Mặc định chỉ quản trị tenant có;
   * người khác phải được Platform cấp `workspace.document.delete`.
   */
  readonly canDeleteDocuments: boolean;
  readonly canReadFinance?: boolean;
  /** Sửa tài chính dự án và ghi chi phí (`workspace.finance.write`). Vắng thì không chặn (lời gọi nội bộ, test). */
  readonly canWriteFinance?: boolean;
  /**
   * Đổi ai được huỷ hiệu lực, xoá, đổi quy trình hồ sơ Quy trình gắn công việc (các cài đặt `engine*`) cần quyền quản
   * trị Workspace (`workspace.manage`) hoặc thiết kế quy trình (`procedure.definition.manage`), hoặc là quản trị tenant.
   * Vắng thì không chặn.
   */
  readonly canManageProcedureLink?: boolean;
  /** Xuất tệp báo cáo Trung tâm báo cáo (`workspace.report.export`). Vắng thì không chặn. */
  readonly canExportReports?: boolean;
  /** Tạo và nhân bản dự án (`workspace.project.create`). Vắng thì không chặn. */
  readonly canCreateProjects?: boolean;
  /** Tạo, sửa khách hàng và hợp đồng (`workspace.customer.write`). Vắng thì không chặn. */
  readonly canWriteCustomers?: boolean;
  /** Xoá khách hàng và hợp đồng (`workspace.customer.delete`). Vắng thì không chặn. */
  readonly canDeleteCustomers?: boolean;
  readonly canReadDocuments?: boolean;
  /**
   * Được xem và thao tác mọi dự án như thành viên có đủ quyền, kể cả dự án mình không tham gia
   * (`workspace.project.admin`). Hẹp hơn `isTenantAdmin`: không kéo theo quyền quản trị danh mục
   * dùng chung hay xoá tài liệu. Vắng thì coi là không có.
   */
  readonly canAdminProjects?: boolean;
  /**
   * Báo cáo riêng của tenant lấy mọi dự án thay vì chỉ dự án người này quản lý hoặc tham gia (`workspace.report.all`).
   * Chỉ mở rộng phạm vi ĐỌC của báo cáo riêng: không cho xem hay sửa dự án ở nơi khác.
   */
  readonly canViewAllReports?: boolean;
}

/** Trạng thái cài đặt module cho tenant đang đăng nhập. */
export interface WorkspaceStatus {
  readonly tenantId: string;
  readonly schemaExists: boolean;
  readonly tablesReady: boolean;
  /**
   * Quyền của người đang đăng nhập, để giao diện ẩn hiện cho đúng.
   *
   * Chỉ là **gợi ý hiển thị**: mọi lời gọi ghi vẫn bị server kiểm lại. Trang
   * Tài liệu tổng quan gom kho của mọi dự án nên chỉ mở cho người được Platform
   * cấp quyền ghi tài liệu (văn thư, quản trị) — thành viên dự án đã có kho của
   * dự án ngay trong trang Dự án.
   */
  readonly capabilities: {
    readonly isTenantAdmin: boolean;
    readonly canManage: boolean;
    readonly canWriteTasks: boolean;
    readonly canCancelProjects?: boolean;
    readonly canDeleteWorkItems?: boolean;
    readonly canReverseWorkItems?: boolean;
    readonly canWriteDocuments: boolean;
    readonly canDeleteDocuments: boolean;
    readonly canReadFinance?: boolean;
    readonly canWriteFinance?: boolean;
    readonly canExportReports?: boolean;
    readonly canCreateProjects?: boolean;
    readonly canWriteCustomers?: boolean;
    readonly canDeleteCustomers?: boolean;
    readonly canReadDocuments?: boolean;
    readonly canAdminProjects: boolean;
    readonly canViewAllReports?: boolean;
    /**
     * Tenant bật Bán hàng (D1): khách hàng do Bán hàng quản lý, màn khách hàng
     * Workspace chỉ đọc và form dự án tra khách ở Bán hàng.
     */
    readonly customersManagedByCrm: boolean;
  };
}

@Injectable()
export class WorkspaceApplication {
  constructor(
    @Inject(WORKSPACE_STORE) private readonly store: WorkspaceStore,
    private readonly crmSource?: { enabled(tenantId: string): Promise<boolean> },
  ) {}

  /**
   * Trả về mức độ sẵn sàng của module cho tenant hiện tại.
   *
   * Chạy được endpoint này nghĩa là cả chuỗi đã thông: guard xác minh JWT,
   * Platform Core trả access-decision, tenant database được phân giải, và
   * store truy vấn được. Giao diện dùng nó để hiện đúng thông báo thay vì
   * một màn hình trống không rõ lý do.
   */
  async status(actor: WorkspaceActor): Promise<WorkspaceStatus> {
    const status = await this.store.diagnostics.schemaStatus(actor.tenantId);
    return {
      tenantId: actor.tenantId,
      schemaExists: status.schemaExists,
      tablesReady: status.tablesReady,
      capabilities: {
        isTenantAdmin: actor.isTenantAdmin,
        canManage: actor.canManage,
        canWriteTasks: actor.canWriteTasks,
        canCancelProjects: actor.canWriteTasks && (actor.isTenantAdmin || actor.canCancelProjects === true),
        canDeleteWorkItems: actor.canWriteTasks && (actor.isTenantAdmin || actor.canDeleteWorkItems === true),
        canReverseWorkItems: actor.canWriteTasks && (actor.isTenantAdmin || actor.canReverseWorkItems === true),
        canWriteDocuments: actor.canWriteDocuments,
        canDeleteDocuments: actor.canDeleteDocuments,
        canReadFinance: actor.isTenantAdmin || actor.canReadFinance === true,
        canWriteFinance: actor.isTenantAdmin || actor.canWriteFinance === true,
        canExportReports: actor.isTenantAdmin || actor.canExportReports === true,
        canCreateProjects: actor.canWriteTasks && (actor.isTenantAdmin || actor.canCreateProjects === true),
        canWriteCustomers: actor.canWriteTasks && (actor.isTenantAdmin || actor.canWriteCustomers === true),
        canDeleteCustomers: actor.canWriteTasks && (actor.isTenantAdmin || actor.canDeleteCustomers === true),
        canReadDocuments: actor.isTenantAdmin || actor.canReadDocuments === true,
        canAdminProjects: actor.canAdminProjects === true,
        canViewAllReports: actor.isTenantAdmin || actor.canAdminProjects === true || actor.canViewAllReports === true,
        customersManagedByCrm: (await this.crmSource?.enabled(actor.tenantId)) === true,
      },
    };
  }
}
