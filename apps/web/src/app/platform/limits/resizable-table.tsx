'use client';

import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/utils';
import { nextSort, sortRows, type Grouped, type SortState } from './limits-model';

/**
 * Bảng chuẩn tối thiểu của ERP cho màn super admin: cột nào cũng sắp xếp được (bấm tiêu đề), kéo mép tiêu đề để đổi độ
 * rộng (nhấp đúp để về độ rộng ban đầu, độ rộng nhớ theo `tableId` trên trình duyệt), chữ trong ô tự xuống dòng.
 * Danh sách phẳng một hàng tiêu đề; nhóm chỉ là dòng ngăn cách, không lồng bảng con.
 */
export interface GridColumn<T> {
  readonly key: string;
  readonly title: string;
  /** Độ rộng ban đầu (px). */
  readonly width: number;
  readonly minWidth?: number;
  /** Mặc định true. Cột thao tác đặt false. */
  readonly sortable?: boolean;
  readonly align?: 'left' | 'right';
  readonly render: (row: T) => ReactNode;
}

export interface ResizableTableProps<T> {
  /** Khoá nhớ độ rộng cột, vd `platform.tenant-limits`. */
  readonly tableId: string;
  readonly columns: readonly GridColumn<T>[];
  /** Danh sách đã gom nhóm; một nhóm không nhãn (`label` rỗng) thì không hiện dòng ngăn cách. */
  readonly groups: readonly Grouped<T>[];
  readonly rowKey: (row: T) => string;
  readonly sortValueOf: (row: T, key: string) => string | number | null | undefined;
  readonly emptyText: string;
  /** Lớp CSS thêm cho dòng (đánh dấu dòng đặc biệt). */
  readonly rowClassName?: (row: T) => string | undefined;
  readonly 'aria-label': string;
}

const WIDTHS_PREFIX = 'platform.table-widths.';
const DEFAULT_MIN_WIDTH = 72;

function readWidths(tableId: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(WIDTHS_PREFIX + tableId);
    const parsed = raw ? (JSON.parse(raw) as unknown) : undefined;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function writeWidths(tableId: string, widths: Record<string, number>): void {
  try {
    window.localStorage.setItem(WIDTHS_PREFIX + tableId, JSON.stringify(widths));
  } catch {
    // Trình duyệt chặn lưu trữ: độ rộng chỉ giữ tới khi tải lại trang.
  }
}

export function ResizableTable<T>({
  tableId,
  columns,
  groups,
  rowKey,
  sortValueOf,
  emptyText,
  rowClassName,
  'aria-label': ariaLabel,
}: ResizableTableProps<T>) {
  const [sort, setSort] = useState<SortState>();
  const [widths, setWidths] = useState<Record<string, number>>({});
  const drag = useRef<{ key: string; startX: number; startWidth: number; min: number } | null>(null);

  // Đọc độ rộng đã nhớ sau khi gắn vào trình duyệt (tránh lệch giữa máy chủ và trình duyệt khi dựng).
  useEffect(() => {
    setWidths(readWidths(tableId));
  }, [tableId]);

  const widthOf = useCallback(
    (column: GridColumn<T>) => Math.max(column.minWidth ?? DEFAULT_MIN_WIDTH, widths[column.key] ?? column.width),
    [widths],
  );
  const totalWidth = columns.reduce((sum, column) => sum + widthOf(column), 0);

  const sortedGroups = useMemo(
    () => groups.map((group) => ({ ...group, items: sortRows(group.items, sort, sortValueOf) })),
    [groups, sort, sortValueOf],
  );
  const rowCount = groups.reduce((sum, group) => sum + group.items.length, 0);

  function startResize(event: ReactPointerEvent<HTMLElement>, column: GridColumn<T>) {
    event.preventDefault();
    event.stopPropagation();
    const min = column.minWidth ?? DEFAULT_MIN_WIDTH;
    drag.current = { key: column.key, startX: event.clientX, startWidth: widthOf(column), min };
    const move = (moveEvent: PointerEvent) => {
      const current = drag.current;
      if (!current) return;
      const next = Math.max(current.min, Math.round(current.startWidth + moveEvent.clientX - current.startX));
      setWidths((previous) => ({ ...previous, [current.key]: next }));
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      drag.current = null;
      setWidths((previous) => {
        writeWidths(tableId, previous);
        return previous;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  function resetWidth(column: GridColumn<T>) {
    setWidths((previous) => {
      const next = { ...previous };
      delete next[column.key];
      writeWidths(tableId, next);
      return next;
    });
  }

  function nudge(event: ReactKeyboardEvent<HTMLElement>, column: GridColumn<T>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 16 : -16;
    setWidths((previous) => {
      const next = { ...previous, [column.key]: Math.max(column.minWidth ?? DEFAULT_MIN_WIDTH, widthOf(column) + delta) };
      writeWidths(tableId, next);
      return next;
    });
  }

  return (
    <div className="overflow-x-auto">
      <table
        aria-label={ariaLabel}
        className="w-full table-fixed border-collapse text-left text-sm"
        style={{ minWidth: totalWidth }}
      >
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={{ width: widthOf(column) }} />
          ))}
        </colgroup>
        <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
          <tr>
            {columns.map((column) => {
              const sortable = column.sortable !== false;
              const active = sort?.key === column.key ? sort.direction : undefined;
              return (
                <th
                  aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : sortable ? 'none' : undefined}
                  className={cn('relative px-4 py-2.5 align-middle tracking-normal normal-case', column.align === 'right' && 'text-right')}
                  key={column.key}
                  scope="col"
                >
                  {sortable ? (
                    <button
                      className={cn(
                        'inline-flex max-w-full items-center gap-1 break-words text-left font-semibold hover:text-slate-950',
                        column.align === 'right' && 'flex-row-reverse text-right',
                      )}
                      onClick={() => setSort((current) => nextSort(current, column.key))}
                      type="button"
                    >
                      <span>{column.title}</span>
                      {active === 'asc' ? (
                        <ArrowUp className="size-3.5 shrink-0 text-blue-600" />
                      ) : active === 'desc' ? (
                        <ArrowDown className="size-3.5 shrink-0 text-blue-600" />
                      ) : (
                        <ChevronsUpDown className="size-3.5 shrink-0 text-slate-400" />
                      )}
                    </button>
                  ) : (
                    <span>{column.title}</span>
                  )}
                  <span
                    aria-label={`Kéo để đổi độ rộng cột ${column.title}`}
                    aria-orientation="vertical"
                    className="absolute top-0 right-0 flex h-full w-3 cursor-col-resize touch-none items-center justify-center"
                    onDoubleClick={() => resetWidth(column)}
                    onKeyDown={(event) => nudge(event, column)}
                    onPointerDown={(event) => startResize(event, column)}
                    role="separator"
                    tabIndex={0}
                  >
                    <span className="h-4 w-px bg-slate-300" />
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rowCount === 0 ? (
            <tr>
              <td className="px-4 py-8 text-center text-slate-500" colSpan={columns.length}>
                {emptyText}
              </td>
            </tr>
          ) : (
            sortedGroups.map((group) => (
              <GroupRows columns={columns} group={group} key={group.key} rowClassName={rowClassName} rowKey={rowKey} />
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function GroupRows<T>({
  columns,
  group,
  rowKey,
  rowClassName,
}: {
  columns: readonly GridColumn<T>[];
  group: Grouped<T>;
  rowKey: (row: T) => string;
  rowClassName?: (row: T) => string | undefined;
}) {
  if (group.items.length === 0) return null;
  return (
    <>
      {group.label ? (
        <tr className="bg-slate-50/70">
          <th
            className="px-4 py-1.5 text-left text-[11px] font-bold tracking-wide text-slate-500 uppercase"
            colSpan={columns.length}
            scope="colgroup"
          >
            {group.label}
          </th>
        </tr>
      ) : null}
      {group.items.map((row) => (
        <tr className={cn('align-top transition-colors hover:bg-slate-50/80', rowClassName?.(row))} key={rowKey(row)}>
          {columns.map((column) => (
            <td
              className={cn('px-4 py-3 break-words whitespace-normal', column.align === 'right' && 'text-right')}
              key={column.key}
            >
              {column.render(row)}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}
