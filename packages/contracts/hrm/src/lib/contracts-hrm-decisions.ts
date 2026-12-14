/**
 * Phần mở rộng của quyết định nhân sự theo chuẩn 1Office: khen thưởng, kỷ luật (nhiều người, có tiền vào kỳ lương),
 * tiếp nhận, chấm dứt HĐLĐ và thay đổi phụ cấp kèm quyết định.
 */

/** Hình thức khen thưởng. */
export const HRM_REWARD_FORMS = ['CASH', 'CERTIFICATE', 'GIFT', 'TRAINING'] as const;
export type HrmRewardForm = (typeof HRM_REWARD_FORMS)[number];
export const HRM_REWARD_FORM_LABELS: Readonly<Record<HrmRewardForm, string>> = {
  CASH: 'Tiền mặt',
  CERTIFICATE: 'Bằng khen, giấy khen',
  GIFT: 'Quà tặng',
  TRAINING: 'Khoá đào tạo',
};

/** Hình thức kỷ luật (Điều 124 Bộ luật Lao động) và phạt tiền / bồi thường thiệt hại. */
export const HRM_DISCIPLINE_FORMS = ['REPRIMAND', 'SALARY_RAISE_DELAY', 'DEMOTION', 'FINE', 'DISMISSAL'] as const;
export type HrmDisciplineForm = (typeof HRM_DISCIPLINE_FORMS)[number];
export const HRM_DISCIPLINE_FORM_LABELS: Readonly<Record<HrmDisciplineForm, string>> = {
  REPRIMAND: 'Khiển trách',
  SALARY_RAISE_DELAY: 'Kéo dài thời hạn nâng lương',
  DEMOTION: 'Cách chức',
  FINE: 'Phạt tiền, bồi thường',
  DISMISSAL: 'Sa thải',
};

/** Kiểu chấm dứt hợp đồng lao động. */
export const HRM_TERMINATION_KINDS = ['RESIGNATION', 'MUTUAL', 'CONTRACT_EXPIRY', 'DISMISSAL', 'OTHER'] as const;
export type HrmTerminationKind = (typeof HRM_TERMINATION_KINDS)[number];
export const HRM_TERMINATION_KIND_LABELS: Readonly<Record<HrmTerminationKind, string>> = {
  RESIGNATION: 'Người lao động xin nghỉ',
  MUTUAL: 'Hai bên thoả thuận',
  CONTRACT_EXPIRY: 'Hết hạn hợp đồng',
  DISMISSAL: 'Sa thải, đơn phương chấm dứt',
  OTHER: 'Lý do khác',
};

/**
 * Tiền khen thưởng / kỷ luật. PAYROLL: cộng (khen thưởng) hoặc trừ (kỷ luật) vào kỳ lương chứa ngày hiệu lực khi quyết
 * định được áp dụng. PAID: đã chi / đã thu ngoài lương, chỉ ghi nhận.
 */
export const HRM_DECISION_PAYROLL_MODES = ['PAYROLL', 'PAID'] as const;
export type HrmDecisionPayrollMode = (typeof HRM_DECISION_PAYROLL_MODES)[number];

/**
 * Biến bảng lương do quyết định đã áp dụng cấp cho từng nhân viên: tổng tiền khen thưởng (cộng vào kỳ lương) và tổng tiền kỷ
 * luật (trừ vào kỳ lương) có ngày hiệu lực trong kỳ. Công thức / khoản lương dùng tên biến này để đưa tiền vào phiếu lương.
 */
export const HRM_DECISION_BONUS_VARIABLE = 'BONUS_AMOUNT';
export const HRM_DECISION_PENALTY_VARIABLE = 'PENALTY_AMOUNT';

/** Một người trong quyết định khen thưởng / kỷ luật. */
export interface HrmPersonnelDecisionMember {
  readonly employeeId: string;
  readonly employeeName?: string | null;
  readonly employeeCode?: string | null;
  /** Số tiền thưởng / phạt của người này; null khi hình thức không có tiền hoặc người xem không được xem lương. */
  readonly amount: number | null;
  readonly positionName?: string | null;
  readonly unitName?: string | null;
}

/** Thay đổi một khoản phụ cấp kèm quyết định. */
export interface HrmDecisionAllowanceChange {
  readonly payItemId: string;
  readonly payItemName?: string | null;
  /** Mức hàng tháng lúc lập quyết định (null: chưa có khoản này hoặc không xác định được số tháng). */
  readonly fromAmount?: number | null;
  /** Mức hàng tháng mới; null = bỏ khoản này khỏi phụ cấp riêng của nhân viên. */
  readonly toAmount: number | null;
}

/** Dòng gửi lên khi lập quyết định khen thưởng / kỷ luật. */
export interface HrmDecisionMemberInput {
  readonly employeeId: string;
  readonly amount?: number | null;
}

/** Dòng gửi lên khi đổi phụ cấp: `amount` null = bỏ khoản. */
export interface HrmDecisionAllowanceInput {
  readonly payItemId: string;
  readonly amount: number | null;
}

/** Phụ cấp đang áp cho nhân viên (để form điền sẵn mức hiện tại). */
export interface HrmDecisionCurrentAllowance {
  readonly payItemId: string;
  readonly name: string;
  /** Số tiền hàng tháng; null khi khoản tính theo công / giờ / KPI. */
  readonly amount: number | null;
}
