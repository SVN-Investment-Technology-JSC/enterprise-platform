/**
 * Dịch dòng chính sách lương chọn sẵn thành thành phần công thức `{code, type, name, formula}` cho `evaluatePayroll`
 * (domain/payroll-formula.ts). Một bộ máy tính, một nơi lưu kết quả: công thức sinh ra được lưu trong snapshot.
 *
 * Quy ước tên (mã khoản đã được chặn trùng các tên này, xem `isReservedPayItemCode`):
 * - `<CODE>`            khoản tổng của kỳ (lưu thành payroll_items).
 * - `<CODE>_S<k>`       phần của đoạn ngày thứ k, chỉ có khi kỳ chia từ 2 đoạn trở lên; loại `INFO` (không cộng vào tổng,
 *                       không lưu thành payroll_items, chỉ để truy xuất trong snapshot). Khoản tổng = tổng các đoạn.
 * - `L_<CODE>[_S<k>]_<THAM_SỐ>`  tham số của dòng (vd `L_LUNCH_S1_AMOUNT`), trả trong `paramInputs`.
 * - `SEG<k>_<BIẾN>`     số liệu công/lương của đoạn k (vd `SEG1_PAID_MINUTES`), bên gọi cấp bằng `buildSegmentInputs`.
 * - `KPI_<CODE>`, `INPUT_<CODE>`  số nhập mỗi kỳ (%KPI, số tiền thực tế), liệt kê trong `variableInputs`.
 * - `X_...`             thành phần phụ loại `INFO` (vd `X_TAXABLE_INCOME` thu nhập tính thuế).
 *
 * Khoản thu nhập tính riêng từng đoạn; khấu trừ tháng (INSURANCE, PIT_PROGRESSIVE) và số nhập thực tế tính một lần cho
 * cả kỳ theo dòng của đoạn cuối có khai khoản đó. Khoản tự động: công tác phí, thu hồi tạm ứng, thực lĩnh `NET_PAY`.
 * Thực lĩnh = Σ thu nhập + MANUAL_EARNINGS − Σ khấu trừ − MANUAL_DEDUCTIONS, đúng ràng buộc NET của
 * `calculatePayroll` (chỉ cộng thành phần khác `INFO`).
 *
 * Đã nối vào `calculatePayroll` (GĐ4): tenant có phân công chính sách ACTIVE thì mọi nhân viên tính qua
 * `calculatePolicyEmployee` (infrastructure/hrm-payroll-policy-calculation.ts), bước Kiểm tra dùng `preparePolicyEmployee`.
 * Biến công dùng cho ATTENDANCE_RULE (`LATE_TIMES`, `UNPAID_LEAVE_DAYS`) liệt kê trong `pendingInputs`; giá trị lấy từ bảng
 * công đã khoá (`payrollTimesheetInputs`), không tính lại công.
 */
import type { HrmPayItemCategory } from '@enterprise-platform/contracts-hrm';
import type { PayrollComponent } from './payroll-formula.js';
import type { TieredPenaltyParams } from './attendance-penalty-tiers.js';
import {
  explainPayLine,
  isReservedPayItemCode,
  MONTHLY_PAY_METHODS,
  PAY_ITEM_CODE_PATTERN,
  type PayItemDef,
  type PayLine,
  type PayLineSource,
} from './pay-policy.js';

/** Loại thành phần nội bộ: không cộng vào tổng, không lưu thành payroll_items (chỉ trong snapshot). */
export const PAY_POLICY_INFO_TYPE = 'INFO';
export const PAY_POLICY_CALCULATION_VERSION = 'HRM_POLICY_V1';
export const TAXABLE_INCOME_CODE = 'X_TAXABLE_INCOME';
export const MAX_PAYROLL_COMPONENTS = 100;

/** Biến hệ thống ĐANG CÓ (payrollSystemInputs của hrm-payroll-calculation.ts) mà compiler dùng. */
export const PAY_POLICY_SYSTEM_INPUTS = [
  'BASE_SALARY',
  'SCHEDULED_MINUTES',
  'STANDARD_PERIOD_MINUTES',
  'OT_MINUTES',
  'OT_COUNTED_MINUTES',
  'LATE_MINUTES',
  'WORKDAY_UNITS',
  'REGISTERED_DEPENDENT_COUNT',
  'TRIP_ALLOWANCE_AMOUNT',
  'ADVANCE_DUE',
  'MANUAL_EARNINGS',
  'MANUAL_DEDUCTIONS',
] as const;

/**
 * Biến mới của GĐ4 (kết nối chấm công) mà ATTENDANCE_RULE dùng. GĐ3 chỉ khai tên và đơn vị; GĐ4 tính từ dòng
 * `timesheets` của kỳ đã khoá và đơn nghỉ đã duyệt.
 */
export const PAY_POLICY_PENDING_INPUTS = {
  LATE_TIMES: 'Số lần đi muộn trong kỳ (lần)',
  UNPAID_LEAVE_DAYS: 'Số ngày nghỉ không lương trong kỳ (ngày)',
} as const;
export type PayPolicyPendingInput = keyof typeof PAY_POLICY_PENDING_INPUTS;

/** Số liệu của một đoạn ngày; mọi số chỉ tính trong các ngày của đoạn. */
export interface PaySegmentFacts {
  /** Phút hưởng lương (`timesheets.paid_minutes`, đã gồm nghỉ có lương; không cộng thêm ngày nghỉ có lương). */
  readonly paidMinutes: number;
  /** Công hưởng lương (`timesheets.workday_units`). */
  readonly workdayUnits: number;
  /** Phút theo ca (`timesheets.scheduled_minutes`). */
  readonly scheduledMinutes: number;
  /** Phút làm thực tế (`timesheets.worked_minutes`). */
  readonly workedMinutes: number;
  /** Phút tăng ca đã nhân hệ số (`calculation_snapshot.weightedOtMinutes`). */
  readonly weightedOtMinutes: number;
  /** Mức lương tháng trong hồ sơ lương hiệu lực của đoạn. */
  readonly baseSalary: number;
  /** Phút tăng ca thực tế (chưa nhân hệ số), tổng và tách theo loại ngày (thường / nghỉ tuần / lễ). */
  readonly otMinutes?: number;
  readonly otWeekdayMinutes?: number;
  readonly otRestdayMinutes?: number;
  readonly otHolidayMinutes?: number;
  /** Số ngày được tính cơm ca của đoạn. */
  readonly mealDays?: number;
}

export const SEGMENT_INPUT_FIELDS: Readonly<Record<keyof PaySegmentFacts, string>> = {
  paidMinutes: 'PAID_MINUTES',
  workdayUnits: 'WORKDAY_UNITS',
  scheduledMinutes: 'SCHEDULED_MINUTES',
  workedMinutes: 'WORKED_MINUTES',
  weightedOtMinutes: 'WEIGHTED_OT_MINUTES',
  baseSalary: 'BASE_SALARY',
  otMinutes: 'OT_MINUTES',
  otWeekdayMinutes: 'OT_WEEKDAY_MINUTES',
  otRestdayMinutes: 'OT_RESTDAY_MINUTES',
  otHolidayMinutes: 'OT_HOLIDAY_MINUTES',
  mealDays: 'MEAL_DAYS',
};

/** `SEG<k>_<BIẾN>` cho từng đoạn (k từ 1), làm tròn 2 chữ số như các biến hệ thống. */
export function buildSegmentInputs(segments: readonly PaySegmentFacts[]): Record<string, number> {
  const inputs: Record<string, number> = {};
  segments.forEach((facts, index) => {
    for (const [field, name] of Object.entries(SEGMENT_INPUT_FIELDS))
      inputs[`SEG${index + 1}_${name}`] = Math.round(Number(facts[field as keyof PaySegmentFacts] || 0) * 100) / 100;
  });
  return inputs;
}

export interface PayCompileLine extends PayLine {
  readonly source?: PayLineSource;
}

export interface PayCompileSegment {
  readonly from: string;
  readonly to: string;
  /** Dòng đã gộp theo ưu tiên của đoạn (dòng `NONE` bị bỏ qua). */
  readonly lines: readonly PayCompileLine[];
}

export interface PayCompileInput {
  readonly items: readonly PayItemDef[];
  /** Các đoạn liên tiếp của kỳ, theo thứ tự ngày. */
  readonly segments: readonly PayCompileSegment[];
  /** Tổng công tác phí của kỳ; > 0 thì thêm khoản tự động. Bỏ trống: luôn thêm. */
  readonly tripAllowanceAmount?: number;
  /** Số thu hồi tạm ứng của kỳ; > 0 thì thêm khoản tự động. Bỏ trống: luôn thêm. */
  readonly advanceDue?: number;
}

export type CompiledRole = 'SEGMENT' | 'LINE' | 'HELPER' | 'AUTO' | 'NET';

export interface CompiledPayComponent extends PayrollComponent {
  readonly role: CompiledRole;
  readonly payItemId?: string;
  /** Đoạn (từ 1) của thành phần SEGMENT. */
  readonly segment?: number;
  readonly explanation: string;
  /** Nguồn phân công/phiên bản của dòng (khoản tổng: một nguồn mỗi đoạn có khai). */
  readonly sources?: readonly (PayLineSource & { segment: number })[];
}

export interface PayVariableInput {
  readonly name: string;
  readonly kind: 'KPI' | 'ACTUAL';
  readonly payItemId: string;
  readonly payItemName: string;
  /** KPI luôn bắt buộc; ACTUAL theo thông số `required`. Thiếu biến bắt buộc thì báo lỗi, không tự lấy số. */
  readonly required: boolean;
}

/** Số bên tính lương phải tính từ các ngày của bảng công (khoản trừ theo bậc số lần), cấp vào biến `name`. */
export interface PayComputedInput {
  readonly name: string;
  readonly payItemId: string;
  readonly payItemName: string;
  readonly params: TieredPenaltyParams;
}

export interface PayCompileResult {
  readonly components: CompiledPayComponent[];
  /** Tham số dòng thành biến (truy xuất được trong snapshot). */
  readonly paramInputs: Record<string, number>;
  /** Biến hệ thống đang có được dùng. */
  readonly systemInputs: readonly string[];
  /** Biến `SEG<k>_*` được dùng. */
  readonly segmentInputs: readonly string[];
  /** Biến GĐ4 được dùng (giá trị do GĐ4 cấp). */
  readonly pendingInputs: readonly PayPolicyPendingInput[];
  /** Số nhập mỗi kỳ (%KPI, số tiền thực tế). */
  readonly variableInputs: readonly PayVariableInput[];
  /** Số tính từ ngày công (trừ theo bậc số lần); bên gọi tính bằng `tieredPenalty` rồi cấp vào input. */
  readonly computedInputs: readonly PayComputedInput[];
  /** Mã thành phần thu nhập tính thuế (ghi vào payroll_employee_totals.taxable_income), null nếu không có thuế. */
  readonly taxableIncomeCode: string | null;
}

const CATEGORY_TYPE: Readonly<Record<HrmPayItemCategory, string>> = {
  EARNING: 'EARNING',
  ALLOWANCE: 'ALLOWANCE',
  OVERTIME: 'OVERTIME',
  INSURANCE: 'STATUTORY_DEDUCTION',
  TAX: 'TAX_DEDUCTION',
  DEDUCTION: 'OTHER_DEDUCTION',
};
const EARNING_CATEGORIES: readonly HrmPayItemCategory[] = ['EARNING', 'ALLOWANCE', 'OVERTIME'];

export function payItemComponentType(category: HrmPayItemCategory): string {
  return CATEGORY_TYPE[category];
}

/** Số → chữ cho engine (tối đa 6 chữ số thập phân, không dạng mũ). */
function literal(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function compilePayPolicy(input: PayCompileInput): PayCompileResult {
  const items = new Map(input.items.map((item) => [item.id, item]));
  const n = input.segments.length;
  if (!n) throw new Error('Kỳ lương không có đoạn ngày nào để áp chính sách');
  for (const item of input.items)
    if (!PAY_ITEM_CODE_PATTERN.test(item.code) || isReservedPayItemCode(item.code))
      throw new Error(`Mã khoản lương không hợp lệ hoặc trùng tên dành riêng: ${item.code}`);

  const components: CompiledPayComponent[] = [];
  const params: Record<string, number> = {};
  const used = new Set<string>();
  const pending = new Set<PayPolicyPendingInput>();
  const variables: PayVariableInput[] = [];
  const computed: PayComputedInput[] = [];
  /** Phần tiền tăng ca được miễn thuế (trả cao hơn giờ thường), theo mã khoản tăng ca: các đoạn cộng lại. */
  const otTaxFree = new Map<string, string[]>();
  const ref = (name: string) => (used.add(name), name);
  const param = (name: string, value: unknown) => {
    params[name] = literal(Number(value ?? 0));
    return name;
  };
  const itemOf = (id: string) => {
    const item = items.get(id);
    if (!item) throw new Error(`Chính sách dùng khoản lương không còn tồn tại (${id})`);
    return item;
  };

  // Dòng theo khoản: segment k (1..n) → dòng của khoản trong đoạn đó.
  const byItem = new Map<string, Map<number, PayCompileLine>>();
  input.segments.forEach((segment, index) => {
    for (const line of segment.lines) {
      if (line.method === 'NONE') continue;
      itemOf(line.payItemId);
      const map = byItem.get(line.payItemId) ?? new Map<number, PayCompileLine>();
      if (map.has(index + 1)) throw new Error(`Khoản ${itemOf(line.payItemId).name} bị khai hai lần trong một đoạn`);
      map.set(index + 1, line);
      byItem.set(line.payItemId, map);
    }
  });
  // Thứ tự ổn định theo danh mục khoản.
  const itemOrder = input.items.filter((item) => byItem.has(item.id));
  const isMonthly = (itemId: string) => {
    const lines = [...byItem.get(itemId)!.values()];
    return lines.some((l) => MONTHLY_PAY_METHODS.includes(l.method));
  };
  for (const item of itemOrder) {
    const methods = new Set([...byItem.get(item.id)!.values()].map((l) => MONTHLY_PAY_METHODS.includes(l.method)));
    if (methods.size > 1)
      throw new Error(`Khoản "${item.name}" vừa tính theo tháng vừa tính theo đoạn ngày trong cùng kỳ; tách thành hai khoản`);
  }

  /** Mã của phần đoạn k của khoản (khi chỉ có 1 đoạn: mã tổng). */
  const segmentCode = (item: PayItemDef, k: number) => (n === 1 ? item.code : `${item.code}_S${k}`);
  const suffix = (k: number) => (n === 1 ? '' : `_S${k}`);
  const seg = (k: number, name: string) => ref(`SEG${k}_${name}`);
  const sys = (name: (typeof PAY_POLICY_SYSTEM_INPUTS)[number]) => ref(name);

  /** Trọng số "cả tháng" của đoạn: phút theo ca của đoạn / phút theo ca của kỳ (giống BASE_SALARY). */
  const fullMonth = (amount: string, k: number) =>
    `IF(${sys('SCHEDULED_MINUTES')} == 0, 0, ${amount} * ${seg(k, 'SCHEDULED_MINUTES')} / ${sys('SCHEDULED_MINUTES')})`;
  /** Theo công: phút hưởng lương của đoạn / công chuẩn kỳ (giống PRORATED_BASE_PAY). */
  const byWorked = (amount: string, k: number) =>
    `IF(${sys('STANDARD_PERIOD_MINUTES')} == 0, 0, ${amount} * ${seg(k, 'PAID_MINUTES')} / ${sys('STANDARD_PERIOD_MINUTES')})`;

  function segmentFormula(item: PayItemDef, line: PayCompileLine, k: number): string {
    const p = line.params as Record<string, unknown>;
    const L = (name: string, value: unknown) => param(`L_${item.code}${suffix(k)}_${name}`, value);
    switch (line.method) {
      case 'SALARY_PROFILE':
        return p['prorate'] === 'NONE' ? fullMonth(seg(k, 'BASE_SALARY'), k) : byWorked(seg(k, 'BASE_SALARY'), k);
      case 'FIXED_MONTHLY': {
        const amount = L('AMOUNT', p['amount']);
        return p['prorate'] === 'WORKED' ? byWorked(amount, k) : fullMonth(amount, k);
      }
      case 'PER_WORKDAY':
        return `${L('AMOUNT', p['amount'])} * ${seg(k, p['basis'] === 'MEAL_DAYS' ? 'MEAL_DAYS' : 'WORKDAY_UNITS')}`;
      case 'PER_HOUR':
        return `${L('AMOUNT', p['amount'])} * ${seg(k, p['basis'] === 'ACTUAL' ? 'WORKED_MINUTES' : 'PAID_MINUTES')} / 60`;
      case 'PERCENT': {
        const pct = L('PERCENT', p['percent']);
        if (p['base'] === 'BASE_SALARY') return `${fullMonth(seg(k, 'BASE_SALARY'), k)} * ${pct} / 100`;
        const base = itemOf(String(p['base']));
        const baseLine = byItem.get(base.id)?.get(k);
        if (!baseLine) return '0';
        if (MONTHLY_PAY_METHODS.includes(baseLine.method))
          throw new Error(`Khoản "${item.name}": khoản làm cơ sở tỷ lệ "${base.name}" phải là khoản tính theo đoạn ngày`);
        return `${segmentCode(base, k)} * ${pct} / 100`;
      }
      case 'ATTENDANCE_RULE': {
        const amount = L('AMOUNT', p['amount']);
        const conditions: string[] = [];
        if (p['maxLateTimes'] != null) {
          pending.add('LATE_TIMES');
          conditions.push(`(LATE_TIMES <= ${L('MAX_LATE_TIMES', p['maxLateTimes'])})`);
        }
        if (p['maxLateMinutes'] != null)
          conditions.push(`(${sys('LATE_MINUTES')} <= ${L('MAX_LATE_MINUTES', p['maxLateMinutes'])})`);
        if (p['maxUnpaidLeaveDays'] != null) {
          pending.add('UNPAID_LEAVE_DAYS');
          conditions.push(`(UNPAID_LEAVE_DAYS <= ${L('MAX_UNPAID_LEAVE_DAYS', p['maxUnpaidLeaveDays'])})`);
        }
        if (p['minWorkdays'] != null)
          conditions.push(`(${sys('WORKDAY_UNITS')} >= ${L('MIN_WORKDAYS', p['minWorkdays'])})`);
        if (!conditions.length) throw new Error(`Khoản "${item.name}": cần ít nhất một điều kiện chấm công`);
        const pay = p['prorate'] === 'WORKED' ? byWorked(amount, k) : fullMonth(amount, k);
        // Điều kiện xét trên số của cả kỳ; tích các so sánh (1/0) bằng 1 khi đạt mọi điều kiện.
        return `IF(${conditions.join(' * ')}, ${pay}, 0)`;
      }
      case 'KPI': {
        const kpi = `KPI_${item.code}`;
        if (!variables.some((v) => v.name === kpi))
          variables.push({ name: kpi, kind: 'KPI', payItemId: item.id, payItemName: item.name, required: true });
        return `${fullMonth(L('AMOUNT', p['amount']), k)} * ${kpi} / 100`;
      }
      case 'OT_PAY': {
        const factor = `${sys('OT_COUNTED_MINUTES')} / ${sys('OT_MINUTES')}`;
        const fixedRate = p['hourly'] === 'FIXED' ? L('HOURLY_AMOUNT', p['hourlyAmount']) : null;
        /** Tiền của một lượng "phút quy đổi" (đã nhân hệ số), theo đơn giá giờ cố định hoặc lương hồ sơ / phút chuẩn kỳ. */
        const payOf = (minutes: string) =>
          fixedRate
            ? `${fixedRate} * (${minutes}) / 60 * ${factor}`
            : `IF(${sys('STANDARD_PERIOD_MINUTES')} == 0, 0, ${seg(k, 'BASE_SALARY')} * (${minutes}) / ${sys('STANDARD_PERIOD_MINUTES')} * ${factor})`;
        const rates = p['rates'] as Record<string, unknown> | null | undefined;
        let weighted: string;
        let premium: string;
        if (rates) {
          // Hệ số theo loại ngày trên phút thực tế; phần trên 100% là phần trả cao hơn giờ thường.
          const kinds: [string, string, unknown][] = [
            ['OT_WEEKDAY_MINUTES', 'RATE_WEEKDAY', rates['weekday']],
            ['OT_RESTDAY_MINUTES', 'RATE_RESTDAY', rates['restDay']],
            ['OT_HOLIDAY_MINUTES', 'RATE_HOLIDAY', rates['holiday']],
          ];
          const terms = kinds.map(([field, label, value]) => ({ minutes: seg(k, field), rate: L(label, value) }));
          weighted = `(${terms.map((t) => `${t.minutes} * ${t.rate}`).join(' + ')}) / 100`;
          premium = `(${terms.map((t) => `${t.minutes} * MAX(0, ${t.rate} - 100)`).join(' + ')}) / 100`;
        } else {
          weighted = seg(k, 'WEIGHTED_OT_MINUTES');
          premium = `MAX(0, ${seg(k, 'WEIGHTED_OT_MINUTES')} - ${seg(k, 'OT_MINUTES')})`;
        }
        const free = otTaxFree.get(item.code) ?? [];
        free.push(`IF(${sys('OT_MINUTES')} == 0, 0, ${payOf(premium)})`);
        otTaxFree.set(item.code, free);
        // Trần nghỉ bù: chỉ trả phần OT được tính lương (OT_COUNTED_MINUTES = OT_MINUTES khi chưa bật quy tắc).
        return `IF(${sys('OT_MINUTES')} == 0, 0, ${payOf(weighted)})`;
      }
      default:
        throw new Error(`Khoản "${item.name}": cách tính ${line.method} không tính theo đoạn ngày`);
    }
  }

  const sourcesOf = (itemId: string) =>
    [...byItem.get(itemId)!.entries()]
      .filter(([, line]) => line.source)
      .map(([segment, line]) => ({ ...line.source!, segment }));

  // 1) Khoản theo đoạn ngày.
  for (const item of itemOrder) {
    if (isMonthly(item.id)) continue;
    const lines = byItem.get(item.id)!;
    const type = payItemComponentType(item.category);
    const parts: string[] = [];
    const explanations = new Set<string>();
    for (const [k, line] of [...lines.entries()].sort((a, b) => a[0] - b[0])) {
      const explanation = explainPayLine(line, items);
      explanations.add(explanation);
      const formula = segmentFormula(item, line, k);
      if (n === 1) {
        components.push({
          code: item.code,
          type,
          name: item.name,
          formula,
          role: 'LINE',
          payItemId: item.id,
          explanation,
          sources: sourcesOf(item.id),
        });
      } else {
        const segment = input.segments[k - 1];
        components.push({
          code: `${item.code}_S${k}`,
          type: PAY_POLICY_INFO_TYPE,
          name: `${item.name} (${segment.from} → ${segment.to})`,
          formula,
          role: 'SEGMENT',
          payItemId: item.id,
          segment: k,
          explanation,
        });
        parts.push(`${item.code}_S${k}`);
      }
    }
    if (n > 1)
      components.push({
        code: item.code,
        type,
        name: item.name,
        formula: parts.join(' + '),
        role: 'LINE',
        payItemId: item.id,
        explanation: [...explanations].join('; ') + (parts.length > 1 ? ' (cộng các đoạn ngày)' : ''),
        sources: sourcesOf(item.id),
      });
  }

  // 2) Khoản theo tháng: lấy dòng của đoạn cuối có khai khoản.
  const lastLine = (itemId: string) => {
    const entries = [...byItem.get(itemId)!.entries()].sort((a, b) => b[0] - a[0]);
    return entries[0][1];
  };
  const totalCodes = (filter: (item: PayItemDef) => boolean) => itemOrder.filter(filter).map((item) => item.code);
  const insuranceItems = itemOrder.filter((item) => isMonthly(item.id) && lastLine(item.id).method === 'INSURANCE');
  for (const item of insuranceItems) {
    const p = lastLine(item.id).params as Record<string, unknown>;
    const L = (name: string, value: unknown) => param(`L_${item.code}_${name}`, value);
    let base = p['base'] === 'FIXED' ? L('BASE_AMOUNT', p['baseAmount']) : sys('BASE_SALARY');
    if (p['cap'] != null) base = `MIN(${base}, ${L('CAP', p['cap'])})`;
    components.push({
      code: item.code,
      type: payItemComponentType(item.category),
      name: item.name,
      formula: `${base} * ${L('PERCENT', p['percent'])} / 100`,
      role: 'LINE',
      payItemId: item.id,
      explanation: explainPayLine(lastLine(item.id), items),
      sources: sourcesOf(item.id),
    });
  }
  for (const item of itemOrder.filter((i) => isMonthly(i.id) && lastLine(i.id).method === 'ACTUAL_INPUT')) {
    const name = `INPUT_${item.code}`;
    variables.push({
      name,
      kind: 'ACTUAL',
      payItemId: item.id,
      payItemName: item.name,
      required: (lastLine(item.id).params as Record<string, unknown>)['required'] === true,
    });
    components.push({
      code: item.code,
      type: payItemComponentType(item.category),
      name: item.name,
      formula: name,
      role: 'LINE',
      payItemId: item.id,
      explanation: explainPayLine(lastLine(item.id), items),
      sources: sourcesOf(item.id),
    });
  }
  // Trừ theo chấm công: số tiền × biến công của cả kỳ (đã chốt ở bảng công), tính một lần cho kỳ. Không có vi phạm thì bằng 0.
  for (const item of itemOrder.filter((i) => isMonthly(i.id) && lastLine(i.id).method === 'ATTENDANCE_PENALTY')) {
    const p = lastLine(item.id).params as Record<string, unknown>;
    const basis = p['basis'];
    if (basis === 'LATE_TIERED' || basis === 'MISSING_PUNCH_TIERED') {
      // Theo bậc số lần: tiền phụ thuộc thứ tự từng ngày nên bên tính lương tính từ ngày công rồi cấp vào biến.
      const name = `X_PEN_${item.code}`;
      computed.push({
        name,
        payItemId: item.id,
        payItemName: item.name,
        params: {
          basis,
          tiers: (p['tiers'] as TieredPenaltyParams['tiers']) ?? null,
          amounts: (p['amounts'] as TieredPenaltyParams['amounts']) ?? null,
        },
      });
      components.push({
        code: item.code,
        type: payItemComponentType(item.category),
        name: item.name,
        formula: name,
        role: 'LINE',
        payItemId: item.id,
        explanation: explainPayLine(lastLine(item.id), items),
        sources: sourcesOf(item.id),
      });
      continue;
    }
    const amount = param(`L_${item.code}_AMOUNT`, p['amount']);
    const quantity =
      basis === 'ABSENCE_UNAUTHORIZED_HOURS'
        ? `${ref('ABSENCE_UNAUTHORIZED_MINUTES')} / 60`
        : basis === 'ABSENT_UNAUTHORIZED_DAYS'
          ? ref('ABSENT_UNAUTHORIZED_DAYS')
          : ref('LATE_EARLY_EXCESS_TIMES');
    components.push({
      code: item.code,
      type: payItemComponentType(item.category),
      name: item.name,
      formula: `${amount} * ${quantity}`,
      role: 'LINE',
      payItemId: item.id,
      explanation: explainPayLine(lastLine(item.id), items),
      sources: sourcesOf(item.id),
    });
  }
  // Công thức tự nhập: biến chấm công, lương của cả kỳ hoặc khoản lương khác (gọi bằng mã). Khoản được gọi mà nhân viên này không
  // có dòng nào (hoặc bị "Không áp dụng") coi như 0 để công thức không lỗi vì khác chính sách.
  const lineCodes = new Set(itemOrder.map((item) => item.code));
  const allItemCodes = new Set(input.items.map((item) => item.code));
  for (const item of itemOrder.filter((i) => isMonthly(i.id) && lastLine(i.id).method === 'FORMULA')) {
    const expression = String((lastLine(item.id).params as Record<string, unknown>)['expression'] ?? '');
    const formula = expression.replace(/[A-Z][A-Z0-9_]*/g, (name, offset: number) => {
      if (expression.slice(offset + name.length).trimStart().startsWith('(')) return name;
      if (allItemCodes.has(name) && !lineCodes.has(name)) return '0';
      return ref(name);
    });
    components.push({
      code: item.code,
      type: payItemComponentType(item.category),
      name: item.name,
      formula,
      role: 'LINE',
      payItemId: item.id,
      explanation: explainPayLine(lastLine(item.id), items),
      sources: sourcesOf(item.id),
    });
  }
  const pitItems = itemOrder.filter((item) => isMonthly(item.id) && lastLine(item.id).method === 'PIT_PROGRESSIVE');
  if (pitItems.length > 1) throw new Error('Chỉ được có một khoản thuế TNCN lũy tiến trong kỳ');
  let taxableIncomeCode: string | null = null;
  for (const item of pitItems) {
    const line = lastLine(item.id);
    const p = line.params as Record<string, unknown>;
    const L = (name: string, value: unknown) => param(`L_${item.code}_${name}`, value);
    const taxable = totalCodes((i) => EARNING_CATEGORIES.includes(i.category) && i.taxable);
    const insurance = totalCodes((i) => i.category === 'INSURANCE');
    const income = [...taxable, ...(taxable.length ? [] : ['0'])].join(' + ');
    // Miễn thuế phần tiền tăng ca trả cao hơn giờ thường (khoản tăng ca có chịu thuế).
    const otFree: string[] = [];
    if (p['otPremiumExempt'] === true)
      for (const ot of itemOrder.filter((i) => i.category === 'OVERTIME' && i.taxable && otTaxFree.has(i.code))) {
        const code = `X_OTFREE_${ot.code}`;
        components.push({
          code,
          type: PAY_POLICY_INFO_TYPE,
          name: `${ot.name}: phần miễn thuế`,
          formula: otTaxFree.get(ot.code)!.join(' + '),
          role: 'HELPER',
          explanation: 'Phần tiền tăng ca trả cao hơn giờ làm việc bình thường, không tính vào thu nhập chịu thuế',
        });
        otFree.push(code);
      }
    const minus = [
      ...otFree,
      ...insurance,
      L('PERSONAL_DEDUCTION', p['personalDeduction']),
      `${sys('REGISTERED_DEPENDENT_COUNT')} * ${L('DEPENDENT_DEDUCTION', p['dependentDeduction'])}`,
    ];
    taxableIncomeCode = TAXABLE_INCOME_CODE;
    components.push({
      code: TAXABLE_INCOME_CODE,
      type: PAY_POLICY_INFO_TYPE,
      name: 'Thu nhập tính thuế',
      formula: `MAX(0, ${income} - ${minus.join(' - ')})`,
      role: 'HELPER',
      explanation:
        'Σ khoản chịu thuế − phần tăng ca miễn thuế (nếu bật) − Σ bảo hiểm bắt buộc − giảm trừ bản thân − số người phụ thuộc × giảm trừ người phụ thuộc, không âm',
    });
    const brackets = p['brackets'] as { upTo: number | null; percent: number }[];
    let lower = '0';
    const terms = brackets.map((bracket, index) => {
      const pct = L(`B${index + 1}_PERCENT`, bracket.percent);
      if (bracket.upTo === null) return `MAX(0, ${TAXABLE_INCOME_CODE} - ${lower}) * ${pct} / 100`;
      const upper = L(`B${index + 1}_UPTO`, bracket.upTo);
      const term = `MAX(0, MIN(${TAXABLE_INCOME_CODE}, ${upper}) - ${lower}) * ${pct} / 100`;
      lower = upper;
      return term;
    });
    components.push({
      code: item.code,
      type: payItemComponentType(item.category),
      name: item.name,
      formula: terms.join(' + '),
      role: 'LINE',
      payItemId: item.id,
      explanation: explainPayLine(line, items),
      sources: sourcesOf(item.id),
    });
  }

  // 3) Khoản tự động.
  const earnings = totalCodes((i) => EARNING_CATEGORIES.includes(i.category));
  const deductions = totalCodes((i) => !EARNING_CATEGORIES.includes(i.category));
  if (input.tripAllowanceAmount === undefined || input.tripAllowanceAmount > 0) {
    components.push({
      code: 'TRIP_ALLOWANCE',
      type: 'ALLOWANCE',
      name: 'Công tác phí',
      formula: sys('TRIP_ALLOWANCE_AMOUNT'),
      role: 'AUTO',
      explanation: 'Công tác phí đã tính khi chốt công',
    });
    earnings.push('TRIP_ALLOWANCE');
  }
  if (input.advanceDue === undefined || input.advanceDue > 0) {
    components.push({
      code: 'ADVANCE_DEDUCTION',
      type: 'ADVANCE_DEDUCTION',
      name: 'Thu hồi tạm ứng',
      formula: sys('ADVANCE_DUE'),
      role: 'AUTO',
      explanation: 'Thu hồi tạm ứng theo lịch của kỳ',
    });
    deductions.push('ADVANCE_DEDUCTION');
  }
  components.push({
    code: 'NET_PAY',
    type: 'NET_PAY',
    name: 'Thực lĩnh',
    formula: [...earnings, sys('MANUAL_EARNINGS')].join(' + ') + [...deductions, sys('MANUAL_DEDUCTIONS')].map((c) => ` - ${c}`).join(''),
    role: 'NET',
    explanation: 'Tổng thu nhập + điều chỉnh tăng − tổng khấu trừ − điều chỉnh giảm (gồm thu hồi phép)',
  });

  if (components.length > MAX_PAYROLL_COMPONENTS)
    throw new Error(
      `Chính sách sinh ra ${components.length} thành phần, vượt giới hạn ${MAX_PAYROLL_COMPONENTS}; giảm số khoản hoặc số lần đổi chính sách/lương trong kỳ`,
    );
  return {
    components,
    paramInputs: params,
    systemInputs: PAY_POLICY_SYSTEM_INPUTS.filter((name) => used.has(name)),
    segmentInputs: [...used].filter((name) => /^SEG\d+_/.test(name)).sort(),
    pendingInputs: [...pending],
    variableInputs: variables,
    computedInputs: computed,
    taxableIncomeCode,
  };
}

/** Thành phần được lưu thành payroll_items và cộng vào tổng (bỏ loại INFO). */
export function persistedComponents<T extends { type: string }>(components: readonly T[]): T[] {
  return components.filter((c) => c.type !== PAY_POLICY_INFO_TYPE);
}
