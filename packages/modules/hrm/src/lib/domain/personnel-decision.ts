/**
 * Quy tắc thuần của quyết định nhân sự. Không đọc DB: service nạp dữ liệu rồi gọi
 * các hàm này, nên kiểm thử được không cần Postgres.
 *
 * Quyết định không gán quản lý trực tiếp: quản lý lấy từ "Báo cáo cho" của chức danh
 * trên Core, không có thì Tổng giám đốc.
 */

export const DECISION_TYPES = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
  'DISMISS',
  'REVOKE',
] as const;
/**
 * Loại `CHANGE_MANAGER` không còn được tạo mới; chỉ còn trong dữ liệu cũ (bảng vẫn cho phép giá trị này)
 * nên các hàm đọc/áp dụng vẫn nhận ra nó.
 */
export const LEGACY_DECISION_TYPES = ['CHANGE_MANAGER'] as const;
export type DecisionType =
  | (typeof DECISION_TYPES)[number]
  | (typeof LEGACY_DECISION_TYPES)[number];

/** Các loại giao một chức danh mới ở Core. */
const ASSIGNING_TYPES: readonly DecisionType[] = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
];

/** Loại chỉ ghi nhận lịch sử, không áp dụng sang Core: bãi nhiệm một chức danh kiêm nhiệm. */
export function isRecordOnlyType(type: DecisionType): boolean {
  return type === 'REVOKE';
}

/** Loại cần chọn một chức danh làm đối tượng (giao mới hoặc bãi nhiệm). */
export function takesPositionTarget(type: DecisionType): boolean {
  return isAssigningType(type) || isRecordOnlyType(type);
}

export function isAssigningType(type: DecisionType): boolean {
  return ASSIGNING_TYPES.includes(type);
}

/** Loại cần gọi Core: giao chức danh mới hoặc kết thúc phân công (miễn nhiệm). */
export function needsCoreAction(type: DecisionType): boolean {
  return isAssigningType(type) || type === 'DISMISS';
}

/** Bổ nhiệm, thăng chức, điều chuyển thay thế chức danh chính; kiêm nhiệm thì không. */
export function replacesPrimaryPosition(type: DecisionType): boolean {
  return type === 'APPOINT' || type === 'PROMOTE' || type === 'TRANSFER';
}

export interface DecisionShape {
  readonly decisionType: DecisionType;
  readonly employeeId: string;
  readonly toPositionNodeId?: string | null;
  readonly salaryChanged: boolean;
  readonly toSalaryGradeId?: string | null;
  readonly toSalaryStepId?: string | null;
  readonly toSalaryType?: 'GROSS' | 'NET' | null;
  readonly toBaseSalary?: number | null;
  /** Ngày bắt đầu hiệu lực (YYYY-MM-DD); các mốc khác so với ngày này. */
  readonly effectiveDate?: string;
  /** Hiệu lực đến (tuỳ chọn). */
  readonly effectiveTo?: string | null;
  /** Ngày áp dụng lương mới (tuỳ chọn, chỉ khi đổi lương). */
  readonly salaryEffectiveDate?: string | null;
}

/** Trả về các lỗi nghiệp vụ theo thứ tự hiển thị; rỗng là hợp lệ. */
export function decisionShapeErrors(input: DecisionShape): string[] {
  const errors: string[] = [];
  const type = input.decisionType;
  if (takesPositionTarget(type) && !input.toPositionNodeId)
    errors.push(isRecordOnlyType(type) ? 'Cần chọn chức danh kiêm nhiệm bị bãi nhiệm.' : 'Cần chọn chức danh được bổ nhiệm.');
  if (!takesPositionTarget(type) && input.toPositionNodeId)
    errors.push('Loại quyết định này không đổi chức danh.');
  if (input.salaryChanged) {
    const salary = input.toBaseSalary;
    if (salary === null || salary === undefined || !Number.isFinite(salary) || salary < 0 || salary > 1e12)
      errors.push('Mức lương mới không hợp lệ.');
    if (input.toSalaryType !== 'GROSS' && input.toSalaryType !== 'NET')
      errors.push('Cần chọn loại lương (GROSS hoặc NET).');
    if (input.toSalaryStepId && !input.toSalaryGradeId)
      errors.push('Chọn bậc lương thì phải chọn ngạch lương.');
  } else if (
    input.toSalaryGradeId ||
    input.toSalaryStepId ||
    input.toBaseSalary !== null && input.toBaseSalary !== undefined
  ) {
    errors.push('Cần bật "Thay đổi lương" để nhập thông tin lương mới.');
  }
  const start = input.effectiveDate;
  if (start && input.effectiveTo && input.effectiveTo < start)
    errors.push('Ngày hiệu lực đến không được trước ngày hiệu lực.');
  if (input.salaryEffectiveDate) {
    if (!input.salaryChanged) errors.push('Ngày áp dụng lương chỉ dùng khi có thay đổi lương.');
    else if (start && input.salaryEffectiveDate < start)
      errors.push('Ngày áp dụng lương mới không được trước ngày hiệu lực.');
  }
  return errors;
}

/**
 * Ngày bắt đầu áp dụng mức lương mới của quyết định: ngày áp dụng lương riêng nếu có, không thì ngày hiệu lực.
 * Lương có thời gian áp dụng độc lập với chức vụ (5.3).
 */
export function salaryStartDate(input: {
  readonly effectiveDate: string;
  readonly salaryEffectiveDate?: string | null;
}): string {
  return input.salaryEffectiveDate || input.effectiveDate;
}

/** Năm dùng để cấp số quyết định: theo ngày ban hành, chưa có thì theo ngày hiệu lực. */
export function decisionNumberYear(input: {
  readonly effectiveDate: string;
  readonly issueDate?: string | null;
}): number {
  return Number((input.issueDate || input.effectiveDate).slice(0, 4));
}

/** Quyết định đã duyệt áp dụng có được thực hiện hôm nay không: chỉ khi đã đến ngày hiệu lực (giờ Việt Nam). */
export function isDecisionDue(effectiveDate: string, today: string): boolean {
  return effectiveDate <= today;
}

/** Số quyết định kế tiếp theo năm, ví dụ QDNS-2026-0007. */
export function nextDecisionNumber(
  year: number,
  existing: readonly string[],
): string {
  const prefix = `QDNS-${year}-`;
  let max = 0;
  for (const value of existing) {
    if (!value.startsWith(prefix)) continue;
    const n = Number(value.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}
