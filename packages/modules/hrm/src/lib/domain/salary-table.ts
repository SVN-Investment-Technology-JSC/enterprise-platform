/**
 * Bảng "Mức lương nhân viên": quy tắc thuần (không đọc DB) để biến dòng chính sách lương đang áp cho một nhân viên
 * thành các ô phụ cấp, tổng phụ cấp xác định được và cơ sở đóng bảo hiểm.
 */
import {
  HRM_SALARY_COLUMN_KINDS,
  HRM_SALARY_COLUMN_SCOPES,
  HRM_SALARY_SYSTEM_SOURCES,
  type HrmPayItemCategory,
  type HrmSalaryColumnDef,
  type HrmSalaryTableAllowance,
} from '@enterprise-platform/contracts-hrm';
import { evaluateFormula } from './payroll-formula.js';
import type { ResolvedPayLine } from './pay-policy.js';

/**
 * Dấu nhận biết chính sách cá nhân do bảng "Mức lương nhân viên" tự tạo (lưu ở `pay_policies.description`): mỗi nhân viên có
 * tối đa một chính sách như vậy, áp dụng cấp Nhân viên, ẩn khỏi danh sách chính sách.
 */
export const PERSONAL_POLICY_MARK = 'SALARY_TABLE_PERSONAL';

/** Khoản có mặt trong cột phụ cấp: phụ cấp, hoặc khoản thu nhập khác ngoài lương hồ sơ. */
export function isAllowanceLine(line: Pick<ResolvedPayLine, 'method'>, category: HrmPayItemCategory | undefined): boolean {
  if (line.method === 'NONE' || line.method === 'SALARY_PROFILE') return false;
  return category === 'ALLOWANCE' || category === 'EARNING';
}

const num = (value: unknown): number | null => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/**
 * Phụ cấp của một nhân viên tại một ngày. Số tiền hàng tháng xác định được với "Cố định theo tháng" và "Theo tỷ lệ"
 * (tính trên lương hồ sơ, hoặc trên số tiền hàng tháng của khoản khác); các cách tính còn lại để `null` kèm đơn giá.
 */
export function buildSalaryAllowances(
  lines: readonly ResolvedPayLine[],
  categories: ReadonlyMap<string, HrmPayItemCategory>,
  baseSalary: number | null,
  personalPolicyIds: ReadonlySet<string> = new Set(),
): { allowances: HrmSalaryTableAllowance[]; fixedTotal: number } {
  const picked = lines.filter((line) => isAllowanceLine(line, categories.get(line.payItemId)));
  const byItem = new Map(picked.map((line) => [line.payItemId, line]));
  const memo = new Map<string, number | null>();
  const monthly = (line: ResolvedPayLine, depth: number): number | null => {
    if (memo.has(line.payItemId)) return memo.get(line.payItemId) ?? null;
    let value: number | null = null;
    if (line.method === 'FIXED_MONTHLY') value = num(line.params['amount']);
    else if (line.method === 'PERCENT' && depth < 5) {
      const percent = num(line.params['percent']);
      const base = line.params['base'];
      if (percent !== null) {
        let basis: number | null = null;
        if (base === 'BASE_SALARY' || base === undefined || base === null) basis = baseSalary;
        else {
          const other = byItem.get(String(base));
          basis = other && other.payItemId !== line.payItemId ? monthly(other, depth + 1) : null;
        }
        value = basis === null ? null : Math.round((basis * percent) / 100);
      }
    }
    memo.set(line.payItemId, value);
    return value;
  };
  const allowances = picked.map((line): HrmSalaryTableAllowance => {
    const monthlyAmount = monthly(line, 0);
    const fixed = line.method === 'FIXED_MONTHLY' || line.method === 'PERCENT';
    return {
      payItemId: line.payItemId,
      method: line.method,
      monthlyAmount,
      rate: fixed ? null : num(line.params['amount']),
      percent: line.method === 'PERCENT' ? num(line.params['percent']) : null,
      own: personalPolicyIds.has(line.source.policyId),
    };
  });
  return { allowances, fixedTotal: allowances.reduce((sum, a) => sum + (a.monthlyAmount ?? 0), 0) };
}

/** Mức lương dùng tính bảo hiểm theo dòng bảo hiểm đầu tiên đang áp (đã áp trần); null khi không có dòng bảo hiểm. */
export function insuranceBaseOf(lines: readonly ResolvedPayLine[], baseSalary: number | null): number | null {
  const line = lines.find((l) => l.method === 'INSURANCE');
  if (!line) return null;
  const base = line.params['base'] === 'FIXED' ? num(line.params['baseAmount']) : baseSalary;
  if (base === null) return null;
  const cap = num(line.params['cap']);
  return cap !== null && cap > 0 ? Math.min(base, cap) : base;
}

// ---- Mẫu cột ----

export const SALARY_COLUMN_MAX = 60;
const FUNCTION_NAMES = ['IF', 'MIN', 'MAX', 'ROUND', 'SUM', 'AND', 'OR', 'NOT', 'ABS'];
const KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,39}$/;

/** Mẫu mặc định sinh từ dữ liệu hiện có: lương cơ bản, mỗi phụ cấp một cột, tổng thu nhập cố định, bảo hiểm, người phụ thuộc. */
export function defaultSalaryColumns(
  allowanceItems: readonly { id: string; code: string; name: string }[],
): HrmSalaryColumnDef[] {
  const taken = new Set<string>(['LUONG_CO_BAN', 'TONG_PHU_CAP', 'TONG_THU_NHAP', 'CO_SO_BAO_HIEM', 'SO_NGUOI_PHU_THUOC']);
  const base: HrmSalaryColumnDef = {
    key: 'LUONG_CO_BAN', title: 'Lương cơ bản', group: 'Lương', scope: 'EMPLOYEE', kind: 'SYSTEM', source: 'BASE_SALARY', payItemId: null, formula: null,
  };
  const inputs = allowanceItems.map((item): HrmSalaryColumnDef => {
    let key = item.code && KEY_PATTERN.test(item.code) && !FUNCTION_NAMES.includes(item.code) ? item.code : `PC_${item.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
    while (taken.has(key)) key = `${key.slice(0, 37)}_X`;
    taken.add(key);
    return { key, title: item.name, group: 'Phụ cấp', scope: 'EMPLOYEE', kind: 'INPUT', source: null, payItemId: item.id, formula: null };
  });
  const total = inputs.length ? inputs.map((c) => c.key).join(' + ') : '0';
  return [
    base,
    ...inputs,
    { key: 'TONG_PHU_CAP', title: 'Tổng phụ cấp', group: 'Tổng', scope: 'EMPLOYEE', kind: 'FORMULA', source: null, payItemId: null, formula: total },
    { key: 'TONG_THU_NHAP', title: 'Tổng thu nhập cố định', group: 'Tổng', scope: 'EMPLOYEE', kind: 'FORMULA', source: null, payItemId: null, formula: 'LUONG_CO_BAN + TONG_PHU_CAP' },
    { key: 'CO_SO_BAO_HIEM', title: 'Cơ sở đóng bảo hiểm', group: 'Bảo hiểm và thuế', scope: 'EMPLOYEE', kind: 'SYSTEM', source: 'INSURANCE_BASE', payItemId: null, formula: null },
    { key: 'SO_NGUOI_PHU_THUOC', title: 'Số người phụ thuộc', group: 'Bảo hiểm và thuế', scope: 'EMPLOYEE', kind: 'SYSTEM', source: 'DEPENDENT_COUNT', payItemId: null, formula: null },
  ];
}

/** SUM(a, b, c) thành ((a)+(b)+(c)); engine công thức hiện có không có hàm SUM. */
export function expandSalarySum(expression: string): string {
  let text = expression;
  for (let guard = 0; guard < 20 && /SUM\(/.test(text); guard++) {
    const next = text.replace(/SUM\(([^()]*)\)/, (_, args: string) => {
      const parts = args.split(',').map((a) => a.trim());
      if (parts.some((a) => a === '')) throw new Error('SUM cần ít nhất một giá trị và không có ô trống giữa các dấu phẩy');
      return `(${parts.map((a) => `(${a})`).join('+')})`;
    });
    if (next === text) throw new Error('SUM chỉ nhận các giá trị đơn giản, không lồng hàm khác bên trong');
    text = next;
  }
  return text;
}

/** Tính một công thức; `value(name)` trả số của từ khoá hoặc ném lỗi tiếng Việt. */
export function evaluateSalaryFormula(formula: string, value: (name: string) => number): number {
  return evaluateFormula(expandSalarySum(formula.trim()), value);
}

const fail = (message: string): never => {
  throw new Error(message);
};

/** Kiểm mẫu cột: từ khoá, tên, nhóm, cách lấy giá trị, công thức (chạy thử với số 1). Ném Error tiếng Việt. */
export function validateSalaryColumns(
  input: unknown,
  items: ReadonlyMap<string, { name: string; category: HrmPayItemCategory }>,
): HrmSalaryColumnDef[] {
  if (!Array.isArray(input) || !input.length) return fail('Mẫu cột cần ít nhất một cột.');
  if (input.length > SALARY_COLUMN_MAX) return fail(`Mẫu cột tối đa ${SALARY_COLUMN_MAX} cột.`);
  const seen = new Set<string>();
  const usedItems = new Set<string>();
  const known = new Map<string, HrmSalaryColumnDef['scope']>();
  return input.map((raw, index) => {
    const c = (raw ?? {}) as Record<string, unknown>;
    const where = `Cột ${index + 1}`;
    const key = typeof c['key'] === 'string' ? c['key'].trim() : '';
    if (!KEY_PATTERN.test(key)) fail(`${where}: từ khoá chỉ gồm chữ HOA không dấu, số, gạch dưới, bắt đầu bằng chữ (tối đa 40 ký tự).`);
    if (FUNCTION_NAMES.includes(key)) fail(`${where}: từ khoá "${key}" trùng tên hàm công thức.`);
    if (seen.has(key)) fail(`${where}: từ khoá "${key}" bị trùng.`);
    seen.add(key);
    const title = typeof c['title'] === 'string' ? c['title'].trim() : '';
    if (!title || title.length > 100) fail(`Cột "${key}": nhập tiêu đề (tối đa 100 ký tự).`);
    const group = typeof c['group'] === 'string' ? c['group'].trim() : '';
    if (group.length > 60) fail(`Cột "${key}": tên nhóm tối đa 60 ký tự.`);
    const scope = HRM_SALARY_COLUMN_SCOPES.find((x) => x === c['scope']) ?? fail(`Cột "${key}": chọn phạm vi.`);
    const kind = HRM_SALARY_COLUMN_KINDS.find((x) => x === c['kind']) ?? fail(`Cột "${key}": chọn cách tính.`);
    const def: HrmSalaryColumnDef = { key, title, group: group || 'Khác', scope, kind, source: null, payItemId: null, formula: null };
    if (kind === 'SYSTEM') {
      const source = HRM_SALARY_SYSTEM_SOURCES.find((x) => x === c['source']) ?? fail(`Cột "${key}": chọn dữ liệu hệ thống.`);
      if (scope === 'MONTH') fail(`Cột "${key}": dữ liệu hệ thống lấy theo nhân viên, không chọn phạm vi theo tháng.`);
      known.set(key, scope);
      return { ...def, source } as HrmSalaryColumnDef;
    }
    if (kind === 'INPUT') {
      if (scope === 'MONTH') {
        known.set(key, scope);
        return def;
      }
      const id = typeof c['payItemId'] === 'string' ? c['payItemId'] : '';
      const item = items.get(id);
      if (!item || (item.category !== 'ALLOWANCE' && item.category !== 'EARNING')) fail(`Cột "${title}": chọn khoản phụ cấp để lưu số nhập.`);
      if (usedItems.has(id)) fail(`Khoản "${item?.name}" đã có ở cột khác.`);
      usedItems.add(id);
      known.set(key, scope);
      return { ...def, payItemId: id };
    }
    const formula = typeof c['formula'] === 'string' ? c['formula'].trim() : '';
    if (!formula || formula.length > 500) fail(`Cột "${title}": nhập công thức (tối đa 500 ký tự).`);
    try {
      evaluateSalaryFormula(formula, (name) => {
        const at = known.get(name);
        if (at === undefined) throw new Error(`Từ khoá "${name}" chưa có hoặc nằm ở cột đứng sau; công thức chỉ dùng cột đứng trước.`);
        if (at === 'MONTH' && scope === 'EMPLOYEE') throw new Error(`Từ khoá "${name}" là cột theo tháng, không dùng được trong cột theo nhân viên.`);
        return 1;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Công thức không hợp lệ';
      if (!/chia cho 0/.test(message)) fail(`Cột "${title}": ${message}`);
    }
    known.set(key, scope);
    return { ...def, formula };
  });
}

export interface SalaryColumnContext {
  readonly base: number | null;
  readonly fixedAllowanceTotal: number;
  readonly insuranceBase: number | null;
  readonly dependentCount: number;
  readonly allowances: readonly HrmSalaryTableAllowance[];
}

/**
 * Giá trị các cột theo nhân viên của một dòng, theo thứ tự cột. Cột nhập: số hàng tháng của khoản (null khi khoản tính theo công,
 * giờ, KPI hoặc chưa có); cột hệ thống: số từ hồ sơ lương và chính sách; công thức: tính bằng engine công thức của bảng lương,
 * ô trống tính là 0. Công thức chỉ dùng cột đứng trước; lỗi báo theo từng ô.
 */
export function computeSalaryColumnValues(
  columns: readonly HrmSalaryColumnDef[],
  ctx: SalaryColumnContext,
): { values: Record<string, number | null>; errors: Record<string, string> } {
  const values: Record<string, number | null> = {};
  const errors: Record<string, string> = {};
  for (const col of columns) {
    if (col.scope !== 'EMPLOYEE') continue;
    if (col.kind === 'INPUT') {
      values[col.key] = ctx.allowances.find((a) => a.payItemId === col.payItemId)?.monthlyAmount ?? null;
    } else if (col.kind === 'SYSTEM') {
      values[col.key] =
        col.source === 'BASE_SALARY' ? ctx.base
        : col.source === 'FIXED_ALLOWANCE_TOTAL' ? ctx.fixedAllowanceTotal
        : col.source === 'INSURANCE_BASE' ? ctx.insuranceBase
        : col.source === 'DEPENDENT_COUNT' ? ctx.dependentCount
        : null;
    } else {
      try {
        values[col.key] = evaluateSalaryFormula(col.formula ?? '', (name) => {
          if (!(name in values)) throw new Error(`Từ khoá "${name}" chưa có hoặc nằm ở cột đứng sau`);
          return values[name] ?? 0;
        });
      } catch (error) {
        values[col.key] = null;
        errors[col.key] = error instanceof Error ? error.message : 'Công thức lỗi';
      }
    }
  }
  return { values, errors };
}

// ---- Phụ cấp riêng của nhân viên khi công ty chưa dùng chính sách lương (chế độ công thức cũ) ----

/** Khoảng ngày có hiệu lực của một phiên bản chính sách cá nhân (đã giao với khoảng ngày của phân công). */
export interface EmployeeAllowanceWindow {
  readonly from: string;
  readonly to: string | null;
  readonly lines: readonly { readonly payItemId: string; readonly method: string; readonly params: Readonly<Record<string, unknown>> }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Tiền phụ cấp riêng của nhân viên trong một kỳ: mỗi khoản "Cố định theo tháng" (không theo công) lấy số tiền của phiên bản có hiệu lực
 * từng ngày, chia theo phút theo ca của ngày đó trên tổng phút theo ca của kỳ (đúng cách engine chính sách chia đoạn ngày), nên đủ
 * một tháng thì bằng đúng số tiền hàng tháng. Các cách tính khác không áp dụng ở chế độ này (bỏ qua).
 */
export function allocateEmployeeAllowances(
  windows: readonly EmployeeAllowanceWindow[],
  days: readonly { readonly date: string; readonly scheduledMinutes: number }[],
): Map<string, number> {
  const total = days.reduce((n, d) => n + Math.max(0, d.scheduledMinutes), 0);
  const sums = new Map<string, number>();
  if (!total) return sums;
  for (const day of days) {
    const minutes = Math.max(0, day.scheduledMinutes);
    if (!minutes) continue;
    const window = [...windows]
      .filter((w) => w.from <= day.date && (w.to === null || w.to >= day.date))
      .sort((a, b) => b.from.localeCompare(a.from))[0];
    if (!window) continue;
    for (const line of window.lines) {
      const amount = num(line.params['amount']);
      if (line.method !== 'FIXED_MONTHLY' || line.params['prorate'] === 'WORKED' || amount === null || amount <= 0) continue;
      sums.set(line.payItemId, (sums.get(line.payItemId) ?? 0) + (amount * minutes) / total);
    }
  }
  return new Map([...sums].map(([id, value]) => [id, round2(value)] as [string, number]).filter(([, v]) => v > 0));
}
