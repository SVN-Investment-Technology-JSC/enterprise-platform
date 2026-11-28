/**
 * Sắp xếp cột bảng. Trên đường truyền là tham số `sort=<key>` (tăng dần) hoặc `sort=-<key>` (giảm dần), cùng định dạng
 * API CRM nhận. `key` trùng `dataIndex` của cột để bảng tự hiện mũi tên đúng cột.
 */
export type SortDirection = 'asc' | 'desc';

export interface SortState {
  readonly key: string;
  readonly direction: SortDirection;
}

/** `{ key: 'name', direction: 'desc' }` thành `-name`; không sắp xếp thì rỗng. */
export function toSortParam(sort: SortState | undefined): string | undefined {
  if (!sort?.key) return undefined;
  return sort.direction === 'desc' ? `-${sort.key}` : sort.key;
}

/** Ngược lại của `toSortParam`; chuỗi rỗng hoặc sai dạng thì không sắp xếp. */
export function parseSortParam(value: string | null | undefined): SortState | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const desc = text.startsWith('-');
  const key = desc ? text.slice(1) : text;
  if (!/^[A-Za-z][A-Za-z0-9_.]*$/.test(key)) return undefined;
  return { key, direction: desc ? 'desc' : 'asc' };
}

/** Bấm tiêu đề cột: chưa sắp xếp → tăng dần → giảm dần → bỏ sắp xếp (về thứ tự mặc định). */
export function nextSort(current: SortState | undefined, key: string): SortState | undefined {
  if (current?.key !== key) return { key, direction: 'asc' };
  if (current.direction === 'asc') return { key, direction: 'desc' };
  return undefined;
}

/** Thứ tự antd cho cột đang sắp xếp (`sortOrder` của cột). */
export function antdSortOrder(sort: SortState | undefined, key: string): 'ascend' | 'descend' | null {
  if (sort?.key !== key) return null;
  return sort.direction === 'asc' ? 'ascend' : 'descend';
}

const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

/**
 * So sánh hai giá trị để sắp xếp tại chỗ (danh sách đã tải đủ, không phân trang ở server). Giá trị trống luôn ở cuối
 * dù tăng hay giảm; chữ so theo tiếng Việt, số theo giá trị, ngày ISO theo thời điểm.
 */
export function compareValues(a: unknown, b: unknown, direction: SortDirection = 'asc'): number {
  const emptyA = a === null || a === undefined || a === '';
  const emptyB = b === null || b === undefined || b === '';
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
  const sign = direction === 'desc' ? -1 : 1;
  if (typeof a === 'number' && typeof b === 'number') return (a - b) * sign;
  if (typeof a === 'boolean' && typeof b === 'boolean') return (Number(a) - Number(b)) * sign;
  return collator.compare(String(a), String(b)) * sign;
}

/** Bản sao đã sắp xếp theo `sort`; không sắp xếp thì giữ nguyên thứ tự. */
export function sortRows<T>(rows: readonly T[], sort: SortState | undefined, read?: (row: T, key: string) => unknown): T[] {
  if (!sort) return [...rows];
  const get = read ?? ((row: T, key: string) => readPath(row, key));
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => compareValues(get(left.row, sort.key), get(right.row, sort.key), sort.direction) || left.index - right.index)
    .map((entry) => entry.row);
}

function readPath(row: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, part) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined), row);
}
