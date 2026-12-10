/**
 * 'unit' là đơn vị (phòng, khối, ban), 'position' là chức danh.
 *
 * Người chỉ được bổ nhiệm vào node 'position'; module cần phân biệt hai loại để
 * phân giải "gán cho đơn vị" thành "giao cho trưởng đơn vị đó".
 */
export type OrganizationNodeCategory = 'unit' | 'position';

export interface OrganizationUnitType {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly category: OrganizationNodeCategory;
  readonly usageCount: number;
  readonly createdAt: string;
}

export interface OrganizationPosition {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly unitId: string;
  readonly treeId?: string;
  readonly sortOrder?: number;
  /** Chức danh mà chức danh này báo cáo cho — gốc để suy ra quản lý trực tiếp. */
  readonly reportsToPositionId?: string;
  readonly createdAt: string;
}

/** Chuỗi quản lý của một người, từ quản lý trực tiếp leo lên gốc. */
export interface OrganizationManagerChain {
  readonly initiatorPositionId: string | null;
  readonly chain: readonly {
    readonly positionId: string;
    readonly positionName: string;
    /** Rỗng = chức danh đang trống. */
    readonly holderUserIds: readonly string[];
    /**
     * Có nghĩa mắt xích này là QUẢN LÝ TRỰC TIẾP TẠM THỜI (lệnh điều động đang hiệu lực): người duyệt là đúng người này,
     * không phải mọi người giữ `positionId` (chức danh chính của QLTT, chỉ để hiển thị). Luôn là mắt xích đầu.
     */
    readonly actingUserId?: string;
  }[];
}

/**
 * Quản lý trực tiếp TẠM THỜI (QLTT) của một người trong khoảng ngày (lệnh điều động của HRM đã có hiệu lực). Nằm ngoài cây
 * sơ đồ tổ chức; ngoài khoảng ngày thì quản lý trực tiếp quay về theo "Báo cáo cho" của chức danh.
 */
export interface OrganizationActingManager {
  readonly id: string;
  readonly userId: string;
  readonly userName?: string;
  readonly managerUserId: string;
  readonly managerName?: string;
  /** YYYY-MM-DD, theo giờ Việt Nam, tính cả hai đầu. */
  readonly fromDate: string;
  readonly toDate: string;
  /** Chứng từ nguồn, ví dụ `hrm_secondment` + id lệnh điều động. */
  readonly sourceType: string;
  readonly sourceId: string;
  readonly status: 'active' | 'cancelled';
  readonly note?: string;
}

export interface OrganizationMember {
  readonly membershipId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly email: string;
  readonly unitId?: string;
  readonly positionId?: string;
  readonly positionName?: string;
  readonly isHead: boolean;
  /** Id phân công (người + chức danh); dùng khi ghi ô ghi đè quản lý trực tiếp. */
  readonly assignmentId?: string;
  /** Ô ghi đè "Báo cáo cho" riêng cho phân công này; thắng giá trị của chức danh. */
  readonly reportsToPositionOverrideId?: string;
}

/**
 * Người đã nghỉ: tài khoản bị khoá hoặc ngừng hoạt động nhưng còn liên kết hồ sơ nhân viên
 * (`core_schema.employees.user_id`). Chỉ để tra tên theo id cho dữ liệu lịch sử; không đưa vào ô
 * chọn người, người duyệt, người nhận thông báo hay phạm vi tổ chức.
 */
export interface OrganizationFormerMember {
  readonly userId: string;
  readonly displayName: string;
  readonly employeeCode?: string;
  readonly inactive: true;
}

export interface OrganizationUnit {
  readonly id: string;
  readonly treeId?: string;
  readonly code: string;
  readonly name: string;
  readonly typeId: string;
  readonly typeName: string;
  readonly typeCategory: OrganizationNodeCategory;
  readonly parentId?: string;
  readonly headPositionId?: string | null;
  /** Chỉ có nghĩa với node chức danh. */
  readonly reportsToPositionId?: string | null;
  readonly headMembershipId?: string;
  readonly headName?: string;
  readonly memberCount: number;
  readonly sortOrder?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OrganizationTreeInfo {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly isPrimary?: boolean;
}

export interface TenantOrganizationSnapshot {
  readonly tenantId: string;
  readonly generatedAt: string;
  readonly unitTypes: readonly OrganizationUnitType[];
  readonly units: readonly OrganizationUnit[];
  readonly positions: readonly OrganizationPosition[];
  readonly members: readonly OrganizationMember[];
  /** Chỉ để tra tên; không phải thành viên. Bản cũ của Tenant Core không có trường này. */
  readonly formerMembers?: readonly OrganizationFormerMember[];
  /** Người đang làm nhưng chưa xếp vào sơ đồ tổ chức: chỉ để hiện tên và chọn người, không có phạm vi hay chức danh. */
  readonly otherMembers?: readonly { readonly userId: string; readonly displayName: string; readonly email?: string }[];
  readonly trees?: readonly OrganizationTreeInfo[];
  readonly membershipSubjects: Readonly<
    Record<
      string,
      {
        readonly organizationUnitIds: readonly string[];
        readonly positionIds: readonly string[];
      }
    >
  >;
}

/**
 * Read-only organization view published by Tenant Core for other modules.
 * Consumers must treat this as a contract, never as permission to access
 * core_schema tables directly.
 */
export interface TenantOrganizationContext extends TenantOrganizationSnapshot {
  readonly version: 1;
  readonly source: 'tenant-core';
}

export interface CreateOrganizationUnitTypeRequest {
  readonly key: string;
  readonly name: string;
}

export interface UpdateOrganizationUnitTypeRequest {
  readonly name: string;
}

export interface CreateOrganizationUnitRequest {
  readonly code: string;
  readonly name: string;
  readonly typeId: string;
  readonly parentId?: string;
  readonly headMembershipId?: string;
}

export interface UpdateOrganizationUnitRequest {
  readonly name?: string;
  readonly typeId?: string;
  readonly parentId?: string | null;
  readonly headMembershipId?: string | null;
}

export interface CreateOrganizationPositionRequest {
  readonly key: string;
  readonly name: string;
  readonly unitId: string;
}

export interface AssignOrganizationMemberRequest {
  readonly membershipId: string;
  readonly positionId?: string;
  readonly isHead?: boolean;
}
