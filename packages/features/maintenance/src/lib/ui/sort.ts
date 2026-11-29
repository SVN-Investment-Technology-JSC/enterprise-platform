/**
 * Sắp xếp dùng chung cho mọi bảng của Bảo trì. Bấm tiêu đề cột: tăng dần → giảm dần → bỏ sắp xếp.
 * Ô trống luôn xếp cuối dù tăng hay giảm; chữ so theo tiếng Việt, số trong chữ so theo giá trị (BT-2 trước BT-10).
 */

export type SortDirection = 'asc' | 'desc';
export type SortState = { readonly key: string; readonly direction: SortDirection } | null;

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === '' || (typeof value === 'number' && Number.isNaN(value));

function comparable(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || typeof value === 'string') return value;
  return String(value);
}

/** So hai giá trị khác rỗng. */
export function compareValues(left: unknown, right: unknown): number {
  const a = comparable(left);
  const b = comparable(right);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'vi', { numeric: true, sensitivity: 'base' });
}

/** Trạng thái sắp xếp sau khi bấm cột `key`. */
export function nextSort(current: SortState, key: string): SortState {
  if (!current || current.key !== key) return { key, direction: 'asc' };
  return current.direction === 'asc' ? { key, direction: 'desc' } : null;
}

/** Bản sao đã sắp xếp (ổn định). `sort` rỗng thì giữ nguyên thứ tự. */
export function sortRows<T>(rows: readonly T[], sort: SortState, valueOf: (row: T) => unknown): T[] {
  if (!sort) return [...rows];
  const sign = sort.direction === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, value: valueOf(row) }))
    .sort((left, right) => {
      const leftEmpty = isEmpty(left.value);
      const rightEmpty = isEmpty(right.value);
      if (leftEmpty || rightEmpty) return leftEmpty === rightEmpty ? left.index - right.index : leftEmpty ? 1 : -1;
      return sign * compareValues(left.value, right.value) || left.index - right.index;
    })
    .map((entry) => entry.row);
}
