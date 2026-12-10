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

// ---- Mẫu cột của bảng lương ----

/** Cách lấy giá trị của cột: gõ tay, lấy từ dữ liệu hệ thống, hoặc tính bằng công thức (chỉ đọc). */
export const HRM_SALARY_COLUMN_KINDS = ['INPUT', 'SYSTEM', 'FORMULA'] as const;
export type HrmSalaryColumnKind = (typeof HRM_SALARY_COLUMN_KINDS)[number];
export const HRM_SALARY_COLUMN_KIND_LABELS: Readonly<Record<HrmSalaryColumnKind, string>> = {
  INPUT: 'Tự nhập',
  SYSTEM: 'Hệ thống',
  FORMULA: 'Công thức',
};

/**
 * Phạm vi của cột: `EMPLOYEE` là số cố định theo nhân viên (bảng Mức lương nhân viên); `MONTH` là số nhập mỗi kỳ, dành cho
 * lưới bảng lương tháng (chưa hiển thị ở bảng Mức lương nhân viên).
 */
export const HRM_SALARY_COLUMN_SCOPES = ['EMPLOYEE', 'MONTH'] as const;
export type HrmSalaryColumnScope = (typeof HRM_SALARY_COLUMN_SCOPES)[number];
export const HRM_SALARY_COLUMN_SCOPE_LABELS: Readonly<Record<HrmSalaryColumnScope, string>> = {
  EMPLOYEE: 'Theo nhân viên',
  MONTH: 'Theo tháng',
};

/** Nguồn dữ liệu hệ thống của cột "Hệ thống". */
export const HRM_SALARY_SYSTEM_SOURCES = ['BASE_SALARY', 'FIXED_ALLOWANCE_TOTAL', 'INSURANCE_BASE', 'DEPENDENT_COUNT'] as const;
export type HrmSalarySystemSource = (typeof HRM_SALARY_SYSTEM_SOURCES)[number];
export const HRM_SALARY_SYSTEM_SOURCE_LABELS: Readonly<Record<HrmSalarySystemSource, string>> = {
  BASE_SALARY: 'Lương cơ bản',
  FIXED_ALLOWANCE_TOTAL: 'Tổng phụ cấp cố định',
  INSURANCE_BASE: 'Cơ sở đóng bảo hiểm',
  DEPENDENT_COUNT: 'Số người phụ thuộc',
};

export interface HrmSalaryColumnDef {
  /** Từ khoá dùng trong công thức: chữ hoa, số, gạch dưới, bắt đầu bằng chữ; duy nhất trong mẫu. */
  readonly key: string;
  readonly title: string;
  readonly group: string;
  readonly scope: HrmSalaryColumnScope;
  readonly kind: HrmSalaryColumnKind;
  /** Cột `SYSTEM`: nguồn dữ liệu. */
  readonly source: HrmSalarySystemSource | null;
  /** Cột `INPUT` (theo nhân viên): khoản phụ cấp mà số nhập được ghi vào. */
  readonly payItemId: string | null;
  /** Cột `FORMULA`: công thức, dùng từ khoá của các cột đứng trước, + - * / ( ), IF, MIN, MAX, ROUND, SUM. */
  readonly formula: string | null;
}

export interface HrmSalaryColumnConfig {
  /** 0 khi chưa lưu lần nào (mẫu mặc định sinh từ dữ liệu hiện có). */
  readonly version: number;
  readonly isDefault: boolean;
  readonly updatedAt: string | null;
  readonly columns: readonly HrmSalaryColumnDef[];
}

/** `PUT /v1/salary-table/columns` (quyền `hrm.payroll.configure`). */
export interface SaveHrmSalaryColumnsPayload {
  readonly columns: readonly HrmSalaryColumnDef[];
}

/** `POST /v1/salary-table/columns/test`: thử một công thức với số mẫu (từ khoá → số). */
export interface TestHrmSalaryFormulaPayload {
  readonly formula: string;
  readonly variables: Readonly<Record<string, number>>;
}
export interface HrmSalaryFormulaTestResult {
  readonly value: number | null;
  readonly error: string | null;
}

/**
 * Một khoản phụ cấp / thu nhập thêm đang áp cho nhân viên hôm nay theo chính sách lương (mỗi khoản lương một dòng).
 * `monthlyAmount` có giá trị khi số tiền mỗi tháng xác định được ngay (cố định theo tháng, hoặc tỷ lệ trên lương hồ sơ);
 * `null` khi phụ thuộc số công, giờ, KPI, điều kiện chấm công hoặc nhập từng kỳ.
 */
export interface HrmSalaryTableAllowance {
  readonly payItemId: string;
  readonly method: string;
  readonly monthlyAmount: number | null;
  /** Đơn giá của cách tính (mỗi công, mỗi giờ, theo %KPI, khi đạt điều kiện); null khi không có. */
  readonly rate: number | null;
  /** Tỷ lệ (%) khi tính theo tỷ lệ; null khi không phải. */
  readonly percent: number | null;
  /** true: nhập riêng cho nhân viên này trong bảng; false: lấy từ chính sách chung (công ty, nhóm, phòng ban, chức vụ). */
  readonly own: boolean;
}

/** Một dòng của `GET /v1/salary-table`: một nhân viên với mức lương, phụ cấp và thông tin lương liên quan. */
export interface HrmSalaryTableRow {
  readonly employeeId: string;
  readonly employeeCode: string | null;
  readonly fullName: string;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
  readonly positionName: string | null;
  readonly employmentStatus: string | null;
  readonly current: HrmSalaryOverviewAmount | null;
  readonly upcoming: HrmSalaryOverviewAmount | null;
  /** Khoản phụ cấp / thu nhập thêm đang áp dụng (không gồm lương hồ sơ, tăng ca, bảo hiểm, thuế, khoản trừ). */
  readonly allowances: readonly HrmSalaryTableAllowance[];
  /** Tổng các khoản có `monthlyAmount`. */
  readonly fixedAllowanceTotal: number;
  /** Mức lương dùng tính bảo hiểm theo chính sách đang áp (đã áp trần); null khi chưa có khoản bảo hiểm. */
  readonly insuranceBase: number | null;
  /** Số người phụ thuộc đã đăng ký còn hiệu lực hôm nay (cùng cách đếm của bảng lương). */
  readonly dependentCount: number;
  /** Thời điểm nhập lần thay đổi lương gần nhất (ISO); null khi chưa có hồ sơ lương. */
  readonly lastChangedAt: string | null;
  /** true: nhân viên có ngoại lệ riêng tạo ở mục chính sách lương nâng cao; chưa nhập phụ cấp trong bảng được. */
  readonly ownLocked: boolean;
  /** Giá trị các cột của mẫu cột (theo từ khoá), tính ở máy chủ nên lưới và công thức luôn cùng một nguồn số. */
  readonly values: Readonly<Record<string, number | null>>;
  /** Lỗi tính công thức theo từ khoá cột (chỉ có khi công thức lỗi ở dòng này). */
  readonly valueErrors?: Readonly<Record<string, string>>;
}

export interface HrmSalaryTableMeta {
  readonly total: number;
  /** true khi danh sách bị cắt ở giới hạn của máy chủ. */
  readonly truncated: boolean;
  readonly scope: 'company' | 'unit';
  readonly asOf: string;
  readonly units: readonly { readonly id: string; readonly name: string }[];
  /** Khoản phụ cấp đang có áp dụng cho ít nhất một nhân viên trong danh sách, theo thứ tự hiển thị. */
  readonly allowanceItems: readonly { readonly id: string; readonly name: string }[];
  /** true: tenant đang tính lương theo chính sách nên nhập phụ cấp trong bảng có hiệu lực; false: ô phụ cấp chỉ đọc. */
  readonly policyMode: boolean;
  /** Mẫu cột đang dùng (đã lưu hoặc mặc định sinh từ dữ liệu hiện có). */
  readonly columns: HrmSalaryColumnConfig;
}

/** `PUT /v1/salary-table/allowances` (quyền `hrm.salary.manage`): đặt số phụ cấp riêng cho từng nhân viên từ một ngày. */
export interface SaveHrmSalaryTableAllowancesPayload {
  readonly effectiveFrom: string;
  /** `amount: null` bỏ phần nhập riêng (quay về chính sách chung). Tối đa 500 thay đổi. */
  readonly changes: readonly { readonly employeeId: string; readonly payItemId: string; readonly amount: number | null }[];
}

export interface HrmSalaryTableAllowanceResult {
  readonly employeeId: string;
  readonly payItemId: string;
  readonly status: 'SAVED' | 'UNCHANGED' | 'FAILED';
  readonly message: string | null;
}

export interface HrmSalaryTableResponse {
  readonly data: readonly HrmSalaryTableRow[];
  readonly meta: HrmSalaryTableMeta;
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

/** Một khoản lương của tháng (không gồm thông tin tài khoản nhận lương). */
export interface HrmEmployeePayrollItem {
  readonly itemType: string;
  readonly description: string;
  readonly amount: number;
  /** Khoản nhập tay của kỳ (thưởng, phát sinh, khấu trừ khác). */
  readonly manual: boolean;
}

/**
 * Một tháng trong `GET /v1/employees/:id/payroll-history`: lần tính đã chốt của kỳ, hoặc (chỉ với `hrm.payroll.read`) lần tính
 * mới nhất chưa huỷ khi kỳ chưa chốt.
 */
export interface HrmEmployeePayrollMonth {
  readonly periodId: string;
  readonly periodCode: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly paymentDate: string | null;
  readonly periodStatus: string;
  readonly runId: string;
  readonly runNo: number;
  /** DRAFT, CALCULATED, IN_REVIEW, APPROVED, REJECTED, FINALIZED. */
  readonly runStatus: string;
  /** Công hưởng lương và công chuẩn của kỳ (từ dữ liệu đầu vào lúc tính); null khi không có. */
  readonly paidWorkdays: number | null;
  readonly standardWorkdays: number | null;
  /** Tổng thu nhập (gồm phụ cấp, làm thêm, khoản nhập tay). */
  readonly grossSalary: number;
  readonly totalAllowance: number;
  readonly totalOtPay: number;
  /** Thưởng và phát sinh nhập tay (khoản thu nhập nguồn MANUAL_ADJUSTMENT). */
  readonly bonusAmount: number;
  /** Bảo hiểm, thuế, thu hồi tạm ứng, khấu trừ khác. */
  readonly totalDeductions: number;
  readonly netSalary: number;
  readonly paymentStatus: string;
  readonly items: readonly HrmEmployeePayrollItem[];
}

export interface HrmEmployeePayrollHistory {
  /** `company`: mọi trạng thái lần tính; `unit`: chỉ lần tính đã chốt. */
  readonly scope: 'company' | 'unit';
  readonly months: readonly HrmEmployeePayrollMonth[];
}
