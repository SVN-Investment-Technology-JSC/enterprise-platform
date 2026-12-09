import type { HrmSalaryType } from './contracts-hrm.js';

/**
 * Mức lương theo thời gian (hồ sơ lương `employee_salary_profiles`). Mức "đang hiệu lực" luôn tính theo NGÀY: hồ sơ chưa huỷ
 * có `effectiveFrom <= hôm nay` và (`effectiveTo` trống hoặc `>= hôm nay`), không phải bản ghi ACTIVE mới nhất (bản ghi ACTIVE
 * mới nhất có thể bắt đầu ở tương lai).
 */

/** Một mức lương trong lịch sử, dạng nhân viên được xem (không có trường nội bộ). */
export interface HrmSalaryEntry {
  readonly baseSalary: number;
  readonly salaryType: HrmSalaryType;
  readonly currency: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  /** Tên ngạch và số bậc (nếu hồ sơ có gán). */
  readonly gradeName: string | null;
  readonly stepNo: number | null;
  /** Căn cứ thay đổi do bộ phận lương ghi. */
  readonly changeReason: string | null;
}

/** `GET /v1/my-salary` (quyền `hrm.self.salary`). */
export interface HrmMySalary {
  /** Mức áp dụng hôm nay; null khi chưa có hồ sơ lương hiệu lực. */
  readonly current: HrmSalaryEntry | null;
  /** Thay đổi gần nhất sắp có hiệu lực (sau hôm nay). */
  readonly upcoming: HrmSalaryEntry | null;
  /** Mọi mức đã và sẽ áp dụng, mới nhất trước; không gồm hồ sơ đã huỷ. */
  readonly history: readonly HrmSalaryEntry[];
  /** Ngày dùng để xác định mức hiện hành (giờ Việt Nam). */
  readonly asOf: string;
}

export interface HrmSalaryOverviewAmount {
  /** Mã hồ sơ lương (để mở lịch sử, không hiển thị). */
  readonly profileId: string;
  readonly baseSalary: number;
  readonly salaryType: HrmSalaryType;
  readonly currency: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

/** Một dòng của `GET /v1/salary-overview`. */
export interface HrmSalaryOverviewRow {
  readonly employeeId: string;
  readonly employeeCode: string | null;
  readonly fullName: string;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
  readonly positionName: string | null;
  readonly employmentStatus: string | null;
  /** Mức đang hiệu lực hôm nay; null khi chưa có hồ sơ lương. `effectiveFrom` là ngày thay đổi gần nhất đã áp dụng. */
  readonly current: HrmSalaryOverviewAmount | null;
  /** Thay đổi gần nhất sắp có hiệu lực. */
  readonly upcoming: HrmSalaryOverviewAmount | null;
}

export const HRM_SALARY_OVERVIEW_SORTS = ['name', 'department', 'position', 'salary', 'type', 'from', 'upcoming'] as const;
export type HrmSalaryOverviewSort = (typeof HRM_SALARY_OVERVIEW_SORTS)[number];

export interface HrmSalaryOverviewMeta {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  /** `company`: toàn công ty (`hrm.salary.read`); `unit`: nhân viên thuộc cấp (`hrm.salary.read.unit`). */
  readonly scope: 'company' | 'unit';
  readonly asOf: string;
  /** Đơn vị có trong phạm vi xem, dùng cho ô lọc. */
  readonly units: readonly { readonly id: string; readonly name: string }[];
}

export interface HrmSalaryOverviewResponse {
  readonly data: readonly HrmSalaryOverviewRow[];
  readonly meta: HrmSalaryOverviewMeta;
}

/** `POST /v1/salary-profiles/:id/cancel` (quyền `hrm.salary.manage`). */
export interface CancelEmployeeSalaryProfileRequest {
  readonly reason: string;
}

export interface CancelEmployeeSalaryProfileResult {
  readonly cancelledId: string;
  /** Hồ sơ liền trước được mở lại (hiệu lực đến khi có thay đổi mới), nếu có. */
  readonly reopenedId: string | null;
}
