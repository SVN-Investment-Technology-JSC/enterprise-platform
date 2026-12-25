'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Table } from 'antd';
import type { ColumnType, SorterResult } from 'antd/es/table/interface';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type Key,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type ThHTMLAttributes,
} from 'react';
import { pageCountOf, pageItems } from '../components/pagination.model';
import styles from './kit.module.scss';
import { EmptyState, ErrorState } from './page';
import { antdSortOrder, sortRows, type SortState } from './sort';

/**
 * Cột của `DataTable` (cột antd). Chuẩn tối thiểu cho mọi bảng CRM: cột nào cũng sắp xếp được, kéo mép tiêu đề để
 * co giãn, chữ trong ô tự xuống dòng (không cắt "…").
 *
 * - `sortKey`: khoá sắp xếp; mặc định là `dataIndex`. Bảng sắp xếp ở server thì khoá phải nằm trong `*_SORT_KEYS`
 *   của contracts. Cột tính toán (không có `dataIndex`) phải khai `sortKey` (server) hoặc `sortValue` (tại chỗ).
 *   `sortKey: false` chỉ dùng cho cột thao tác, ô chọn.
 * - `width`: độ rộng ban đầu (px); người dùng kéo để đổi, độ rộng được nhớ theo `tableId` trên trình duyệt này.
 */
export interface DataColumn<T> extends Omit<ColumnType<T>, 'sorter' | 'sortOrder' | 'ellipsis'> {
  readonly sortKey?: string | false;
  /** Giá trị dùng để sắp xếp tại chỗ (`clientSort`) cho cột tính toán. */
  readonly sortValue?: (row: T) => unknown;
  /** Độ rộng nhỏ nhất khi kéo (mặc định 64px). */
  readonly minWidth?: number;
}

export interface TablePagination {
  readonly page: number;
  readonly total: number;
  readonly pageSize: number;
  readonly onChange: (page: number) => void;
  /** Đổi số dòng mỗi trang; không truyền thì không hiện ô chọn. */
  readonly onPageSizeChange?: (pageSize: number) => void;
  readonly pageSizeOptions?: readonly number[];
}

export interface DataTableProps<T> {
  /** Tên cố định của bảng (vd `crm.customers`): khoá nhớ độ rộng cột đã kéo. */
  readonly tableId: string;
  readonly columns: readonly DataColumn<T>[];
  readonly rows: readonly T[];
  readonly rowKey: keyof T & string;
  readonly loading?: boolean;
  /** Lỗi tải: hiện khối lỗi kèm nút Thử lại thay cho bảng trống. */
  readonly error?: string;
  readonly onRetry?: () => void;
  /** Khi không có dòng nào. Đang lọc thì nên ghi "Không có kết quả phù hợp bộ lọc" kèm nút xoá lọc. */
  readonly empty?: { readonly title: string; readonly description?: ReactNode; readonly action?: ReactNode; readonly icon?: ReactNode };
  /** Bấm cả dòng (hoặc Enter) để mở. Bấm vào nút, liên kết, ô nhập trong dòng thì không mở. */
  readonly onRowClick?: (row: T) => void;
  readonly activeRowKey?: Key;
  /** Sắp xếp hiện tại; đổi qua `onSortChange`. */
  readonly sort?: SortState;
  readonly onSortChange?: (sort: SortState | undefined) => void;
  /** Sắp xếp tại chỗ (danh sách đã tải đủ) thay vì gửi lên server. Không truyền `sort` thì bảng tự giữ. */
  readonly clientSort?: boolean;
  /** Danh từ đếm ở chân bảng ("khách hàng", "báo giá"). */
  readonly noun?: string;
  readonly pagination?: TablePagination;
  /**
   * Chia trang tại chỗ (danh sách đã tải đủ): sắp xếp trên CẢ danh sách rồi mới cắt trang, chân bảng có chọn số
   * dòng/trang. Dùng thay cho `pagination` khi API không phân trang.
   */
  readonly clientPageSize?: number;
  /** Ẩn hàng tiêu đề cột (bảng con trong dòng mở rộng). */
  readonly showHeader?: boolean;
  /** Gợi ý khi rê chuột lên dòng. */
  readonly rowTitle?: (row: T) => string | undefined;
  /** Thuộc tính riêng cho từng dòng (aria, bấm đúp, chuột phải, phím); gộp với xử lý bấm dòng của bảng. */
  readonly rowProps?: (row: T, index: number | undefined) => HTMLAttributes<HTMLElement>;
  /** Chiều cao thân bảng (cuộn dọc, giữ tiêu đề cột). */
  readonly scrollY?: number | string;
  readonly summary?: (rows: readonly T[]) => ReactNode;
  readonly expandable?: Parameters<typeof Table<T>>[0]['expandable'];
  readonly rowSelection?: Parameters<typeof Table<T>>[0]['rowSelection'];
  readonly rowClassName?: (row: T) => string;
  readonly 'aria-label'?: string;
}

const INTERACTIVE = 'button, a, input, select, textarea, label, [role="button"], [role="checkbox"], [role="menuitem"]';
const DEFAULT_WIDTH = 160;
const MIN_WIDTH = 64;

function fromControl(event: { target: EventTarget; currentTarget: EventTarget }): boolean {
  const control = (event.target as Element).closest?.(INTERACTIVE);
  return Boolean(control && control !== event.currentTarget && (event.currentTarget as Element).contains(control));
}

function dataKey<T>(column: DataColumn<T>): string | undefined {
  const index = column.dataIndex;
  if (Array.isArray(index)) return index.join('.');
  return typeof index === 'string' || typeof index === 'number' ? String(index) : undefined;
}

/** Khoá sắp xếp của cột: `sortKey`, rồi `dataIndex`, rồi `key` khi có `sortValue`; `sortKey: false` thì không có. */
export function sortKeyOf<T>(column: DataColumn<T>): string | undefined {
  if (column.sortKey === false) return undefined;
  return column.sortKey ?? dataKey(column) ?? (column.sortValue && column.key !== undefined ? String(column.key) : undefined);
}

function idOf<T>(column: DataColumn<T>, index: number): string {
  return String(column.key ?? dataKey(column) ?? `col-${index}`);
}

const WIDTHS_PREFIX = 'crm.table-widths.';

function readWidths(tableId: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(WIDTHS_PREFIX + tableId);
    const parsed = raw ? (JSON.parse(raw) as unknown) : undefined;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function writeWidths(tableId: string, widths: Record<string, number>) {
  try {
    window.localStorage.setItem(WIDTHS_PREFIX + tableId, JSON.stringify(widths));
  } catch {
    // Trình duyệt chặn lưu trữ: độ rộng chỉ giữ tới khi tải lại trang.
  }
}

type HeaderCellProps = ThHTMLAttributes<HTMLTableCellElement> & {
  readonly onResizeStart?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onResizeReset?: () => void;
};

/** Ô tiêu đề có tay kéo ở mép phải để co giãn cột; nhấp đúp tay kéo để về độ rộng ban đầu. */
function ResizableHeaderCell({ onResizeStart, onResizeReset, children, ...rest }: HeaderCellProps) {
  if (!onResizeStart) return <th {...rest}>{children}</th>;
  return (
    <th {...rest} style={{ ...rest.style, position: 'relative' }}>
      {children}
      <span
        className={styles.resizeHandle}
        role="separator"
        aria-orientation="vertical"
        aria-label="Kéo để đổi độ rộng cột"
        onMouseDown={onResizeStart}
        onDoubleClick={(event) => {
          event.stopPropagation();
          onResizeReset?.();
        }}
        onClick={(event) => event.stopPropagation()}
      />
    </th>
  );
}

const HEADER_COMPONENTS = { header: { cell: ResizableHeaderCell } };

/**
 * Bảng dữ liệu chuẩn của CRM (antd Table): sắp xếp mọi cột, kéo co giãn cột, chữ tự xuống dòng, tiêu đề cột cố định
 * khi cuộn, bấm dòng để mở, khung trống/lỗi rõ ràng, chân bảng "Hiển thị a–b / tổng" và phân trang gọn. Đặt trong
 * `Card flush` cùng `FilterBar`.
 */
export function DataTable<T extends object>({
  tableId,
  columns,
  rows,
  rowKey,
  loading,
  error,
  onRetry,
  empty,
  onRowClick,
  activeRowKey,
  sort: sortProp,
  onSortChange,
  clientSort,
  noun = 'dòng',
  pagination,
  clientPageSize,
  showHeader,
  rowTitle,
  rowProps,
  scrollY,
  summary,
  expandable,
  rowSelection,
  rowClassName,
  'aria-label': ariaLabel,
}: DataTableProps<T>) {
  const [ownSort, setOwnSort] = useState<SortState>();
  const sort = sortProp ?? (clientSort ? ownSort : undefined);
  const changeSort = useCallback(
    (next: SortState | undefined) => {
      if (onSortChange) onSortChange(next);
      else setOwnSort(next);
    },
    [onSortChange],
  );
  const sortable = Boolean(onSortChange || clientSort);

  const [widths, setWidths] = useState<Record<string, number>>({});
  useEffect(() => setWidths(readWidths(tableId)), [tableId]);
  const widthsRef = useRef(widths);
  widthsRef.current = widths;

  const startResize = useCallback(
    (id: string, min: number) => (event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const th = (event.currentTarget as HTMLElement).parentElement;
      const startX = event.clientX;
      const startWidth = th?.getBoundingClientRect().width ?? DEFAULT_WIDTH;
      document.body.classList.add(styles.resizing);
      const move = (moveEvent: MouseEvent) => {
        const width = Math.max(min, Math.round(startWidth + moveEvent.clientX - startX));
        setWidths((current) => ({ ...current, [id]: width }));
      };
      const up = () => {
        document.body.classList.remove(styles.resizing);
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        writeWidths(tableId, widthsRef.current);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    },
    [tableId],
  );

  const resetWidth = useCallback(
    (id: string) => () =>
      setWidths((current) => {
        const rest = { ...current };
        delete rest[id];
        writeWidths(tableId, rest);
        return rest;
      }),
    [tableId],
  );

  const antColumns = useMemo<ColumnType<T>[]>(
    () =>
      columns.map((column, index) => {
        const rest = { ...column } as ColumnType<T> & { sortKey?: unknown; sortValue?: unknown; minWidth?: unknown };
        const minWidth = column.minWidth;
        delete rest.sortKey;
        delete rest.sortValue;
        delete rest.minWidth;
        const id = idOf(column, index);
        const key = sortKeyOf(column);
        const width = widths[id] ?? (typeof rest.width === 'number' ? rest.width : DEFAULT_WIDTH);
        const fixedWidth = id === '__actions' || id === '__handle';
        return {
          ...rest,
          key: id,
          width,
          ellipsis: false,
          ...(sortable && key
            ? { sorter: true, sortOrder: antdSortOrder(sort, key), sortDirections: ['ascend', 'descend', 'ascend'] as ('ascend' | 'descend')[] }
            : {}),
          onHeaderCell: (col: Parameters<NonNullable<ColumnType<T>['onHeaderCell']>>[0]) => ({
            ...(rest.onHeaderCell?.(col) ?? {}),
            ...(fixedWidth ? {} : { onResizeStart: startResize(id, minWidth ?? MIN_WIDTH), onResizeReset: resetWidth(id) }),
          }),
        } as ColumnType<T>;
      }),
    [columns, widths, sort, sortable, startResize, resetWidth],
  );

  const sortKeyById = useMemo(() => {
    const map = new Map<string, DataColumn<T>>();
    columns.forEach((column, index) => map.set(idOf(column, index), column));
    return map;
  }, [columns]);

  const sorted = useMemo(() => {
    if (!clientSort || !sort) return [...rows];
    const column = columns.find((item) => sortKeyOf(item) === sort.key);
    return sortRows(rows, sort, column?.sortValue ? (row) => column.sortValue?.(row) : undefined);
  }, [rows, sort, clientSort, columns]);

  // Chia trang tại chỗ: về trang 1 khi đổi sắp xếp, số dòng/trang hoặc danh sách đổi độ dài.
  const [localPage, setLocalPage] = useState(1);
  const [localSize, setLocalSize] = useState(clientPageSize ?? 0);
  useEffect(() => setLocalSize(clientPageSize ?? 0), [clientPageSize]);
  useEffect(() => setLocalPage(1), [sort, localSize, rows.length]);
  const data = useMemo(
    () => (localSize > 0 ? sorted.slice((localPage - 1) * localSize, localPage * localSize) : sorted),
    [sorted, localPage, localSize],
  );
  const pager: TablePagination | undefined =
    pagination ??
    (localSize > 0
      ? { page: localPage, total: sorted.length, pageSize: localSize, onChange: setLocalPage, onPageSizeChange: setLocalSize }
      : undefined);

  const scrollX = useMemo(
    () => antColumns.reduce((sum, column) => sum + (typeof column.width === 'number' ? column.width : DEFAULT_WIDTH), rowSelection ? 48 : 0),
    [antColumns, rowSelection],
  );

  if (error && !rows.length) return <ErrorState message={error} onRetry={onRetry} />;

  return (
    <div className={styles.table} aria-label={ariaLabel}>
      <Table<T>
        size="small"
        rowKey={rowKey}
        loading={loading ? { delay: 150 } : false}
        columns={antColumns}
        components={HEADER_COMPONENTS}
        dataSource={data}
        pagination={false}
        showSorterTooltip={false}
        tableLayout="fixed"
        sticky={showHeader !== false}
        showHeader={showHeader}
        scroll={{ x: scrollX, y: scrollY }}
        expandable={expandable}
        rowSelection={rowSelection}
        summary={summary ? () => summary(sorted) : undefined}
        rowClassName={(row) =>
          [onRowClick ? styles.rowClickable : '', activeRowKey !== undefined && row[rowKey] === activeRowKey ? styles.rowActive : '', rowClassName?.(row) ?? '']
            .filter(Boolean)
            .join(' ')
        }
        onRow={(row, index): HTMLAttributes<HTMLElement> => {
          const extra = rowProps?.(row, index) ?? {};
          if (!onRowClick) return rowTitle ? { title: rowTitle(row), ...extra } : extra;
          return {
            tabIndex: 0,
            title: rowTitle?.(row),
            ...extra,
            onClick: (event) => {
              extra.onClick?.(event);
              if (!event.defaultPrevented && !fromControl(event)) onRowClick(row);
            },
            onKeyDown: (event) => {
              extra.onKeyDown?.(event);
              if (!event.defaultPrevented && event.key === 'Enter' && !fromControl(event)) {
                event.preventDefault();
                onRowClick(row);
              }
            },
          };
        }}
        onChange={(_pagination, _filters, sorter, extra) => {
          if (extra.action !== 'sort') return;
          const one = (Array.isArray(sorter) ? sorter[0] : sorter) as SorterResult<T> | undefined;
          const column = one?.columnKey !== undefined ? sortKeyById.get(String(one.columnKey)) : undefined;
          const key = column ? sortKeyOf(column) : undefined;
          // Bấm lại cột đang giảm dần thì bỏ sắp xếp, về thứ tự mặc định của danh sách.
          const next: SortState | undefined =
            key && sort?.key === key && sort.direction === 'desc'
              ? undefined
              : key && one?.order
                ? { key, direction: one.order === 'ascend' ? 'asc' : 'desc' }
                : undefined;
          changeSort(next);
        }}
        locale={{
          emptyText: loading ? (
            <span className={styles.cellMuted}>Đang tải…</span>
          ) : (
            <EmptyState compact title={empty?.title ?? 'Chưa có dữ liệu'} description={empty?.description} action={empty?.action} icon={empty?.icon} />
          ),
        }}
      />
      {error && rows.length ? <ErrorState compact message={error} onRetry={onRetry} /> : null}
      {pager ? <TablePager {...pager} loading={loading} noun={noun} /> : null}
    </div>
  );
}

/** Chân bảng: "Hiển thị 1–20 / 312 khách hàng", ô số dòng/trang, và Trước · 1 2 3 … 16 · Sau. */
export function TablePager({
  page,
  total,
  pageSize,
  onChange,
  onPageSizeChange,
  pageSizeOptions = [15, 30, 50, 100],
  loading,
  noun,
}: TablePagination & { loading?: boolean; noun: string }) {
  const pageCount = pageCountOf(total, pageSize);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const go = (next: number) => {
    if (next >= 1 && next <= pageCount && next !== page) onChange(next);
  };
  return (
    <nav className={styles.tableFooter} aria-label="Phân trang">
      <span className={styles.pagerInfo}>
        {total === 0 ? (
          `0 ${noun}`
        ) : (
          <>
            Hiển thị <strong>{from.toLocaleString('vi-VN')}–{to.toLocaleString('vi-VN')}</strong> / {total.toLocaleString('vi-VN')} {noun}
          </>
        )}
      </span>
      <span className={styles.pagerControls}>
        {onPageSizeChange ? (
          <SearchableSelect
            style={{ width: 118, marginRight: 8 }}
            height={30}
            searchInDropdown
            hideDropdownSearch
            dropdownMinWidth={118}
            options={pageSizeOptions.map((size) => ({ value: String(size), label: `${size} / trang` }))}
            value={String(pageSize)}
            onChange={(value) => value && onPageSizeChange(Number(value))}
          />
        ) : null}
        {pageCount > 1 ? (
          <>
            <button type="button" className={styles.pagerBtn} disabled={page <= 1 || loading} aria-label="Trang trước" onClick={() => go(page - 1)}>
              <ChevronLeft size={15} />
            </button>
            {pageItems(page, pageCount, 1).map((item, index) =>
              item === 'gap' ? (
                <span key={`gap-${index}`} className={styles.pagerGap}>
                  …
                </span>
              ) : (
                <button
                  key={item}
                  type="button"
                  className={item === page ? styles.pagerBtnCurrent : styles.pagerBtn}
                  aria-current={item === page ? 'page' : undefined}
                  disabled={loading && item !== page}
                  onClick={() => go(item)}
                >
                  {item}
                </button>
              ),
            )}
            <button type="button" className={styles.pagerBtn} disabled={page >= pageCount || loading} aria-label="Trang sau" onClick={() => go(page + 1)}>
              <ChevronRight size={15} />
            </button>
          </>
        ) : null}
      </span>
    </nav>
  );
}

// --- Ô hiển thị dùng chung ------------------------------------------------------

const DASH = '—';

/** Giá trị trống hiện gạch ngang mờ, không để ô trắng. */
export function Dash() {
  return <span className={styles.cellMuted}>{DASH}</span>;
}

export function TextCell({ value }: { value: ReactNode }) {
  return value === null || value === undefined || value === '' ? <Dash /> : <>{value}</>;
}

export function CodeCell({ value }: { value: string | null | undefined }) {
  return value ? <span className={styles.cellCode}>{value}</span> : <Dash />;
}

/** Ô chính của dòng: tên đậm và một dòng phụ mờ (mã, khách hàng...). */
export function PrimaryCell({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return (
    <span className={styles.cellPrimary}>
      <span className={styles.cellTitle}>{title || DASH}</span>
      {sub ? <span className={styles.cellSub}>{sub}</span> : null}
    </span>
  );
}

const money = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });

/** Số tiền canh phải, số cách nhau bằng dấu chấm; trống là gạch. `currency` mặc định không in đơn vị (VND). */
export function MoneyCell({ value, currency, danger }: { value: number | string | null | undefined; currency?: string; danger?: boolean }) {
  if (value === null || value === undefined || value === '') return <Dash />;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return <Dash />;
  return (
    <span className={danger ? `${styles.cellNum} ${styles.cellDanger}` : styles.cellNum}>
      {money.format(amount)}
      {currency && currency !== 'VND' ? ` ${currency}` : ''}
    </span>
  );
}

export function NumberCell({ value, suffix }: { value: number | null | undefined; suffix?: string }) {
  if (value === null || value === undefined) return <Dash />;
  return (
    <span className={styles.cellNum}>
      {value.toLocaleString('vi-VN')}
      {suffix ? ` ${suffix}` : ''}
    </span>
  );
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** `dd/MM/yyyy` (kèm `HH:mm` nếu `withTime`) theo giờ máy; ngày thuần `yyyy-MM-dd` không lệch múi giờ. */
export function formatDisplayDate(value: string | null | undefined, withTime = false): string {
  if (!value) return '';
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) return `${dateOnly[3]}/${dateOnly[2]}/${dateOnly[1]}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const day = `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
  return withTime ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

export function DateCell({ value, withTime, overdue }: { value: string | null | undefined; withTime?: boolean; overdue?: boolean }) {
  if (!value) return <Dash />;
  const text = formatDisplayDate(value, withTime);
  return <span className={overdue ? `${styles.cellNum} ${styles.cellDanger}` : styles.cellNum}>{text}</span>;
}

/** Cột canh phải cho số, tiền. */
export const NUMERIC_COLUMN = { align: 'right' as const };

/** Cột tay nắm kéo thả ở đầu dòng: hẹp, không sắp xếp, không kéo giãn. */
export function handleColumn<T>(render: (row: T) => ReactNode): DataColumn<T> {
  return {
    key: '__handle',
    title: <span className={styles.srOnly}>Đổi vị trí</span>,
    width: 36,
    align: 'center',
    className: styles.handleCell,
    sortKey: false,
    render: (_: unknown, row: T) => render(row),
  };
}

/** Cột thao tác cuối dòng: hẹp, canh phải, không sắp xếp. */
export function actionsColumn<T>(render: (row: T) => ReactNode, width = 96): DataColumn<T> {
  return {
    key: '__actions',
    title: <span className={styles.srOnly}>Thao tác</span>,
    width,
    align: 'right',
    fixed: 'right',
    sortKey: false,
    render: (_: unknown, row: T) => <span className={styles.rowActions}>{render(row)}</span>,
  };
}
