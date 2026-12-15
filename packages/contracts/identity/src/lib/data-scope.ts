/**
 * Phạm vi xem theo nhánh sơ đồ tổ chức (bảng `core_schema.data_scope_grants`).
 *
 * Một phạm vi cấp cho một người hoặc một vai trò quyền XEM dữ liệu của mọi nhân sự thuộc một nhánh đơn vị (luôn gồm đơn
 * vị con), cho từng loại dữ liệu. Phạm vi chỉ mở rộng quyền đọc: không cho duyệt, sửa hay xoá. Lương không nằm ở đây.
 */
export const DATA_SCOPE_AREAS = [
  {
    key: 'hrm.request',
    label: 'Đơn từ và lịch công tác',
    description: 'Nghỉ phép, tăng ca, công tác, vắng mặt, giải trình công, đơn khác; lịch công tác và lịch vắng',
  },
  {
    key: 'hrm.attendance',
    label: 'Chấm công',
    description: 'Bảng công, giờ vào/ra, theo dõi chấm công trong ngày',
  },
  {
    key: 'hrm.employee',
    label: 'Hồ sơ cơ bản',
    description: 'Đơn vị, chức danh, liên hệ, trạng thái; không có lương, phụ cấp',
  },
  {
    key: 'workspace.project',
    label: 'Dự án và công việc',
    description: 'Dự án do đơn vị trong nhánh phụ trách và công việc của dự án đó; chỉ xem, không sửa',
  },
] as const;

export type DataScopeArea = (typeof DATA_SCOPE_AREAS)[number]['key'];
export type DataScopeGranteeType = 'user' | 'role';
/** `UNITS`: các đơn vị chọn sẵn; `OWN_UNIT`: đơn vị của chính người được cấp (theo chức danh đang giữ). */
export type DataScopeTargetType = 'UNITS' | 'OWN_UNIT';

const AREA_KEYS: ReadonlySet<string> = new Set(DATA_SCOPE_AREAS.map((a) => a.key));
export function isDataScopeArea(value: unknown): value is DataScopeArea {
  return typeof value === 'string' && AREA_KEYS.has(value);
}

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
