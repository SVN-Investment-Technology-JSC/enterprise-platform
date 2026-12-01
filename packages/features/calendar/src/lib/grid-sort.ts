/** Sắp xếp tại chỗ cho bảng cài đặt (hàm thuần). */

export interface GridSort {
  readonly key: string;
  readonly direction: 'asc' | 'desc';
}

/** Bấm tiêu đề cột: tăng dần, rồi giảm dần, rồi bỏ sắp xếp. */
export function nextSort(current: GridSort | null, key: string): GridSort | null {
  if (!current || current.key !== key) return { key, direction: 'asc' };
  return current.direction === 'asc' ? { key, direction: 'desc' } : null;
}

export function compareValues(a: unknown, b: unknown): number {
  const empty = (value: unknown) => value === null || value === undefined || value === '';
  if (empty(a) && empty(b)) return 0;
  if (empty(a)) return 1;
  if (empty(b)) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), 'vi', { numeric: true, sensitivity: 'base' });
}

export function sortRows<T>(rows: readonly T[], sort: GridSort | null, valueOf: (row: T, key: string) => unknown): T[] {
  if (!sort) return [...rows];
  const sign = sort.direction === 'asc' ? 1 : -1;
  return rows
    .map((row, position) => ({ row, position }))
    .sort((a, b) => compareValues(valueOf(a.row, sort.key), valueOf(b.row, sort.key)) * sign || a.position - b.position)
    .map((entry) => entry.row);
}
