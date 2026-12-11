import {
  explainHrmPayPolicyLine,
  HRM_PAY_POLICY_METHOD_CATEGORY,
  HRM_PAY_POLICY_METHOD_LABELS,
  HRM_PAY_POLICY_METHODS,
  HRM_PAY_POLICY_SCOPE_TYPES,
  type HrmPayItem,
  type HrmPayItemCategory,
  type HrmPayPolicyAssignment,
  type HrmPayPolicyLine,
  type HrmPayPolicyMethod,
} from '@enterprise-platform/contracts-hrm';

/**
 * Mô hình form của chính sách lương chọn sẵn (thuần, không React): thông số theo cách tính, chuyển dòng nháp sang payload,
 * diễn giải trực tiếp khi gõ. Ô tiền lưu dạng chuỗi số (VnNumberInput), đổi sang số khi gửi.
 */

export type ParamKind = 'money' | 'percent' | 'count' | 'decimal' | 'choice' | 'bool' | 'payItem' | 'brackets' | 'formula';

export interface ParamField {
  readonly key: string;
  readonly label: string;
  readonly kind: ParamKind;
  readonly options?: readonly { value: string; label: string }[];
  /** Không bắt buộc (bỏ trống được). */
  readonly optional?: boolean;
  readonly hint?: string;
  /** Chỉ hiện khi thông số khác có giá trị này. */
  readonly when?: { key: string; value: string };
}

const PRORATE = [
  { value: 'NONE', label: 'Trả đủ tháng' },
  { value: 'WORKED', label: 'Theo công hưởng lương' },
];

export const PARAM_FIELDS: Readonly<Record<HrmPayPolicyMethod, readonly ParamField[]>> = {
  NONE: [],
  SALARY_PROFILE: [
    {
      key: 'prorate',
      label: 'Cách trả',
      kind: 'choice',
      options: [
        { value: 'WORKED', label: 'Theo công hưởng lương' },
        { value: 'NONE', label: 'Trả đủ tháng' },
      ],
    },
  ],
  FIXED_MONTHLY: [
    { key: 'amount', label: 'Số tiền mỗi tháng', kind: 'money' },
    { key: 'prorate', label: 'Cách trả', kind: 'choice', options: PRORATE },
  ],
  PER_WORKDAY: [{ key: 'amount', label: 'Số tiền mỗi công', kind: 'money' }],
  PER_HOUR: [
    { key: 'amount', label: 'Số tiền mỗi giờ', kind: 'money' },
    {
      key: 'basis',
      label: 'Tính theo',
      kind: 'choice',
      options: [
        { value: 'PAID', label: 'Giờ hưởng lương' },
        { value: 'ACTUAL', label: 'Giờ làm thực tế' },
      ],
    },
  ],
  PERCENT: [
    { key: 'percent', label: 'Tỷ lệ (%)', kind: 'percent' },
    { key: 'base', label: 'Trên', kind: 'payItem' },
  ],
  ATTENDANCE_RULE: [
    { key: 'amount', label: 'Số tiền', kind: 'money' },
    { key: 'maxLateTimes', label: 'Đi muộn tối đa (lần)', kind: 'count', optional: true },
    { key: 'maxLateMinutes', label: 'Tổng phút đi muộn tối đa', kind: 'count', optional: true },
    { key: 'maxUnpaidLeaveDays', label: 'Nghỉ không lương tối đa (ngày)', kind: 'decimal', optional: true },
    { key: 'minWorkdays', label: 'Số công tối thiểu', kind: 'decimal', optional: true },
    { key: 'prorate', label: 'Cách trả', kind: 'choice', options: PRORATE },
  ],
  KPI: [{ key: 'amount', label: 'Số tiền khi đạt 100% KPI', kind: 'money', hint: '%KPI nhập mỗi kỳ lương' }],
  ACTUAL_INPUT: [{ key: 'required', label: 'Bắt buộc nhập mỗi kỳ', kind: 'bool' }],
  ATTENDANCE_PENALTY: [
    { key: 'amount', label: 'Số tiền trừ', kind: 'money' },
    {
      key: 'basis',
      label: 'Trừ theo',
      kind: 'choice',
      options: [
        { value: 'LATE_EARLY_EXCESS_TIMES', label: 'Mỗi lần đi trễ / về sớm vượt hạn mức' },
        { value: 'ABSENCE_UNAUTHORIZED_HOURS', label: 'Mỗi giờ vắng không phép' },
        { value: 'ABSENT_UNAUTHORIZED_DAYS', label: 'Mỗi ngày vắng không phép cả ca' },
      ],
    },
  ],
  FORMULA: [{ key: 'expression', label: 'Công thức', kind: 'formula' }],
  OT_PAY: [
    {
      key: 'hourly',
      label: 'Đơn giá giờ',
      kind: 'choice',
      options: [
        { value: 'FROM_SALARY', label: 'Theo lương hồ sơ / giờ chuẩn' },
        { value: 'FIXED', label: 'Nhập đơn giá' },
      ],
    },
    { key: 'hourlyAmount', label: 'Đơn giá mỗi giờ', kind: 'money', when: { key: 'hourly', value: 'FIXED' } },
  ],
  INSURANCE: [
    { key: 'percent', label: 'Tỷ lệ đóng (%)', kind: 'percent' },
    {
      key: 'base',
      label: 'Mức đóng',
      kind: 'choice',
      options: [
        { value: 'BASE_SALARY', label: 'Theo lương hồ sơ' },
        { value: 'FIXED', label: 'Số cố định' },
      ],
    },
    { key: 'baseAmount', label: 'Mức đóng cố định', kind: 'money', when: { key: 'base', value: 'FIXED' } },
    { key: 'cap', label: 'Mức đóng tối đa', kind: 'money', optional: true, hint: 'Bỏ trống nếu không có trần' },
  ],
  PIT_PROGRESSIVE: [
    { key: 'personalDeduction', label: 'Giảm trừ bản thân', kind: 'money' },
    { key: 'dependentDeduction', label: 'Giảm trừ mỗi người phụ thuộc', kind: 'money' },
    { key: 'brackets', label: 'Biểu thuế', kind: 'brackets' },
  ],
};

export interface BracketDraft {
  readonly upTo: string;
  readonly percent: string;
}
export type ParamDraft = Record<string, string | boolean | BracketDraft[]>;

export interface LineDraft {
  readonly key: string;
  readonly payItemId: string;
  readonly method: HrmPayPolicyMethod | '';
  readonly params: ParamDraft;
}

let seq = 0;
export const newLineKey = () => `line-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** Thông số mặc định khi chọn cách tính. */
export function defaultParams(method: HrmPayPolicyMethod | ''): ParamDraft {
  switch (method) {
    case 'SALARY_PROFILE':
      return { prorate: 'WORKED' };
    case 'FIXED_MONTHLY':
      return { amount: '', prorate: 'NONE' };
    case 'PER_WORKDAY':
    case 'KPI':
      return { amount: '' };
    case 'PER_HOUR':
      return { amount: '', basis: 'PAID' };
    case 'PERCENT':
      return { percent: '', base: 'BASE_SALARY' };
    case 'ATTENDANCE_RULE':
      return { amount: '', maxLateTimes: '', maxLateMinutes: '', maxUnpaidLeaveDays: '', minWorkdays: '', prorate: 'NONE' };
    case 'ACTUAL_INPUT':
      return { required: false };
    case 'ATTENDANCE_PENALTY':
      return { amount: '', basis: 'LATE_EARLY_EXCESS_TIMES' };
    case 'FORMULA':
      return { expression: '' };
    case 'OT_PAY':
      return { hourly: 'FROM_SALARY', hourlyAmount: '' };
    case 'INSURANCE':
      return { percent: '', base: 'BASE_SALARY', baseAmount: '', cap: '' };
    case 'PIT_PROGRESSIVE':
      return { personalDeduction: '', dependentDeduction: '', brackets: [{ upTo: '', percent: '' }, { upTo: '', percent: '' }] };
    default:
      return {};
  }
}

/** Cách tính hợp lệ với loại khoản: bảo hiểm, thuế, tăng ca chỉ dùng cho loại tương ứng. */
export function methodOptionsFor(category: HrmPayItemCategory | undefined) {
  return HRM_PAY_POLICY_METHODS.filter((method) => {
    const only = HRM_PAY_POLICY_METHOD_CATEGORY[method];
    return !only || !category || only === category;
  }).map((method) => ({ value: method, label: HRM_PAY_POLICY_METHOD_LABELS[method] }));
}

/** Cách tính gợi ý khi chọn khoản theo loại. */
export function suggestedMethod(category: HrmPayItemCategory | undefined): HrmPayPolicyMethod | '' {
  if (category === 'INSURANCE') return 'INSURANCE';
  if (category === 'TAX') return 'PIT_PROGRESSIVE';
  if (category === 'OVERTIME') return 'OT_PAY';
  if (category === 'EARNING') return 'SALARY_PROFILE';
  if (category === 'ALLOWANCE' || category === 'DEDUCTION') return 'FIXED_MONTHLY';
  return '';
}

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

/** Dòng đã lưu → dòng nháp của form. */
export function draftFromLine(line: HrmPayPolicyLine): LineDraft {
  const params: ParamDraft = { ...defaultParams(line.method) };
  for (const [key, value] of Object.entries(line.params ?? {})) {
    if (key === 'brackets' && Array.isArray(value))
      params[key] = value.map((b: { upTo?: unknown; percent?: unknown }) => ({ upTo: text(b?.upTo), percent: text(b?.percent) }));
    else if (typeof value === 'boolean') params[key] = value;
    else params[key] = text(value);
  }
  return { key: newLineKey(), payItemId: line.payItemId, method: line.method, params };
}

const toNumber = (value: unknown): number | null => {
  const raw = text(value).trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

/** Dòng nháp → dòng gửi máy chủ (số đã đổi, ô trống không bắt buộc thành null). Máy chủ kiểm lại toàn bộ. */
export function lineToPayload(draft: LineDraft): HrmPayPolicyLine {
  const method = draft.method as HrmPayPolicyMethod;
  const params: Record<string, unknown> = {};
  for (const field of PARAM_FIELDS[method] ?? []) {
    if (field.when && draft.params[field.when.key] !== field.when.value) continue;
    const value = draft.params[field.key];
    if (field.kind === 'choice' || field.kind === 'payItem') params[field.key] = value;
    else if (field.kind === 'formula') params[field.key] = text(value).replace(/\s+/g, ' ').trim();
    else if (field.kind === 'bool') params[field.key] = value === true;
    else if (field.kind === 'brackets')
      params[field.key] = ((value as BracketDraft[] | undefined) ?? []).map((b, index, all) => ({
        upTo: index === all.length - 1 ? null : toNumber(b.upTo),
        percent: toNumber(b.percent),
      }));
    else params[field.key] = toNumber(value);
  }
  return { payItemId: draft.payItemId, method, params };
}

/** Lỗi đơn giản phía giao diện (thiếu khoản, thiếu cách tính, trùng khoản); thông số chi tiết do máy chủ kiểm. */
export function draftErrors(lines: readonly LineDraft[], items: readonly Pick<HrmPayItem, 'id' | 'name'>[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    const name = items.find((i) => i.id === line.payItemId)?.name;
    if (!line.payItemId) errors.push(`Dòng ${index + 1}: chọn khoản lương`);
    else if (seen.has(line.payItemId)) errors.push(`Khoản "${name}" được khai hai lần`);
    seen.add(line.payItemId);
    if (!line.method) errors.push(`Dòng ${index + 1}: chọn cách tính`);
    for (const field of line.method ? PARAM_FIELDS[line.method] : []) {
      if (field.optional || field.kind === 'bool' || field.kind === 'brackets') continue;
      if (field.when && line.params[field.when.key] !== field.when.value) continue;
      if (!text(line.params[field.key]).trim()) errors.push(`Khoản "${name ?? `dòng ${index + 1}`}": nhập ${field.label.toLowerCase()}`);
    }
  });
  return errors;
}

/** Diễn giải trực tiếp của dòng nháp (cùng câu chữ với máy chủ). */
export function explainDraft(draft: LineDraft, items: readonly (Pick<HrmPayItem, 'id' | 'name'> & Partial<Pick<HrmPayItem, 'code'>>)[]): string {
  if (!draft.method) return 'Chọn cách tính';
  const line = lineToPayload(draft);
  return explainHrmPayPolicyLine(
    line,
    (id) => items.find((i) => i.id === id)?.name,
    (code) => items.find((i) => i.code === code)?.name,
  );
}

/** Sắp phân công theo thứ tự ưu tiên (Nhân viên trước, Toàn công ty sau), rồi ngày bắt đầu mới nhất trước. */
export function sortAssignmentsByPriority<T extends Pick<HrmPayPolicyAssignment, 'scopeType' | 'effectiveFrom' | 'scopeLabel'>>(
  rows: readonly T[],
): T[] {
  return [...rows].sort(
    (a, b) =>
      HRM_PAY_POLICY_SCOPE_TYPES.indexOf(a.scopeType) - HRM_PAY_POLICY_SCOPE_TYPES.indexOf(b.scopeType) ||
      b.effectiveFrom.localeCompare(a.effectiveFrom) ||
      a.scopeLabel.localeCompare(b.scopeLabel, 'vi'),
  );
}

/** Tháng hiện tại `YYYY-MM` theo giờ máy. */
export function currentMonth(now = new Date()): string {
  return now.toLocaleDateString('en-CA').slice(0, 7);
}

/** Ngày đầu tháng sau (mặc định cho ngày hiệu lực của chính sách mới). */
export function firstOfNextMonth(now = new Date()): string {
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return next.toLocaleDateString('en-CA');
}

/** Ngày YYYY-MM-DD → DD/MM/YYYY; null → "Không thời hạn". */
export function viDate(value: string | null | undefined, empty = 'Không thời hạn'): string {
  if (!value) return empty;
  const [y, m, d] = value.split('-');
  return `${d}/${m}/${y}`;
}
