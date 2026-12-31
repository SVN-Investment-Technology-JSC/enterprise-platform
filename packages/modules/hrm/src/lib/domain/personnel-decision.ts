/**
 * Quy tắc thuần của quyết định nhân sự. Không đọc DB: service nạp dữ liệu rồi gọi
 * các hàm này, nên kiểm thử được không cần Postgres.
 *
 * Quyết định không gán quản lý trực tiếp: quản lý lấy từ "Báo cáo cho" của chức danh
 * trên Core, không có thì Tổng giám đốc.
 */

import {
  HRM_DISCIPLINE_FORMS,
  HRM_REWARD_FORMS,
  HRM_TERMINATION_KINDS,
} from '@enterprise-platform/contracts-hrm';

export const DECISION_TYPES = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
  'DISMISS',
  'REVOKE',
  'SALARY_ADJUST',
  'REWARD',
  'DISCIPLINE',
  'RECEPTION',
  'TERMINATION',
] as const;
/**
 * Loại `CHANGE_MANAGER` không còn được tạo mới; chỉ còn trong dữ liệu cũ (bảng vẫn cho phép giá trị này)
 * nên các hàm đọc/áp dụng vẫn nhận ra nó.
 */
export const LEGACY_DECISION_TYPES = ['CHANGE_MANAGER'] as const;
export type DecisionType =
  | (typeof DECISION_TYPES)[number]
  | (typeof LEGACY_DECISION_TYPES)[number];

/** Tên tiếng Việt của loại quyết định; thêm loại mới mà thiếu tên thì không biên dịch được. */
export const DECISION_TYPE_LABELS: Readonly<Record<DecisionType, string>> = {
  APPOINT: 'Bổ nhiệm',
  PROMOTE: 'Thăng chức',
  TRANSFER: 'Điều chuyển',
  CONCURRENT: 'Kiêm nhiệm',
  DISMISS: 'Miễn nhiệm',
  REVOKE: 'Bãi nhiệm',
  CHANGE_MANAGER: 'Đổi quản lý trực tiếp',
  SALARY_ADJUST: 'Điều chỉnh lương',
  REWARD: 'Khen thưởng',
  DISCIPLINE: 'Kỷ luật',
  RECEPTION: 'Tiếp nhận',
  TERMINATION: 'Chấm dứt HĐLĐ',
};

/** Các loại giao một chức danh mới ở Core. */
const ASSIGNING_TYPES: readonly DecisionType[] = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
  'RECEPTION',
];

/** Khen thưởng / kỷ luật: một quyết định cho nhiều người, mỗi người một số tiền; không đụng chức danh hay lương cơ bản. */
export function isMemberType(type: DecisionType): boolean {
  return type === 'REWARD' || type === 'DISCIPLINE';
}

/** Chấm dứt HĐLĐ: nghỉ việc, kết thúc chức danh và hợp đồng. */
export function isTerminationType(type: DecisionType): boolean {
  return type === 'TERMINATION';
}

/** Loại mang được thay đổi phụ cấp (đổi chế độ kèm quyết định). */
const ALLOWANCE_TYPES: readonly DecisionType[] = ['SALARY_ADJUST', 'TRANSFER', 'APPOINT', 'PROMOTE', 'DISMISS'];
export function carriesAllowances(type: DecisionType): boolean {
  return ALLOWANCE_TYPES.includes(type);
}

/** Loại phải lập để duyệt và áp dụng (không chỉ ghi nhận lịch sử được). */
export function requiresApply(type: DecisionType): boolean {
  return type === 'SALARY_ADJUST' || type === 'TERMINATION';
}

/**
 * Loại không chặn và không bị chặn bởi "nhân viên đang có quyết định chưa hoàn tất": khen thưởng / kỷ luật không đổi chức
 * danh hay lương nên chạy song song được với quyết định khác của cùng người.
 */
export function blocksOtherDecisions(type: DecisionType): boolean {
  return !isMemberType(type);
}

/** Hình thức hợp lệ theo loại; rỗng = loại không có hình thức. */
export function decisionFormsOf(type: DecisionType): readonly string[] {
  if (type === 'REWARD') return HRM_REWARD_FORMS;
  if (type === 'DISCIPLINE') return HRM_DISCIPLINE_FORMS;
  if (type === 'TERMINATION') return HRM_TERMINATION_KINDS;
  return [];
}

/** Loại chỉ ghi nhận lịch sử, không áp dụng sang Core: bãi nhiệm một chức danh kiêm nhiệm. */
export function isRecordOnlyType(type: DecisionType): boolean {
  return type === 'REVOKE';
}

/** Điều chỉnh lương: chỉ đổi mức lương, không đụng chức danh. */
export function isSalaryOnlyType(type: DecisionType): boolean {
  return type === 'SALARY_ADJUST';
}

/** Loại cần chọn một chức danh làm đối tượng (giao mới hoặc bãi nhiệm). */
export function takesPositionTarget(type: DecisionType): boolean {
  return isAssigningType(type) || isRecordOnlyType(type);
}

export function isAssigningType(type: DecisionType): boolean {
  return ASSIGNING_TYPES.includes(type);
}

/** Loại cần gọi Core: giao chức danh mới hoặc kết thúc phân công (miễn nhiệm, chấm dứt HĐLĐ). */
export function needsCoreAction(type: DecisionType): boolean {
  return isAssigningType(type) || type === 'DISMISS' || type === 'TERMINATION';
}

/** Bổ nhiệm, thăng chức, điều chuyển, tiếp nhận thay thế chức danh chính; kiêm nhiệm thì không. */
export function replacesPrimaryPosition(type: DecisionType): boolean {
  return type === 'APPOINT' || type === 'PROMOTE' || type === 'TRANSFER' || type === 'RECEPTION';
}

export interface DecisionShape {
  readonly decisionType: DecisionType;
  readonly employeeId: string;
  readonly toPositionNodeId?: string | null;
  readonly salaryChanged: boolean;
  readonly toBaseSalary?: number | null;
  /** Ngày bắt đầu hiệu lực (YYYY-MM-DD); các mốc khác so với ngày này. */
  readonly effectiveDate?: string;
  /** Hiệu lực đến (tuỳ chọn). */
  readonly effectiveTo?: string | null;
  /** Ngày áp dụng lương mới (tuỳ chọn, chỉ khi đổi lương). */
  readonly salaryEffectiveDate?: string | null;
  /** Khen thưởng / kỷ luật: người và số tiền. */
  readonly members?: readonly { readonly employeeId: string; readonly amount: number | null }[];
  readonly decisionForm?: string | null;
  readonly payrollMode?: 'PAYROLL' | 'PAID' | null;
  /** Đổi phụ cấp: `amount` null = bỏ khoản. */
  readonly allowanceChanges?: readonly { readonly payItemId: string; readonly amount: number | null }[];
}

/** Số người tối đa trong một quyết định khen thưởng / kỷ luật. */
export const MAX_DECISION_MEMBERS = 500;
/** Số khoản phụ cấp tối đa đổi trong một quyết định. */
export const MAX_DECISION_ALLOWANCES = 30;
const MAX_MONEY = 1e12;

const validMoney = (value: number | null | undefined): boolean =>
  value !== null && value !== undefined && Number.isFinite(value) && value >= 0 && value <= MAX_MONEY;

function memberErrors(input: DecisionShape): string[] {
  const errors: string[] = [];
  const type = input.decisionType;
  const members = input.members ?? [];
  const forms = decisionFormsOf(type);
  if (!isMemberType(type)) {
    if (members.length) errors.push('Chỉ khen thưởng hoặc kỷ luật mới chọn nhiều người.');
    if (input.payrollMode) errors.push('Chỉ khen thưởng hoặc kỷ luật mới có tiền vào kỳ lương.');
    if (input.decisionForm && !isTerminationType(type)) errors.push('Loại quyết định này không có hình thức.');
    else if (input.decisionForm && !forms.includes(input.decisionForm)) errors.push('Kiểu chấm dứt hợp đồng không hợp lệ.');
    if (isTerminationType(type) && input.salaryChanged) errors.push('Chấm dứt HĐLĐ không đổi lương.');
    return errors;
  }
  const what = type === 'REWARD' ? 'khen thưởng' : 'kỷ luật';
  if (!members.length) errors.push(`Chọn ít nhất một người được ${what}.`);
  if (members.length > MAX_DECISION_MEMBERS) errors.push(`Một quyết định tối đa ${MAX_DECISION_MEMBERS} người.`);
  if (new Set(members.map((m) => m.employeeId)).size !== members.length) errors.push('Một người chỉ có một dòng trong quyết định.');
  if (!input.decisionForm) errors.push(`Chọn hình thức ${what}.`);
  else if (!forms.includes(input.decisionForm)) errors.push('Hình thức không hợp lệ.');
  if (members.some((m) => m.amount !== null && !validMoney(m.amount))) errors.push('Số tiền không hợp lệ.');
  const hasMoney = members.some((m) => (m.amount ?? 0) > 0);
  if (input.payrollMode === 'PAYROLL' && members.some((m) => !((m.amount ?? 0) > 0)))
    errors.push(`Cần nhập số tiền cho từng người khi ${type === 'REWARD' ? 'cộng vào' : 'trừ vào'} kỳ lương.`);
  if (hasMoney && !input.payrollMode) errors.push('Chọn cách thanh toán tiền: vào kỳ lương hoặc đã thanh toán.');
  if (input.salaryChanged || (input.allowanceChanges?.length ?? 0) > 0)
    errors.push(`Quyết định ${what} không đổi lương hay phụ cấp.`);
  return errors;
}

function allowanceErrors(input: DecisionShape): string[] {
  const changes = input.allowanceChanges ?? [];
  if (!changes.length) return [];
  if (!carriesAllowances(input.decisionType)) return isMemberType(input.decisionType) ? [] : ['Loại quyết định này không đổi phụ cấp.'];
  const errors: string[] = [];
  if (changes.length > MAX_DECISION_ALLOWANCES) errors.push(`Một quyết định đổi tối đa ${MAX_DECISION_ALLOWANCES} khoản phụ cấp.`);
  if (new Set(changes.map((c) => c.payItemId)).size !== changes.length) errors.push('Mỗi khoản phụ cấp chỉ một dòng.');
  if (changes.some((c) => c.amount !== null && !validMoney(c.amount))) errors.push('Mức phụ cấp mới không hợp lệ.');
  return errors;
}

/** Trả về các lỗi nghiệp vụ theo thứ tự hiển thị; rỗng là hợp lệ. */
export function decisionShapeErrors(input: DecisionShape): string[] {
  const errors: string[] = [];
  const type = input.decisionType;
  if (takesPositionTarget(type) && !input.toPositionNodeId)
    errors.push(isRecordOnlyType(type) ? 'Cần chọn chức danh kiêm nhiệm bị bãi nhiệm.' : 'Cần chọn chức danh được bổ nhiệm.');
  if (!takesPositionTarget(type) && input.toPositionNodeId)
    errors.push('Loại quyết định này không đổi chức danh.');
  if (isSalaryOnlyType(type) && !input.salaryChanged && !(input.allowanceChanges?.length ?? 0))
    errors.push('Cần nhập mức lương hoặc phụ cấp mới.');
  if (input.salaryChanged) {
    const salary = input.toBaseSalary;
    if (salary === null || salary === undefined || !Number.isFinite(salary) || salary < 0 || salary > 1e12)
      errors.push('Mức lương mới không hợp lệ.');
  } else if (input.toBaseSalary !== null && input.toBaseSalary !== undefined) {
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
  errors.push(...memberErrors(input), ...allowanceErrors(input));
  return errors;
}

/** Tiền khen thưởng / kỷ luật đã áp dụng của một người trong kỳ: tổng theo loại (cộng dồn nhiều quyết định). */
export interface DecisionPayrollAmount {
  readonly bonus: number;
  readonly penalty: number;
  /** Quyết định nguồn để truy vết trong phiếu lương. */
  readonly sources: readonly { readonly decisionId: string; readonly decisionNo: string; readonly type: 'REWARD' | 'DISCIPLINE'; readonly amount: number }[];
}

/**
 * Gộp tiền theo nhân viên từ các dòng (quyết định, người, số tiền). Chỉ tính dòng có tiền dương; làm tròn 2 chữ số.
 * Bên gọi đã lọc: quyết định đã áp dụng, chọn vào kỳ lương, ngày hiệu lực trong kỳ.
 */
export function sumDecisionPayrollAmounts(
  rows: readonly {
    readonly employeeId: string;
    readonly decisionId: string;
    readonly decisionNo: string;
    readonly type: string;
    readonly amount: number | null;
  }[],
): Map<string, DecisionPayrollAmount> {
  const out = new Map<string, { bonus: number; penalty: number; sources: DecisionPayrollAmount['sources'][number][] }>();
  for (const row of rows) {
    const amount = Number(row.amount ?? 0);
    if (!(amount > 0) || (row.type !== 'REWARD' && row.type !== 'DISCIPLINE')) continue;
    const entry = out.get(row.employeeId) ?? { bonus: 0, penalty: 0, sources: [] };
    if (row.type === 'REWARD') entry.bonus += amount;
    else entry.penalty += amount;
    entry.sources.push({ decisionId: row.decisionId, decisionNo: row.decisionNo, type: row.type, amount });
    out.set(row.employeeId, entry);
  }
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return new Map(
    [...out].map(([id, e]) => [id, { bonus: round2(e.bonus), penalty: round2(e.penalty), sources: e.sources }] as const),
  );
}

/**
 * Công thức / thành phần lương có dùng biến không (so khớp nguyên từ, không nhận nhầm `X_BONUS_AMOUNT_2`). Dùng để chặn tính
 * lương khi có tiền thưởng / phạt theo quyết định mà công thức chưa đưa vào phiếu lương (tránh mất tiền âm thầm).
 */
export function formulasUseVariable(formulas: readonly (string | null | undefined)[], name: string): boolean {
  const pattern = new RegExp(`(^|[^A-Z0-9_])${name}([^A-Z0-9_(]|$)`);
  return formulas.some((formula) => typeof formula === 'string' && pattern.test(formula));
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

const vnMoney = (n: number) => `${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')} đ`;

/**
 * Lỗi khi có tiền thưởng / phạt theo quyết định trong kỳ mà công thức lương chưa dùng biến tương ứng: không tính tiếp để tiền
 * không bị bỏ sót âm thầm. Rỗng = hợp lệ.
 */
export function decisionAmountIssues(
  amount: DecisionPayrollAmount | undefined,
  formulas: readonly (string | null | undefined)[],
): string[] {
  if (!amount) return [];
  const issues: string[] = [];
  const list = (type: 'REWARD' | 'DISCIPLINE') =>
    amount.sources.filter((s) => s.type === type).map((s) => s.decisionNo).join(', ');
  if (amount.bonus > 0 && !formulasUseVariable(formulas, 'BONUS_AMOUNT'))
    issues.push(
      `Có ${vnMoney(amount.bonus)} tiền thưởng theo quyết định ${list('REWARD')} nhưng công thức lương chưa dùng biến BONUS_AMOUNT; thêm khoản thưởng dùng BONUS_AMOUNT rồi tính lại`,
    );
  if (amount.penalty > 0 && !formulasUseVariable(formulas, 'PENALTY_AMOUNT'))
    issues.push(
      `Có ${vnMoney(amount.penalty)} tiền phạt theo quyết định ${list('DISCIPLINE')} nhưng công thức lương chưa dùng biến PENALTY_AMOUNT; thêm khoản khấu trừ dùng PENALTY_AMOUNT rồi tính lại`,
    );
  return issues;
}
