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

export type ParamKind =
  | 'money'
  | 'percent'
  | 'count'
  | 'decimal'
  | 'choice'
  | 'bool'
  | 'payItem'
  | 'brackets'
  | 'formula'
  /** Mức tiền lần 1, lần 2, …: các lần sau lấy mức cuối. */
  | 'steps'
  /** Khung phút đi muộn, mỗi khung có mức tiền theo lần. */
  | 'tiers';

export interface ParamField {
  readonly key: string;
  readonly label: string;
  readonly kind: ParamKind;
  readonly options?: readonly { value: string; label: string }[];
  /** Không bắt buộc (bỏ trống được). */
  readonly optional?: boolean;
  readonly hint?: string;
  /** Chỉ hiện khi thông số khác có giá trị này (hoặc một trong các giá trị). */
  readonly when?: { key: string; value?: string; values?: readonly string[] };
}

/** Thông số đang hiện với giá trị hiện tại của dòng. */
export function fieldVisible(field: ParamField, params: ParamDraft): boolean {
  if (!field.when) return true;
  const current = params[field.when.key];
  if (field.when.values) return typeof current === 'string' && field.when.values.includes(current);
  return current === field.when.value;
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
  PER_WORKDAY: [
    { key: 'amount', label: 'Số tiền mỗi công', kind: 'money' },
    {
      key: 'basis',
      label: 'Nhân với',
      kind: 'choice',
      options: [
        { value: 'WORKDAY_UNITS', label: 'Công hưởng lương' },
        { value: 'MEAL_DAYS', label: 'Ngày đi làm (cơm ca)' },
      ],
      hint: 'Ngày đi làm: ngày có ca và có chấm công, không tính nghỉ phép, công tác, ngày nghỉ',
    },
  ],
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
    {
      key: 'basis',
      label: 'Trừ theo',
      kind: 'choice',
      options: [
        { value: 'LATE_TIERED', label: 'Đi muộn: mức tăng dần theo số lần trong tháng' },
        { value: 'MISSING_PUNCH_TIERED', label: 'Quên chấm công: mức tăng dần theo số lần' },
        { value: 'LATE_EARLY_EXCESS_TIMES', label: 'Mỗi lần đi trễ / về sớm vượt hạn mức' },
        { value: 'ABSENCE_UNAUTHORIZED_HOURS', label: 'Mỗi giờ vắng không phép' },
        { value: 'ABSENT_UNAUTHORIZED_DAYS', label: 'Mỗi ngày vắng không phép cả ca' },
      ],
    },
    {
      key: 'amount',
      label: 'Số tiền trừ',
      kind: 'money',
      when: { key: 'basis', values: ['LATE_EARLY_EXCESS_TIMES', 'ABSENCE_UNAUTHORIZED_HOURS', 'ABSENT_UNAUTHORIZED_DAYS'] },
    },
    {
      key: 'tiers',
      label: 'Khung phút đi muộn',
      kind: 'tiers',
      when: { key: 'basis', value: 'LATE_TIERED' },
      hint: 'Mỗi khung đếm lần riêng; từ lần cuối trở đi lấy mức cuối. Muộn ngoài các khung không trừ ở khoản này.',
    },
    {
      key: 'amounts',
      label: 'Mức trừ theo lần',
      kind: 'steps',
      when: { key: 'basis', value: 'MISSING_PUNCH_TIERED' },
      hint: 'Mỗi ngày Bảng công ghi "Bất thường" (thiếu giờ vào hoặc ra) là một lần',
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
    {
      key: 'rateMode',
      label: 'Hệ số',
      kind: 'choice',
      options: [
        { value: 'BY_DAY_TYPE', label: 'Theo loại ngày (thường / nghỉ / lễ)' },
        { value: 'APPROVED', label: 'Theo hệ số trên đơn tăng ca' },
      ],
    },
    { key: 'rateWeekday', label: 'Ngày thường (%)', kind: 'percent', when: { key: 'rateMode', value: 'BY_DAY_TYPE' } },
    { key: 'rateRestDay', label: 'Ngày nghỉ tuần (%)', kind: 'percent', when: { key: 'rateMode', value: 'BY_DAY_TYPE' } },
    { key: 'rateHoliday', label: 'Ngày lễ (%)', kind: 'percent', when: { key: 'rateMode', value: 'BY_DAY_TYPE' } },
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
    { key: 'otPremiumExempt', label: 'Không tính thuế phần tăng ca trả cao hơn giờ thường', kind: 'bool' },
  ],
};

/** Hệ số tăng ca gợi ý theo Bộ luật Lao động (ngày thường 150%, nghỉ tuần 200%, lễ 300%). */
export const OT_RATE_SUGGESTION = { weekday: '150', restDay: '200', holiday: '300' } as const;
const OT_RATE_KEYS = [
  ['rateWeekday', 'weekday'],
  ['rateRestDay', 'restDay'],
  ['rateHoliday', 'holiday'],
] as const;

export interface BracketDraft {
  readonly upTo: string;
  readonly percent: string;
}
export interface TierDraft {
  readonly from: string;
  readonly to: string;
  readonly amounts: readonly string[];
}
export type ParamValue = string | boolean | BracketDraft[] | string[] | TierDraft[];
export type ParamDraft = Record<string, ParamValue>;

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
      return { amount: '', basis: 'WORKDAY_UNITS' };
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
      return {
        basis: 'LATE_TIERED',
        amount: '',
        tiers: [
          { from: '0', to: '10', amounts: ['', ''] },
          { from: '10', to: '30', amounts: ['', ''] },
        ],
        amounts: ['', ''],
      };
    case 'FORMULA':
      return { expression: '' };
    case 'OT_PAY':
      return {
        hourly: 'FROM_SALARY',
        hourlyAmount: '',
        rateMode: 'BY_DAY_TYPE',
        rateWeekday: OT_RATE_SUGGESTION.weekday,
        rateRestDay: OT_RATE_SUGGESTION.restDay,
        rateHoliday: OT_RATE_SUGGESTION.holiday,
      };
    case 'INSURANCE':
      return { percent: '', base: 'BASE_SALARY', baseAmount: '', cap: '' };
    case 'PIT_PROGRESSIVE':
      return {
        personalDeduction: '',
        dependentDeduction: '',
        brackets: [
          { upTo: '', percent: '' },
          { upTo: '', percent: '' },
        ],
        otPremiumExempt: false,
      };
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
  if (line.method === 'OT_PAY') params['rateMode'] = 'APPROVED';
  for (const [key, value] of Object.entries(line.params ?? {})) {
    if (key === 'brackets' && Array.isArray(value))
      params[key] = value.map((b: { upTo?: unknown; percent?: unknown }) => ({ upTo: text(b?.upTo), percent: text(b?.percent) }));
    else if (key === 'tiers' && Array.isArray(value))
      params[key] = value.map((t: { fromMinutes?: unknown; toMinutes?: unknown; amounts?: unknown }) => ({
        from: text(t?.fromMinutes),
        to: text(t?.toMinutes),
        amounts: Array.isArray(t?.amounts) ? (t.amounts as unknown[]).map(text) : [''],
      }));
    else if (key === 'amounts' && Array.isArray(value)) params[key] = value.map(text);
    else if (key === 'rates' && value && typeof value === 'object') {
      params['rateMode'] = 'BY_DAY_TYPE';
      for (const [draftKey, rateKey] of OT_RATE_KEYS) params[draftKey] = text((value as Record<string, unknown>)[rateKey]);
    } else if (key === 'amount' && value === null) params[key] = '';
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
    if (!fieldVisible(field, draft.params)) continue;
    const value = draft.params[field.key];
    if (method === 'OT_PAY' && field.key === 'rateMode') {
      if (value === 'BY_DAY_TYPE')
        params['rates'] = Object.fromEntries(OT_RATE_KEYS.map(([draftKey, rateKey]) => [rateKey, toNumber(draft.params[draftKey])]));
      continue;
    }
    if (method === 'OT_PAY' && field.key.startsWith('rate')) continue;
    if (field.kind === 'steps') params[field.key] = ((value as string[] | undefined) ?? []).map(toNumber);
    else if (field.kind === 'tiers')
      params[field.key] = ((value as TierDraft[] | undefined) ?? []).map((t) => ({
        fromMinutes: toNumber(t.from) ?? 0,
        toMinutes: toNumber(t.to),
        amounts: t.amounts.map(toNumber),
      }));
    else if (field.kind === 'choice' || field.kind === 'payItem') params[field.key] = value;
    else if (field.kind === 'formula') params[field.key] = text(value).replace(/\s+/g, ' ').trim();
    else if (field.kind === 'bool') {
      // Cờ bật thêm (miễn thuế phần tăng ca) chỉ gửi khi bật, giữ nguyên dạng thông số cũ.
      if (field.key === 'otPremiumExempt' && value !== true) continue;
      params[field.key] = value === true;
    }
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
      // Ô chọn luôn có giá trị mặc định (máy chủ cũng tự lấy mặc định khi thiếu).
      if (field.optional || field.kind === 'bool' || field.kind === 'brackets' || field.kind === 'choice') continue;
      if (!fieldVisible(field, line.params)) continue;
      if (field.kind === 'steps' || field.kind === 'tiers') {
        const steps =
          field.kind === 'steps'
            ? ((line.params[field.key] as string[] | undefined) ?? [])
            : ((line.params[field.key] as TierDraft[] | undefined) ?? []).flatMap((t) => t.amounts);
        if (!steps.length || steps.some((v) => !text(v).trim()))
          errors.push(`Khoản "${name ?? `dòng ${index + 1}`}": nhập đủ ${field.label.toLowerCase()}`);
        continue;
      }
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
