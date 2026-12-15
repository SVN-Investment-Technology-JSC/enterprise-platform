/**
 * Phạm vi xem theo nhánh sơ đồ tổ chức (bảng `core_schema.data_scope_grants`).
 *
 * Một phạm vi cấp cho một người hoặc một vai trò quyền XEM dữ liệu của mọi nhân sự thuộc một nhánh đơn vị (luôn gồm đơn
 * vị con), cho từng loại dữ liệu. Phạm vi chỉ mở rộng quyền đọc: không cho duyệt, sửa hay xoá. Lương không nằm ở đây.
 */
/**
 * Khoá khu vực dữ liệu (vd `hrm.request`, `procedure.instance`). Mỗi phân hệ tự khai báo khu vực của mình trong contracts
 * của phân hệ (`HRM_DATA_SCOPE`, `PROCEDURE_DATA_SCOPE`, `WORKSPACE_DATA_SCOPE`…); Platform gom thành danh mục, kiểm hợp lệ
 * khi lưu và chỉ đưa ra màn cấu hình khu vực thuộc ứng dụng tenant đang bật.
 */
export type DataScopeArea = string;

/** Khai báo một khu vực dữ liệu của phân hệ. */
export interface DataScopeAreaDeclaration {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  /** Khu vực khác phải chọn kèm (vd Hợp đồng lao động xem trong Hồ sơ cơ bản). Máy chủ tự thêm khi lưu. */
  readonly requires?: readonly string[];
}

/** Khai báo của một phân hệ: `module` là khoá ứng dụng trong gói (entitlement), vd `hrm`, `workspace`, `procedure-engine`. */
export interface DataScopeModuleDeclaration {
  readonly module: string;
  readonly label: string;
  readonly areas: readonly DataScopeAreaDeclaration[];
}

/** Một nhóm phân hệ trong danh mục trả về cho màn cấu hình (`GET v1/data-scope-grants/options` → `areaGroups`). */
export interface DataScopeAreaGroup {
  readonly module: string;
  readonly label: string;
  /** Tenant đang bật ứng dụng này. Nhóm chưa bật vẫn trả về để hiện đúng tên trên phạm vi cũ, nhưng không cho chọn mới. */
  readonly enabled: boolean;
  readonly areas: readonly DataScopeAreaDeclaration[];
}

export type DataScopeGranteeType = 'user' | 'role';
/** `UNITS`: các đơn vị chọn sẵn; `OWN_UNIT`: đơn vị của chính người được cấp (theo chức danh đang giữ). */
export type DataScopeTargetType = 'UNITS' | 'OWN_UNIT';

export interface DataScopeGrant {
  id: string;
  granteeType: DataScopeGranteeType;
  granteeId: string;
  /** Tên người hoặc vai trò, để hiển thị. */
  granteeName: string;
  targetType: DataScopeTargetType;
  unitIds: string[];
  /** Tên các đơn vị chọn sẵn (đơn vị đã xoá không có tên). */
  unitNames: string[];
  areas: DataScopeArea[];
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedBy: string | null;
  updatedAt: string;
}

export interface DataScopeGrantInput {
  granteeType: DataScopeGranteeType;
  granteeId: string;
  targetType: DataScopeTargetType;
  unitIds?: string[];
  areas: DataScopeArea[];
  note?: string | null;
}

/** Kết quả trải phạm vi của một người cho một loại dữ liệu: các đơn vị (đã gồm đơn vị con) và nhân sự thuộc nhánh. */
export interface ResolvedDataScope {
  unitIds: string[];
  employeeIds: string[];
  userIds: string[];
}
