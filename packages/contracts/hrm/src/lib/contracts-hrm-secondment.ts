/**
 * Lệnh điều động nhân viên (HRM). HCNS (quyền `hrm.secondment.manage`) lập lệnh điều động một nhân viên tới dự án / phòng ban
 * khác trong khoảng ngày và chọn người quản lý trực tiếp tạm thời (QLTT). Lệnh được duyệt qua phân hệ Quy trình: hồ sơ mở
 * THAY nhân viên được điều động (họ là người khởi tạo, HCNS là người tạo thay). Hồ sơ hoàn thành thì lệnh có hiệu lực:
 * trong [fromDate, toDate] quản lý trực tiếp của nhân viên là QLTT (duyệt đơn từ theo NGÀY CỦA ĐƠN, bước "quản lý trực tiếp"
 * của quy trình); ngoài khoảng quay về quản lý cũ. Sửa ngày / kết thúc sớm sau khi duyệt không cần duyệt lại.
 */

/** Trạng thái lưu. "Hết hạn" là trạng thái hiển thị (`displayStatus`): có hiệu lực nhưng đã qua `toDate`. */
export const HRM_SECONDMENT_STATUSES = ['DRAFT', 'PENDING', 'EFFECTIVE', 'REJECTED', 'CANCELLED'] as const;
export type HrmSecondmentStatus = (typeof HRM_SECONDMENT_STATUSES)[number];
export type HrmSecondmentDisplayStatus = HrmSecondmentStatus | 'EXPIRED';

export const HRM_SECONDMENT_STATUS_LABELS: Readonly<Record<HrmSecondmentDisplayStatus, string>> = {
  DRAFT: 'Nháp',
  PENDING: 'Chờ duyệt',
  EFFECTIVE: 'Có hiệu lực',
  EXPIRED: 'Hết hạn',
  REJECTED: 'Không duyệt',
  CANCELLED: 'Đã huỷ',
};

export type HrmSecondmentHistoryAction =
  | 'CREATED'
  | 'SUBMITTED'
  | 'EFFECTIVE'
  | 'REJECTED'
  | 'REOPENED'
  | 'DATES_CHANGED'
  | 'ENDED_EARLY'
  | 'PROJECTS_CHANGED'
  | 'CANCELLED';

/** Số dự án liên quan tối đa của một lệnh. */
export const HRM_SECONDMENT_MAX_PROJECTS = 20;

/** Dự án Workspace liên quan (thông tin lưu trữ): id và nhãn "mã - tên" lúc chọn. */
export interface HrmSecondmentProject {
  readonly id: string;
  readonly label: string;
}

export interface HrmSecondmentHistoryEntry {
  readonly id: string;
  readonly action: HrmSecondmentHistoryAction;
  readonly oldFromDate?: string;
  readonly oldToDate?: string;
  readonly newFromDate?: string;
  readonly newToDate?: string;
  readonly note?: string;
  readonly actorId?: string;
  readonly actorName?: string;
  readonly createdAt: string;
}

export interface HrmSecondmentOrder {
  readonly id: string;
  readonly code: string;
  readonly employeeId: string;
  readonly employeeUserId: string;
  readonly employeeName?: string;
  readonly employeeCode?: string;
  /** Nơi đến: dự án / phòng ban, chữ tự do. */
  readonly destination: string;
  /** Dự án Workspace liên quan, dự án ĐẦU của `projects` (giữ để tương thích bản cũ). */
  readonly projectId?: string;
  readonly projectLabel?: string;
  /** Các dự án liên quan (tuỳ chọn, chỉ để lưu trữ, tối đa 20). Thiếu = bản api cũ: dùng projectId/projectLabel. */
  readonly projects?: readonly HrmSecondmentProject[];
  readonly fromDate: string;
  readonly toDate: string;
  readonly actingManagerUserId: string;
  readonly actingManagerName?: string;
  readonly reason?: string;
  readonly status: HrmSecondmentStatus;
  readonly displayStatus: HrmSecondmentDisplayStatus;
  readonly definitionId?: string;
  readonly procedureInstanceId?: string;
  readonly procedureInstanceCode?: string;
  /** Lỗi khi mở hồ sơ Quy trình (thử lại bằng "Gửi duyệt"). */
  readonly procedureError?: string;
  /** Lỗi khi ghi QLTT sang Core (thử lại bằng "Đồng bộ"). */
  readonly coreSyncError?: string;
  readonly coreSyncedAt?: string;
  readonly cancelReason?: string;
  readonly createdBy: string;
  readonly createdByName?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly history?: readonly HrmSecondmentHistoryEntry[];
}

export interface CreateHrmSecondmentPayload {
  readonly employeeId: string;
  readonly destination: string;
  readonly projectId?: string | null;
  readonly projectLabel?: string | null;
  /** Nhiều dự án liên quan; có thì thắng `projectId` / `projectLabel`. */
  readonly projects?: readonly HrmSecondmentProject[] | null;
  readonly fromDate: string;
  readonly toDate: string;
  readonly actingManagerUserId: string;
  readonly reason?: string | null;
  /** Quy trình duyệt (trong danh sách được phép); trống thì quy trình mặc định của cài đặt. */
  readonly definitionId?: string | null;
  /** `false`: chỉ lưu nháp; mặc định gửi duyệt ngay. */
  readonly submit?: boolean;
}

/** Sửa nháp (mọi trường) hoặc sửa ngày của lệnh đang chờ / có hiệu lực (chỉ ngày + lý do sửa). */
export interface UpdateHrmSecondmentDatesPayload {
  readonly fromDate: string;
  readonly toDate: string;
  readonly reason?: string | null;
}

/** Đổi danh sách dự án liên quan (mọi trạng thái; chỉ là thông tin lưu trữ nên không cần duyệt lại). */
export interface ChangeHrmSecondmentProjectsPayload {
  readonly projects: readonly HrmSecondmentProject[];
  readonly reason?: string | null;
}

export interface EndHrmSecondmentEarlyPayload {
  /** Ngày cuối cùng còn điều động (mặc định hôm nay). */
  readonly endDate?: string | null;
  readonly reason?: string | null;
}

export interface CancelHrmSecondmentPayload {
  readonly reason?: string | null;
}

export interface HrmSecondmentSettings {
  /** Quy trình được chọn cho lệnh điều động (đã công bố). */
  readonly definitionIds: readonly string[];
  readonly defaultDefinitionId?: string;
}

export interface HrmSecondmentProcedureOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/** Màn Điều động: cài đặt + các quy trình được chọn (kèm tên) + quyền. */
export interface HrmSecondmentContext {
  readonly settings: HrmSecondmentSettings;
  readonly procedures: readonly HrmSecondmentProcedureOption[];
  readonly canManage: boolean;
}
