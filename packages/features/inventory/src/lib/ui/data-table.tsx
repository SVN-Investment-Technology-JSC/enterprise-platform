'use client';

import { ChevronDown, ChevronUp, ChevronsUpDown } from 'lucide-react';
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
import { cn } from './cn';
import { nextSort, sortRows, type SortState } from './sort';
import { PagerNav } from './pager-nav';
import { TablePagerBar } from './table-pager-bar';

/**
 * Bảng chuẩn của mọi màn Bảo trì. Ba điều bắt buộc, luôn có sẵn, không phải tự làm lại ở từng màn:
 *  1. Cột nào cũng sắp xếp được (bấm tiêu đề: tăng, giảm, bỏ). `sortValue: false` chỉ dành cho cột thao tác.
 *  2. Kéo mép phải tiêu đề để co giãn cột (bấm đúp để về độ rộng ban đầu); độ rộng nhớ theo `tableId` trên máy này.
 *  3. Chữ trong ô tự xuống dòng, không bao giờ cắt bằng "…".
 *
 * 4. Phân trang mặc định (10/20/50/100 dòng, nhớ lựa chọn theo bảng). Bảng đã tự cắt trang ở nơi khác truyền
 *    `pagination.controlled`; chỉ bảng thật sự ngắn mới được tắt bằng `pagination={false}`.
 *
 * Sắp xếp mặc định làm tại chỗ trên các dòng đang có. Danh sách phân trang ở máy chủ truyền `sort` và `onSortChange`
 * để tự gọi API với khoá sắp xếp (bảng khi đó không sắp xếp lại dòng).
 */
export interface DataColumn<T> {
  /** Khoá cột: dùng làm khoá sắp xếp và lưu độ rộng. Không đổi tên sau khi đã phát hành. */
  readonly key: string;
  readonly header: ReactNode;
  /** Tên cột đọc cho người dùng đọc màn hình; mặc định là `header` nếu là chữ. */
  readonly label?: string;
  /** Độ rộng ban đầu (px), mặc định 140. */
  readonly width?: number;
  /** Độ rộng nhỏ nhất khi kéo (px), mặc định 72. */
  readonly minWidth?: number;
  readonly align?: 'left' | 'right' | 'center';
  /** Giá trị để sắp xếp. Bỏ trống thì không sắp xếp được: chỉ nên là `false` cho cột thao tác. */
  readonly sortValue?: ((row: T) => unknown) | false;
  readonly render: (row: T, index: number) => ReactNode;
  readonly cellClassName?: string;
}

export interface PaginationConfig {
  readonly pageSizeOptions?: readonly number[];
  readonly defaultPageSize?: number;
  /** Điều khiển từ ngoài: `rows` là các dòng của trang hiện tại, `total` là tổng số dòng sau khi lọc. */
  readonly controlled?: {
    readonly page: number;
    readonly pageSize: number;
    readonly total: number;
    readonly onPageChange: (page: number) => void;
    readonly onPageSizeChange: (pageSize: number) => void;
  };
}

export interface DataTableProps<T> {
  /** Mã bảng ổn định, ví dụ `maintenance.history`: nơi lưu độ rộng cột. */
  readonly tableId: string;
  readonly columns: readonly DataColumn<T>[];
  readonly rows: readonly T[];
  readonly rowKey: (row: T) => string;
  readonly 'aria-label': string;
  readonly onRowClick?: (row: T) => void;
  /** Dòng đang chọn (tô nền). */
  readonly selectedKey?: string | null;
  /** Nội dung khi không có dòng nào (nói vì sao trống và việc tiếp theo). */
  readonly empty?: ReactNode;
  readonly loading?: boolean;
  /** Sắp xếp ban đầu (tại chỗ). */
  readonly defaultSort?: SortState;
  /** Sắp xếp do máy chủ làm: truyền cả hai thì bảng không tự sắp xếp lại dòng. */
  readonly sort?: SortState;
  readonly onSortChange?: (next: SortState) => void;
  /** Phân trang; mặc định bật (tại chỗ). `false` chỉ cho bảng rất ngắn. */
  readonly pagination?: false | PaginationConfig;
  /** Chữ bổ sung cạnh phần tóm tắt ở chân bảng, ví dụ "Sắp xếp trong 200 dòng đã tải". */
  readonly summaryExtra?: ReactNode;
  /** Nút bổ sung bên phải chân bảng, ví dụ "Tải thêm". */
  readonly footerExtra?: ReactNode;
  readonly className?: string;
}

const PAGE_SIZES = [10, 20, 50, 100] as const;
const DEFAULT_WIDTH = 140;
const DEFAULT_MIN = 72;
const STORAGE_PREFIX = 'inventory.table.';

function loadWidths(tableId: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + tableId);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0));
  } catch {
    return {};
  }
}

function saveWidths(tableId: string, widths: Record<string, number>) {
  try {
    window.localStorage.setItem(STORAGE_PREFIX + tableId, JSON.stringify(widths));
  } catch {
    // Không lưu được (chế độ riêng tư, hết dung lượng): vẫn dùng bình thường, chỉ không nhớ lần sau.
  }
}

const ALIGN: Record<NonNullable<DataColumn<unknown>['align']>, string> = { left: 'text-left', right: 'text-right', center: 'text-center' };

export function DataTable<T>({
  tableId,
  columns,
  rows,
  rowKey,
  'aria-label': ariaLabel,
  onRowClick,
  selectedKey,
  empty,
  loading = false,
  defaultSort = null,
  sort: controlledSort,
  onSortChange,
  pagination,
  summaryExtra,
  footerExtra,
  className,
}: DataTableProps<T>) {
  const serverSort = onSortChange !== undefined;
  const [innerSort, setInnerSort] = useState<SortState>(defaultSort);
  const sort = serverSort ? (controlledSort ?? null) : innerSort;
  const [widths, setWidths] = useState<Record<string, number>>(() => (typeof window === 'undefined' ? {} : loadWidths(tableId)));
  const widthsRef = useRef(widths);
  widthsRef.current = widths;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    // Đo lại thêm một nhịp sau: thanh cuộn dọc có thể hiện/ẩn ngay sau lần đo đầu và làm bề rộng dùng được đổi.
    const measure = () => {
      setContainerWidth(element.clientWidth);
      requestAnimationFrame(() => setContainerWidth(element.clientWidth));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // Thanh cuộn dọc hiện/ẩn khi số dòng đổi làm bề rộng dùng được đổi mà khung không báo: theo dõi cả bảng bên trong.
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
  // Thanh cuộn dọc hiện ra sau khi dòng nạp xong làm bề rộng dùng được hẹp đi mà khung không báo đổi kích thước:
  // sau mỗi lần vẽ đo lại, chỉ đặt lại khi lệch để không vòng lặp.
  useEffect(() => {
    const width = scrollRef.current?.clientWidth;
    if (width && width !== containerWidth) setContainerWidth(width);
  });

  /**
   * Bề rộng từng cột. Cột chưa được người dùng chỉnh tay tự co lại (không dưới `minWidth`) khi tổng vượt bề rộng khung,
   * để bảng vừa một khung hình và chỉ cuộn ngang khi thật sự không đủ chỗ. Cột đã chỉnh tay giữ đúng bề rộng đã chọn.
   */
  const fitted = useMemo(() => {
    const base = columns.map((column) => widths[column.key] ?? column.width ?? DEFAULT_WIDTH);
    const sum = base.reduce((total, width) => total + width, 0);
    // Chừa 1px cho viền: nếu không, làm tròn có thể làm bảng rộng hơn khung vài px và hiện thanh cuộn ngang vô nghĩa.
    const target = containerWidth - 1;
    if (!containerWidth || sum <= target) return base;
    const capacity = columns.map((column, index) => (column.key in widths ? 0 : Math.max(0, base[index] - (column.minWidth ?? DEFAULT_MIN))));
    const totalCapacity = capacity.reduce((total, value) => total + value, 0);
    if (totalCapacity === 0) return base;
    const take = Math.min(sum - target, totalCapacity);
    // Chia phần cần bớt theo sức co của từng cột, làm tròn xuống rồi chia nốt số dư từng px (không vượt sức co) để
    // tổng bớt ĐÚNG bằng `take`: làm tròn lên từng cột sẽ bớt thiếu vài px và hiện thanh cuộn ngang vô nghĩa.
    const shares = capacity.map((value) => Math.floor((value / totalCapacity) * take));
    let rest = take - shares.reduce((total, value) => total + value, 0);
    for (let pass = 0; rest > 0 && pass < 8; pass += 1) {
      for (let index = 0; index < shares.length && rest > 0; index += 1) {
        if (shares[index] < capacity[index]) {
          shares[index] += 1;
          rest -= 1;
        }
      }
    }
    return base.map((width, index) => width - shares[index]);
  }, [columns, widths, containerWidth]);
  const widthOf = (column: DataColumn<T>) => fitted[columns.indexOf(column)] ?? column.width ?? DEFAULT_WIDTH;
  const tableWidth = fitted.reduce((sum, width) => sum + width, 0);

  const shown = useMemo(() => {
    if (serverSort || !sort) return rows;
    const column = columns.find((entry) => entry.key === sort.key);
    if (!column || !column.sortValue) return rows;
    return sortRows(rows, sort, column.sortValue);
  }, [columns, rows, serverSort, sort]);

  // Phân trang: tại chỗ (mặc định) hoặc điều khiển từ ngoài.
  const paged = pagination !== false;
  const config: PaginationConfig = pagination === false || pagination === undefined ? {} : pagination;
  const sizeOptions = config.pageSizeOptions ?? PAGE_SIZES;
  const [innerPage, setInnerPage] = useState(1);
  const [innerSize, setInnerSize] = useState<number>(() => {
    const wanted = config.defaultPageSize ?? 20;
    if (typeof window === 'undefined') return wanted;
    try {
      const saved = Number(window.localStorage.getItem(`${STORAGE_PREFIX}${tableId}.pageSize`));
      return sizeOptions.includes(saved) ? saved : wanted;
    } catch {
      return wanted;
    }
  });
  const controlled = config.controlled;
  const pageSize = controlled?.pageSize ?? innerSize;
  const total = controlled?.total ?? shown.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(controlled?.page ?? innerPage, pageCount);
  const visible = !paged || controlled ? shown : shown.slice((page - 1) * pageSize, page * pageSize);
  const goToPage = (next: number) => {
    const clamped = Math.min(Math.max(1, next), pageCount);
    if (controlled) controlled.onPageChange(clamped);
    else setInnerPage(clamped);
  };
  const changePageSize = (next: number) => {
    if (controlled) controlled.onPageSizeChange(next);
    else {
      setInnerSize(next);
      setInnerPage(1);
      try {
        window.localStorage.setItem(`${STORAGE_PREFIX}${tableId}.pageSize`, String(next));
      } catch {
        // Không nhớ được lựa chọn: vẫn dùng bình thường.
      }
    }
  };

  const changeSort = (key: string) => {
    const next = nextSort(sort, key);
    if (serverSort) onSortChange(next);
    else setInnerSort(next);
    if (!controlled) setInnerPage(1);
  };

  const setWidth = useCallback((column: DataColumn<T>, width: number, persist: boolean) => {
    const clamped = Math.max(column.minWidth ?? DEFAULT_MIN, Math.round(width));
    const next = { ...widthsRef.current, [column.key]: clamped };
    widthsRef.current = next;
    setWidths(next);
    if (persist) saveWidths(tableId, next);
  }, [tableId]);

  const startResize = (event: ReactPointerEvent<HTMLElement>, column: DataColumn<T>) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = widthOf(column);
    handle.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => setWidth(column, startWidth + moveEvent.clientX - startX, false);
    const stop = (upEvent: PointerEvent) => {
      handle.releasePointerCapture(upEvent.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      saveWidths(tableId, widthsRef.current);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  const resizeByKey = (event: ReactKeyboardEvent<HTMLElement>, column: DataColumn<T>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setWidth(column, widthOf(column) + (event.key === 'ArrowRight' ? 16 : -16), true);
  };

  const resetWidth = (column: DataColumn<T>) => {
    const rest = Object.fromEntries(Object.entries(widthsRef.current).filter(([key]) => key !== column.key));
    widthsRef.current = rest;
    setWidths(rest);
    saveWidths(tableId, rest);
  };

  return (
    <div className={cn('flex min-h-0 w-full flex-col', className)}>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
      <table className="border-collapse text-left text-sm" style={{ tableLayout: 'fixed', width: tableWidth, minWidth: '100%' }} aria-label={ariaLabel} aria-busy={loading}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={{ width: widthOf(column) }} />
          ))}
        </colgroup>
        <thead className="sticky top-0 z-10 bg-slate-50">
          <tr>
            {columns.map((column) => {
              const sortable = column.sortValue !== false && (serverSort || column.sortValue !== undefined);
              const active = sort?.key === column.key ? sort.direction : null;
              const label = column.label ?? (typeof column.header === 'string' ? column.header : column.key);
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : sortable ? 'none' : undefined}
                  className={cn('relative border-b border-slate-200 p-0 text-xs font-semibold uppercase tracking-wide text-slate-600', ALIGN[column.align ?? 'left'])}
                >
                  {sortable ? (
                    <button
                      type="button"
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-1 border-0 bg-transparent py-2.5 pl-2.5 pr-3 text-inherit [font:inherit] [letter-spacing:inherit] [text-transform:inherit] hover:bg-slate-100',
                        column.align === 'right' ? 'justify-end' : column.align === 'center' ? 'justify-center' : 'justify-start',
                      )}
                      aria-label={`Sắp xếp theo ${label}`}
                      onClick={() => changeSort(column.key)}
                    >
                      <span className="min-w-0 break-words text-left">{column.header}</span>
                      {active === 'asc' ? (
                        <ChevronUp className="size-3.5 flex-none text-blue-600" aria-hidden="true" />
                      ) : active === 'desc' ? (
                        <ChevronDown className="size-3.5 flex-none text-blue-600" aria-hidden="true" />
                      ) : (
                        <ChevronsUpDown className="size-3.5 flex-none text-slate-300" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    <span className="block py-2.5 pl-2.5 pr-3 break-words">{column.header}</span>
                  )}
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Đổi độ rộng cột ${label}`}
                    tabIndex={0}
                    className="absolute top-0 right-0 z-20 flex h-full w-3 cursor-col-resize touch-none items-center justify-center outline-none hover:bg-blue-100/60 focus-visible:bg-blue-100 [&>i]:h-4 [&>i]:w-px [&>i]:bg-slate-300"
                    onPointerDown={(event) => startResize(event, column)}
                    onDoubleClick={() => resetWidth(column)}
                    onKeyDown={(event) => resizeByKey(event, column)}
                  >
                    <i />
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="px-4 py-14 text-center text-sm text-slate-500">
                {loading ? 'Đang tải dữ liệu…' : (empty ?? 'Không có dữ liệu.')}
              </td>
            </tr>
          ) : (
            visible.map((row, index) => {
              const key = rowKey(row);
              return (
                <tr
                  key={key}
                  className={cn(
                    'border-b border-slate-100 transition-colors',
                    onRowClick && 'cursor-pointer hover:bg-slate-50',
                    selectedKey === key && 'bg-blue-50 hover:bg-blue-50',
                  )}
                  aria-selected={selectedKey === undefined ? undefined : selectedKey === key}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                >
                  {columns.map((column) => (
                    <td key={column.key} className={cn('break-words px-2.5 py-2 align-top text-slate-800', ALIGN[column.align ?? 'left'], column.cellClassName)}>
                      {column.render(row, index)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      </div>
      {paged && (total > 0 || footerExtra) ? (
        <TablePagerBar
          summary={
            <>
              {total === 0 ? 'Không có dòng nào' : <>Hiển thị <strong>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}</strong> / <strong>{total}</strong> dòng</>}
              {summaryExtra ? <span className="ml-2 text-xs">{summaryExtra}</span> : null}
            </>
          }
          pageSize={pageSize}
          pageSizeOptions={sizeOptions}
          onPageSizeChange={changePageSize}
        >
          {footerExtra}
          <PagerNav page={page} pageCount={pageCount} onPage={goToPage} />
        </TablePagerBar>
      ) : null}
    </div>
  );
}
