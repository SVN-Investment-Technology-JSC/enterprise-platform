/**
 * Chính sách lương chọn sẵn: quy tắc thuần (không đọc DB).
 *
 * - Kiểm tra thông số từng cách tính (`validatePayPolicyLines`), lỗi trả bằng tiếng Việt.
 * - Diễn giải một dòng thành một câu tiếng Việt (`explainPayLine`), ví dụ "500.000 đ × số công hưởng lương".
 * - Gộp dòng theo thứ tự ưu tiên cho một ngày (`resolvePayLines`):
 *   Nhân viên > Chức vụ > Phòng ban (đơn vị gần nhất đi ngược cây) > Nhóm nhân viên > Toàn công ty.
 *   Mức trên chỉ ghi đè khoản nó khai; `method: 'NONE'` bỏ khoản đó.
 * - Chia khoảng ngày thành các đoạn liên tiếp có cùng tập dòng (`splitPaySegments`).
 */
import {
  checkPayFormula,
  explainHrmPayPolicyLine,
  HRM_ATTENDANCE_PENALTY_BASES,
  HRM_PENALTY_MAX_STEPS,
  HRM_PENALTY_MAX_TIERS,
  HRM_PAY_ITEM_CATEGORIES,
  HRM_PAY_POLICY_METHOD_CATEGORY,
  HRM_PAY_POLICY_METHOD_LABELS,
  HRM_PAY_POLICY_METHODS,
  HRM_PAY_POLICY_SCOPE_LABELS,
  HRM_PAY_POLICY_SCOPE_TYPES,
  payFormulaNames,
  type HrmPayItemCategory,
  type HrmPayPolicyLine,
  type HrmPayPolicyMethod,
  type HrmPayPolicyScopeType,
} from '@enterprise-platform/contracts-hrm';

export interface PayItemDef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly category: HrmPayItemCategory;
  readonly taxable: boolean;
  readonly insurable: boolean;
}

/** Dòng đã kiểm tra: chỉ giữ thông số của cách tính, số đã chuẩn hoá. */
export interface PayLine {
  readonly payItemId: string;
  readonly method: HrmPayPolicyMethod;
  readonly params: Readonly<Record<string, unknown>>;
}

export const PAY_POLICY_MAX_LINES = 60;
export const PAY_POLICY_MAX_BRACKETS = 10;
const MAX_MONEY = 9_000_000_000_000;

/** Cách tính một lần cho cả kỳ (không chia đoạn ngày). */
export const MONTHLY_PAY_METHODS: readonly HrmPayPolicyMethod[] = ['INSURANCE', 'PIT_PROGRESSIVE', 'ACTUAL_INPUT', 'ATTENDANCE_PENALTY', 'FORMULA'];

/**
 * Tên biến/thành phần mà mã khoản lương không được trùng: biến hệ thống của bảng lương, khoản tự động,
 * biến GĐ4 và tiền tố dành cho biến sinh ra (tham số dòng, đoạn ngày, số nhập mỗi kỳ, thành phần phụ).
 */
export const PAY_POLICY_RESERVED_NAMES: readonly string[] = [
  'BASE_SALARY',
  'PRORATED_BASE_PAY',
  'SCHEDULED_MINUTES',
  'STANDARD_PERIOD_MINUTES',
  'STANDARD_WORKDAYS',
  'PAID_MINUTES',
  'WORKED_MINUTES',
  'OT_MINUTES',
  'WEIGHTED_OT_MINUTES',
  'OT_COUNTED_MINUTES',
  'NIGHT_MINUTES',
  'OT_EXCESS_MINUTES',
  'NIGHT_REST_DAYS',
  'LATE_MINUTES',
  'EARLY_MINUTES',
  'WORKDAY_UNITS',
  'ADVANCE_DUE',
  'LEAVE_RECOVERY_DUE',
  'MANUAL_EARNINGS',
  'MANUAL_DEDUCTIONS',
  'REGISTERED_DEPENDENT_COUNT',
  'TRIP_ALLOWANCE_AMOUNT',
  // Tiền khen thưởng / kỷ luật của quyết định nhân sự đã áp dụng trong kỳ
  'BONUS_AMOUNT',
  'PENALTY_AMOUNT',
  // Khoản tự động
  'TRIP_ALLOWANCE',
  'ADVANCE_DEDUCTION',
  'NET_PAY',
  'LEAVE_RECOVERY',
  // Biến của GĐ4 (kết nối chấm công)
  'ACTUAL_WORK_MINUTES',
  'PAID_LEAVE_MINUTES',
  'ANNUAL_LEAVE_DAYS',
  'PAID_PERSONAL_LEAVE_DAYS',
  'UNPAID_LEAVE_DAYS',
  'SOCIAL_INSURANCE_LEAVE_DAYS',
  'HOLIDAY_PAID_MINUTES',
  'LATE_TIMES',
  'EARLY_TIMES',
  'ABNORMAL_DAYS',
  'TRIP_DAYS',
  'ABSENCE_PAID_MINUTES',
  'ABSENCE_UNPAID_MINUTES',
  'ABSENCE_AUTHORIZED_MINUTES',
  'ABSENCE_UNAUTHORIZED_MINUTES',
  'ABSENT_UNAUTHORIZED_DAYS',
  'HALF_DAY_ABSENT_TIMES',
  'UNPAID_DAYS_TOTAL',
  'LATE_EARLY_TIMES',
  'LATE_EARLY_EXCESS_TIMES',
  'OT_WEEKDAY_MINUTES',
  'OT_RESTDAY_MINUTES',
  'OT_HOLIDAY_MINUTES',
  'MEAL_DAYS',
];
const RESERVED_PREFIXES = ['L_', 'SEG', 'KPI_', 'INPUT_', 'X_'];

export const PAY_ITEM_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,40}$/;

/** Mã khoản dùng làm tên thành phần công thức: không trùng biến hệ thống, không mang tiền tố/hậu tố dành riêng. */
export function isReservedPayItemCode(code: string): boolean {
  return (
    PAY_POLICY_RESERVED_NAMES.includes(code) ||
    RESERVED_PREFIXES.some((prefix) => code.startsWith(prefix)) ||
    /_S\d+$/.test(code)
  );
}

/** Sinh mã khoản từ tên (bỏ dấu tiếng Việt, viết hoa, nối bằng `_`), tránh mã đã dùng và mã dành riêng. */
export function suggestPayItemCode(name: string, taken: ReadonlySet<string>, preferred?: string): string {
  const base =
    (preferred && PAY_ITEM_CODE_PATTERN.test(preferred) ? preferred : null) ??
    (name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[đĐ]/g, 'D')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 30)
      .replace(/_+$/g, '') || 'KHOAN');
  const start = /^[A-Z]/.test(base) ? base : `K_${base}`.slice(0, 30);
  const free = (code: string) => !taken.has(code) && !isReservedPayItemCode(code) && PAY_ITEM_CODE_PATTERN.test(code);
  if (free(start)) return start;
  // Mã dành riêng hoặc đã dùng: thêm hậu tố số (không dùng dạng _S<n> của đoạn ngày).
  const stem = isReservedPayItemCode(start) ? `K_${start}`.slice(0, 41) : start;
  if (stem !== start && free(stem)) return stem;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${stem.slice(0, 34)}_${n}`;
    if (free(candidate)) return candidate;
  }
  throw new Error('Không sinh được mã khoản lương');
}

// ---- Kiểm tra thông số ----

const fail = (item: string, message: string): never => {
  throw new Error(`Khoản "${item}": ${message}`);
};

function money(value: unknown, item: string, field: string, optional = false): number | null {
  if (optional && (value === undefined || value === null || value === '')) return null;
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_MONEY || Math.round(n * 100) !== n * 100)
    fail(item, `${field} phải là số tiền không âm, tối đa 2 chữ số thập phân`);
  return n as number;
}

function percent(value: unknown, item: string, field: string, max = 100): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > max || Math.round(n * 10_000) !== n * 10_000)
    fail(item, `${field} phải từ 0 đến ${max}, tối đa 4 chữ số thập phân`);
  return n as number;
}

function count(value: unknown, item: string, field: string, integer: boolean): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  if (
    typeof n !== 'number' ||
    !Number.isFinite(n) ||
    n < 0 ||
    n > 100_000 ||
    (integer ? !Number.isInteger(n) : Math.round(n * 100) !== n * 100)
  )
    fail(item, `${field} phải là số không âm${integer ? ' nguyên' : ''}`);
  return n as number;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], item: string, field: string, fallback?: T): T {
  if ((value === undefined || value === null) && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !allowed.includes(value as T))
    fail(item, `${field} không hợp lệ (chọn ${allowed.join(', ')})`);
  return value as T;
}

function validateParams(
  line: { method: HrmPayPolicyMethod; params: Record<string, unknown>; payItemId: string },
  item: PayItemDef,
  items: ReadonlyMap<string, PayItemDef>,
): Record<string, unknown> {
  const p = line.params;
  const name = item.name;
  switch (line.method) {
    case 'NONE':
      return {};
    case 'SALARY_PROFILE':
      return { prorate: oneOf(p['prorate'], ['WORKED', 'NONE'], name, 'Cách tính theo công', 'WORKED') };
    case 'FIXED_MONTHLY':
      return {
        amount: money(p['amount'], name, 'Số tiền'),
        prorate: oneOf(p['prorate'], ['NONE', 'WORKED'], name, 'Cách tính theo công', 'NONE'),
      };
    case 'PER_WORKDAY':
      return {
        amount: money(p['amount'], name, 'Số tiền'),
        basis: oneOf(p['basis'], ['WORKDAY_UNITS', 'MEAL_DAYS'], name, 'Tính theo', 'WORKDAY_UNITS'),
      };
    case 'KPI':
      return { amount: money(p['amount'], name, 'Số tiền') };
    case 'PER_HOUR':
      return {
        amount: money(p['amount'], name, 'Đơn giá giờ'),
        basis: oneOf(p['basis'], ['PAID', 'ACTUAL'], name, 'Loại giờ', 'PAID'),
      };
    case 'PERCENT': {
      const base = p['base'];
      if (base !== 'BASE_SALARY') {
        if (typeof base !== 'string' || !items.has(base)) fail(name, 'chọn khoản làm cơ sở tính tỷ lệ');
        if (base === line.payItemId) fail(name, 'không lấy tỷ lệ trên chính khoản này');
      }
      return { percent: percent(p['percent'], name, 'Tỷ lệ (%)', 1000), base };
    }
    case 'ATTENDANCE_RULE': {
      const params = {
        amount: money(p['amount'], name, 'Số tiền'),
        maxLateTimes: count(p['maxLateTimes'], name, 'Số lần đi muộn tối đa', true),
        maxLateMinutes: count(p['maxLateMinutes'], name, 'Số phút đi muộn tối đa', true),
        maxUnpaidLeaveDays: count(p['maxUnpaidLeaveDays'], name, 'Số ngày nghỉ không lương tối đa', false),
        minWorkdays: count(p['minWorkdays'], name, 'Số công tối thiểu', false),
        prorate: oneOf(p['prorate'], ['NONE', 'WORKED'], name, 'Cách tính theo công', 'NONE'),
      };
      if (
        params.maxLateTimes === null &&
        params.maxLateMinutes === null &&
        params.maxUnpaidLeaveDays === null &&
        params.minWorkdays === null
      )
        fail(name, 'cần ít nhất một điều kiện chấm công');
      return params;
    }
    case 'ATTENDANCE_PENALTY': {
      const basis = oneOf(p['basis'], [...HRM_ATTENDANCE_PENALTY_BASES], name, 'Tính trừ theo', 'LATE_EARLY_EXCESS_TIMES');
      const steps = (values: unknown, label: string): number[] => {
        if (!Array.isArray(values) || !values.length || values.length > HRM_PENALTY_MAX_STEPS)
          fail(name, `${label}: nhập từ 1 đến ${HRM_PENALTY_MAX_STEPS} mức tiền (lần 1, lần 2, …)`);
        return (values as unknown[]).map((v, i) => money(v, name, `${label} lần ${i + 1}`) as number);
      };
      if (basis === 'LATE_TIERED') {
        const tiers = p['tiers'];
        if (!Array.isArray(tiers) || !tiers.length || tiers.length > HRM_PENALTY_MAX_TIERS)
          fail(name, `cần từ 1 đến ${HRM_PENALTY_MAX_TIERS} khung phút đi muộn`);
        let previous = -1;
        const normalized = (tiers as unknown[]).map((raw, index) => {
          const t = (raw ?? {}) as Record<string, unknown>;
          const from = count(t['fromMinutes'], name, `Khung ${index + 1}: từ phút`, true) ?? 0;
          const to = count(t['toMinutes'], name, `Khung ${index + 1}: đến phút`, true);
          if (to !== null && to <= from) fail(name, `khung ${index + 1}: "đến phút" phải lớn hơn "từ phút"`);
          if (from < previous) fail(name, `khung ${index + 1} chồng lên khung trước`);
          if (to === null && index !== (tiers as unknown[]).length - 1) fail(name, 'chỉ khung cuối được để trống "đến phút"');
          previous = to ?? Number.MAX_SAFE_INTEGER;
          return { fromMinutes: from, toMinutes: to, amounts: steps(t['amounts'], `Khung ${index + 1}`) };
        });
        return { basis, amount: null, tiers: normalized };
      }
      if (basis === 'MISSING_PUNCH_TIERED') return { basis, amount: null, amounts: steps(p['amounts'], 'Quên chấm công') };
      return { amount: money(p['amount'], name, 'Số tiền trừ'), basis };
    }
    case 'FORMULA': {
      const expression = typeof p['expression'] === 'string' ? p['expression'].replace(/\s+/g, ' ').trim() : '';
      // Gọi được các khoản lương khác bằng mã (trừ chính khoản này); tên biến hệ thống đã có trong danh mục.
      const others = [...items.values()].filter((other) => other.id !== line.payItemId).map((other) => other.code);
      if (payFormulaNames(expression).includes(item.code)) fail(name, 'công thức không được tự gọi chính khoản này');
      const error = checkPayFormula(expression, others);
      if (error) fail(name, error.charAt(0).toLowerCase() + error.slice(1));
      return { expression };
    }
    case 'ACTUAL_INPUT':
      if (p['required'] !== undefined && typeof p['required'] !== 'boolean')
        fail(name, 'ô "Bắt buộc nhập" phải là có hoặc không');
      return { required: p['required'] === true };
    case 'OT_PAY': {
      const hourly = oneOf(p['hourly'], ['FROM_SALARY', 'FIXED'], name, 'Đơn giá giờ', 'FROM_SALARY');
      const raw = p['rates'];
      let rates: { weekday: number; restDay: number; holiday: number } | null = null;
      if (raw !== undefined && raw !== null) {
        const r = raw as Record<string, unknown>;
        rates = {
          weekday: percent(r['weekday'], name, 'Hệ số ngày thường (%)', 1000),
          restDay: percent(r['restDay'], name, 'Hệ số ngày nghỉ (%)', 1000),
          holiday: percent(r['holiday'], name, 'Hệ số ngày lễ (%)', 1000),
        };
      }
      return {
        hourly,
        hourlyAmount: hourly === 'FIXED' ? money(p['hourlyAmount'], name, 'Đơn giá giờ') : null,
        ...(rates ? { rates } : {}),
      };
    }
    case 'INSURANCE': {
      const base = oneOf(p['base'], ['BASE_SALARY', 'FIXED'], name, 'Mức đóng', 'BASE_SALARY');
      const baseAmount = base === 'FIXED' ? money(p['baseAmount'], name, 'Mức đóng cố định') : null;
      const cap = money(p['cap'], name, 'Trần mức đóng', true);
      if (cap === 0) fail(name, 'trần mức đóng phải lớn hơn 0 hoặc bỏ trống');
      return { percent: percent(p['percent'], name, 'Tỷ lệ đóng (%)'), base, baseAmount, cap };
    }
    case 'PIT_PROGRESSIVE': {
      const brackets = p['brackets'];
      if (!Array.isArray(brackets) || !brackets.length || brackets.length > PAY_POLICY_MAX_BRACKETS)
        fail(name, `biểu thuế cần từ 1 đến ${PAY_POLICY_MAX_BRACKETS} bậc`);
      let previous = 0;
      const normalized = (brackets as unknown[]).map((raw, index) => {
        const bracket = (raw ?? {}) as Record<string, unknown>;
        const last = index === (brackets as unknown[]).length - 1;
        const upTo = last ? money(bracket['upTo'], name, `Cận trên bậc ${index + 1}`, true) : money(bracket['upTo'], name, `Cận trên bậc ${index + 1}`);
        if (last && upTo !== null) fail(name, 'bậc cuối của biểu thuế để trống cận trên');
        if (upTo !== null && upTo <= previous) fail(name, `cận trên bậc ${index + 1} phải lớn hơn bậc trước`);
        if (upTo !== null) previous = upTo;
        return { upTo, percent: percent(bracket['percent'], name, `Thuế suất bậc ${index + 1} (%)`) };
      });
      if (p['otPremiumExempt'] !== undefined && typeof p['otPremiumExempt'] !== 'boolean')
        fail(name, 'ô "Miễn thuế phần tăng ca trả cao hơn" phải là có hoặc không');
      return {
        personalDeduction: money(p['personalDeduction'], name, 'Giảm trừ bản thân'),
        dependentDeduction: money(p['dependentDeduction'], name, 'Giảm trừ mỗi người phụ thuộc'),
        brackets: normalized,
        ...(p['otPremiumExempt'] === true ? { otPremiumExempt: true } : {}),
      };
    }
  }
}

/**
 * Kiểm tra và chuẩn hoá các dòng của một phiên bản chính sách. `items`: các khoản lương của tenant (id → khoản).
 * Ném Error có thông báo tiếng Việt; tầng trên đổi thành 400.
 */
export function validatePayPolicyLines(lines: unknown, items: ReadonlyMap<string, PayItemDef>): PayLine[] {
  if (!Array.isArray(lines)) throw new Error('Danh sách khoản của chính sách không hợp lệ');
  if (lines.length > PAY_POLICY_MAX_LINES) throw new Error(`Một chính sách tối đa ${PAY_POLICY_MAX_LINES} khoản`);
  const seen = new Set<string>();
  const result = lines.map((raw, index) => {
    const line = (raw ?? {}) as Record<string, unknown>;
    const payItemId = line['payItemId'];
    if (typeof payItemId !== 'string' || !items.has(payItemId)) throw new Error(`Dòng ${index + 1}: chọn khoản lương`);
    const item = items.get(payItemId)!;
    if (seen.has(payItemId)) throw new Error(`Khoản "${item.name}" được khai hai lần trong cùng chính sách`);
    seen.add(payItemId);
    const method = line['method'];
    if (typeof method !== 'string' || !HRM_PAY_POLICY_METHODS.includes(method as HrmPayPolicyMethod))
      throw new Error(`Khoản "${item.name}": chọn cách tính`);
    const required = HRM_PAY_POLICY_METHOD_CATEGORY[method as HrmPayPolicyMethod];
    if (required && item.category !== required)
      throw new Error(
        `Khoản "${item.name}": cách tính "${HRM_PAY_POLICY_METHOD_LABELS[method as HrmPayPolicyMethod]}" chỉ dùng cho khoản loại ${required === 'INSURANCE' ? 'bảo hiểm' : required === 'TAX' ? 'thuế' : 'tăng ca'}`,
      );
    const params = line['params'];
    if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params)))
      throw new Error(`Khoản "${item.name}": thông số không hợp lệ`);
    return {
      payItemId,
      method: method as HrmPayPolicyMethod,
      params: validateParams(
        { payItemId, method: method as HrmPayPolicyMethod, params: (params ?? {}) as Record<string, unknown> },
        item,
        items,
      ),
    };
  });
  if (result.filter((line) => line.method === 'PIT_PROGRESSIVE').length > 1)
    throw new Error('Một chính sách chỉ có một khoản thuế TNCN lũy tiến');
  return result;
}

export function isPayItemCategory(value: unknown): value is HrmPayItemCategory {
  return typeof value === 'string' && HRM_PAY_ITEM_CATEGORIES.includes(value as HrmPayItemCategory);
}

// ---- Diễn giải ----

/** Một câu tiếng Việt mô tả cách tính của dòng (dùng chung với giao diện, xem contracts). */
export function explainPayLine(
  line: HrmPayPolicyLine | PayLine,
  items?: ReadonlyMap<string, Pick<PayItemDef, 'name'> & Partial<Pick<PayItemDef, 'code'>>>,
): string {
  const byCode = items ? new Map([...items.values()].map((item) => [item.code, item.name])) : undefined;
  return explainHrmPayPolicyLine(
    line as HrmPayPolicyLine,
    (id) => items?.get(id)?.name,
    (code) => byCode?.get(code),
  );
}

// ---- Gộp theo thứ tự ưu tiên ----

export interface PayPolicyVersionFacts {
  readonly id: string;
  readonly versionNo: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly lines: readonly PayLine[];
}

/** Một phân công ứng viên của nhân viên, kèm các phiên bản của chính sách được phân công. */
export interface PayAssignmentCandidate {
  readonly assignmentId: string;
  readonly policyId: string;
  readonly policyName: string;
  readonly scopeType: HrmPayPolicyScopeType;
  readonly scopeRef: string | null;
  readonly scopeLabel: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  /** Chỉ dùng cho UNIT: 0 = đơn vị trực tiếp của vị trí chính, 1 = đơn vị cha, ... */
  readonly depth?: number;
  readonly versions: readonly PayPolicyVersionFacts[];
}

/**
 * Ứng viên theo mức. Phân công UNIT/POSITION/GROUP phải đã lọc đúng đối tượng của nhân viên TẠI NGÀY xét
 * (bên gọi lọc theo ngày: chức vụ chính, chuỗi đơn vị cha, nhóm đang là thành viên); hàm này lọc theo ngày hiệu lực
 * của phân công và phiên bản.
 */
export type PayAssignmentsByLevel = Partial<Record<HrmPayPolicyScopeType, readonly PayAssignmentCandidate[]>>;

export interface PayLineSource {
  readonly scopeType: HrmPayPolicyScopeType;
  readonly scopeLabel: string;
  readonly assignmentId: string;
  readonly policyId: string;
  readonly policyName: string;
  readonly versionId: string;
  readonly versionNo: number;
}

export interface ResolvedPayLine extends PayLine {
  readonly source: PayLineSource;
}

export interface ResolvedPayLines {
  /** Khoản áp dụng (đã bỏ `NONE`), theo thứ tự xuất hiện từ mức ưu tiên cao xuống thấp. */
  readonly lines: readonly ResolvedPayLine[];
  /** Khoản bị bỏ bằng "Không áp dụng". */
  readonly excluded: readonly ResolvedPayLine[];
  /** Hai phân công cùng mức (vd hai nhóm) cùng khai một khoản: không tự đoán, bên gọi phải báo lỗi/cảnh báo. */
  readonly conflicts: readonly string[];
}

const covers = (from: string, to: string | null, date: string) => from <= date && (to === null || to >= date);

/** Dòng chính sách áp dụng cho một ngày, mỗi khoản lấy từ mức cụ thể nhất có khai khoản đó. */
export function resolvePayLines(
  assignmentsByLevel: PayAssignmentsByLevel,
  date: string,
  items?: ReadonlyMap<string, Pick<PayItemDef, 'name'>>,
): ResolvedPayLines {
  const decided = new Map<string, ResolvedPayLine>();
  const conflicts: string[] = [];
  for (const level of HRM_PAY_POLICY_SCOPE_TYPES) {
    let active = (assignmentsByLevel[level] ?? [])
      .filter((a) => covers(a.effectiveFrom, a.effectiveTo, date))
      .map((a) => ({ a, version: a.versions.find((v) => covers(v.effectiveFrom, v.effectiveTo, date)) }))
      .filter((x): x is { a: PayAssignmentCandidate; version: PayPolicyVersionFacts } => Boolean(x.version));
    if (level === 'UNIT' && active.length) {
      // Đơn vị gần nhất có phân công: chỉ lấy độ sâu nhỏ nhất.
      const nearest = Math.min(...active.map((x) => x.a.depth ?? 0));
      active = active.filter((x) => (x.a.depth ?? 0) === nearest);
    }
    active.sort(
      (x, y) => x.a.effectiveFrom.localeCompare(y.a.effectiveFrom) || x.a.assignmentId.localeCompare(y.a.assignmentId),
    );
    const levelLines = new Map<string, ResolvedPayLine>();
    for (const { a, version } of active)
      for (const line of version.lines) {
        if (decided.has(line.payItemId)) continue;
        const existing = levelLines.get(line.payItemId);
        if (existing) {
          if (existing.source.assignmentId !== a.assignmentId)
            conflicts.push(
              `Khoản "${items?.get(line.payItemId)?.name ?? line.payItemId}" được khai ở cả "${existing.source.scopeLabel}" và "${a.scopeLabel}" (cùng mức ${HRM_PAY_POLICY_SCOPE_LABELS[level]}) ngày ${date}`,
            );
          continue;
        }
        levelLines.set(line.payItemId, {
          ...line,
          source: {
            scopeType: level,
            scopeLabel: a.scopeLabel,
            assignmentId: a.assignmentId,
            policyId: a.policyId,
            policyName: a.policyName,
            versionId: version.id,
            versionNo: version.versionNo,
          },
        });
      }
    for (const [id, line] of levelLines) decided.set(id, line);
  }
  const all = [...decided.values()];
  return {
    lines: all.filter((l) => l.method !== 'NONE'),
    excluded: all.filter((l) => l.method === 'NONE'),
    conflicts,
  };
}

/** Khoá so sánh hai ngày có cùng tập dòng (cùng khoản, cách tính, thông số và nguồn). */
export function payLinesKey(lines: readonly ResolvedPayLine[]): string {
  return JSON.stringify(
    [...lines]
      .sort((a, b) => a.payItemId.localeCompare(b.payItemId))
      .map((l) => [l.payItemId, l.method, l.params, l.source.versionId, l.source.assignmentId]),
  );
}

// ---- Ngày và đoạn ----

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function eachDate(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to && dates.length < 400; d = addDays(d, 1)) dates.push(d);
  return dates;
}

/** Tháng `YYYY-MM` → ngày đầu, ngày cuối. */
export function monthRange(month: string): { from: string; to: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Tháng không hợp lệ (YYYY-MM)');
  const from = `${month}-01`;
  const next = new Date(`${from}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { from, to: addDays(next.toISOString().slice(0, 10), -1) };
}

export interface PaySegment<T> {
  readonly from: string;
  readonly to: string;
  readonly value: T;
}

/** Gom các ngày liên tiếp có cùng khoá thành đoạn; ngày bỏ trống (không có trong danh sách) cắt đoạn. */
export function splitPaySegments<T>(days: readonly { date: string; key: string; value: T }[]): PaySegment<T>[] {
  const segments: { from: string; to: string; key: string; value: T }[] = [];
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = segments[segments.length - 1];
    if (last && last.key === day.key && addDays(last.to, 1) === day.date) last.to = day.date;
    else segments.push({ from: day.date, to: day.date, key: day.key, value: day.value });
  }
  return segments.map(({ from, to, value }) => ({ from, to, value }));
}

/** Hai khoảng ngày (to null = không thời hạn) có giao nhau không. */
export function rangesOverlap(aFrom: string, aTo: string | null, bFrom: string, bTo: string | null): boolean {
  return (bTo === null || aFrom <= bTo) && (aTo === null || bFrom <= aTo);
}

// ---- Đoạn ngày của một nhân viên ----

/** Vị trí của nhân viên theo phân công Core (chỉ đọc), đã sắp theo ưu tiên: vị trí chính trước, tạo sớm trước. */
export interface EmployeePositionFact {
  readonly nodeId: string;
  readonly name: string;
  /** true: nút là chức vụ (category='position'), đơn vị là nút cha; false: phân công thẳng vào đơn vị. */
  readonly isPosition: boolean;
  readonly parentId: string | null;
  readonly isPrimary: boolean;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

export interface OrgUnitFact {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
}

export interface EmployeePayFacts {
  readonly employeeId: string;
  readonly positions: readonly EmployeePositionFact[];
  /** Đơn vị và mọi đơn vị cha (id → đơn vị). */
  readonly units: ReadonlyMap<string, OrgUnitFact>;
  /** Lần là thành viên nhóm nhân viên. */
  readonly groups: readonly { groupId: string; effectiveFrom: string; effectiveTo: string | null }[];
  /** Mọi phân công ACTIVE có thể áp cho nhân viên (mọi mức); hàm lọc theo đối tượng tại từng ngày. */
  readonly assignments: readonly PayAssignmentCandidate[];
}

export interface EmployeePaySegmentValue extends ResolvedPayLines {
  readonly positionId: string | null;
  readonly positionName: string | null;
  readonly unitId: string | null;
  readonly unitName: string | null;
}

/** Vị trí chính tại ngày (vị trí chính trước, rồi theo thứ tự đã sắp), giống cách tra ca theo đơn vị. */
export function positionOnDate(positions: readonly EmployeePositionFact[], date: string): EmployeePositionFact | null {
  return (
    [...positions]
      .filter((p) => (p.startDate === null || p.startDate <= date) && (p.endDate === null || p.endDate >= date))
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))[0] ?? null
  );
}

/** Chuỗi đơn vị từ đơn vị trực tiếp đi lên gốc (độ sâu 0, 1, ...). */
export function unitChain(units: ReadonlyMap<string, OrgUnitFact>, unitId: string | null): { id: string; depth: number }[] {
  const chain: { id: string; depth: number }[] = [];
  const seen = new Set<string>();
  for (let id = unitId; id && !seen.has(id) && chain.length < 30; id = units.get(id)?.parentId ?? null) {
    seen.add(id);
    chain.push({ id, depth: chain.length });
  }
  return chain;
}

/** Ứng viên theo mức của nhân viên tại một ngày. */
export function candidatesOnDate(facts: EmployeePayFacts, date: string): {
  levels: PayAssignmentsByLevel;
  position: EmployeePositionFact | null;
  unitId: string | null;
} {
  const position = positionOnDate(facts.positions, date);
  const unitId = position ? (position.isPosition ? position.parentId : position.nodeId) : null;
  const chain = new Map(unitChain(facts.units, unitId).map((u) => [u.id, u.depth]));
  const groups = new Set(
    facts.groups.filter((g) => covers(g.effectiveFrom, g.effectiveTo, date)).map((g) => g.groupId),
  );
  const levels: Record<HrmPayPolicyScopeType, PayAssignmentCandidate[]> = {
    EMPLOYEE: [],
    POSITION: [],
    UNIT: [],
    GROUP: [],
    COMPANY: [],
  };
  for (const a of facts.assignments) {
    if (a.scopeType === 'COMPANY') levels.COMPANY.push(a);
    else if (a.scopeType === 'EMPLOYEE' && a.scopeRef === facts.employeeId) levels.EMPLOYEE.push(a);
    else if (a.scopeType === 'GROUP' && a.scopeRef && groups.has(a.scopeRef)) levels.GROUP.push(a);
    else if (a.scopeType === 'POSITION' && position?.isPosition && a.scopeRef === position.nodeId) levels.POSITION.push(a);
    else if (a.scopeType === 'UNIT' && a.scopeRef && chain.has(a.scopeRef))
      levels.UNIT.push({ ...a, depth: chain.get(a.scopeRef)! });
  }
  return { levels, position, unitId };
}

/**
 * Chia khoảng ngày của một nhân viên thành các đoạn liên tiếp có cùng tập dòng chính sách, cùng chức vụ và đơn vị.
 * Ngày không có khoản nào vẫn thành đoạn (lines rỗng) để bên gọi báo "thiếu chính sách".
 */
export function resolveEmployeePaySegments(
  facts: EmployeePayFacts,
  from: string,
  to: string,
  items?: ReadonlyMap<string, Pick<PayItemDef, 'name'>>,
): PaySegment<EmployeePaySegmentValue>[] {
  const days = eachDate(from, to).map((date) => {
    const { levels, position, unitId } = candidatesOnDate(facts, date);
    const resolved = resolvePayLines(levels, date, items);
    const value: EmployeePaySegmentValue = {
      ...resolved,
      positionId: position?.isPosition ? position.nodeId : null,
      positionName: position?.isPosition ? position.name : null,
      unitId,
      unitName: unitId ? (facts.units.get(unitId)?.name ?? null) : null,
    };
    return {
      date,
      key: `${payLinesKey(resolved.lines)}|${payLinesKey(resolved.excluded)}|${value.positionId}|${unitId}|${resolved.conflicts.length}`,
      value,
    };
  });
  return splitPaySegments(days);
}
