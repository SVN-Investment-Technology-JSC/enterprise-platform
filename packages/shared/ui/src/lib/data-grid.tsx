'use client';

import { Fragment, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import styles from './data-grid.module.css';

export interface DataGridColumn<Row> {
  readonly key: string;
  readonly title: ReactNode;
  /** Nội dung ô; vắng thì hiện `sortValue` (hoặc rỗng). */
  readonly render?: (row: Row) => ReactNode;
  /** Giá trị để sắp xếp; vắng thì cột không sắp xếp được. */
  readonly sortValue?: (row: Row) => string | number | null | undefined;
  /** Bề ngang ban đầu (px). */
  readonly width?: number;
  readonly align?: 'left' | 'right' | 'center';
}

export interface DataGridProps<Row> {
  readonly columns: readonly DataGridColumn<Row>[];
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  readonly empty?: ReactNode;
  readonly onRowClick?: (row: Row) => void;
  /** Dòng tô nhạt (ví dụ dòng tổng nhóm). */
  readonly rowClassName?: (row: Row) => string | undefined;
  readonly className?: string;
  /** Chiều cao tối đa vùng cuộn; tiêu đề cột dính trên cùng. */
  readonly maxHeight?: number | string;
  /**
   * Nội dung lồng ngay dưới một dòng, trải hết bề ngang (ví dụ phụ lục dưới hợp đồng gốc). Sắp xếp theo dòng cha, nội dung
   * lồng luôn đi theo dòng của nó. Trả null thì không có gì.
   */
  readonly renderBelow?: (row: Row) => ReactNode;
}

type Sort = { key: string; dir: 1 | -1 } | null;

const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

export function compareSortValues(a: string | number | null | undefined, b: string | number | null | undefined): number {
  const emptyA = a === null || a === undefined || a === '';
  const emptyB = b === null || b === undefined || b === '';
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return collator.compare(String(a), String(b));
}

/**
 * Bảng gọn theo chuẩn ERP: bấm tiêu đề để sắp xếp (tăng, giảm, bỏ), kéo mép phải tiêu đề để đổi bề ngang, mọi ô tự xuống
 * dòng. Dữ liệu đã nằm hết ở máy (danh sách nhỏ, báo cáo đã tổng hợp); không phân trang.
 */
export function DataGrid<Row>({
  columns,
  rows,
  rowKey,
  empty = 'Chưa có dữ liệu',
  onRowClick,
  rowClassName,
  className,
  maxHeight,
  renderBelow,
}: DataGridProps<Row>) {
  const [sort, setSort] = useState<Sort>(null);
  const [widths, setWidths] = useState<Record<string, number>>({});

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const column = columns.find((c) => c.key === sort.key);
    if (!column?.sortValue) return rows;
    const value = column.sortValue;
    return [...rows].sort((a, b) => compareSortValues(value(a), value(b)) * sort.dir);
  }, [rows, columns, sort]);

  const toggleSort = (key: string) =>
    setSort((current) =>
      !current || current.key !== key ? { key, dir: 1 } : current.dir === 1 ? { key, dir: -1 } : null,
    );

  const startResize = (key: string, event: ReactMouseEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const th = (event.currentTarget.parentElement as HTMLElement | null) ?? undefined;
    const startWidth = th?.getBoundingClientRect().width ?? 120;
    const startX = event.clientX;
    const move = (moveEvent: MouseEvent) =>
      setWidths((current) => ({ ...current, [key]: Math.max(60, Math.round(startWidth + moveEvent.clientX - startX)) }));
    const stop = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
      document.body.style.removeProperty('cursor');
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
  };

  return (
    <div
      className={[styles.wrap, className].filter(Boolean).join(' ')}
      style={maxHeight !== undefined ? { maxHeight } : undefined}
    >
      <table className={styles.table}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={{ width: widths[column.key] ?? column.width }} />
          ))}
        </colgroup>
        <thead className={styles.head}>
          <tr>
            {columns.map((column) => {
              const active = sort?.key === column.key;
              const sortable = Boolean(column.sortValue);
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={active ? (sort?.dir === 1 ? 'ascending' : 'descending') : undefined}
                  className={styles.th}
                  style={{ textAlign: column.align ?? 'left' }}
                >
                  {sortable ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className={styles.sortButton}
                      title="Bấm để sắp xếp"
                    >
                      {column.title}
                      <span aria-hidden className={active ? styles.sortIconActive : styles.sortIcon}>
                        {active && sort?.dir === -1 ? '▼' : '▲'}
                      </span>
                    </button>
                  ) : (
                    <span className={styles.title}>{column.title}</span>
                  )}
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    title="Kéo để đổi bề ngang cột"
                    onMouseDown={(event) => startResize(column.key, event)}
                    className={styles.resizer}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className={styles.empty}>
                {empty}
              </td>
            </tr>
          ) : (
            sorted.map((row) => {
              const below = renderBelow?.(row);
              return (
                <Fragment key={rowKey(row)}>
                  <tr
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    className={[styles.row, onRowClick ? styles.clickable : '', rowClassName?.(row) ?? ''].filter(Boolean).join(' ')}
                  >
                    {columns.map((column) => (
                      <td
                        key={column.key}
                        className={styles.td}
                        style={{ textAlign: column.align ?? 'left' }}
                      >
                        {column.render ? column.render(row) : (column.sortValue?.(row) ?? '')}
                      </td>
                    ))}
                  </tr>
                  {below ? (
                    <tr className={styles.row}>
                      <td colSpan={columns.length} className={styles.td}>
                        {below}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
