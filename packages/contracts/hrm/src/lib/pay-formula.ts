/**
 * Công thức lương tự nhập trong Chính sách lương: bộ đánh giá biểu thức an toàn (không chạy JavaScript), danh mục biến cho kế toán
 * chọn bằng một cú bấm, kiểm tra và xem thử. Cùng một bộ đánh giá với bộ máy tính lương nên kết quả xem thử khớp kết quả thật.
 */
const SCALE = 1_000_000n;
const LIMIT = 9_000_000_000_000n * SCALE;
function fixed(value: number | string): bigint {
  const text = String(value);
  if (!/^-?\d+(\.\d{1,6})?$/.test(text))
    throw new Error(`Giá trị số không hợp lệ: ${text}`);
  const negative = text.startsWith('-'),
    [whole, fraction = ''] = text.replace(/^-/, '').split('.');
  const result =
    (BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, '0'))) *
    (negative ? -1n : 1n);
  return bounded(result);
}
const bounded = (n: bigint) => {
  if (n > LIMIT || n < -LIMIT)
    throw new Error('Giá trị công thức vượt giới hạn');
  return n;
};
const divide = (a: bigint, b: bigint) => {
  if (!b) throw new Error('Công thức chia cho 0');
  return a / b;
};
const round = (value: bigint, digits: number) => {
  if (!Number.isInteger(digits) || digits < 0 || digits > 6)
    throw new Error('Số chữ số làm tròn từ 0 đến 6');
  const unit = 10n ** BigInt(6 - digits),
    sign = value < 0n ? -1n : 1n,
    abs = value * sign;
  return ((abs + unit / 2n) / unit) * unit * sign;
};
export function evaluateFormula(
  expression: string,
  resolve: (name: string) => number | string,
): number {
  if (typeof expression !== 'string' || expression.length > 2000)
    throw new Error('Công thức quá dài');
  const tokens =
    expression.match(
      /\d+(?:\.\d+)?|[A-Z][A-Z0-9_]*|<=|>=|==|!=|[+\-*/(),<>%]/g,
    ) || [];
  if (tokens.join('') !== expression.replace(/\s/g, '') || tokens.length > 500)
    throw new Error('Ký hiệu công thức không hợp lệ');
  let index = 0,
    depth = 0;
  const take = (value: string) =>
    tokens[index] === value ? (index++, true) : false;
  function primary(active: boolean): bigint {
    if (++depth > 50) throw new Error('Công thức lồng quá sâu');
    let result: bigint;
    if (take('-')) result = -primary(active);
    else if (take('+')) result = primary(active);
    else if (take('(')) {
      result = comparison(active);
      if (!take(')')) throw new Error('Thiếu dấu đóng ngoặc');
    } else {
      const token = tokens[index++];
      if (!token) throw new Error('Thiếu giá trị trong công thức');
      if (/^\d/.test(token)) result = fixed(token);
      else if (/^[A-Z]/.test(token)) {
        if (take('(')) {
          const args: bigint[] = [];
          if (!take(')')) {
            do {
              // Parse every branch, but evaluate only the selected IF branch.
              // This supports guards such as IF(DAYS == 0, 0, PAY / DAYS).
              const selected =
                token !== 'IF' ||
                args.length === 0 ||
                (args.length === 1 ? args[0] !== 0n : args[0] === 0n);
              args.push(comparison(active && selected));
            } while (take(','));
            if (!take(')')) throw new Error('Thiếu dấu đóng hàm');
          }
          const truthy = (value: bigint) => value !== 0n;
          if (token === 'AND' && args.length >= 1) result = args.every(truthy) ? SCALE : 0n;
          else if (token === 'OR' && args.length >= 1) result = args.some(truthy) ? SCALE : 0n;
          else if (token === 'NOT' && args.length === 1) result = truthy(args[0]) ? 0n : SCALE;
          else if (token === 'ABS' && args.length === 1) result = args[0] < 0n ? -args[0] : args[0];
          else if (token === 'MIN' && args.length >= 1)
            result = args.reduce((a, b) => (a < b ? a : b));
          else if (token === 'MAX' && args.length >= 1)
            result = args.reduce((a, b) => (a > b ? a : b));
          else if (token === 'ROUND' && args.length === 2)
            result = active
              ? round(args[0], Number(args[1]) / Number(SCALE))
              : 0n;
          else if (token === 'IF' && args.length === 3)
            result = args[0] !== 0n ? args[1] : args[2];
          else throw new Error(`Hàm hoặc số đối số không hợp lệ: ${token}`);
        } else result = active ? fixed(resolve(token)) : 0n;
      } else throw new Error('Giá trị công thức không hợp lệ');
    }
    // "15%" = 0,15 (như Excel); áp cho số, biến, ngoặc và kết quả hàm.
    while (take('%')) result = result / 100n;
    depth--;
    return active ? bounded(result) : 0n;
  }
  function multiply(active: boolean): bigint {
    let value = primary(active);
    while (tokens[index] === '*' || tokens[index] === '/') {
      const op = tokens[index++],
        right = primary(active);
      value = active
        ? bounded(
            op === '*'
              ? divide(value * right, SCALE)
              : divide(value * SCALE, right),
          )
        : 0n;
    }
    return value;
  }
  function addition(active: boolean): bigint {
    let value = multiply(active);
    while (tokens[index] === '+' || tokens[index] === '-') {
      const op = tokens[index++],
        right = multiply(active);
      value = bounded(op === '+' ? value + right : value - right);
    }
    return value;
  }
  function comparison(active: boolean): bigint {
    let value = addition(active);
    const op = tokens[index];
    if (['<', '>', '<=', '>=', '==', '!='].includes(op)) {
      index++;
      const right = addition(active);
      value = {
        '<': value < right,
        '>': value > right,
        '<=': value <= right,
        '>=': value >= right,
        '==': value === right,
        '!=': value !== right,
      }[op]
        ? SCALE
        : 0n;
    }
    return value;
  }
  const result = comparison(true);
  if (index !== tokens.length)
    throw new Error('Công thức còn dữ liệu không hợp lệ');
  return Number(round(result, 2)) / Number(SCALE);
}

export type HrmPayFormulaUnit = 'đ' | 'công' | 'phút' | 'ngày' | 'lần' | 'người';

export interface HrmPayFormulaVariable {
  readonly name: string;
  readonly label: string;
  readonly unit: HrmPayFormulaUnit;
  readonly group: string;
}

export const HRM_PAY_FORMULA_GROUPS = ['Lương và công', 'Đi muộn, về sớm, vắng', 'Nghỉ phép', 'Tăng ca', 'Khác'] as const;

const v = (group: (typeof HRM_PAY_FORMULA_GROUPS)[number], name: string, label: string, unit: HrmPayFormulaUnit): HrmPayFormulaVariable => ({
  name,
  label,
  unit,
  group,
});

/** Biến bộ máy tính lương cấp cho mọi nhân viên trong kỳ; tên viết hoa, gõ hoặc bấm chọn đều được. */
export const HRM_PAY_FORMULA_VARIABLES: readonly HrmPayFormulaVariable[] = [
  v('Lương và công', 'BASE_SALARY', 'Mức lương hồ sơ', 'đ'),
  v('Lương và công', 'PRORATED_BASE_PAY', 'Lương hồ sơ theo công hưởng lương', 'đ'),
  v('Lương và công', 'WORKDAY_UNITS', 'Công hưởng lương', 'công'),
  v('Lương và công', 'STANDARD_WORKDAYS', 'Công chuẩn của kỳ', 'công'),
  v('Lương và công', 'SCHEDULED_MINUTES', 'Phút theo ca', 'phút'),
  v('Lương và công', 'STANDARD_PERIOD_MINUTES', 'Phút chuẩn của kỳ', 'phút'),
  v('Lương và công', 'PAID_MINUTES', 'Phút hưởng lương', 'phút'),
  v('Lương và công', 'WORKED_MINUTES', 'Phút làm thực tế', 'phút'),
  v('Đi muộn, về sớm, vắng', 'LATE_TIMES', 'Số lần đi muộn', 'lần'),
  v('Đi muộn, về sớm, vắng', 'EARLY_TIMES', 'Số lần về sớm', 'lần'),
  v('Đi muộn, về sớm, vắng', 'LATE_EARLY_TIMES', 'Tổng lần đi muộn và về sớm', 'lần'),
  v('Đi muộn, về sớm, vắng', 'LATE_EARLY_EXCESS_TIMES', 'Lần đi muộn, về sớm vượt hạn mức', 'lần'),
  v('Đi muộn, về sớm, vắng', 'LATE_MINUTES', 'Tổng phút đi muộn', 'phút'),
  v('Đi muộn, về sớm, vắng', 'EARLY_MINUTES', 'Tổng phút về sớm', 'phút'),
  v('Đi muộn, về sớm, vắng', 'HALF_DAY_ABSENT_TIMES', 'Số lần bị tính vắng nửa ca', 'lần'),
  v('Đi muộn, về sớm, vắng', 'ABSENCE_UNAUTHORIZED_MINUTES', 'Phút vắng không phép', 'phút'),
  v('Đi muộn, về sớm, vắng', 'ABSENT_UNAUTHORIZED_DAYS', 'Ngày vắng không phép cả ca', 'ngày'),
  v('Đi muộn, về sớm, vắng', 'ABSENCE_PAID_MINUTES', 'Phút vắng có phép có lương', 'phút'),
  v('Đi muộn, về sớm, vắng', 'ABSENCE_UNPAID_MINUTES', 'Phút vắng có phép không lương', 'phút'),
  v('Đi muộn, về sớm, vắng', 'ABNORMAL_DAYS', 'Số ngày công bất thường', 'ngày'),
  v('Nghỉ phép', 'ANNUAL_LEAVE_DAYS', 'Ngày nghỉ phép năm', 'ngày'),
  v('Nghỉ phép', 'PAID_PERSONAL_LEAVE_DAYS', 'Ngày nghỉ việc riêng có lương', 'ngày'),
  v('Nghỉ phép', 'UNPAID_LEAVE_DAYS', 'Ngày nghỉ không lương', 'ngày'),
  v('Nghỉ phép', 'SOCIAL_INSURANCE_LEAVE_DAYS', 'Ngày nghỉ chế độ BHXH', 'ngày'),
  v('Nghỉ phép', 'UNPAID_DAYS_TOTAL', 'Tổng ngày không lương (nghỉ không lương + vắng không phép)', 'ngày'),
  v('Nghỉ phép', 'PAID_LEAVE_MINUTES', 'Phút nghỉ có lương', 'phút'),
  v('Nghỉ phép', 'HOLIDAY_PAID_MINUTES', 'Phút nghỉ lễ có lương', 'phút'),
  v('Tăng ca', 'OT_MINUTES', 'Phút tăng ca', 'phút'),
  v('Tăng ca', 'OT_COUNTED_MINUTES', 'Phút tăng ca được tính', 'phút'),
  v('Tăng ca', 'WEIGHTED_OT_MINUTES', 'Phút tăng ca đã nhân hệ số', 'phút'),
  v('Tăng ca', 'NIGHT_MINUTES', 'Phút làm đêm', 'phút'),
  v('Tăng ca', 'OT_EXCESS_MINUTES', 'Phút tăng ca vượt trần', 'phút'),
  v('Tăng ca', 'NIGHT_REST_DAYS', 'Ngày nghỉ bù sau làm đêm', 'ngày'),
  v('Tăng ca', 'OT_WEEKDAY_MINUTES', 'Phút tăng ca ngày thường', 'phút'),
  v('Tăng ca', 'OT_RESTDAY_MINUTES', 'Phút tăng ca ngày nghỉ tuần', 'phút'),
  v('Tăng ca', 'OT_HOLIDAY_MINUTES', 'Phút tăng ca ngày lễ', 'phút'),
  v('Khác', 'TRIP_DAYS', 'Số ngày công tác', 'ngày'),
  v('Khác', 'MEAL_DAYS', 'Số ngày được tính cơm ca', 'ngày'),
  v('Khác', 'REGISTERED_DEPENDENT_COUNT', 'Số người phụ thuộc đã đăng ký', 'người'),
  v('Khác', 'BONUS_AMOUNT', 'Tiền thưởng theo quyết định khen thưởng', 'đ'),
  v('Khác', 'PENALTY_AMOUNT', 'Tiền phạt theo quyết định kỷ luật', 'đ'),
];

/** Tên hợp lệ khác bộ máy vẫn cấp (trùng nghĩa biến đã có), không hiện trong bảng chọn. */
export const HRM_PAY_FORMULA_HIDDEN_NAMES: readonly string[] = ['ACTUAL_WORK_MINUTES'];

export const HRM_PAY_FORMULA_FUNCTIONS = [
  { name: 'IF', insert: 'IF(, , )', label: 'Nếu' },
  { name: 'AND', insert: 'AND(, )', label: 'Và (đúng tất cả)' },
  { name: 'OR', insert: 'OR(, )', label: 'Hoặc (đúng một)' },
  { name: 'NOT', insert: 'NOT()', label: 'Phủ định' },
  { name: 'ABS', insert: 'ABS()', label: 'Trị tuyệt đối' },
  { name: 'MIN', insert: 'MIN(, )', label: 'Nhỏ hơn' },
  { name: 'MAX', insert: 'MAX(, )', label: 'Lớn hơn' },
  { name: 'ROUND', insert: 'ROUND(, 0)', label: 'Làm tròn' },
] as const;

export const HRM_PAY_FORMULA_MAX_LENGTH = 500;

const KNOWN_NAMES = new Set([...HRM_PAY_FORMULA_VARIABLES.map((variable) => variable.name), ...HRM_PAY_FORMULA_HIDDEN_NAMES]);

/** Tên biến (không phải tên hàm) xuất hiện trong công thức, theo thứ tự gặp đầu tiên, không trùng. */
export function payFormulaNames(expression: string): string[] {
  const out: string[] = [];
  for (const match of expression.matchAll(/[A-Z][A-Z0-9_]*/g)) {
    const name = match[0];
    if (expression.slice(match.index + name.length).trimStart().startsWith('(')) continue;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Kiểm tra công thức: cú pháp, hàm, độ dài và tên biến. `extraNames`: các tên hợp lệ ngoài danh mục (mã khoản lương khác).
 * Trả `null` khi hợp lệ, không thì một câu tiếng Việt.
 */
export function checkPayFormula(expression: unknown, extraNames: Iterable<string> = []): string | null {
  if (typeof expression !== 'string' || !expression.trim()) return 'Nhập công thức.';
  if (expression.length > HRM_PAY_FORMULA_MAX_LENGTH) return `Công thức tối đa ${HRM_PAY_FORMULA_MAX_LENGTH} ký tự.`;
  const known = new Set([...KNOWN_NAMES, ...extraNames]);
  for (const name of payFormulaNames(expression)) if (!known.has(name)) return `Chưa có biến "${name}". Chọn biến trong bảng chọn.`;
  const order = payFormulaNames(expression);
  try {
    evaluateFormula(expression, (name) => Number((2 + order.indexOf(name) * 0.37).toFixed(2)));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Công thức không hợp lệ';
    if (message !== 'Công thức chia cho 0') return message;
  }
  return null;
}

export type HrmPayFormulaPreview = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string };

/** Xem thử: tính công thức với số mẫu người dùng nhập (biến thiếu số coi là 0). */
export function previewPayFormula(expression: string, values: Readonly<Record<string, number>>, extraNames: Iterable<string> = []): HrmPayFormulaPreview {
  const error = checkPayFormula(expression, extraNames);
  if (error) return { ok: false, error };
  try {
    return { ok: true, value: evaluateFormula(expression, (name) => Number((values[name] ?? 0).toFixed(6))) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Không tính được công thức' };
  }
}

/** Công thức đọc được: tên biến thành nhãn tiếng Việt trong ngoặc vuông, nhân chia thành × ÷. `nameOf`: nhãn của mã khoản lương. */
export function describePayFormula(expression: string, nameOf?: (code: string) => string | undefined): string {
  const labels = new Map(HRM_PAY_FORMULA_VARIABLES.map((variable) => [variable.name, variable.label]));
  return expression
    .replace(/[A-Z][A-Z0-9_]*/g, (name, offset: number) => {
      if (expression.slice(offset + name.length).trimStart().startsWith('(')) return name;
      const label = labels.get(name) ?? nameOf?.(name);
      return label ? `[${label}]` : name;
    })
    .replace(/\s*\*\s*/g, ' × ')
    .replace(/\s*\/\s*/g, ' ÷ ')
    .replace(/\s+/g, ' ')
    .trim();
}
