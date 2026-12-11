/**
 * Tính nhanh mức lương mới từ mức hiện tại: nhập % tăng, hoặc số tiền tăng, hoặc gõ thẳng mức mới; hai ô còn lại tự cập nhật
 * để kế toán không phải tính tay. Giá trị đều ở dạng chuẩn của VnNumberInput ("12.5", "-3", "").
 */

export type SalaryRaiseField = 'base' | 'pct' | 'delta';

export interface SalaryRaiseValues {
  /** Mức lương mới (đ). */
  base: string;
  /** Tăng (%): âm là giảm. */
  pct: string;
  /** Tăng thêm (đ): âm là giảm. */
  delta: string;
}

/** Mức hiện tại dùng được để tính: số hữu hạn lớn hơn 0; ngược lại trả về null (khi đó ẩn ô %). */
export function usableCurrentSalary(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parse(value: string): number | null {
  if (value.trim() === '' || value === '-') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Tăng `pct` % trên mức hiện tại, làm tròn đến đồng; null nếu ô trống hoặc kết quả âm. */
export function salaryFromPercent(current: number, pct: string): number | null {
  const p = parse(pct);
  if (p === null) return null;
  // Nhân trước, chia sau để tránh sai số số thực (10.000.000 × 1,1 …).
  const result = Math.round((current * (100 + p)) / 100);
  return result >= 0 ? result : null;
}

/** Mức mới cộng thêm `delta` đồng; null nếu ô trống hoặc kết quả âm. */
export function salaryFromDelta(current: number, delta: string): number | null {
  const d = parse(delta);
  if (d === null) return null;
  const result = Math.round(current + d);
  return result >= 0 ? result : null;
}

/** % chênh giữa mức mới và mức hiện tại, làm tròn 2 chữ số thập phân; null nếu mức mới trống. */
export function percentFromSalary(current: number, base: string): number | null {
  const b = parse(base);
  if (b === null) return null;
  return Math.round(((b - current) / current) * 10000) / 100;
}

const text = (n: number | null) => (n === null ? '' : String(n));

/**
 * Cập nhật ba ô liên động sau khi người dùng sửa `edited`. Ô trống chỉ xoá chính nó (không đụng hai ô còn lại);
 * không có mức hiện tại thì chỉ ghi ô vừa sửa.
 */
export function linkSalaryFields(
  current: number | null,
  edited: SalaryRaiseField,
  value: string,
  prev: SalaryRaiseValues,
): SalaryRaiseValues {
  const next = { ...prev, [edited]: value };
  if (current === null || parse(value) === null) return next;

  if (edited === 'base') {
    const base = parse(value) as number;
    return { base: value, pct: text(percentFromSalary(current, value)), delta: text(Math.round(base - current)) };
  }
  const base = edited === 'pct' ? salaryFromPercent(current, value) : salaryFromDelta(current, value);
  // Giảm quá mức hiện tại (âm): giữ ô vừa gõ, không ghi mức mới.
  if (base === null) return next;
  return {
    base: String(base),
    pct: edited === 'pct' ? value : text(percentFromSalary(current, String(base))),
    delta: edited === 'delta' ? value : String(base - current),
  };
}
