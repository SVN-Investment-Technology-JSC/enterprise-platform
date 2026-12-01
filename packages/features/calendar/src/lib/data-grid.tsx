'use client';

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { nextSort, sortRows, type GridSort } from './grid-sort';
import styles from './data-grid.module.css';

export interface GridColumn<T> {
  readonly key: string;
  readonly header: string;
  /** Độ rộng ban đầu (px); kéo mép tiêu đề để đổi. */
  readonly width: number;
  /** Giá trị sắp xếp; bỏ trống thì cột không sắp xếp được (chỉ cột thao tác). */
  readonly sortValue?: (row: T) => unknown;
  readonly render: (row: T) => ReactNode;
}

const MIN_WIDTH = 56;

/**
 * Bảng chuẩn của Cài đặt Lịch biểu: bấm tiêu đề để sắp xếp (tăng, giảm, bỏ), kéo mép tiêu đề để giãn cột (nhấp đúp để
 * về độ rộng ban đầu), chữ trong ô tự xuống dòng nên hiển thị đủ nội dung.
 */
export function DataGrid<T>({ columns, rows, rowKey, label, empty }: { readonly columns: readonly GridColumn<T>[]; readonly rows: readonly T[]; readonly rowKey: (row: T) => string; readonly label: string; readonly empty: string }) {
  const [sort, setSort] = useState<GridSort | null>(null);
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({});
  const drag = useRef<{ key: string; startX: number; startWidth: number } | null>(null);
  const sorted = useMemo(
    () => sortRows(rows, sort, (row, key) => columns.find((column) => column.key === key)?.sortValue?.(row)),
    [rows, sort, columns],
  );
  const widthOf = (column: GridColumn<T>) => widths[column.key] ?? column.width;

  const startResize = (event: ReactMouseEvent, column: GridColumn<T>) => {
    event.preventDefault();
    event.stopPropagation();
    drag.current = { key: column.key, startX: event.clientX, startWidth: widthOf(column) };
    const move = (moveEvent: MouseEvent) => {
      const current = drag.current;
      if (!current) return;
      const width = Math.max(MIN_WIDTH, current.startWidth + moveEvent.clientX - current.startX);
      setWidths((all) => ({ ...all, [current.key]: width }));
    };
    const stop = () => {
      drag.current = null;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
  };

  const resizeByKey = (event: ReactKeyboardEvent, column: GridColumn<T>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 16 : -16;
    setWidths((all) => ({ ...all, [column.key]: Math.max(MIN_WIDTH, widthOf(column) + delta) }));
  };

  return (
    <div className={styles.wrap}>
      <table className={styles.table} aria-label={label}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={{ width: widthOf(column) }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sort?.key === column.key ? sort.direction : null;
              return (
                <th key={column.key} scope="col" aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : undefined}>
                  {column.sortValue ? (
                    <button type="button" className={styles.sortBtn} onClick={() => setSort(nextSort(sort, column.key))}>
                      <span>{column.header}</span>
                      {active === 'asc' ? <ArrowUp size={13} aria-hidden /> : active === 'desc' ? <ArrowDown size={13} aria-hidden /> : <ArrowUpDown size={13} className={styles.sortIdle} aria-hidden />}
                    </button>
                  ) : (
                    <span className={styles.plainHead}>{column.header}</span>
                  )}
                  <span
                    className={styles.resizeHandle}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Kéo để đổi độ rộng cột ${column.header}`}
                    tabIndex={0}
                    onMouseDown={(event) => startResize(event, column)}
                    onKeyDown={(event) => resizeByKey(event, column)}
                    onDoubleClick={() => setWidths((all) => ({ ...all, [column.key]: column.width }))}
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
            sorted.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((column) => (
                  <td key={column.key}>{column.render(row)}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
