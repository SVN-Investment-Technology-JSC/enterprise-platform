/**
 * Chính sách lương chọn sẵn (GĐ3). Người cấu hình chọn "cách tính" có sẵn cho từng khoản lương và chỉ nhập thông số;
 * không gõ công thức. Chính sách được dịch thành thành phần công thức cho bộ máy tính lương hiện có.
 *
 * Áp dụng theo từng khoản, cho từng ngày, theo thứ tự ưu tiên cố định:
 * Nhân viên > Chức vụ > Phòng ban (đơn vị gần nhất đi ngược cây) > Nhóm nhân viên > Toàn công ty.
 * Mức trên chỉ ghi đè khoản nó khai; khai `NONE` ("Không áp dụng") để bỏ một khoản.
 */

import { describePayFormula } from './pay-formula.js';

export const HRM_PAY_ITEM_CATEGORIES = ['EARNING', 'ALLOWANCE', 'OVERTIME', 'INSURANCE', 'TAX', 'DEDUCTION'] as const;
export type HrmPayItemCategory = (typeof HRM_PAY_ITEM_CATEGORIES)[number];

export const HRM_PAY_ITEM_CATEGORY_LABELS: Readonly<Record<HrmPayItemCategory, string>> = {
  EARNING: 'Thu nhập',
  ALLOWANCE: 'Phụ cấp',
  OVERTIME: 'Tăng ca',
  INSURANCE: 'Bảo hiểm (khấu trừ)',
  TAX: 'Thuế (khấu trừ)',
  DEDUCTION: 'Khấu trừ khác',
};

/** Nhóm khấu trừ: được trừ vào thực lĩnh. */
export const HRM_PAY_DEDUCTION_CATEGORIES: readonly HrmPayItemCategory[] = ['INSURANCE', 'TAX', 'DEDUCTION'];

export const HRM_PAY_POLICY_METHODS = [
  'SALARY_PROFILE',
  'FIXED_MONTHLY',
  'PER_WORKDAY',
  'PER_HOUR',
  'PERCENT',
  'ATTENDANCE_RULE',
  'KPI',
  'ACTUAL_INPUT',
  'OT_PAY',
  'ATTENDANCE_PENALTY',
  'FORMULA',
  'INSURANCE',
  'PIT_PROGRESSIVE',
  'NONE',
] as const;

/** Cơ sở tính của khoản trừ theo chấm công (`ATTENDANCE_PENALTY`): biến công của kỳ nhân với số tiền. */
export const HRM_ATTENDANCE_PENALTY_BASES = [
  'LATE_EARLY_EXCESS_TIMES',
  'ABSENCE_UNAUTHORIZED_HOURS',
  'ABSENT_UNAUTHORIZED_DAYS',
  'LATE_TIERED',
  'MISSING_PUNCH_TIERED',
] as const;
export type HrmAttendancePenaltyBasis = (typeof HRM_ATTENDANCE_PENALTY_BASES)[number];
export const HRM_ATTENDANCE_PENALTY_BASIS_LABELS: Readonly<Record<HrmAttendancePenaltyBasis, string>> = {
  LATE_EARLY_EXCESS_TIMES: 'mỗi lần đi trễ / về sớm vượt hạn mức',
  ABSENCE_UNAUTHORIZED_HOURS: 'mỗi giờ vắng không phép',
  ABSENT_UNAUTHORIZED_DAYS: 'mỗi ngày vắng không phép cả ca',
  LATE_TIERED: 'đi muộn theo khung phút, tăng dần theo số lần trong tháng',
  MISSING_PUNCH_TIERED: 'quên chấm công, tăng dần theo số lần trong tháng',
};
/** Cơ sở trừ tính theo bậc số lần (mức tiền lần 1, lần 2, … lần cuối áp cho các lần sau). */
export const HRM_ATTENDANCE_PENALTY_TIERED_BASES: readonly HrmAttendancePenaltyBasis[] = ['LATE_TIERED', 'MISSING_PUNCH_TIERED'];
/** Tối đa số khung phút đi muộn và số mức theo lần. */
export const HRM_PENALTY_MAX_TIERS = 6;
export const HRM_PENALTY_MAX_STEPS = 10;
export type HrmPayPolicyMethod = (typeof HRM_PAY_POLICY_METHODS)[number];

export const HRM_PAY_POLICY_METHOD_LABELS: Readonly<Record<HrmPayPolicyMethod, string>> = {
  SALARY_PROFILE: 'Lương theo hồ sơ lương',
  FIXED_MONTHLY: 'Cố định theo tháng',
  PER_WORKDAY: 'Theo ngày công',
  PER_HOUR: 'Theo giờ',
  PERCENT: 'Theo tỷ lệ',
  ATTENDANCE_RULE: 'Theo chấm công (có điều kiện)',
  KPI: 'Theo KPI',
  ACTUAL_INPUT: 'Nhập số tiền thực tế',
  OT_PAY: 'Tăng ca theo hệ số đã duyệt',
  ATTENDANCE_PENALTY: 'Trừ theo chấm công (trễ / sớm vượt hạn mức, vắng không phép)',
  FORMULA: 'Công thức tự nhập (từ biến chấm công, lương)',
  INSURANCE: 'Bảo hiểm bắt buộc (khấu trừ)',
  PIT_PROGRESSIVE: 'Thuế TNCN lũy tiến',
  NONE: 'Không áp dụng',
};

/** Cách tính chỉ hợp lệ với một loại khoản; các cách tính khác dùng được cho mọi loại. */
export const HRM_PAY_POLICY_METHOD_CATEGORY: Readonly<Partial<Record<HrmPayPolicyMethod, HrmPayItemCategory>>> = {
  INSURANCE: 'INSURANCE',
  PIT_PROGRESSIVE: 'TAX',
  OT_PAY: 'OVERTIME',
  ATTENDANCE_PENALTY: 'DEDUCTION',
};

/** Mức áp dụng, theo thứ tự ưu tiên từ cao xuống thấp. */
export const HRM_PAY_POLICY_SCOPE_TYPES = ['EMPLOYEE', 'POSITION', 'UNIT', 'GROUP', 'COMPANY'] as const;
export type HrmPayPolicyScopeType = (typeof HRM_PAY_POLICY_SCOPE_TYPES)[number];

export const HRM_PAY_POLICY_SCOPE_LABELS: Readonly<Record<HrmPayPolicyScopeType, string>> = {
  EMPLOYEE: 'Nhân viên',
  POSITION: 'Chức vụ',
  UNIT: 'Phòng ban',
  GROUP: 'Nhóm nhân viên',
  COMPANY: 'Toàn công ty',
};

/** Câu giải thích thứ tự ưu tiên, dùng ở đầu khối "Áp dụng cho ai". */
export const HRM_PAY_POLICY_PRIORITY_NOTE =
  'Mỗi khoản lấy theo mức cụ thể nhất đang hiệu lực: Nhân viên, rồi Chức vụ, Phòng ban, Nhóm nhân viên, cuối cùng là Toàn công ty.';

export const HRM_PAY_POLICY_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type HrmPayPolicyStatus = (typeof HRM_PAY_POLICY_STATUSES)[number];
export const HRM_PAY_POLICY_STATUS_LABELS: Readonly<Record<HrmPayPolicyStatus, string>> = {
  ACTIVE: 'Đang dùng',
  INACTIVE: 'Ngừng dùng',
};

export type HrmPayPolicyAssignmentStatus = 'ACTIVE' | 'CANCELLED';
export type HrmPayPolicyVersionStatus = 'ACTIVE' | 'SUPERSEDED';

// ---- Thông số theo cách tính ----

export type HrmPayProrate = 'WORKED' | 'NONE';

export interface HrmPayParamsSalaryProfile {
  /** WORKED: mức hồ sơ × công hưởng lương / công chuẩn. NONE: cả tháng. */
  readonly prorate: HrmPayProrate;
}
export interface HrmPayParamsFixedMonthly {
  readonly amount: number;
  readonly prorate: HrmPayProrate;
}
export interface HrmPayParamsPerWorkday {
  readonly amount: number;
  /** WORKDAY_UNITS (mặc định): × công hưởng lương. MEAL_DAYS: × số ngày được tính cơm ca (ngày có ca, có đi làm, trừ nghỉ). */
  readonly basis?: 'WORKDAY_UNITS' | 'MEAL_DAYS';
}
export interface HrmPayParamsPerHour {
  readonly amount: number;
  /** PAID: giờ hưởng lương; ACTUAL: giờ làm thực tế. */
  readonly basis: 'PAID' | 'ACTUAL';
}
export interface HrmPayParamsPercent {
  readonly percent: number;
  /** `BASE_SALARY` hoặc id của một khoản lương khác (khoản thu nhập tính theo đoạn ngày). */
  readonly base: string;
}
export interface HrmPayParamsAttendanceRule {
  readonly amount: number;
  readonly maxLateTimes?: number | null;
  readonly maxLateMinutes?: number | null;
  readonly maxUnpaidLeaveDays?: number | null;
  readonly minWorkdays?: number | null;
  readonly prorate?: HrmPayProrate;
}
export interface HrmPayParamsKpi {
  readonly amount: number;
}
export interface HrmPayParamsActualInput {
  /** true: thiếu số nhập của kỳ thì báo lỗi; false: thiếu thì tính 0. */
  readonly required: boolean;
}
export interface HrmPayParamsFormula {
  /** Biểu thức dùng biến của bảng công, lương hoặc mã khoản lương khác; xem `HRM_PAY_FORMULA_VARIABLES`. Tính một lần cho cả kỳ. */
  readonly expression: string;
}
export interface HrmPayOtRates {
  /** Hệ số (%) tăng ca ngày thường, ngày nghỉ tuần, ngày lễ; ví dụ 150, 200, 300. */
  readonly weekday: number;
  readonly restDay: number;
  readonly holiday: number;
}
export interface HrmPayParamsOtPay {
  /** FROM_SALARY: đơn giá giờ = lương hồ sơ / giờ chuẩn kỳ. FIXED: nhập đơn giá giờ. */
  readonly hourly: 'FROM_SALARY' | 'FIXED';
  readonly hourlyAmount?: number | null;
  /** Có: nhân hệ số theo loại ngày (thường/nghỉ/lễ) trên phút thực tế. Bỏ trống: dùng hệ số đã duyệt trên đơn tăng ca. */
  readonly rates?: HrmPayOtRates | null;
}
/** Một khung phút đi muộn: (fromMinutes, toMinutes]; toMinutes null = không giới hạn. `amounts`: tiền lần 1, 2, …; các lần sau lấy mức cuối. */
export interface HrmPayPenaltyTier {
  readonly fromMinutes: number;
  readonly toMinutes: number | null;
  readonly amounts: readonly number[];
}
export interface HrmPayParamsAttendancePenalty {
  readonly basis: HrmAttendancePenaltyBasis;
  /** Số tiền mỗi lần/giờ/ngày cho cơ sở không theo bậc. */
  readonly amount?: number | null;
  /** LATE_TIERED: các khung phút đi muộn. */
  readonly tiers?: readonly HrmPayPenaltyTier[] | null;
  /** MISSING_PUNCH_TIERED: tiền lần 1, 2, … quên chấm công; các lần sau lấy mức cuối. */
  readonly amounts?: readonly number[] | null;
}
export interface HrmPayParamsInsurance {
  readonly percent: number;
  readonly base: 'BASE_SALARY' | 'FIXED';
  readonly baseAmount?: number | null;
  /** Trần mức đóng (tiền); bỏ trống là không có trần. */
  readonly cap?: number | null;
}
export interface HrmPayTaxBracket {
  /** Cận trên của bậc (thu nhập tính thuế/tháng); bậc cuối để null. */
  readonly upTo: number | null;
  readonly percent: number;
}
export interface HrmPayParamsPit {
  readonly personalDeduction: number;
  readonly dependentDeduction: number;
  readonly brackets: readonly HrmPayTaxBracket[];
  /** Có: trừ khỏi thu nhập chịu thuế phần tiền tăng ca trả cao hơn giờ thường (phần được miễn thuế TNCN). */
  readonly otPremiumExempt?: boolean;
}

export type HrmPayPolicyParams =
  | HrmPayParamsSalaryProfile
  | HrmPayParamsFixedMonthly
  | HrmPayParamsPerWorkday
  | HrmPayParamsPerHour
  | HrmPayParamsPercent
  | HrmPayParamsAttendanceRule
  | HrmPayParamsKpi
  | HrmPayParamsActualInput
  | HrmPayParamsFormula
  | HrmPayParamsOtPay
  | HrmPayParamsAttendancePenalty
  | HrmPayParamsInsurance
  | HrmPayParamsPit
  | Record<string, never>;

/** Một dòng của phiên bản chính sách. */
export interface HrmPayPolicyLine {
  readonly payItemId: string;
  readonly method: HrmPayPolicyMethod;
  readonly params: HrmPayPolicyParams | Record<string, unknown>;
}

// ---- Dữ liệu trả về ----

export interface HrmPayItem {
  readonly id: string;
  /** Mã nội bộ sinh tự động (dùng trong công thức sinh ra); không hiện cho người dùng. */
  readonly code: string;
  readonly name: string;
  readonly category: HrmPayItemCategory;
  readonly taxable: boolean;
  readonly insurable: boolean;
  readonly sortOrder: number;
  readonly status: HrmPayPolicyStatus;
  readonly systemKey: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HrmPayPolicyVersion {
  readonly id: string;
  readonly policyId: string;
  readonly versionNo: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly lines: readonly HrmPayPolicyLine[];
  /** Diễn giải tiếng Việt từng dòng, cùng thứ tự với `lines`. */
  readonly explanations: readonly string[];
  readonly status: HrmPayPolicyVersionStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HrmPayPolicyAssignment {
  readonly id: string;
  readonly policyId: string;
  readonly policyName: string;
  readonly scopeType: HrmPayPolicyScopeType;
  readonly scopeRef: string | null;
  /** Tên đối tượng: "Toàn công ty", tên nhóm, đơn vị, chức vụ hoặc "Mã · Họ tên" nhân viên. */
  readonly scopeLabel: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly status: HrmPayPolicyAssignmentStatus;
  readonly note: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HrmPayPolicy {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: HrmPayPolicyStatus;
  /** Số khoản của phiên bản mới nhất. */
  readonly itemCount: number;
  /** Số phân công đang ACTIVE. */
  readonly assignmentCount: number;
  readonly versions: readonly HrmPayPolicyVersion[];
  readonly assignments: readonly HrmPayPolicyAssignment[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HrmPayrollEmployeeGroupMember {
  readonly employeeId: string;
  readonly employeeCode: string | null;
  readonly fullName: string | null;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

export interface HrmPayrollEmployeeGroup {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: HrmPayPolicyStatus;
  readonly members: readonly HrmPayrollEmployeeGroupMember[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Nguồn của một khoản trong xem thử: mức và đối tượng đã cho khoản này. */
export interface HrmPayPolicySource {
  readonly scopeType: HrmPayPolicyScopeType;
  readonly scopeLabel: string;
  readonly assignmentId: string;
  readonly policyId: string;
  readonly policyName: string;
  readonly versionId: string;
  readonly versionNo: number;
}

export interface HrmPayPolicyPreviewLine {
  readonly payItemId: string;
  readonly payItemName: string;
  readonly category: HrmPayItemCategory;
  readonly method: HrmPayPolicyMethod;
  readonly methodLabel: string;
  readonly params: HrmPayPolicyLine['params'];
  readonly explanation: string;
  readonly source: HrmPayPolicySource;
}

export interface HrmPayPolicyPreviewSegment {
  readonly from: string;
  readonly to: string;
  readonly positionName: string | null;
  readonly unitName: string | null;
  /** Các khoản áp dụng (đã bỏ khoản "Không áp dụng"). */
  readonly lines: readonly HrmPayPolicyPreviewLine[];
  /** Khoản bị bỏ bằng "Không áp dụng" và mức đã bỏ. */
  readonly excluded: readonly HrmPayPolicyPreviewLine[];
}

export interface HrmPayPolicyPreview {
  readonly employeeId: string;
  readonly employeeName: string;
  readonly month: string;
  readonly from: string;
  readonly to: string;
  readonly segments: readonly HrmPayPolicyPreviewSegment[];
  /** Cảnh báo tiếng Việt: ngày không có chính sách, xung đột giữa các nhóm... */
  readonly warnings: readonly string[];
}

// ---- Payload ----

export interface CreateHrmPayItemPayload {
  readonly name: string;
  readonly category: HrmPayItemCategory;
  readonly taxable?: boolean;
  readonly insurable?: boolean;
  readonly sortOrder?: number;
}
export interface UpdateHrmPayItemPayload {
  readonly name?: string;
  readonly taxable?: boolean;
  readonly insurable?: boolean;
  readonly sortOrder?: number;
  readonly status?: HrmPayPolicyStatus;
}

export interface CreateHrmPayPolicyPayload {
  readonly name: string;
  readonly description?: string | null;
  /** Phiên bản đầu tiên. */
  readonly effectiveFrom: string;
  readonly lines: readonly HrmPayPolicyLine[];
}
export interface UpdateHrmPayPolicyPayload {
  readonly name?: string;
  readonly description?: string | null;
  readonly status?: HrmPayPolicyStatus;
}
/** Thêm phiên bản: phiên bản đang mở trước đó được đóng ở ngày liền trước `effectiveFrom`. */
export interface CreateHrmPayPolicyVersionPayload {
  readonly effectiveFrom: string;
  readonly lines: readonly HrmPayPolicyLine[];
}
/** Sửa dòng của một phiên bản (không đổi ngày hiệu lực). Bị chặn nếu khoảng ngày chạm kỳ lương đã chốt. */
export interface UpdateHrmPayPolicyVersionPayload {
  readonly lines: readonly HrmPayPolicyLine[];
}

export interface CreateHrmPayPolicyAssignmentPayload {
  readonly policyId: string;
  readonly scopeType: HrmPayPolicyScopeType;
  readonly scopeRef?: string | null;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | null;
  readonly note?: string | null;
}
export interface UpdateHrmPayPolicyAssignmentPayload {
  readonly policyId?: string;
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string | null;
  readonly note?: string | null;
}
export interface CancelHrmPayPolicyAssignmentPayload {
  readonly reason?: string | null;
}

export interface CreateHrmPayrollEmployeeGroupPayload {
  readonly name: string;
  readonly description?: string | null;
}
export interface UpdateHrmPayrollEmployeeGroupPayload {
  readonly name?: string;
  readonly description?: string | null;
  readonly status?: HrmPayPolicyStatus;
}
export interface AddHrmPayrollEmployeeGroupMemberPayload {
  readonly employeeId: string;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | null;
}
/** Kết thúc (hoặc sửa ngày kết thúc) một lần là thành viên, xác định bằng `employeeId` + `effectiveFrom`. */
export interface UpdateHrmPayrollEmployeeGroupMemberPayload {
  readonly employeeId: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

/**
 * "Tạo nhanh từ mẫu": tạo các khoản mẫu, một chính sách "Chính sách chung" và phân công Toàn công ty.
 * Mọi số liệu thuế, bảo hiểm, giảm trừ là tham số người dùng nhập; giá trị điền sẵn chỉ để gợi ý.
 */
export interface CreateHrmPayPolicyTemplatePayload {
  readonly effectiveFrom: string;
  readonly policyName?: string;
  readonly lunchPerWorkday: number;
  readonly diligenceAmount: number;
  readonly diligenceMaxLateTimes: number;
  readonly diligenceMaxUnpaidLeaveDays: number;
  readonly insurancePercent: number;
  readonly insuranceCap: number | null;
  readonly personalDeduction: number;
  readonly dependentDeduction: number;
  readonly brackets: readonly HrmPayTaxBracket[];
  /** Mặc định true: phân công chính sách cho Toàn công ty từ `effectiveFrom`. */
  readonly assignCompany?: boolean;
  /** Phụ cấp ăn nhân với: công hưởng lương (mặc định) hoặc ngày đi làm (cơm ca). */
  readonly mealBasis?: 'WORKDAY_UNITS' | 'MEAL_DAYS';
  /** Hệ số tăng ca theo loại ngày; bỏ trống = theo hệ số trên đơn tăng ca. */
  readonly otRates?: HrmPayOtRates | null;
  /** Phạt đi muộn theo khung phút, tăng dần theo lần; bỏ trống = không tạo khoản. */
  readonly latePenaltyTiers?: readonly HrmPayPenaltyTier[] | null;
  /** Phạt quên chấm công theo lần; bỏ trống = không tạo khoản. */
  readonly missingPunchAmounts?: readonly number[] | null;
  /** Tách BHXH, BHYT, BHTN thành 3 khoản (tỷ lệ người lao động); bỏ trống = một khoản gộp `insurancePercent`. */
  readonly insuranceSplit?: { readonly social: number; readonly health: number; readonly unemployment: number } | null;
  /** Không tính thuế phần tăng ca trả cao hơn giờ thường. */
  readonly otPremiumExempt?: boolean;
}

export interface HrmPayPolicyTemplateResult {
  readonly policy: HrmPayPolicy;
  readonly items: readonly HrmPayItem[];
  readonly assignment: HrmPayPolicyAssignment | null;
}

/** Ghi chú bắt buộc hiện cạnh tham số thuế, bảo hiểm của mẫu. */
export const HRM_PAY_POLICY_TEMPLATE_LEGAL_NOTE =
  'Biểu thuế, mức giảm trừ, tỷ lệ và trần bảo hiểm là tham số do doanh nghiệp nhập; giá trị điền sẵn chỉ để gợi ý, cần kiểm tra theo văn bản hiện hành trước khi dùng.';

/** Giá trị điền sẵn cho form "Tạo nhanh từ mẫu" (người dùng sửa được; không phải căn cứ pháp lý). */
export const HRM_PAY_POLICY_TEMPLATE_SUGGESTION: Omit<CreateHrmPayPolicyTemplatePayload, 'effectiveFrom'> = {
  policyName: 'Chính sách chung',
  lunchPerWorkday: 30_000,
  diligenceAmount: 500_000,
  diligenceMaxLateTimes: 3,
  diligenceMaxUnpaidLeaveDays: 0,
  insurancePercent: 10.5,
  insuranceCap: 46_800_000,
  personalDeduction: 15_500_000,
  dependentDeduction: 6_200_000,
  brackets: [
    { upTo: 10_000_000, percent: 5 },
    { upTo: 30_000_000, percent: 10 },
    { upTo: 60_000_000, percent: 20 },
    { upTo: 100_000_000, percent: 30 },
    { upTo: null, percent: 35 },
  ],
  assignCompany: true,
  mealBasis: 'MEAL_DAYS',
  otRates: { weekday: 150, restDay: 200, holiday: 300 },
  latePenaltyTiers: [
    { fromMinutes: 0, toMinutes: 10, amounts: [10_000, 20_000, 30_000] },
    { fromMinutes: 10, toMinutes: 30, amounts: [20_000, 30_000, 50_000] },
  ],
  missingPunchAmounts: [20_000, 50_000, 100_000],
  insuranceSplit: { social: 8, health: 1.5, unemployment: 1 },
  otPremiumExempt: true,
};

// ---- Diễn giải (dùng chung cho API và giao diện) ----

const vnNumber = (n: number) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 4 }).format(n);
const vnd = (value: unknown) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? `${vnNumber(n)} đ` : '… đ';
};
const num = (value: unknown) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? vnNumber(n) : '…';
};
const present = (value: unknown) => value !== undefined && value !== null && value !== '';
const MONTHLY_NOTE = 'tính một lần cho cả kỳ theo dòng hiệu lực ngày cuối kỳ';

/**
 * Một câu tiếng Việt mô tả cách tính của dòng, ví dụ "500.000 đ × số công hưởng lương".
 * `itemName` trả tên khoản theo id (để gọi tên khoản làm cơ sở tỷ lệ). Thông số còn trống hiện "…".
 */
export function explainHrmPayPolicyLine(
  line: Pick<HrmPayPolicyLine, 'method' | 'params'>,
  itemName?: (payItemId: string) => string | undefined,
  /** Tên khoản theo mã khoản (công thức tự nhập gọi khoản khác bằng mã). */
  itemNameByCode?: (code: string) => string | undefined,
): string {
  const p = (line.params ?? {}) as Record<string, unknown>;
  const worked = 'công hưởng lương / công chuẩn';
  switch (line.method) {
    case 'NONE':
      return 'Không áp dụng';
    case 'SALARY_PROFILE':
      return p['prorate'] === 'NONE' ? 'Mức lương hồ sơ, trả đủ tháng' : `Mức lương hồ sơ × ${worked}`;
    case 'FIXED_MONTHLY':
      return p['prorate'] === 'WORKED' ? `${vnd(p['amount'])}/tháng × ${worked}` : `${vnd(p['amount'])}/tháng`;
    case 'PER_WORKDAY':
      return p['basis'] === 'MEAL_DAYS' ? `${vnd(p['amount'])} × số ngày được tính cơm ca` : `${vnd(p['amount'])} × số công hưởng lương`;
    case 'PER_HOUR':
      return `${vnd(p['amount'])} × số giờ ${p['basis'] === 'ACTUAL' ? 'làm thực tế' : 'hưởng lương'}`;
    case 'PERCENT': {
      const base =
        p['base'] === 'BASE_SALARY' || !present(p['base'])
          ? 'mức lương hồ sơ'
          : `khoản "${itemName?.(String(p['base'])) ?? 'đã xoá'}"`;
      return `${num(p['percent'])}% × ${base}`;
    }
    case 'ATTENDANCE_RULE': {
      const conditions = [
        present(p['maxLateTimes']) ? `đi muộn không quá ${num(p['maxLateTimes'])} lần` : null,
        present(p['maxLateMinutes']) ? `tổng phút đi muộn không quá ${num(p['maxLateMinutes'])}` : null,
        present(p['maxUnpaidLeaveDays']) ? `nghỉ không lương không quá ${num(p['maxUnpaidLeaveDays'])} ngày` : null,
        present(p['minWorkdays']) ? `đủ ít nhất ${num(p['minWorkdays'])} công` : null,
      ].filter(Boolean);
      const amount = p['prorate'] === 'WORKED' ? `${vnd(p['amount'])} × ${worked}` : vnd(p['amount']);
      return conditions.length ? `${amount} nếu ${conditions.join(', ')}; không đạt thì 0` : `${amount} (chọn ít nhất một điều kiện)`;
    }
    case 'KPI':
      return `${vnd(p['amount'])} × %KPI của kỳ (thiếu %KPI thì báo lỗi)`;
    case 'ACTUAL_INPUT':
      return p['required'] ? 'Số tiền nhập mỗi kỳ (bắt buộc nhập)' : 'Số tiền nhập mỗi kỳ (không nhập thì tính 0)';
    case 'OT_PAY': {
      const rates = p['rates'] as Record<string, unknown> | null | undefined;
      const hours = rates
        ? `giờ tăng ca × hệ số ngày thường ${num(rates['weekday'])}%, ngày nghỉ ${num(rates['restDay'])}%, ngày lễ ${num(rates['holiday'])}%`
        : 'giờ tăng ca đã nhân hệ số';
      return p['hourly'] === 'FIXED' ? `${vnd(p['hourlyAmount'])}/giờ × ${hours}` : `Lương hồ sơ / giờ chuẩn kỳ × ${hours}`;
    }
    case 'ATTENDANCE_PENALTY': {
      const steps = (values: unknown) =>
        Array.isArray(values) && values.length ? (values as unknown[]).map((v) => vnd(v)).join(' → ') : '…';
      if (p['basis'] === 'LATE_TIERED') {
        const tiers = Array.isArray(p['tiers']) ? (p['tiers'] as Record<string, unknown>[]) : [];
        const text = tiers
          .map((t) => `muộn ${num(Number(t['fromMinutes']) + 1)}${present(t['toMinutes']) ? `–${num(t['toMinutes'])}` : '+'} phút: ${steps(t['amounts'])}`)
          .join('; ');
        return `Trừ đi muộn theo lần trong tháng (${text || 'chưa có khung'}); ${MONTHLY_NOTE}`;
      }
      if (p['basis'] === 'MISSING_PUNCH_TIERED') return `Trừ quên chấm công theo lần trong tháng: ${steps(p['amounts'])}; ${MONTHLY_NOTE}`;
      const basis = HRM_ATTENDANCE_PENALTY_BASIS_LABELS[p['basis'] as HrmAttendancePenaltyBasis] ?? '…';
      return `${vnd(p['amount'])} ${basis}; ${MONTHLY_NOTE}`;
    }
    case 'FORMULA':
      return `${present(p['expression']) ? describePayFormula(String(p['expression']), itemNameByCode) : 'Chưa nhập công thức'}; ${MONTHLY_NOTE}`;
    case 'INSURANCE': {
      const base = p['base'] === 'FIXED' ? vnd(p['baseAmount']) : 'mức lương hồ sơ';
      const cap = present(p['cap']) ? ` (mức đóng tối đa ${vnd(p['cap'])})` : '';
      return `${num(p['percent'])}% × ${base}${cap}; ${MONTHLY_NOTE}`;
    }
    case 'PIT_PROGRESSIVE': {
      const brackets = Array.isArray(p['brackets']) ? (p['brackets'] as unknown[]) : [];
      const exempt = p['otPremiumExempt'] === true ? ', không tính thuế phần tăng ca trả cao hơn giờ thường' : '';
      return `Lũy tiến ${brackets.length} bậc trên thu nhập tính thuế (giảm trừ bản thân ${vnd(p['personalDeduction'])}, mỗi người phụ thuộc ${vnd(p['dependentDeduction'])}${exempt}); ${MONTHLY_NOTE}`;
    }
  }
  return HRM_PAY_POLICY_METHOD_LABELS[line.method] ?? String(line.method);
}

/** Lựa chọn đối tượng cho phân công: đơn vị, chức vụ (Core, chỉ đọc) và nhân viên. */
export interface HrmPayPolicyScopeOptions {
  readonly units: readonly { readonly id: string; readonly name: string; readonly parentName: string | null }[];
  readonly positions: readonly { readonly id: string; readonly name: string; readonly unitName: string | null }[];
  readonly employees: readonly { readonly id: string; readonly code: string; readonly name: string; readonly unitName: string | null }[];
}
