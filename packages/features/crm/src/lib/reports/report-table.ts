import { CRM_LIST_PAGE_SIZE } from '@enterprise-platform/contracts-crm';
import { useEffect, useMemo, useState } from 'react';
import type { DataColumn, TablePagination } from '../ui/data-table';
import { sortRows, type SortState } from '../ui/sort';

/**
 * Bảng báo cáo đã tải đủ dữ liệu: sắp xếp tại chỗ trên toàn bộ dòng rồi mới chia trang (khác `clientSort` của
 * `DataTable` chỉ sắp xếp các dòng được truyền vào, nên không dùng được khi tự chia trang).
 */

function dataKey<T>(column: DataColumn<T>): string | undefined {
  const index = column.dataIndex;
  if (Array.isArray(index)) return index.join('.');
  return typeof index === 'string' || typeof index === 'number' ? String(index) : undefined;
}

/** Khoá sắp xếp của cột, cùng quy tắc với `DataTable`: `sortKey`, rồi `dataIndex`, rồi `key` nếu có `sortValue`. */
export function columnSortKey<T>(column: DataColumn<T>): string | undefined {
  if (column.sortKey === false) return undefined;
  return column.sortKey ?? dataKey(column) ?? (column.sortValue && column.key !== undefined ? String(column.key) : undefined);
}

/** Bản sao đã sắp xếp theo cột đang chọn; cột có `sortValue` thì so theo giá trị đó. */
export function sortReportRows<T>(rows: readonly T[], sort: SortState | undefined, columns: readonly DataColumn<T>[]): T[] {
  if (!sort) return [...rows];
  const column = columns.find((item) => columnSortKey(item) === sort.key);
  const read = column?.sortValue;
  return sortRows(rows, sort, read ? (row) => read(row) : undefined);
}

/** Trang `page` (từ 1) của danh sách; trang vượt quá thì về trang cuối. */
export function pageRows<T>(rows: readonly T[], page: number, pageSize: number): { readonly page: number; readonly rows: T[] } {
  const count = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(Math.max(1, page), count);
  return { page: current, rows: rows.slice((current - 1) * pageSize, current * pageSize) };
}

/**
 * Trạng thái một bảng báo cáo: sắp xếp, trang, số dòng mỗi trang. Dữ liệu đổi (lọc lại) hoặc đổi sắp xếp thì về
 * trang 1. Ít dòng hơn một trang thì không hiện thanh phân trang.
 */
export function useReportTable<T>(rows: readonly T[] | undefined, columns: readonly DataColumn<T>[], initialPageSize = CRM_LIST_PAGE_SIZE) {
  const [sort, setSort] = useState<SortState>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  const all = useMemo(() => rows ?? [], [rows]);
  useEffect(() => setPage(1), [all, sort, pageSize]);
  const sorted = useMemo(() => sortReportRows(all, sort, columns), [all, sort, columns]);
  const current = pageRows(sorted, page, pageSize);
  const pagination: TablePagination | undefined =
    sorted.length > Math.min(pageSize, initialPageSize)
      ? { page: current.page, total: sorted.length, pageSize, onChange: setPage, onPageSizeChange: setPageSize }
      : undefined;
  return { sort, onSortChange: setSort, rows: current.rows, sorted, pagination };
}
