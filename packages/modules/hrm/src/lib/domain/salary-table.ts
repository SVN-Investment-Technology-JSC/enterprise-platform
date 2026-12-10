/**
 * Bảng "Mức lương nhân viên": quy tắc thuần (không đọc DB) để biến dòng chính sách lương đang áp cho một nhân viên
 * thành các ô phụ cấp, tổng phụ cấp xác định được và cơ sở đóng bảo hiểm.
 */
import type { HrmPayItemCategory, HrmSalaryTableAllowance } from '@enterprise-platform/contracts-hrm';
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
