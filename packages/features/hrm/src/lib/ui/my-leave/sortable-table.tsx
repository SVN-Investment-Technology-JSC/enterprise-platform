'use client';

import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, ChevronsUpDown } from 'lucide-react';
import { sortRows, type SortDirection, type SortValue } from '../../my-leave-model';

export interface SortableColumn<T> {
  readonly key: string;
  readonly label: string;
  /** Độ rộng ban đầu (px); người dùng kéo mép tiêu đề để đổi. */
  readonly width: number;
  readonly min?: number;
  readonly align?: 'left' | 'right';
  /** Giá trị dùng để sắp xếp cột này. */
  readonly sortValue: (row: T) => SortValue;
  readonly render: (row: T) => ReactNode;
}

interface Props<T> {
  readonly label: string;
  readonly columns: readonly SortableColumn<T>[];
  readonly rows: readonly T[];
  readonly rowKey: (row: T) => string;
  readonly empty: string;
  readonly loading?: boolean;
  readonly testId?: string;
  /** Sắp xếp do bên ngoài giữ (ví dụ sắp xếp ở máy chủ khi phân trang): bảng không tự sắp xếp lại `rows`. */
  readonly sort?: TableSort | null;
  readonly onSortChange?: (sort: TableSort | null) => void;
  /** Bấm (hoặc Enter) vào dòng để mở chi tiết. */
  readonly onRowClick?: (row: T) => void;
}

export interface TableSort {
  readonly key: string;
  readonly direction: SortDirection;
}

const MIN_WIDTH = 72;

/**
 * Bảng theo chuẩn bảng của ERP: bấm tiêu đề để sắp xếp mọi cột (tăng, giảm, bỏ sắp xếp), kéo mép tiêu đề để đổi độ rộng cột
 * (cũng bằng phím mũi tên trái phải, bấm đúp để về mặc định), ô tự xuống dòng, không cắt chữ.
 */
export function SortableTable<T>({
  label,
  columns,
  rows,
  rowKey,
  empty,
  loading = false,
  testId,
  sort: controlledSort,
  onSortChange,
  onRowClick,
}: Props<T>) {
  const [localSort, setLocalSort] = useState<TableSort | null>(null);
  const controlled = onSortChange !== undefined;
  const sort = controlled ? (controlledSort ?? null) : localSort;
  const [widths, setWidths] = useState<Record<string, number>>({});
  const widthsRef = useRef(widths);
  widthsRef.current = widths;
  const widthOf = (c: SortableColumn<T>) => widths[c.key] ?? c.width;
  const minOf = (c: SortableColumn<T>) => c.min ?? MIN_WIDTH;
  const tableWidth = columns.reduce((sum, c) => sum + widthOf(c), 0);

  const sorted = useMemo(
    () =>
      controlled ? [...rows] : sortRows(rows, columns.find((c) => c.key === sort?.key)?.sortValue, sort?.direction ?? 'asc'),
    [rows, columns, sort, controlled],
  );

  const toggleSort = (key: string) => {
    const next: TableSort | null =
      sort?.key !== key ? { key, direction: 'asc' } : sort.direction === 'asc' ? { key, direction: 'desc' } : null;
    if (controlled) onSortChange(next);
    else setLocalSort(next);
  };

  const setWidth = (c: SortableColumn<T>, width: number) => {
    const next = { ...widthsRef.current, [c.key]: Math.max(minOf(c), Math.round(width)) };
    widthsRef.current = next;
    setWidths(next);
  };
  const startResize = (event: ReactPointerEvent<HTMLElement>, c: SortableColumn<T>) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = widthOf(c);
    handle.setPointerCapture?.(event.pointerId);
    const move = (e: PointerEvent) => setWidth(c, startWidth + e.clientX - startX);
    const stop = (e: PointerEvent) => {
      handle.releasePointerCapture?.(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };
  const resizeByKey = (event: ReactKeyboardEvent<HTMLElement>, c: SortableColumn<T>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setWidth(c, widthOf(c) + (event.key === 'ArrowRight' ? 16 : -16));
  };
  const resetWidth = (c: SortableColumn<T>) => {
    const rest = Object.fromEntries(Object.entries(widthsRef.current).filter(([key]) => key !== c.key));
    widthsRef.current = rest;
    setWidths(rest);
  };

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table
        aria-label={label}
        data-testid={testId}
        className="border-collapse text-xs"
        style={{ tableLayout: 'fixed', width: tableWidth, minWidth: '100%' }}
      >
        <colgroup>
          {columns.map((c) => (
            <col key={c.key} style={{ width: widthOf(c) }} />
          ))}
        </colgroup>
        <thead className="bg-slate-50">
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key ? sort.direction : null;
              const Icon = active === 'asc' ? ChevronUp : active === 'desc' ? ChevronDown : ChevronsUpDown;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none'}
                  className="relative px-3 py-2.5 text-[12px] font-bold text-slate-600"
                >
                  <button
                    type="button"
                    onClick={() => toggleSort(c.key)}
                    className={`inline-flex w-full items-center gap-1 text-left font-bold outline-none hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-400 ${
                      c.align === 'right' ? 'justify-end text-right' : 'justify-start'
                    }`}
                  >
                    <span className="whitespace-normal break-words">{c.label}</span>
                    <Icon aria-hidden="true" className={`size-3 shrink-0 ${active ? 'text-blue-600' : 'text-slate-300'}`} />
                  </button>
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Đổi độ rộng cột ${c.label}`}
                    tabIndex={0}
                    title="Kéo để đổi độ rộng cột, bấm đúp để về mặc định"
                    onPointerDown={(e) => startResize(e, c)}
                    onKeyDown={(e) => resizeByKey(e, c)}
                    onDoubleClick={() => resetWidth(c)}
                    className="absolute right-0 top-0 z-10 flex h-full w-3 cursor-col-resize touch-none items-center justify-center outline-none hover:bg-blue-100/60 focus-visible:bg-blue-100 [&>i]:h-4 [&>i]:w-px [&>i]:bg-slate-300"
                  >
                    <i />
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-800">
          {loading ? (
            <tr>
              <td colSpan={columns.length} className="px-3 py-8 text-center text-slate-400">
                Đang tải...
              </td>
            </tr>
          ) : sorted.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="px-3 py-8 text-center text-slate-500">
                {empty}
              </td>
            </tr>
          ) : (
            sorted.map((row) => (
              <tr
                key={rowKey(row)}
                {...(onRowClick
                  ? {
                      tabIndex: 0,
                      onClick: () => onRowClick(row),
                      onKeyDown: (event: ReactKeyboardEvent<HTMLTableRowElement>) => {
                        if (event.key === 'Enter') onRowClick(row);
                      },
                      className: 'cursor-pointer outline-none hover:bg-blue-50/40 focus-visible:bg-blue-50',
                    }
                  : {})}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={`whitespace-normal break-words px-3 py-2 align-top ${
                      c.align === 'right' ? 'text-right tabular-nums' : 'text-left'
                    }`}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
